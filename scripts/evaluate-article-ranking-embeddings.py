"""Measure the added value of local multilingual E5 embeddings for headline scoring."""

import argparse
import csv
import hashlib
import json
import runpy
import sys
from pathlib import Path

import numpy as np
from scipy import sparse
from sklearn.linear_model import Ridge


sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src/models"))
from article_ranking_features import HeadlineEncoder, similarity_features


BASE = runpy.run_path(str(Path(__file__).with_name("evaluate-article-ranking.py")))
ENCODER = "Xenova/multilingual-e5-small"
PENALTIES = (0.25, 1, 4, 16)


def read_csv(path):
    with path.open(newline="", encoding="utf-8") as source:
        return list(csv.DictReader(source))


def digest(path):
    with path.open("rb") as source:
        fingerprint = hashlib.sha256()
        for block in iter(lambda: source.read(1024 * 1024), b""):
            fingerprint.update(block)
    return fingerprint.hexdigest()


def encode(texts, encoder_dir, cache_dir, threads):
    cache_dir.mkdir(parents=True, exist_ok=True)
    identity = [digest(encoder_dir / name) for name in ("tokenizer.json", "model_quantized.onnx")]
    key = hashlib.sha256(json.dumps([identity, texts, 128], ensure_ascii=False).encode()).hexdigest()
    path = cache_dir / (key + ".npy")
    if path.exists():
        return np.load(path)
    encoder = HeadlineEncoder(encoder_dir, threads)
    batches = []
    for offset in range(0, len(texts), 64):
        batches.append(encoder.encode(texts[offset:offset + 64]))
        if (offset // 64) % 80 == 0:
            print(f"Encoded {min(offset + 64, len(texts))}/{len(texts)} texts", file=sys.stderr, flush=True)
    vectors = np.concatenate(batches)
    if not np.isfinite(vectors).all():
        raise ValueError("Encoder produced non-finite embeddings")
    temp = path.with_suffix(".tmp")
    with temp.open("wb") as target:
        np.save(target, vectors)
    temp.replace(path)
    return vectors


def topic_passages(topic):
    criteria = json.loads(topic["match_criteria"])
    overview = f'{topic["topic_text"]}\n{topic["match_criteria"]}'
    passages = [topic["topic_text"], overview]
    for name, value in sorted(criteria.items()):
        entries = value if isinstance(value, list) else [value]
        passages.extend(f"{name}: {item}" for item in entries if item)
    return passages


def sparse_lexical(rows):
    indices, values, offsets = [], [], [0]
    for row in rows:
        for index, value in BASE["feature_vector"](row):
            indices.append(index)
            values.append(value)
        offsets.append(len(indices))
    return sparse.csr_matrix(
        (np.asarray(values, dtype=np.float32), indices, offsets),
        shape=(len(rows), BASE["FEATURE_BUCKETS"] + 1),
    )


def semantic_matrix(rows, title_vectors, topic_vectors, topic_ids):
    titles = np.stack([title_vectors[row["title"]] for row in rows])
    similarity = []
    topic_index = {topic: index for index, topic in enumerate(topic_ids)}
    slots = []
    for row, vector in zip(rows, titles):
        topic = row["topic_id"]
        similarity.append(similarity_features(vector, topic_vectors[topic], np))
        slots.append(topic_index[topic])
    dim = titles.shape[1]
    columns = np.asarray(slots)[:, None] * dim + np.arange(dim)[None, :]
    interactions = sparse.csr_matrix(
        (titles.ravel(), columns.ravel(), np.arange(len(rows) + 1) * dim),
        shape=(len(rows), len(topic_ids) * dim),
    )
    return sparse.hstack(
        [sparse.csr_matrix(titles), interactions, sparse.csr_matrix(np.asarray(similarity))],
        format="csr",
        dtype=np.float32,
    )


def cutoffs(rows, predictions):
    scores = np.asarray([int(row["score"]) for row in rows])
    fractions = np.asarray([(scores <= level).mean() for level in range(10)])
    thresholds = np.quantile(predictions, fractions)
    thresholds[fractions == 1] = np.nextafter(float(predictions.max()), np.inf)
    return thresholds


def evaluate(rows, values):
    return BASE["evaluate"](rows, list(map(float, values)))


def experiment(matrices, training, validation, test):
    train_x, val_x, test_x = matrices
    labels = [int(row["score"]) for row in training]
    trials = []
    for alpha in PENALTIES:
        model = Ridge(alpha=alpha, solver="lsqr", tol=1e-4)
        # Accelerate can raise floating-point flags in Ridge's intercept dot product.
        with np.errstate(divide="ignore", over="ignore", invalid="ignore"):
            model.fit(train_x, labels)
        val_scores = model.predict(val_x).astype(np.float64)
        if not np.isfinite(model.coef_).all() or not np.isfinite(val_scores).all():
            raise ValueError("Ridge produced non-finite weights or scores")
        limits = cutoffs(validation, val_scores)
        adjusted = np.searchsorted(limits, val_scores, side="right")
        trials.append((evaluate(validation, adjusted)["mae"], model, limits))
    val_mae, model, limits = min(trials, key=lambda trial: trial[0])
    scores = model.predict(test_x).astype(np.float64)
    adjusted = np.searchsorted(limits, scores, side="right")
    per_topic = {}
    for topic in sorted({row["topic_id"] for row in test}):
        indices = [index for index, row in enumerate(test) if row["topic_id"] == topic]
        per_topic[topic] = evaluate([test[index] for index in indices], adjusted[indices])
    return model, limits, {
        "alpha": model.alpha,
        "validation_calibrated_mae": val_mae,
        "raw": evaluate(test, scores),
        "calibrated": evaluate(test, adjusted),
        "by_topic": per_topic,
    }


def prepare_embeddings(partitions, topic_ids, topics_path, encoder_dir, cache_dir, threads):
    topics = {row["topic_id"]: row for row in read_csv(topics_path)}
    passages = {topic: topic_passages(topics[topic]) for topic in topic_ids}
    titles = sorted(
        {row["title"] for rows in partitions for row in rows},
        key=lambda title: (len(title), title),
    )
    texts = ["passage: " + title for title in titles]
    texts.extend("query: " + passage for topic in topic_ids for passage in passages[topic])
    embeddings = encode(texts, encoder_dir, cache_dir, threads)
    title_vectors = dict(zip(titles, embeddings))
    topic_vectors = {}
    offset = len(titles)
    for topic in topic_ids:
        end = offset + len(passages[topic])
        topic_vectors[topic] = embeddings[offset:end]
        offset = end

    return title_vectors, topic_vectors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dataset", type=Path)
    parser.add_argument("topics", type=Path)
    parser.add_argument("--encoder-dir", type=Path, required=True)
    parser.add_argument("--cache-dir", type=Path, required=True)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--threads", type=int, default=4)
    args = parser.parse_args()
    training, validation, test, unsupported = BASE["split"](
        read_csv(args.dataset), "2026-12-24", "2026-12-25"
    )
    partitions = (training, validation, test)
    topic_ids = sorted({row["topic_id"] for row in training})
    title_vectors, topic_vectors = prepare_embeddings(
        partitions, topic_ids, args.topics, args.encoder_dir, args.cache_dir, args.threads
    )
    lexical = [sparse_lexical(rows) for rows in partitions]
    _, _, reference = experiment(lexical, *partitions)
    print("Lexical control evaluated", file=sys.stderr, flush=True)
    hybrid = [
        sparse.hstack([matrix, semantic_matrix(rows, title_vectors, topic_vectors, topic_ids)],
                      format="csr", dtype=np.float32)
        for rows, matrix in zip(partitions, lexical)
    ]
    model, limits, result = experiment(hybrid, *partitions)
    with args.model.open("xb") as target:
        np.savez_compressed(
            target, encoder=ENCODER, topic_ids=topic_ids,
            weights=model.coef_, intercept=model.intercept_, calibration_cutoffs=limits,
            encoder_sha256=digest(args.encoder_dir / "model_quantized.onnx"),
            tokenizer_sha256=digest(args.encoder_dir / "tokenizer.json"),
            topic_vectors=np.concatenate([topic_vectors[topic] for topic in topic_ids]),
            topic_offsets=np.cumsum([0, *(len(topic_vectors[topic]) for topic in topic_ids)]),
            criteria_versions=[
                int(row["criteria_version"])
                for row in sorted(read_csv(args.topics), key=lambda row: row["topic_id"])
                if row["topic_id"] in topic_ids
            ],
        )
    print(json.dumps({
        "training": len(training), "validation": len(validation), "test": len(test),
        "unsupported_test_rows": unsupported, "topics": len(topic_ids),
        "unique_titles": len(titles), "encoder": ENCODER,
        "lexical_ridge": reference, "hybrid": result,
    }, indent=2))


if __name__ == "__main__":
    main()
