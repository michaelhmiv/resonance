#!/usr/bin/env python3
"""Ceiling rerank arm: Deep preset's reranker over the ceiling top-50.

Mirrors the app's rerank call (apps/mobile/src/openrouter/
openrouterClient.ts): POST /api/v1/rerank with the Deep preset's model
from packages/core/src/cloud-credits.ts (cohere/rerank-4-pro) and the
app's non-Qwen query construction — the shipped QWEN3_RERANKER_INSTRUCTION
rubric followed by "Journal entry: {query}". GutenBench queries are
Bible-study questions, not journal entries; the instructed format is used
verbatim anyway because the ceiling being measured is the Deep stack as
it would actually run in the app. This is recorded on the scorecard.

Reads a rankings file (default runs/ceiling_rankings.jsonl), reranks each
topic's top-N candidates, and writes the reranked ranking (reranked head
followed by the un-reranked tail, so @10 metrics see the true head).
Usage cost is summed into runs/rerank_usage.json. Results are cached per
topic in runs/rerank_cache.jsonl so an interrupted run resumes without
re-spending.
"""
import argparse
import json
import time
import urllib.error
from pathlib import Path

HERE = Path(__file__).parent
import sys
sys.path.insert(0, str(HERE))
from common import load_corpus  # noqa: E402
from embed_ceiling import api, get_key  # noqa: E402

MODEL = "cohere/rerank-4-pro"
# Verbatim from packages/core/src/embedding.ts (QWEN3_RERANKER_INSTRUCTION).
INSTRUCTION = (
    "Judge whether this Scripture or classic Christian passage genuinely "
    "speaks to the writer's underlying human situation, emotional posture, "
    "and spiritual direction — including through metaphor, poetry, or "
    "shared lived experience. Answer yes ONLY when the passage's deeper "
    "meaning and posture meet the writer where they actually are. Answer "
    "no if it merely shares surface keywords or nouns while missing the "
    "real emotional core or contradicting the writer's posture (such as a "
    "bitter protest passage for someone seeking to forgive, or condemning "
    "doubt for someone honestly wrestling with faith)."
)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--rankings", default=str(HERE / "runs" / "ceiling_rankings.jsonl"))
    ap.add_argument("--out", default=str(HERE / "runs" / "ceiling_reranked_rankings.jsonl"))
    ap.add_argument("--topn", type=int, default=50)
    ap.add_argument("--limit-topics", type=int, default=0)
    args = ap.parse_args()

    runs = HERE / "runs"
    corpus = {d["doc_id"]: d["text"] for d in load_corpus()}
    from common import load_topics
    topics = {t["id"]: t["text"] for t in load_topics()}
    rankings = [json.loads(l) for l in Path(args.rankings).open()]
    if args.limit_topics:
        rankings = rankings[:args.limit_topics]

    cache_path = runs / "rerank_cache.jsonl"
    cache = {}
    if cache_path.exists():
        for l in cache_path.open():
            r = json.loads(l)
            cache[r["topic_id"]] = r["order"]
    ledger_path = runs / "rerank_usage.json"
    ledger = {"calls": 0, "cost_usd": 0.0, "model": MODEL}
    if ledger_path.exists():
        ledger = json.loads(ledger_path.read_text())

    key = get_key()
    out_rows = []
    cache_f = cache_path.open("a")
    for n, row in enumerate(rankings):
        tid = row["topic_id"]
        head = row["ranking"][:args.topn]
        tail = row["ranking"][args.topn:]
        if tid in cache:
            order = cache[tid]
        else:
            query = f"{INSTRUCTION}\n\nJournal entry: {topics[tid]}"
            docs = [corpus[h["doc_id"]] for h in head]
            body = {"model": MODEL, "query": query, "documents": docs,
                    "top_n": len(docs)}
            for attempt in range(5):
                try:
                    res = api(key, "/rerank", body)
                    break
                except urllib.error.HTTPError as e:
                    if e.code in (429, 500, 502, 503) and attempt < 4:
                        wait = 5 * (2 ** attempt)
                        print(f"  {tid} HTTP {e.code}; backoff {wait}s",
                              flush=True)
                        time.sleep(wait)
                        continue
                    raise
            results = sorted(res.get("results", []),
                             key=lambda r: -float(r["relevance_score"]))
            order = [int(r["index"]) for r in results]
            cost = (res.get("usage") or {}).get("cost")
            ledger["calls"] += 1
            if cost is not None:
                ledger["cost_usd"] = round(ledger["cost_usd"] + float(cost), 6)
            ledger_path.write_text(json.dumps(ledger, indent=2))
            cache_f.write(json.dumps({"topic_id": tid, "order": order}) + "\n")
            cache_f.flush()
            if n % 100 == 0:
                print(f"  {n}/{len(rankings)} cost ${ledger['cost_usd']}",
                      flush=True)
        reranked = [head[i] for i in order]
        out_rows.append({"topic_id": tid, "ranking": reranked + tail})
    cache_f.close()
    with Path(args.out).open("w") as f:
        for r in out_rows:
            f.write(json.dumps(r) + "\n")
    print(f"wrote {args.out} ({len(out_rows)} topics); ledger {ledger}")


if __name__ == "__main__":
    main()
