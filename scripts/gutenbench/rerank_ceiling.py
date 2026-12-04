#!/usr/bin/env python3
"""Ceiling rerank arms: best-in-category rerankers over the ceiling top-50.

The ceiling is a yardstick and a teacher, never a shipped artifact, so
its arms are best-in-category regardless of open or closed (brief
amendment, 2026-12-03). All arms run through OpenRouter's /rerank
endpoint under the existing OpenRouter key — no separate vendor
accounts. Available arms include cohere/rerank-5-pro, mongodb/rerank-3
(Voyage), qwen/qwen3-reranker-8b, and the Deep preset's shipped
cohere/rerank-4-pro.

Query construction (--query-mode, default auto by model family):
- qwen3-reranker models: the app's Qwen shape — "Instruct:
  {QWEN3_RERANKER_INSTRUCTION}\nQuery: {query}" (also the model family's
  native instructed format).
- cohere/rerank-4-pro (the original arm): the app's Deep-as-shipped
  shape — the rubric followed by "Journal entry: {query}".
- everything else: the plain query — the maker's intended shape for a
  best-in-category ceiling measurement.

Reads a rankings file (default runs/ceiling_rankings.jsonl), reranks
each topic's top-N candidates, and writes the reranked ranking
(reranked head followed by the un-reranked tail, so @10 metrics see
the true head). Per-model cache + usage ledger live in runs/ keyed by
a model slug, so an interrupted run resumes without re-spending and
arms never share caches.
"""
import argparse
import http.client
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


def slug(model):
    return "".join(c if c.isalnum() else "_" for c in model).strip("_")


def resolve_mode(model, mode):
    if mode != "auto":
        return mode
    if "qwen3-reranker" in model:
        return "qwen"
    if model == MODEL:
        return "app"  # the original Deep-as-shipped arm keeps its shape
    return "plain"


def build_query(model, mode, raw):
    mode = resolve_mode(model, mode)
    if mode == "qwen":
        return f"Instruct: {INSTRUCTION}\nQuery: {raw}"
    if mode == "app":
        return f"{INSTRUCTION}\n\nJournal entry: {raw}"
    return raw


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--rankings", default=str(HERE / "runs" / "ceiling_rankings.jsonl"))
    ap.add_argument("--model", default=MODEL,
                    help="OpenRouter rerank model id")
    ap.add_argument("--query-mode", default="auto",
                    choices=["auto", "plain", "app", "qwen"])
    ap.add_argument("--out", default="",
                    help="default: runs/ceiling_reranked_<slug>_rankings.jsonl "
                         "(legacy un-suffixed name for the original arm)")
    ap.add_argument("--topn", type=int, default=50)
    ap.add_argument("--limit-topics", type=int, default=0)
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--retry-failed", action="store_true",
                    help="re-attempt topics cached as failures (order null)")
    args = ap.parse_args()
    model = args.model
    mode = resolve_mode(model, args.query_mode)
    legacy = model == MODEL and mode == "app"
    tag = "" if legacy else "_" + slug(model)

    runs = HERE / "runs"
    corpus = {d["doc_id"]: d["text"] for d in load_corpus()}
    from common import load_topics
    topics = {t["id"]: t["text"] for t in load_topics()}
    rankings = [json.loads(l) for l in Path(args.rankings).open()]
    if args.limit_topics:
        rankings = rankings[:args.limit_topics]
    out_path = args.out or str(runs / f"ceiling_reranked{tag}_rankings.jsonl")
    print(f"arm: model={model} query_mode={mode} out={out_path}", flush=True)

    cache_path = runs / f"rerank_cache{tag}.jsonl"
    cache = {}
    if cache_path.exists():
        for l in cache_path.open():
            r = json.loads(l)
            cache[r["topic_id"]] = r["order"]
    if args.retry_failed:
        cache = {k: v for k, v in cache.items() if v is not None}
    ledger_path = runs / f"rerank_usage{tag}.json"
    ledger = {"calls": 0, "cost_usd": 0.0, "model": model, "query_mode": mode,
              "failed_topics": 0}
    if ledger_path.exists():
        ledger = json.loads(ledger_path.read_text())
        ledger.setdefault("failed_topics", 0)

    key = get_key()

    # Hard-deadline wrapper: this VM's egress proxy can park a urllib
    # read indefinitely (keepalive bytes defeat the socket timeout —
    # observed twice on 2026-12-03, all workers idle in poll for 15+
    # min). Run each call on a daemon thread and abandon it at the
    # deadline; a bounded semaphore caps how many abandoned connections
    # can accumulate, and the retry loop re-issues the call.
    import threading
    slots = threading.BoundedSemaphore(24)

    def api_hard(path, body, deadline=150):
        box = {}

        def target():
            try:
                box["res"] = api(key, path, body, timeout=120)
            except BaseException as e:  # noqa: BLE001 - re-raised in worker
                box["err"] = e
            finally:
                slots.release()

        if not slots.acquire(timeout=deadline):
            raise TimeoutError("no free call slot")
        t = threading.Thread(target=target, daemon=True)
        t.start()
        t.join(deadline)
        if t.is_alive():
            raise TimeoutError(f"hard deadline {deadline}s for {path}")
        if "err" in box:
            raise box["err"]
        return box["res"]

    def rerank_one(row):
        head = row["ranking"][:args.topn]
        query = build_query(model, mode, topics[row["topic_id"]])
        docs = [corpus[h["doc_id"]] for h in head]
        body = {"model": model, "query": query, "documents": docs,
                "top_n": len(docs)}
        res = None
        last_err = None
        for attempt in range(6):
            try:
                res = api_hard("/rerank", body)
                break
            except urllib.error.HTTPError as e:
                last_err = e
                # 402 is retryable here: OpenRouter's in-flight budget
                # guard rejects requests while too many large requests
                # are reserved concurrently ("in_flight_budget_exhausted"
                # — remedy: retry after in-flight requests settle).
                if e.code in (402, 429, 500, 502, 503) and attempt < 5:
                    wait = (15 if e.code == 402 else 5) * (2 ** attempt)
                    print(f"  {row['topic_id']} HTTP {e.code}; backoff {wait}s",
                          flush=True)
                    time.sleep(wait)
                    continue
                break  # non-retryable (e.g. 400 oversize payload): give up
            except (urllib.error.URLError, TimeoutError, OSError,
                    http.client.HTTPException) as e:
                # (HTTPException added 2026-12-03: IncompleteRead from the
                # proxy is a transport error too, and it escaped this
                # tuple twice, killing the mongodb/rerank-3 arm.)
                # A proxied connection can park a worker in a read that the
                # socket timeout never interrupts (observed 2026-12-03: all
                # workers idle in poll for 15+ min). Retry transport errors;
                # the per-topic cache makes a hard restart safe too.
                last_err = e
                if attempt < 5:
                    wait = 5 * (2 ** attempt)
                    print(f"  {row['topic_id']} transport error {e!r}; "
                          f"backoff {wait}s", flush=True)
                    time.sleep(wait)
                    continue
                break
        if res is None:
            # A failed topic must not kill the arm: it is cached as a
            # failure and the final ranking falls back to the embeddings
            # order for it. The scorecard reports the failure count.
            print(f"  {row['topic_id']} FAILED after retries: {last_err!r}",
                  flush=True)
            return row["topic_id"], None, 0.0
        results = sorted(res.get("results", []),
                         key=lambda r: -float(r["relevance_score"]))
        order = [int(r["index"]) for r in results]
        cost = (res.get("usage") or {}).get("cost")
        return row["topic_id"], order, float(cost) if cost is not None else 0.0

    todo = [r for r in rankings if r["topic_id"] not in cache]
    print(f"{len(todo)} topics to rerank ({len(rankings) - len(todo)} cached)",
          flush=True)
    cache_f = cache_path.open("a")
    done = 0
    if todo:
        from concurrent.futures import ThreadPoolExecutor, as_completed
        with ThreadPoolExecutor(max_workers=args.workers) as ex:
            futs = {ex.submit(rerank_one, r): r["topic_id"] for r in todo}
            for fut in as_completed(futs):
                tid, order, cost = fut.result()
                cache[tid] = order
                ledger["calls"] += 1
                if order is None:
                    ledger["failed_topics"] += 1
                ledger["cost_usd"] = round(ledger["cost_usd"] + cost, 6)
                cache_f.write(json.dumps({"topic_id": tid, "order": order}) + "\n")
                cache_f.flush()
                done += 1
                if done % 200 == 0:
                    ledger_path.write_text(json.dumps(ledger, indent=2))
                    print(f"  {done}/{len(todo)} cost ${ledger['cost_usd']}",
                          flush=True)
    cache_f.close()
    ledger_path.write_text(json.dumps(ledger, indent=2))

    out_rows = []
    for row in rankings:
        head = row["ranking"][:args.topn]
        tail = row["ranking"][args.topn:]
        order = cache[row["topic_id"]]
        # Failed topics (order None) keep the embeddings order.
        reranked = [head[i] for i in order] if order is not None else head
        out_rows.append({"topic_id": row["topic_id"],
                         "ranking": reranked + tail})
    with Path(out_path).open("w") as f:
        for r in out_rows:
            f.write(json.dumps(r) + "\n")
    print(f"wrote {out_path} ({len(out_rows)} topics); ledger {ledger}")


if __name__ == "__main__":
    main()
