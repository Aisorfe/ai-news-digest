"""Train and evaluate a lightweight reranker on the worker's JSONL export."""

import argparse
import json
import math
import re
from collections import Counter
from datetime import datetime
from pathlib import Path


def tokens(text):
    return set(re.findall(r"[^\W_]+", text.casefold()))


def overlap(left, right):
    return len(left & right) / max(1, len(left | right))


def date_gap(article, candidate):
    if not article or not candidate:
        return 0.0, 1.0
    article_date = datetime.fromisoformat(article.replace("Z", "+00:00")).date()
    candidate_date = datetime.fromisoformat(candidate.replace("Z", "+00:00")).date()
    days = abs((article_date - candidate_date).days)
    return math.log1p(days) / 8, 0.0


def features(row):
    article = tokens(row["articleSummary"])
    numbers = {word for word in article if word.isdecimal()}
    highest = row["candidates"][0]["similarity"]
    for rank, candidate in enumerate(row["candidates"]):
        words = tokens(candidate["summaryStandard"])
        similarity = candidate["similarity"]
        yield (
            1.0,
            5 * (similarity - 0.7),
            5 * (similarity - highest),
            rank / 4,
            overlap(article, words),
            overlap(numbers, {word for word in words if word.isdecimal()}),
            *date_gap(row["articleOccurredAt"], candidate["occurredAt"]),
        )


def prepare(rows):
    return [(row, list(features(row))) for row in rows]


def probability(weights, inputs):
    logit = sum(weight * value for weight, value in zip(weights, inputs))
    return 1 / (1 + math.exp(-logit))


def train(rows):
    examples = [
        (inputs, candidate["id"] == row["matchedEventId"])
        for row, candidates in rows
        for candidate, inputs in zip(row["candidates"], candidates)
    ]
    weights = [0.0] * len(examples[0][0])
    for _ in range(120):
        gradient = [0.0] * len(weights)
        for inputs, target in examples:
            error = probability(weights, inputs) - target
            for index, value in enumerate(inputs):
                gradient[index] += error * value
        for index in range(len(weights)):
            weights[index] -= 2 * (gradient[index] / len(examples) + 0.001 * weights[index])
    return weights


def predictions(rows, weights=None):
    for row, candidates in rows:
        scores = (
            [probability(weights, inputs) for inputs in candidates]
            if weights is not None
            else [candidate["similarity"] for candidate in row["candidates"]]
        )
        best = max(range(len(scores)), key=scores.__getitem__)
        yield row, row["candidates"][best]["id"], scores[best]


def metrics(predictions, threshold):
    result = Counter()
    for row, proposed, score in predictions:
        actual = row["matchedEventId"]
        predicted = proposed if score >= threshold else None
        if actual == predicted:
            result["correct"] += 1
        if actual and predicted == actual:
            result["correct_merges"] += 1
        elif predicted:
            result["wrong_event" if actual else "false_merges"] += 1
        elif actual:
            result["missed_merges"] += 1
    return result


def choose_threshold(values):
    thresholds = [-1.0, 1.01, *sorted({score for _, _, score in values})[::10]]

    def validation_cost(threshold):
        counts = metrics(values, threshold)
        return (3 * (counts["wrong_event"] + counts["false_merges"])
                + counts["missed_merges"], -threshold)

    return min(thresholds, key=validation_cost)


def split(rows, validation_start, test_start):
    validation_start = datetime.fromisoformat(validation_start).timestamp() * 1000
    test_start = datetime.fromisoformat(test_start).timestamp() * 1000
    test = [row for row in rows if row["timestamp"] >= test_start]
    test_ids = {row["assignedEventId"] for row in test}
    validation = [
        row for row in rows if validation_start <= row["timestamp"] < test_start
        and row["assignedEventId"] not in test_ids
    ]
    held_out_ids = test_ids | {row["assignedEventId"] for row in validation}
    training = [
        row for row in rows if row["timestamp"] < validation_start
        and row["assignedEventId"] not in held_out_ids
    ]
    return training, validation, test


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dataset", type=Path)
    parser.add_argument("--validation-start", default="2026-12-23T00:00:00+03:00")
    parser.add_argument("--test-start", default="2026-12-25T00:00:00+03:00")
    parser.add_argument("--review", type=Path, required=True)
    parser.add_argument("--model", type=Path)
    args = parser.parse_args()
    with args.dataset.open() as source:
        rows = [json.loads(line) for line in source]
    training, validation, test = map(prepare, split(rows, args.validation_start, args.test_start))
    weights = train(training)
    print(json.dumps({"train": len(training), "validation": len(validation), "test": len(test),
                      "weights": weights}))
    for name, model in (("cosine", None), ("logistic", weights)):
        threshold = choose_threshold(list(predictions(validation, model)))
        results = list(predictions(test, model))
        print(json.dumps({"model": name, "threshold": threshold, **metrics(results, threshold)}))
        if model is not None:
            if args.model:
                artifact = {
                    "type": "logistic_regression",
                    "features": [
                        "intercept", "5 * (similarity - 0.7)",
                        "5 * (similarity - highest_similarity)", "zero_based_rank / 4",
                        "word_jaccard", "number_jaccard",
                        "log1p(day_gap) / 8", "missing_date",
                    ],
                    "weights": weights,
                    "threshold": threshold,
                }
                with args.model.open("x", encoding="utf-8") as output:
                    json.dump(artifact, output, indent=2)
                    output.write("\n")
            disagreements = [
                (row, proposed, score) for row, proposed, score in results
                if (proposed if score >= threshold else None) != row["matchedEventId"]
            ]
            disagreements.sort(key=lambda result: abs(result[2] - threshold))
            with args.review.open("x", encoding="utf-8") as output:
                for row, proposed, score in disagreements[:250]:
                    record = {
                        **row,
                        "modelMatchedEventId": proposed if score >= threshold else None,
                        "modelBestCandidateId": proposed,
                        "modelBestScore": score,
                        "review": {"status": "pending", "matchedEventId": None},
                    }
                    output.write(json.dumps(record, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()
