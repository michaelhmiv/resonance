#!/usr/bin/env python3
"""Ceiling grading for Phase 4 training lists (runs locally; OpenRouter).

For a stratified sample of prepped queries (all Spurgeon + synthetic,
Nave/TSK sampled to GRADE_N total), embed the query and every candidate
(positives + cross-encoder-filtered negatives) with the ceiling embedder
google/gemini-embedding-2 at 1024d — the Phase 1 ceiling recipe — and
record cosine similarities as listwise teacher scores. These scores are
the fine-tune's distillation targets (brief Phase 4: listwise
distillation from the ceiling stack's rankings as the primary loss).

Embeddings cache to data/teacher_cache.npz so a re-run never re-spends.
Spend is ledgered from the API's usage reporting into
data/teacher_ledger.json. A 429 halts the run (rate-limit hard stop).
"""
import json
import os
import random
import time
import urllib.error
import urllib.request
from pathlib import Path

import numpy as np

HERE = Path(__file__).parent
DATA = HERE / "data"
BASE = "https://openrouter.ai/api/v1"
MODEL = "google/gemini-embedding-2"
GRADE_N = 12000
SEED = 99
BATCH = 100


def get_key():
    k = os.environ.get("OPENROUTER_API_KEY", "").strip()
    if k:
        return k
    store = json.loads(Path("~/.pi/agent/auth.json").expanduser().read_text())
    return store["openrouter"]["key"]


def embed_batch(key, texts):
    body = {"model": MODEL, "input": texts, "dimensions": 1024,
            "usage": {"include": True}}
    req = urllib.request.Request(
        BASE + "/embeddings", data=json.dumps(body).encode(),
        headers={"Authorization": f"Bearer {key}",
                 "Content-Type": "application/json",
                 "HTTP-Referer": "https://resonance.app",
                 "X-Title": "Resonance Phase 4 teacher grading"},
        method="POST")
    with urllib.request.urlopen(req, timeout=300) as r:
        resp = json.loads(r.read())
    embs = [d["embedding"] for d in sorted(resp["data"],
                                           key=lambda d: d["index"])]
    cost = (resp.get("usage") or {}).get("cost", 0.0)
    return np.array(embs, dtype=np.float32), cost


def main():
    rows = [json.loads(l) for l in (DATA / "prep.jsonl").open()]
    pas = {p["ref"]: p["text"] for p in
           (json.loads(l) for l in (DATA / "passages.jsonl").open())}
    rng = random.Random(SEED)
    must = [r for r in rows if r["source"] in ("spurgeon", "synthetic")]
    rest = [r for r in rows if r["source"] not in ("spurgeon", "synthetic")]
    rng.shuffle(rest)
    graded = must + rest[:max(0, GRADE_N - len(must))]
    print(f"grading {len(graded)} queries "
          f"({len(must)} spurgeon/synthetic + {len(graded) - len(must)} sampled)")

    # unique texts to embed: queries by id, passages by ref
    qtexts, ptexts = {}, {}
    for r in graded:
        qtexts[r["id"]] = r["query"]
        for ref in r["positive_refs"] + r["negative_refs"]:
            ptexts[ref] = pas[ref]
    cache_path = DATA / "teacher_cache.npz"
    cache = {}
    if cache_path.exists():
        z = np.load(cache_path, allow_pickle=True)
        cache = dict(z["cache"].item())
    jobs = [(f"q:{k}", v) for k, v in qtexts.items() if f"q:{k}" not in cache]
    jobs += [(f"p:{k}", v) for k, v in ptexts.items() if f"p:{k}" not in cache]
    print(f"to embed: {len(jobs)} texts ({len(cache)} cached)")
    key = get_key()
    total_cost = 0.0
    for i in range(0, len(jobs), BATCH):
        chunk = jobs[i:i + BATCH]
        try:
            embs, cost = embed_batch(key, [t for _, t in chunk])
        except urllib.error.HTTPError as e:
            if e.code == 429:
                print("HTTP 429 — halting (rate-limit hard stop)")
                break
            raise
        total_cost += cost
        for (k, _), e in zip(chunk, embs):
            n = np.linalg.norm(e)
            cache[k] = e / n if n else e
        if i % (BATCH * 50) == 0:
            np.savez_compressed(cache_path, cache=cache)
            print(f"  {i}/{len(jobs)} embedded, ${total_cost:.3f}", flush=True)
    np.savez_compressed(cache_path, cache=cache)

    out = []
    for r in graded:
        q = cache.get(f"q:{r['id']}")
        if q is None:
            continue
        scores = {}
        for ref in r["positive_refs"] + r["negative_refs"]:
            p = cache.get(f"p:{ref}")
            if p is not None:
                scores[ref] = round(float(q @ p), 4)
        out.append({"id": r["id"], "teacher": scores})
    with (DATA / "teacher.jsonl").open("w") as f:
        for r in out:
            f.write(json.dumps(r) + "\n")
    ledger = {"model": MODEL, "dimensions": 1024, "graded_queries": len(out),
              "total_cost_usd": round(total_cost, 4)}
    (DATA / "teacher_ledger.json").write_text(json.dumps(ledger, indent=1))
    print(json.dumps(ledger, indent=1))


if __name__ == "__main__":
    main()
