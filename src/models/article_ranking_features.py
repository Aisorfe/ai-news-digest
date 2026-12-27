"""Feature definitions shared by ranking training and inference."""

import math
import re
import unicodedata
import zlib


FEATURE_BUCKETS = 32768


def tokenize(title):
    return re.findall(r"[^\W_]+", unicodedata.normalize("NFKC", title).casefold())


def feature_vector(row):
    words = tokenize(row["title"])
    topic = row["topic_id"]
    features = {0: 1.0}

    def add(key, value):
        index = 1 + zlib.crc32(key.encode("utf-8")) % FEATURE_BUCKETS
        features[index] = features.get(index, 0.0) + value

    add("topic:" + topic, 1)
    add("title_length", min(len(words), 30) / 30)
    add("has_number", int(any(word.isdecimal() for word in words)))
    add("has_question", int("?" in row["title"]))
    grams = set(words) | {" ".join(pair) for pair in zip(words, words[1:])}
    scale = 1 / math.sqrt(max(1, len(grams)))
    for gram in sorted(grams):
        add("headline:" + gram, scale)
        add("topic_headline:" + topic + ":" + gram, scale)
    return list(features.items())


def similarity_features(title, topic, np):
    comparisons = np.einsum("ij,j->i", topic, title)
    return 4 * np.array([
        comparisons[0], comparisons[1], comparisons.min(),
        comparisons.max(), comparisons.mean(),
    ], dtype=np.float32)


class HeadlineEncoder:
    def __init__(self, encoder_dir, threads):
        import numpy as np
        import onnxruntime as ort
        from tokenizers import Tokenizer

        self.np = np
        self.tokenizer = Tokenizer.from_file(str(encoder_dir / "tokenizer.json"))
        self.tokenizer.enable_truncation(max_length=128)
        self.tokenizer.enable_padding(pad_id=1, pad_token="<pad>")
        options = ort.SessionOptions()
        options.intra_op_num_threads = threads
        options.inter_op_num_threads = 1
        self.model = ort.InferenceSession(
            str(encoder_dir / "model_quantized.onnx"), options,
            providers=["CPUExecutionProvider"],
        )
        self.has_token_types = any(x.name == "token_type_ids" for x in self.model.get_inputs())

    def encode(self, texts):
        np = self.np
        batch = self.tokenizer.encode_batch(texts)
        mask = np.array([item.attention_mask for item in batch], dtype=np.int64)
        feed = {
            "input_ids": np.array([item.ids for item in batch], dtype=np.int64),
            "attention_mask": mask,
        }
        if self.has_token_types:
            feed["token_type_ids"] = np.zeros_like(mask)
        states = self.model.run(None, feed)[0]
        pooled = (states * mask[:, :, None]).sum(axis=1) / mask.sum(axis=1)[:, None]
        vectors = (pooled / np.linalg.norm(pooled, axis=1, keepdims=True)).astype(np.float32)
        if not np.isfinite(vectors).all():
            raise ValueError("Encoder produced non-finite embeddings")
        return vectors
