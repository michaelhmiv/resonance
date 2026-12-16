#!/usr/bin/env python3
"""GutenBench ceiling arm using OpenRouter's Decisions API (`google/gemini-decision-2`).

Mirrors `rerank_ceiling.py`: reads a rankings file (default `runs/ceiling_rankings.jsonl`),
scores each topic's top-N candidates in a single `/api/v1/decisions` request using a
4-level ordered relevance rubric (`score` question type), caches per-topic results so
interrupted runs resume without re-spending, and scores nDCG@10 / recall@10 / hit@10.
"""
import argparse
import json
import re
import sys
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE))
from common import load_corpus, load_qrels, load_rankings, load_topics, score_rankings  # noqa: E402
from embed_ceiling import BASE, get_key  # noqa: E402

DEFAULT_MODEL = "google/gemini-decision-2"
CRITERIA = [
    "0 - Irrelevant to the Bible study query",
    "1 - Tangentially related or shares surface words only",
    "2 - Relevant passage that supports or addresses the query",
    "3 - Directly and deeply answers or grounds the query",
]


def slug(model: str) -> str:
    return "".join(c if c.isalnum() else "_" for c in model).strip("_")


def post_decisions(key: str, body: dict, timeout: int = 120):
    req = urllib.request.Request(
        BASE + "/decisions",
        data=json.dumps(body).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
            "HTTP-Referer": "https://resonance.app",
            "X-Title": "Resonance GutenBench Decision Ceiling",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--rankings", default=str(HERE / "runs" / "ceiling_rankings.jsonl"))
    ap.add_argument("--model", default=DEFAULT_MODEL)
    ap.add_argument("--out", default="")
    ap.add_argument("--topn", type=int, default=50)
    ap.add_argument("--limit-topics", type=int, default=0)
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--strict-zdr", action="store_true")
    ap.add_argument("--retry-failed", action="store_true")
    args = ap.parse_args()

    runs = HERE / "runs"
    runs.mkdir(parents=True, exist_ok=True)
    tag = "_" + slug(args.model)
    out_path = Path(args.out or str(runs / f"ceiling_decided{tag}_rankings.jsonl"))
    cache_path = runs / f"decide_cache{tag}.jsonl"
    ledger_path = runs / f"decide_usage{tag}.json"

    corpus = {d["doc_id"]: d["text"] for d in load_corpus()}
    topics_list = load_topics()
    topics = {t["id"]: t["text"] for t in topics_list}
    rankings = [json.loads(l) for l in Path(args.rankings).open(encoding="utf-8")]
    if args.limit_topics:
        rankings = rankings[: args.limit_topics]

    cache = {}
    if cache_path.exists():
        for l in cache_path.open(encoding="utf-8"):
            r = json.loads(l)
            cache[r["topic_id"]] = r["order"]
    if args.retry_failed:
        cache = {k: v for k, v in cache.items() if v is not None}

    ledger = {
        "calls": 0,
        "cost_usd": 0.0,
        "model": args.model,
        "topn": args.topn,
        "strict_zdr": args.strict_zdr,
        "failed_topics": 0,
    }
    if ledger_path.exists():
        ledger = json.loads(ledger_path.read_text(encoding="utf-8"))

    key = get_key()
    slots = threading.BoundedSemaphore(24)

    def call_hard(body, deadline=150):
        box = {}

        def target():
            try:
                box["res"] = post_decisions(key, body, timeout=120)
            except BaseException as e:  # noqa: BLE001
                box["err"] = e
            finally:
                slots.release()

        if not slots.acquire(timeout=deadline):
            raise TimeoutError("no free call slot")
        t = threading.Thread(target=target, daemon=True)
        t.start()
        t.join(deadline)
        if t.is_alive():
            raise TimeoutError(f"hard deadline {deadline}s")
        if "err" in box:
            raise box["err"]
        return box["res"]

    def decide_one(row):
        head = row["ranking"][: args.topn]
        questions = {}
        for i, h in enumerate(head):
            doc_txt = re.sub(r"\s+", " ", corpus[h["doc_id"]]).strip()[:1200]
            questions[f"d_{i}"] = {
                "type": "score",
                "instructions": (
                    f"Passage ({h['doc_id']}):\n\"{doc_txt}\"\n\n"
                    "Rate how relevant this Scripture passage is to answering the query."
                ),
                "criteria": CRITERIA,
            }
        body = {
            "model": args.model,
            "state": f"Query: {topics[row['topic_id']]}",
            "questions": questions,
            "provider": (
                {"data_collection": "deny", "zdr": True}
                if args.strict_zdr
                else {"data_collection": "deny"}
            ),
        }
        res = None
        last_err = None
        for attempt in range(6):
            try:
                res = call_hard(body)
                break
            except urllib.error.HTTPError as e:
                last_err = e
                if e.code in (402, 429, 500, 502, 503, 504) and attempt < 5:
                    time.sleep((15 if e.code == 402 else 5) * (2 ** attempt))
                    continue
                break
            except Exception as e:
                last_err = e
                if attempt < 5:
                    time.sleep(5 * (2 ** attempt))
                    continue
                break
        if res is None:
            print(f"  {row['topic_id']} FAILED: {last_err!r}", flush=True)
            return row["topic_id"], None, 0.0
        answers = res.get("answers") or {}
        scored = [
            (i, float((answers.get(f"d_{i}") or {}).get("score") or 0.0))
            for i in range(len(head))
        ]
        scored.sort(key=lambda x: (-x[1], x[0]))
        order = [i for i, _ in scored]
        usage = res.get("usage") or {}
        cost = float(usage.get("cost") or 0.0)
        if cost == 0.0 and usage.get("input_tokens"):
            cost = (float(usage["input_tokens"]) / 1_000_000.0) * 0.10
        return row["topic_id"], order, cost

    todo = [r for r in rankings if r["topic_id"] not in cache]
    print(f"arm={args.model} todo={len(todo)}/{len(rankings)} topn={args.topn}", flush=True)
    with cache_path.open("a", encoding="utf-8") as cf:
        with ThreadPoolExecutor(max_workers=args.workers) as ex:
            futs = [ex.submit(decide_one, r) for r in todo]
            for done, fut in enumerate(as_completed(futs), 1):
                tid, order, cost = fut.result()
                cache[tid] = order
                ledger["calls"] += 1
                if order is None:
                    ledger["failed_topics"] += 1
                ledger["cost_usd"] = round(ledger["cost_usd"] + cost, 6)
                cf.write(json.dumps({"topic_id": tid, "order": order}) + "\n")
                cf.flush()
                if done % 25 == 0 or done == len(todo):
                    ledger_path.write_text(json.dumps(ledger, indent=2), encoding="utf-8")
                    print(f"  {done}/{len(todo)} cost=${ledger['cost_usd']:.4f}", flush=True)

    out_rows = []
    for row in rankings:
        head = row["ranking"][: args.topn]
        tail = row["ranking"][args.topn :]
        order = cache.get(row["topic_id"])
        reranked = [head[i] for i in order] if order is not None else head
        out_rows.append({"topic_id": row["topic_id"], "ranking": reranked + tail})

    with out_path.open("w", encoding="utf-8") as f:
        for r in out_rows:
            f.write(json.dumps(r) + "\n")

    scores = score_rankings(load_rankings(out_path), topics_list, load_qrels(), k=10)
    print(f"\n=== GutenBench Decision 2 Scorecard ({len(out_rows)} topics) ===", flush=True)
    print(json.dumps({"ledger": ledger, "scores": scores}, indent=2), flush=True)


if __name__ == "__main__":
    main()
