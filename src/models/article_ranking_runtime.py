"""Serve calibrated headline scores over JSON lines using local model files."""

import argparse
import hashlib
import json
from pathlib import Path
import shutil
import sys
import urllib.request

from article_ranking_features import FEATURE_BUCKETS, HeadlineEncoder, feature_vector, similarity_features


ENCODER_URL = "https://huggingface.co/Xenova/multilingual-e5-small/resolve/main/"
FILES = {
    "tokenizer.json": ("tokenizer.json", "tokenizer_sha256"),
    "model_quantized.onnx": ("onnx/model_quantized.onnx", "encoder_sha256"),
}
BATCH_SIZE = 64


def digest(path):
    value = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            value.update(chunk)
    return value.hexdigest()


def prepare_encoder(directory, model, download=False):
    for filename, (remote, key) in FILES.items():
        path = directory / filename
        if path.is_file() and digest(path) == str(model[key]):
            continue
        if not download:
            raise ValueError(f"{path} missing or does not match the ranking model")
        directory.mkdir(parents=True, exist_ok=True)
        temporary = path.with_suffix(".tmp")
        try:
            with urllib.request.urlopen(ENCODER_URL + remote, timeout=60) as source:
                with temporary.open("wb") as target:
                    shutil.copyfileobj(source, target)
            if digest(temporary) != str(model[key]):
                raise ValueError(f"Unexpected checksum for {filename}")
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


class Ranker:
    def __init__(self, model, encoder_dir, threads):
        import numpy as np

        self.np = np
        self.encoder = HeadlineEncoder(encoder_dir, threads)
        self.weights = model["weights"]
        self.intercept = float(model["intercept"])
        self.cutoffs = model["calibration_cutoffs"]
        self.topic_ids = model["topic_ids"].tolist()
        self.versions = dict(zip(self.topic_ids, model["criteria_versions"].tolist()))
        self.offsets = model["topic_offsets"]
        self.topic_vectors = model["topic_vectors"]
        self.dimensions = self.topic_vectors.shape[1]
        self.semantic_start = FEATURE_BUCKETS + 1
        self.interaction_start = self.semantic_start + self.dimensions
        self.similarity_start = self.interaction_start + self.dimensions * len(self.topic_ids)
        if (
            self.weights.shape != (self.similarity_start + 5,)
            or self.cutoffs.shape != (10,)
            or not np.isfinite(self.weights).all()
            or not np.isfinite(self.cutoffs).all()
            or not np.isfinite(self.intercept)
            or not np.isfinite(self.topic_vectors).all()
            or (np.diff(self.cutoffs) < 0).any()
            or len(self.versions) != len(self.topic_ids)
        ):
            raise ValueError("Invalid ranking model parameters")

    def rank(self, topic, headlines):
        np = self.np
        slot = self.topic_ids.index(topic)
        interaction = self.interaction_start + slot * self.dimensions
        topic_vectors = self.topic_vectors[self.offsets[slot]:self.offsets[slot + 1]]
        global_weights = self.weights[self.semantic_start:self.interaction_start]
        local_weights = self.weights[interaction:interaction + self.dimensions]
        similarity_weights = self.weights[self.similarity_start:]
        results = []
        for offset in range(0, len(headlines), BATCH_SIZE):
            batch = headlines[offset:offset + BATCH_SIZE]
            vectors = self.encoder.encode(["passage: " + title for title in batch])
            for title, vector in zip(batch, vectors):
                lexical = sum(
                    self.weights[index] * np.float32(value)
                    for index, value in feature_vector({"topic_id": topic, "title": title})
                )
                score = (
                    lexical + np.dot(vector, global_weights) + np.dot(vector, local_weights)
                    + np.dot(similarity_features(vector, topic_vectors, np), similarity_weights)
                    + self.intercept
                )
                results.append(int(np.searchsorted(self.cutoffs, score, side="right")))
        return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, default=Path(__file__).with_name("article-ranking-embeddings-model.npz"))
    parser.add_argument("--encoder-dir", type=Path, required=True)
    parser.add_argument("--threads", type=int, default=2)
    parser.add_argument("--download-encoder", action="store_true")
    args = parser.parse_args()
    import numpy as np

    with np.load(args.model, allow_pickle=False) as model:
        prepare_encoder(args.encoder_dir, model, args.download_encoder)
        if args.download_encoder:
            return
        ranker = Ranker(model, args.encoder_dir, args.threads)

    print(json.dumps({"topics": ranker.versions}), flush=True)
    for line in sys.stdin:
        request = json.loads(line)
        print(json.dumps({"scores": ranker.rank(request["topicId"], request["headlines"])}), flush=True)


if __name__ == "__main__":
    main()
