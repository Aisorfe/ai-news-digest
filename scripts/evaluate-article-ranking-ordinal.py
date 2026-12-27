"""Fit an ordinal headline score model on the ranking experiment's fixed split."""

import argparse
import json
import runpy
from pathlib import Path

import numpy as np
from scipy import sparse
from scipy.optimize import minimize
from scipy.special import expit, logit


EMBEDDINGS = runpy.run_path(
    str(Path(__file__).with_name("evaluate-article-ranking-embeddings.py"))
)
BASE = EMBEDDINGS["BASE"]
LEVELS = np.arange(1, 11)
MISS_WEIGHTS = (1, 2, 4)
REGULARIZATION = 0.0003


def labels(rows):
    return (
        np.array([int(row["score"]) for row in rows]),
        np.array([int(row["min_article_score"]) for row in rows]),
    )


def ordered_cutoffs(parameters):
    return parameters[0] + np.r_[0, np.cumsum(np.exp(parameters[1:]))]


def fit(matrix, scores, thresholds, miss_weight):
    """Fit shared headline weights with one ordered boundary per score level."""
    targets = scores[:, None] >= LEVELS
    positive_decisions = targets & (thresholds[:, None] == LEVELS)
    weights = 1 + (miss_weight - 1) * positive_decisions
    denominator = weights.sum()
    initial = -logit(np.clip(targets.mean(axis=0), 0.00001, 0.99999))
    gaps = np.maximum(0.001, np.diff(initial))
    start = np.r_[np.zeros(matrix.shape[1]), initial[0], np.log(gaps)]

    def objective(parameters):
        coefficients, boundaries = parameters[:-10], parameters[-10:]
        logits = (matrix @ coefficients)[:, None] - ordered_cutoffs(boundaries)
        errors = (expit(logits) - targets) * weights / denominator
        loss = np.sum((np.logaddexp(0, logits) - targets * logits) * weights) / denominator
        loss += REGULARIZATION * np.dot(coefficients, coefficients) / 2
        coefficient_gradient = matrix.T @ errors.sum(axis=1) + REGULARIZATION * coefficients
        boundary_gradient = -errors.sum(axis=0)
        boundary_gradient = np.cumsum(boundary_gradient[::-1])[::-1]
        boundary_gradient[1:] *= np.exp(boundaries[1:])
        return loss, np.r_[coefficient_gradient, boundary_gradient]

    # Bound log-gaps to maintain a strictly increasing and finite score scale.
    bounds = [(None, None)] * (matrix.shape[1] + 1) + [(-8, 4)] * 9
    result = minimize(
        objective, start, jac=True, method="L-BFGS-B", bounds=bounds,
        options={"maxiter": 240, "ftol": 1e-6},
    )
    if not np.isfinite(result.x).all() or not np.isfinite(result.fun):
        raise ValueError("Ordinal fit produced non-finite parameters")
    coefficients = result.x[:-10]
    return coefficients, ordered_cutoffs(result.x[-10:]), {
        "iterations": result.nit,
        "converged": bool(result.success),
        "objective": float(result.fun),
    }


def predict(latent, cutoffs, shift=0.0):
    return np.searchsorted(cutoffs, latent + shift, side="right")


def false_pass_budget(latent, cutoffs, scores, thresholds, budget):
    """Pick the largest usable shift under the validation false-pass budget."""
    rejected = scores < thresholds
    crossings = np.sort(cutoffs[thresholds[rejected] - 1] - latent[rejected])
    if not crossings.size:
        return 0.0
    if budget >= len(crossings):
        return float(crossings[-1])
    return float(crossings[budget] - 1e-10)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dataset", type=Path)
    parser.add_argument("topics", type=Path)
    parser.add_argument("--ridge-model", type=Path, required=True)
    parser.add_argument("--encoder-dir", type=Path, required=True)
    parser.add_argument("--cache-dir", type=Path, required=True)
    parser.add_argument("--model", type=Path, required=True)
    args = parser.parse_args()
    training, validation, test, unsupported = BASE["split"](
        EMBEDDINGS["read_csv"](args.dataset), "2026-12-24", "2026-12-25"
    )
    partitions = (training, validation, test)
    ridge = np.load(args.ridge_model, allow_pickle=False)
    topic_ids = ridge["topic_ids"].tolist()
    title_vectors, topic_vectors = EMBEDDINGS["prepare_embeddings"](
        partitions, topic_ids, args.topics, args.encoder_dir, args.cache_dir, 6
    )
    train_x, val_x, test_x = [
        sparse.hstack([
            EMBEDDINGS["sparse_lexical"](rows),
            EMBEDDINGS["semantic_matrix"](rows, title_vectors, topic_vectors, topic_ids),
        ], format="csr")
        for rows in partitions
    ]
    train_scores, train_thresholds = labels(training)
    val_scores, val_thresholds = labels(validation)
    ridge_val = BASE["evaluate"](
        validation, predict(val_x @ ridge["weights"] + ridge["intercept"], ridge["calibration_cutoffs"])
    )
    ridge_test = BASE["evaluate"](
        test, predict(test_x @ ridge["weights"] + ridge["intercept"], ridge["calibration_cutoffs"])
    )
    trials = []
    for weight in MISS_WEIGHTS:
        coefficients, cutoffs, optimization = fit(train_x, train_scores, train_thresholds, weight)
        val_latent = val_x @ coefficients
        shift = false_pass_budget(val_latent, cutoffs, val_scores, val_thresholds, ridge_val["false_pass"])
        val = BASE["evaluate"](validation, predict(val_latent, cutoffs, shift))
        trials.append((weight, coefficients, cutoffs, shift, optimization, val))
        print(f"Finished miss weight {weight}: validation misses={val['false_reject']}", flush=True)

    # Select on validation; keep the test independent of weight and policy selection.
    best = min(trials, key=lambda trial: (trial[5]["false_reject"], trial[5]["mae"]))
    weight, coefficients, cutoffs, shift, _, _ = best
    calibrated_cutoffs = EMBEDDINGS["cutoffs"](validation, val_x @ coefficients)
    with args.model.open("xb") as target:
        np.savez_compressed(
            target,
            weights=coefficients, cutoffs=cutoffs, decision_shift=shift, miss_weight=weight,
            calibrated_cutoffs=calibrated_cutoffs,
            **{key: ridge[key] for key in ("encoder", "encoder_sha256", "tokenizer_sha256",
                                         "topic_ids", "topic_vectors", "topic_offsets")},
        )
    test_latent = test_x @ coefficients
    test_predicted = predict(test_latent, cutoffs, shift)
    report = {
        "training": len(training), "validation": len(validation), "test": len(test),
        "unsupported_test_rows": unsupported, "topics": len(topic_ids),
        "validation_false_pass_budget": ridge_val["false_pass"],
        "selected_miss_weight": weight, "selected_shift": shift,
        "ridge_calibrated": ridge_test,
        "ordinal_unshifted": BASE["evaluate"](test, predict(test_latent, cutoffs)),
        "ordinal": BASE["evaluate"](test, test_predicted),
        "ordinal_calibrated": BASE["evaluate"](test, predict(test_latent, calibrated_cutoffs)),
        "validation_trials": [
            {"miss_weight": w, "shift": s, **optimization, "metrics": metrics}
            for w, _, _, s, optimization, metrics in trials
        ],
        "ordinal_by_topic": {},
    }
    for topic in topic_ids:
        indices = [index for index, row in enumerate(test) if row["topic_id"] == topic]
        if indices:
            report["ordinal_by_topic"][topic] = BASE["evaluate"](
                [test[index] for index in indices], test_predicted[indices]
            )
    return report


if __name__ == "__main__":
    # Send progress to stderr so stdout remains a standalone report.
    import contextlib
    import sys

    with contextlib.redirect_stdout(sys.stderr):
        result = main()
    print(json.dumps(result, indent=2))
