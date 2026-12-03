#!/usr/bin/env python3
"""Ceiling arm: Gemini Embedding 2 via OpenRouter over GutenBench.

Mirrors the app's Deep-preset call shape (apps/mobile/src/openrouter/
openrouterClient.ts + packages/core/src/embedding.ts): POST
/api/v1/embeddings, model google/gemini-embedding-2, dimensions=1024 (the
app's preferred dim for this model), encoding_format float, no input_type
(the app does not send one for Gemini), L2-normalize client-side. On a
400 the app retries once without `dimensions`; so does this script.

The ceiling is a measurement target, never a shipped artifact (brief hard
floor). Embeddings are cached as .npy under runs/ so a re-run never
re-spends. Every response's usage.cost is summed into
runs/ceiling_usage.json; /auth/key usage is snapshotted before/after as
a cross-check when --key-status is passed.

API key: OPENROUTER_API_KEY env, else the local harness store
(~/.pi/agent/auth.json, the same key as the repo secret) read in-process.
The key is never printed or written anywhere.
"""
import argparse
import json
import os
import time
import urllib.request
import urllib.error
from pathlib import Path

import numpy as np

HERE = Path(__file__).parent
import sys
sys.path.insert(0, str(HERE))
from common import load_corpus, load_topics  # noqa: E402

MODEL = "google/gemini-embedding-2"
DIM = 1024
TOPK = 100
BASE = "https://openrouter.ai/api/v1"
BATCH = 100


def get_key():
    k = os.environ.get("OPENROUTER_API_KEY", "").strip()
    if k:
        return k
    store = json.loads(Path("~/.pi/agent/auth.json").expanduser().read_text())
    return store["openrouter"]["key"]


def api(key, path, body=None, timeout=300):
    req = urllib.request.Request(
        BASE + path,
        data=json.dumps(body).encode() if body is not None else None,
        headers={
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
            "HTTP-Referer": "https://resonance.app",
            "X-Title": "Resonance GutenBench ceiling run",
        },
        method="POST" if body is not None else "GET",
    )
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())


def embed_batch(key, texts, use_dimensions, ledger):
    body = {"model": MODEL, "input": texts, "encoding_format": "float"}
    if use_dimensions:
        body["dimensions"] = DIM
    try:
        res = api(key, "/embeddings", body)
    except urllib.error.HTTPError as e:
        if e.code == 400 and use_dimensions:
            print("  400 with dimensions; retrying without (app fallback)",
                  flush=True)
            return embed_batch(key, texts, False, ledger), False
        raise
    items = sorted(res["data"], key=lambda x: x["index"])
    emb = np.array([it["embedding"] for it in items], dtype=np.float32)
    cost = (res.get("usage") or {}).get("cost")
    ledger["calls"] += 1
    ledger["tokens"] += int((res.get("usage") or {}).get("total_tokens") or 0)
    if cost is not None:
        ledger["cost_usd"] = round(ledger["cost_usd"] + float(cost), 6)
    return emb, use_dimensions


def embed_all(key, texts, cache_path, ledger, ledger_path):
    if cache_path.exists():
        emb = np.load(cache_path)
        if emb.shape[0] == len(texts):
            print(f"cached {cache_path.name} {emb.shape}", flush=True)
            return emb
        print(f"cache shape mismatch {emb.shape} vs {len(texts)}; redoing",
              flush=True)
    parts = []
    use_dimensions = True
    for i in range(0, len(texts), BATCH):
        chunk = texts[i:i + BATCH]
        for attempt in range(5):
            try:
                emb, use_dimensions = embed_batch(key, chunk, use_dimensions,
                                                  ledger)
                break
            except urllib.error.HTTPError as e:
                if e.code in (429, 500, 502, 503) and attempt < 4:
                    wait = 5 * (2 ** attempt)
                    print(f"  HTTP {e.code}; backoff {wait}s", flush=True)
                    time.sleep(wait)
                    continue
                raise
        parts.append(emb)
        ledger_path.write_text(json.dumps(ledger, indent=2))
        if i and i % (BATCH * 10) == 0:
            print(f"  {i:,}/{len(texts):,} cost so far ${ledger['cost_usd']}",
                  flush=True)
    emb = np.concatenate(parts)
    np.save(cache_path, emb)
    return emb


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit-topics", type=int, default=0)
    ap.add_argument("--out", default=str(HERE / "runs" / "ceiling_rankings.jsonl"))
    ap.add_argument("--key-status", action="store_true",
                    help="snapshot /auth/key usage before/after")
    args = ap.parse_args()

    runs = HERE / "runs"
    runs.mkdir(parents=True, exist_ok=True)
    ledger_path = runs / "ceiling_usage.json"
    ledger = {"calls": 0, "tokens": 0, "cost_usd": 0.0, "model": MODEL,
              "dimensions": DIM}
    if ledger_path.exists():
        ledger = json.loads(ledger_path.read_text())

    key = get_key()
    if args.key_status:
        st = api(key, "/auth/key")
        print("key usage before:", json.dumps(st.get("data", {}).get("usage")),
              flush=True)
        ledger["key_usage_before"] = st.get("data", {}).get("usage")

    corpus = load_corpus()
    topics = load_topics()
    if args.limit_topics:
        topics = topics[:args.limit_topics]

    doc_emb = embed_all(key, [d["text"] for d in corpus],
                        runs / "ceiling_doc_emb.npy", ledger, ledger_path)
    q_emb = embed_all(key, [t["text"] for t in topics],
                      runs / "ceiling_query_emb.npy", ledger, ledger_path)
    print(f"docs {doc_emb.shape} queries {q_emb.shape}", flush=True)
    print(f"ledger: {json.dumps(ledger)}", flush=True)

    D = doc_emb / np.linalg.norm(doc_emb, axis=1, keepdims=True)
    Q = q_emb / np.linalg.norm(q_emb, axis=1, keepdims=True)
    sims = Q @ D.T
    out_path = Path(args.out)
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

    if args.key_status:
        st = api(key, "/auth/key")
        print("key usage after:", json.dumps(st.get("data", {}).get("usage")),
              flush=True)
        ledger["key_usage_after"] = st.get("data", {}).get("usage")
        ledger_path.write_text(json.dumps(ledger, indent=2))


if __name__ == "__main__":
    main()
