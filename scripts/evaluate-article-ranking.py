"""Fit a local headline score model and compare it with held-out LLM scores."""

import argparse
from bisect import bisect_right
import csv
import json
import math
import random
import statistics
import sys
from collections import Counter, defaultdict
from pathlib import Path


sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src/models"))
from article_ranking_features import FEATURE_BUCKETS, feature_vector, tokenize


def fingerprints(row):
    return {
        ("article", row["article_id"]),
        ("title", " ".join(tokenize(row["title"]))),
        *(("event", event) for event in row["event_ids"][1:-1].split(",") if event),
    }


def split(rows, validation_date, test_date):
    train_pool = []
    validation_pool = []
    test = []
    for row in rows:
        day = row["first_seen_at"][:10]
        target = test if day >= test_date else validation_pool if day >= validation_date else train_pool
        target.append(row)

    test_keys = set().union(*(fingerprints(row) for row in test))
    validation = [row for row in validation_pool if not fingerprints(row) & test_keys]
    held_out_keys = test_keys | set().union(*(fingerprints(row) for row in validation))
    training = [row for row in train_pool if not fingerprints(row) & held_out_keys]
    known_topics = {row["topic_id"] for row in training}
    unsupported = sum(row["topic_id"] not in known_topics for row in test)
    return (
        training,
        [row for row in validation if row["topic_id"] in known_topics],
        [row for row in test if row["topic_id"] in known_topics],
        unsupported,
    )


def score(weights, vector):
    return sum(weights[index] * value for index, value in vector)


def integer_score(value):
    return min(10, max(0, math.floor(value + 0.5)))


def predict(model, topic_id, title, *, calibrated=False):
    """Return an integer score for a topic present in the training data."""
    if model["feature_version"] != 1 or model["feature_buckets"] != FEATURE_BUCKETS:
        raise ValueError("Unsupported ranking model features")
    if topic_id not in model["topic_ids"]:
        raise ValueError("Topic was not present in the training data")
    vector = feature_vector({"topic_id": topic_id, "title": title})
    value = sum(model["weights"].get(str(index), 0.0) * weight for index, weight in vector)
    return bisect_right(model["calibration_cutoffs"], value) if calibrated else integer_score(value)


def ranking_agreement(histograms):
    comparable = 0
    agreement = 0
    for histogram in histograms.values():
        below = [0] * 11
        for actual in range(11):
            current = histogram[actual]
            for predicted, count in enumerate(current):
                comparable += count * sum(below)
                agreement += count * (sum(below[:predicted]) + below[predicted] / 2)
            below = [left + right for left, right in zip(below, current)]
    return agreement / comparable if comparable else None


def evaluate(rows, values):
    counts = Counter()
    actual_scores = Counter()
    predicted_scores = Counter()
    histograms = defaultdict(lambda: [[0] * 11 for _ in range(11)])
    for row, value in zip(rows, values):
        actual = int(row["score"])
        predicted = integer_score(value)
        threshold = int(row["min_article_score"])
        gap = abs(actual - predicted)
        counts["error"] += gap
        counts["exact"] += gap == 0
        counts["within_one"] += gap <= 1
        counts["false_reject"] += predicted < threshold <= actual
        counts["false_pass"] += actual < threshold <= predicted
        counts["should_pass"] += actual >= threshold
        counts["high_score_miss"] += actual >= 8 and predicted < threshold <= actual
        actual_scores[actual] += 1
        predicted_scores[predicted] += 1
        histograms[row["topic_id"]][actual][predicted] += 1
    return {
        "n": len(rows),
        "mae": counts["error"] / len(rows),
        "exact": counts["exact"] / len(rows),
        "within_one": counts["within_one"] / len(rows),
        "pairwise_order_agreement": ranking_agreement(histograms),
        "threshold_agreement": 1 - (counts["false_reject"] + counts["false_pass"]) / len(rows),
        "should_pass": counts["should_pass"],
        "false_reject": counts["false_reject"],
        "false_pass": counts["false_pass"],
        "high_score_miss": counts["high_score_miss"],
        "actual_scores": dict(sorted(actual_scores.items())),
        "predicted_scores": dict(sorted(predicted_scores.items())),
    }


def fit(training, validation):
    examples = [(feature_vector(row), float(row["score"])) for row in training]
    validation_vectors = [feature_vector(row) for row in validation]
    weights = [0.0] * (FEATURE_BUCKETS + 1)
    weights[0] = statistics.mean(target for _, target in examples)
    best = None
    rng = random.Random(42)
    for epoch in range(1, 13):
        rng.shuffle(examples)
        rate = 0.035 / math.sqrt(epoch)
        for vector, target in examples:
            error = score(weights, vector) - target
            for index, value in vector:
                weights[index] -= rate * (error * value + 0.005 * weights[index])
        if epoch in (1, 2, 4, 8, 12):
            result = evaluate(validation, [score(weights, vector) for vector in validation_vectors])
            if best is None or result["mae"] < best[0]:
                best = (result["mae"], epoch, weights.copy())
    return best



def calibration_cutoffs(rows, weights):
    predictions = sorted(score(weights, feature_vector(row)) for row in rows)
    labels = Counter(int(row["score"]) for row in rows)
    cutoffs = []
    position = 0
    for level in range(10):
        position += labels[level]
        if position == 0:
            cutoff = predictions[0]
        elif position == len(predictions):
            cutoff = math.nextafter(predictions[-1], math.inf)
        else:
            cutoff = (predictions[position - 1] + predictions[position]) / 2
        cutoffs.append(cutoff)
    return cutoffs


def evaluate_topic(group):
    rows, predictions, calibrated, baseline = zip(*group)
    return {
        "baseline": evaluate(rows, baseline),
        "model": evaluate(rows, predictions),
        "calibrated": evaluate(rows, calibrated),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dataset", type=Path)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--validation-date", default="2026-12-24")
    parser.add_argument("--test-date", default="2026-12-25")
    args = parser.parse_args()
    with args.dataset.open(newline="", encoding="utf-8") as source:
        rows = list(csv.DictReader(source))
    training, validation, test, unsupported = split(rows, args.validation_date, args.test_date)
    if not all((training, validation, test)):
        parser.error("Training, validation and test all require labeled rows")

    validation_mae, epoch, weights = fit(training, validation)
    topic_scores = defaultdict(list)
    for row in training:
        topic_scores[row["topic_id"]].append(int(row["score"]))
    medians = {topic: statistics.median(scores) for topic, scores in topic_scores.items()}
    predictions = [score(weights, feature_vector(row)) for row in test]
    cutoffs = calibration_cutoffs(validation, weights)
    calibrated = [bisect_right(cutoffs, value) for value in predictions]
    baseline = [medians[row["topic_id"]] for row in test]
    by_topic = defaultdict(list)
    for row, value, adjusted, reference in zip(test, predictions, calibrated, baseline):
        by_topic[row["topic_id"]].append((row, value, adjusted, reference))

    artifact = {
        "type": "hashed_headline_regression",
        "feature_version": 1,
        "feature_buckets": FEATURE_BUCKETS,
        "topic_ids": sorted(medians),
        "weights": {i: value for i, value in enumerate(weights) if value},
        "calibration_cutoffs": cutoffs,
    }
    with args.model.open("x", encoding="utf-8") as output:
        json.dump(artifact, output, separators=(",", ":"))
        output.write("\n")

    print(json.dumps({
        "rows": len(rows),
        "training": len(training),
        "validation": len(validation),
        "test": len(test),
        "test_topics": len(by_topic),
        "unsupported_test_rows": unsupported,
        "validation_date": args.validation_date,
        "test_date": args.test_date,
        "epoch": epoch,
        "validation_mae": validation_mae,
        "topic_median": evaluate(test, baseline),
        "model": evaluate(test, predictions),
        "calibrated": evaluate(test, calibrated),
        "by_topic": {
            topic: evaluate_topic(group)
            for topic, group in sorted(by_topic.items())
        },
    }, indent=2))


if __name__ == "__main__":
    main()
