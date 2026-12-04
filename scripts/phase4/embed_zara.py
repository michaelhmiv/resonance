#!/usr/bin/env python3
"""Reference + rerank arms for the Phase 4 scorecard (Colab T4):

  --mode zara        BYU-Idaho/ZaraEmbed (MIT, 356M, scripture-pretrained)
                     standalone bi-encoder rankings. Reference arm only:
                     its corpus tilts LDS/Restoration and no quantized
                     variant exists, so it is not a shipping candidate.
  --mode zara-rerank ZaraEmbed top-50 rescored by BYU-Idaho/ZaraRerank
                     (357M cross-encoder). Reference arm.
  --mode minilm      A base rankings file's top-50 rescored by
                     cross-encoder/ms-marco-MiniLM-L6-v2 — the shipping
                     reranker candidate (INT8 ONNX = 23.2 MB).

All modes write the harness rankings format.
"""
import argparse
import json
from pathlib import Path

import numpy as np


def load_rankings(path):
    rows = [json.loads(l) for l in open(path)]
    return {r["topic_id"]: [d["doc_id"] for d in r["ranking"]]
            for r in rows}


def write_rankings(path, topics, scored):
    with open(path, "w") as f:
        for t in topics:
            ranking = scored[t["id"]]
            f.write(json.dumps({
                "topic_id": t["id"],
                "ranking": [{"doc_id": d, "score": float(s)}
                            for d, s in ranking],
            }) + "\n")
    print("wrote", path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", required=True,
                    choices=["zara", "zara-rerank", "minilm"])
    ap.add_argument("--out", required=True)
    ap.add_argument("--data-dir", default="gbdata")
    ap.add_argument("--base-rankings",
                    help="rankings file to rerank (minilm mode)")
    ap.add_argument("--topk", type=int, default=50)
    args = ap.parse_args()

    data = Path(args.data_dir)
    corpus = [json.loads(l) for l in (data / "corpus.jsonl").open()]
    topics = [json.loads(l) for l in (data / "topics.jsonl").open()]
    text_of = {d["doc_id"]: d["text"] for d in corpus}

    if args.mode == "zara":
        from sentence_transformers import SentenceTransformer
        model = SentenceTransformer("BYU-Idaho/ZaraEmbed")
        D = model.encode([d["text"] for d in corpus], batch_size=64,
                         show_progress_bar=False,
                         normalize_embeddings=True)
        Q = model.encode([t["text"] for t in topics], batch_size=64,
                         show_progress_bar=False,
                         normalize_embeddings=True)
        sims = Q @ D.T
        scored = {}
        for qi, t in enumerate(topics):
            top = np.argsort(-sims[qi])[:100]
            scored[t["id"]] = [(corpus[j]["doc_id"], sims[qi][j])
                               for j in top]
        write_rankings(args.out, topics, scored)
        return

    # rerank modes: need a base ranking
    if args.mode == "zara-rerank":
        base_path = args.out + ".zara-base.jsonl"
        if not Path(base_path).exists():
            raise SystemExit("run --mode zara first with --out " +
                             base_path)
        base = load_rankings(base_path)
        from sentence_transformers import CrossEncoder
        ce = CrossEncoder("BYU-Idaho/ZaraRerank")
    else:
        base = load_rankings(args.base_rankings)
        from sentence_transformers import CrossEncoder
        ce = CrossEncoder("cross-encoder/ms-marco-MiniLM-L6-v2")

    scored = {}
    for t in topics:
        cand = base[t["id"]][:args.topk]
        pairs = [(t["text"], text_of[d]) for d in cand]
        s = ce.predict(pairs, batch_size=64, show_progress_bar=False)
        order = np.argsort(-np.asarray(s))
        scored[t["id"]] = [(cand[j], float(s[j])) for j in order]
    write_rankings(args.out, topics, scored)


if __name__ == "__main__":
    main()
