#!/usr/bin/env python3
"""Baseline arm: shipped Voyage-4-Nano INT8 embedder over GutenBench.

Mirrors the shipped recipe exactly (packages/core/src/embedding.ts and
scripts/bakeoff-v2/run_eval.py): pinned HF commit, query prefix
"Represent the query for retrieving supporting documents: ", doc prefix
"Represent the document for retrieval: ", tokenizer truncation at 512,
pooled 2D output preferred else masked mean-pool, MRL slice to 512d,
L2-normalize, cosine ranking.

Writes runs/voyage_rankings.jsonl: top-100 docs per topic.
Runs anywhere with onnxruntime + tokenizers + huggingface_hub; uses the
CUDA provider when available (Colab T4), else CPU. Execution provider is
a hardware detail, not a recipe difference — the graph is identical.
"""
import argparse
import json
import shutil
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).parent
import sys
sys.path.insert(0, str(HERE))
from common import load_corpus, load_topics  # noqa: E402

VOYAGE_REPO = "onnx-community/voyage-4-nano-ONNX"
VOYAGE_SHA = "fb6f32cceb63b6eac92e1fdc08e00d03c41cdf5a"
VOYAGE_QUERY_PREFIX = "Represent the query for retrieving supporting documents: "
VOYAGE_DOC_PREFIX = "Represent the document for retrieval: "
DIM = 512
TOPK = 100


def load_model(work):
    from huggingface_hub import hf_hub_download
    import onnxruntime as ort
    from tokenizers import Tokenizer

    d = work / "model"
    d.mkdir(parents=True, exist_ok=True)
    for fn in ["onnx/model_quantized.onnx", "onnx/model_quantized.onnx_data"]:
        p = hf_hub_download(VOYAGE_REPO, fn, revision=VOYAGE_SHA)
        shutil.copy(p, d / Path(fn).name)
    providers = ort.get_available_providers()
    chosen = ["CUDAExecutionProvider", "CPUExecutionProvider"] \
        if "CUDAExecutionProvider" in providers else ["CPUExecutionProvider"]
    sess = ort.InferenceSession(str(d / "model_quantized.onnx"), providers=chosen)
    print("providers:", sess.get_providers(), flush=True)
    print("outputs:", [(o.name, o.shape) for o in sess.get_outputs()], flush=True)
    tok = Tokenizer.from_file(hf_hub_download(VOYAGE_REPO, "tokenizer.json",
                                              revision=VOYAGE_SHA))
    tok.enable_padding()
    tok.enable_truncation(max_length=512)
    return tok, sess


def embed(tok, sess, texts, prefix, batch=64):
    out = []
    for i in range(0, len(texts), batch):
        chunk = [prefix + t for t in texts[i:i + batch]]
        encs = tok.encode_batch(chunk)
        maxlen = max(len(e.ids) for e in encs)
        ids = np.array([e.ids + [0] * (maxlen - len(e.ids)) for e in encs],
                       dtype=np.int64)
        mask = np.array(
            [e.attention_mask + [0] * (maxlen - len(e.attention_mask))
             for e in encs], dtype=np.int64)
        enc = {"input_ids": ids, "attention_mask": mask}
        inputs = {inp.name: enc[inp.name] for inp in sess.get_inputs()
                  if inp.name in enc}
        res = sess.run(None, inputs)
        names = [o.name for o in sess.get_outputs()]
        pooled = None
        for n, r in zip(names, res):
            if r.ndim == 2 and ("sentence" in n or "pooler" in n):
                pooled = r
                break
        if pooled is None:
            r = res[0]
            m = enc["attention_mask"][..., None].astype(np.float32)
            pooled = (r * m).sum(1) / m.sum(1)
        out.append(pooled.astype(np.float32))
        if i and i % (batch * 20) == 0:
            print(f"  {i:,}/{len(texts):,}", flush=True)
    return np.concatenate(out)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit-topics", type=int, default=0,
                    help="smoke-test: only the first N topics")
    ap.add_argument("--out", default=str(HERE / "runs" / "voyage_rankings.jsonl"))
    ap.add_argument("--work", default="/tmp/gutenbench_work")
    args = ap.parse_args()

    work = Path(args.work)
    work.mkdir(parents=True, exist_ok=True)
    corpus = load_corpus()
    topics = load_topics()
    if args.limit_topics:
        topics = topics[:args.limit_topics]

    tok, sess = load_model(work)
    t0 = time.time()
    doc_emb = embed(tok, sess, [d["text"] for d in corpus], VOYAGE_DOC_PREFIX)
    print(f"docs embedded {doc_emb.shape} in {time.time()-t0:.0f}s", flush=True)
    t0 = time.time()
    q_emb = embed(tok, sess, [t["text"] for t in topics], VOYAGE_QUERY_PREFIX)
    print(f"queries embedded {q_emb.shape} in {time.time()-t0:.0f}s", flush=True)

    D = doc_emb[:, :DIM]
    D = D / np.linalg.norm(D, axis=1, keepdims=True)
    Q = q_emb[:, :DIM]
    Q = Q / np.linalg.norm(Q, axis=1, keepdims=True)
    sims = Q @ D.T
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with out_path.open("w") as f:
        for qi, t in enumerate(topics):
            top = np.argsort(-sims[qi])[:TOPK]
            f.write(json.dumps({
                "topic_id": t["id"],
                "ranking": [
                    {"doc_id": corpus[j]["doc_id"], "score": float(sims[qi][j])}
                    for j in top
                ],
            }) + "\n")
    print(f"wrote {out_path} ({len(topics)} topics)")


if __name__ == "__main__":
    main()
