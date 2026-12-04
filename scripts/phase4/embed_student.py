#!/usr/bin/env python3
"""Student arm for the GutenBench harness: embed corpus + topics with a
SentenceTransformers checkpoint (base EG2 or the fine-tuned student) and
write rankings in the harness's format (top-100 per topic), so score.py
consumes it unchanged.

Recipe = the model's own: EG2 prompts (query: "task: search result |
query: ", document: "title: none | text: "), full-length documents up to
--max-len tokens (no 512 truncation — that was the shipped Voyage
recipe's constraint, not this model's), Matryoshka slice to --dim,
L2-normalize, cosine ranking.
"""
import argparse
import json
import time
from pathlib import Path

import numpy as np


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True)
    ap.add_argument("--dim", type=int, default=256)
    ap.add_argument("--out", required=True)
    ap.add_argument("--data-dir", default="gbdata")
    ap.add_argument("--max-len", type=int, default=4096)
    ap.add_argument("--batch", type=int, default=32)
    args = ap.parse_args()

    from sentence_transformers import SentenceTransformer
    data = Path(args.data_dir)
    corpus = [json.loads(l) for l in (data / "corpus.jsonl").open()]
    topics = [json.loads(l) for l in (data / "topics.jsonl").open()]

    model = SentenceTransformer(args.model)
    model.max_seq_length = args.max_len
    t0 = time.time()
    D = model.encode([d["text"] for d in corpus], batch_size=args.batch,
                     show_progress_bar=False, normalize_embeddings=True,
                     prompt_name="Document")
    print(f"docs {D.shape} in {time.time()-t0:.0f}s", flush=True)
    t0 = time.time()
    Q = model.encode([t["text"] for t in topics], batch_size=64,
                     show_progress_bar=False, normalize_embeddings=True,
                     prompt_name="query")
    print(f"queries {Q.shape} in {time.time()-t0:.0f}s", flush=True)

    D = D[:, :args.dim]
    D = D / np.linalg.norm(D, axis=1, keepdims=True)
    Q = Q[:, :args.dim]
    Q = Q / np.linalg.norm(Q, axis=1, keepdims=True)
    sims = Q @ D.T
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("w") as f:
        for qi, t in enumerate(topics):
            top = np.argsort(-sims[qi])[:100]
            f.write(json.dumps({
                "topic_id": t["id"],
                "ranking": [{"doc_id": corpus[j]["doc_id"],
                             "score": float(sims[qi][j])} for j in top],
            }) + "\n")
    print(f"wrote {out} ({len(topics)} topics, dim {args.dim})")


if __name__ == "__main__":
    main()
