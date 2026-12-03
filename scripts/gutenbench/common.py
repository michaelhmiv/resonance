#!/usr/bin/env python3
"""Shared data loading + graded scoring for the GutenBench harness.

GutenBench (contemmcm/gutenbench, CC BY 4.0) is the Resonance model
program's exclusive benchmark (Michael's ruling, 2026-12-03 — see
docs/resonance/model-program-brief.md, amendment). This module loads the
pinned dataset files produced by fetch_data.py and scores ranking files
with graded metrics: nDCG@10 (primary) and recall@10 (secondary),
overall and per taxonomy level (L1 lexical, L2 semantic, L3 multi-doc,
L4 latent bridging).
"""
import json
from pathlib import Path

HERE = Path(__file__).parent
DATA = HERE / "data"


def load_corpus(data_dir=DATA):
    """[{doc_id, start, end, text}] in dataset order."""
    return [json.loads(l) for l in (Path(data_dir) / "corpus.jsonl").open()]


def load_topics(data_dir=DATA):
    """[{id, text, level}] in dataset order."""
    return [json.loads(l) for l in (Path(data_dir) / "topics.jsonl").open()]


def load_qrels(data_dir=DATA):
    """{topic_id: {doc_id: relevance}} with relevance in {0, 1, 2}."""
    qrels = {}
    for l in (Path(data_dir) / "qrels.jsonl").open():
        r = json.loads(l)
        qrels.setdefault(r["topic_id"], {})[r["doc_id"]] = int(r["relevance"])
    return qrels


def load_rankings(path):
    """{topic_id: [doc_id, ...]} from a rankings JSONL file written by an
    embed_* / rerank_* script: one {topic_id, ranking: [{doc_id, score}]}
    object per line, ranking in descending score order."""
    out = {}
    for l in Path(path).open():
        r = json.loads(l)
        out[r["topic_id"]] = [x["doc_id"] for x in r["ranking"]]
    return out


def ndcg_at_k(ranked_doc_ids, rels, k=10):
    """Graded nDCG@k with gain 2^rel - 1. Returns None when the topic has
    no positive judgments (ideal DCG is 0 and the metric is undefined)."""
    import math

    def dcg(rels_in_order):
        return sum(
            (2**rel - 1) / math.log2(i + 2)
            for i, rel in enumerate(rels_in_order)
        )

    ideal = sorted(rels.values(), reverse=True)[:k]
    idcg = dcg(ideal)
    if idcg == 0:
        return None
    actual = [rels.get(d, 0) for d in ranked_doc_ids[:k]]
    return dcg(actual) / idcg


def recall_at_k(ranked_doc_ids, rels, k=10):
    """Fraction of judged-relevant docs (rel >= 1) present in the top k."""
    relevant = {d for d, r in rels.items() if r >= 1}
    if not relevant:
        return None
    return len(relevant & set(ranked_doc_ids[:k])) / len(relevant)


def hit_at_k(ranked_doc_ids, rels, k=10):
    """1.0 when at least one judged-relevant doc (rel >= 1) is in top k."""
    return 1.0 if any(rels.get(d, 0) >= 1 for d in ranked_doc_ids[:k]) else 0.0


def score_rankings(rankings, topics, qrels, k=10):
    """Aggregate metrics overall + per level. `rankings` maps topic_id ->
    ordered doc_id list. Returns a JSON-serializable dict."""
    levels = {t["id"]: int(t["level"]) for t in topics}
    buckets = {}
    for t in topics:
        tid = t["id"]
        if tid not in rankings or tid not in qrels:
            continue
        rels = qrels[tid]
        row = {
            "ndcg": ndcg_at_k(rankings[tid], rels, k),
            "recall": recall_at_k(rankings[tid], rels, k),
            "hit": hit_at_k(rankings[tid], rels, k),
        }
        for bucket in ("overall", f"L{levels[tid]}"):
            buckets.setdefault(bucket, []).append(row)

    def agg(rows):
        def mean(key):
            vals = [r[key] for r in rows if r[key] is not None]
            return round(sum(vals) / len(vals), 4) if vals else None

        return {
            "topics": len(rows),
            "ndcg_topics": sum(1 for r in rows if r["ndcg"] is not None),
            f"ndcg@{k}": mean("ndcg"),
            f"recall@{k}": mean("recall"),
            f"hit@{k}": mean("hit"),
        }

    out = {"overall": agg(buckets.get("overall", []))}
    for lv in ("L1", "L2", "L3", "L4"):
        if lv in buckets:
            out[lv] = agg(buckets[lv])
    return out
