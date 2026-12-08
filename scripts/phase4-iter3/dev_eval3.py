#!/usr/bin/env python3
"""Iteration 3: checkpoint selection on the HELD-OUT DEV SET.

Iteration 2's dev_eval.py with only the data filenames changed
(dev3.jsonl / passages3.jsonl). Same metric, same rule.

The dev set (assemble_iter2.py) is drawn from the training distribution
and never trained on. For each candidate checkpoint, every dev query
ranks its own candidate list (its positives + filtered negatives) and
we compute nDCG@10 with positives at relevance 1. This measures
hard-negative discrimination on in-distribution queries — a tuning
signal that is NOT the exam. GutenBench is scored once per final arm,
after selection (brief rule).

Selection: the checkpoint with the best mean dev nDCG@10 across the
two candidate shipping dims (256d, 512d). Per-dim numbers are logged
so the choice is auditable.

Usage: python3 dev_eval.py ckpt_25 ckpt_50 ckpt_75 ckpt_100
Output: dev_eval_log.json + prints the winner.
"""
import json
import math
import sys
from pathlib import Path

import numpy as np

DATA = Path("data")
DIMS = (256, 512)


def ndcg(ranked_rels, k=10):
    def dcg(rels):
        return sum((2 ** r - 1) / math.log2(i + 2)
                   for i, r in enumerate(rels[:k]))
    ideal = sorted(ranked_rels, reverse=True)
    idcg = dcg(ideal)
    return dcg(ranked_rels) / idcg if idcg else None


def main():
    from sentence_transformers import SentenceTransformer

    pas = {p["ref"]: p["text"] for p in
           (json.loads(l) for l in (DATA / "passages3.jsonl").open())}
    dev = [json.loads(l) for l in (DATA / "dev3.jsonl").open()]
    cand_refs = sorted({ref for r in dev
                        for ref in r["positive_refs"] + r["negative_refs"]})
    cand_texts = [pas[ref] for ref in cand_refs]
    ref_pos = {ref: i for i, ref in enumerate(cand_refs)}
    print(f"dev rows {len(dev)}, unique candidates {len(cand_refs)}",
          flush=True)

    results = {}
    for ckpt in sys.argv[1:]:
        model = SentenceTransformer(ckpt)
        model.max_seq_length = 448
        C = model.encode(cand_texts, batch_size=64, show_progress_bar=False,
                         normalize_embeddings=True, prompt_name="Document")
        Q = model.encode([r["query"] for r in dev], batch_size=64,
                         show_progress_bar=False, normalize_embeddings=True,
                         prompt_name="query")
        per_dim = {}
        for dim in DIMS:
            Cd = C[:, :dim]
            Cd = Cd / np.linalg.norm(Cd, axis=1, keepdims=True)
            Qd = Q[:, :dim]
            Qd = Qd / np.linalg.norm(Qd, axis=1, keepdims=True)
            scores = []
            for qi, r in enumerate(dev):
                refs = r["positive_refs"] + r["negative_refs"]
                idx = [ref_pos[x] for x in refs]
                sims = Qd[qi] @ Cd[idx].T
                order = np.argsort(-sims)
                rels = [1 if j < len(r["positive_refs"]) else 0
                        for j in order]
                v = ndcg(rels)
                if v is not None:
                    scores.append(v)
            per_dim[dim] = round(float(np.mean(scores)), 4)
        results[ckpt] = per_dim
        print(f"{ckpt}: {per_dim}", flush=True)
        del model, C, Q

    winner = max(results,
                 key=lambda c: np.mean(list(results[c].values())))
    log = {"results": results, "winner": winner,
           "metric": "dev candidate-list nDCG@10, positives rel=1, "
                     "mean over dims 256/512"}
    Path("dev_eval_log.json").write_text(json.dumps(log, indent=1))
    print("WINNER:", winner)


if __name__ == "__main__":
    main()
