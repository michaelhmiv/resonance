#!/usr/bin/env python3
"""Synthetic journal-style supplement for the Phase 4 dataset (brief: human
pairings are the backbone; synthetic queries supplement, in the golden set's
register — first-person, emotional, concrete, never questions).

For each sampled WEB passage, Muse Ember (via the repo OpenRouter key)
writes a short modern journal entry from someone whose life echoes the
passage, without quoting or naming it. The passage becomes the entry's
positive. Resumable: results cache in data/synthetic_cache.jsonl; a 429
from the provider halts the run (rate-limit hard stop) with what exists
saved. Cost is ledgered from the API's own usage reporting.
"""
import json
import os
import random
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

HERE = Path(__file__).parent
DATA = HERE / "data"
BASE = "https://openrouter.ai/api/v1"
MODEL = "meta/muse-ember"
N = 3000
SEED = 1234

SYSTEM = (
    "You write realistic personal journal entries for a devotional app. "
    "Given a Bible passage, write a journal entry (2-4 sentences) in the "
    "voice of a modern person whose actual life situation echoes the "
    "passage's theme — concrete details (work, family, money, health, "
    "grief, gratitude), first person, emotionally honest. Do NOT quote the "
    "passage, do NOT mention the Bible, verses, God speaking, or church "
    "language unless the passage's theme is itself worship. Sound like a "
    "real diary, not a sermon. Output only the journal entry text."
)


def get_key():
    k = os.environ.get("OPENROUTER_API_KEY", "").strip()
    if k:
        return k
    store = json.loads(Path("~/.pi/agent/auth.json").expanduser().read_text())
    return store["openrouter"]["key"]


def gen_one(key, text):
    body = {
        "model": MODEL,
        "messages": [
            {"role": "system", "content": SYSTEM},
            {"role": "user", "content": f"Passage: {text}"},
        ],
        "temperature": 0.9,
        "max_tokens": 1500,
        "reasoning": {"effort": "low"},
        "usage": {"include": True},
    }
    req = urllib.request.Request(
        BASE + "/chat/completions",
        data=json.dumps(body).encode(),
        headers={"Authorization": f"Bearer {key}",
                 "Content-Type": "application/json",
                 "HTTP-Referer": "https://resonance.app",
                 "X-Title": "Resonance Phase 4 synthetic queries"},
        method="POST")
    with urllib.request.urlopen(req, timeout=120) as r:
        resp = json.loads(r.read())
    entry = resp["choices"][0]["message"]["content"]
    if not entry:
        raise ValueError("empty content")
    entry = entry.strip()
    cost = (resp.get("usage") or {}).get("cost", 0.0)
    return entry, cost


def main():
    random.seed(SEED)
    passages = [json.loads(l) for l in (DATA / "passages.jsonl").open()]
    raw = [json.loads(l) for l in (DATA / "train_raw.jsonl").open()]
    used_refs = []
    for r in raw:
        used_refs += r["positive_refs"]
    from collections import Counter
    central = [ref for ref, _ in Counter(used_refs).most_common(2200)]
    rest = [p["ref"] for p in passages if p["ref"] not in set(central)]
    random.shuffle(rest)
    chosen = (central + rest)[:N]
    text_by_ref = {p["ref"]: p["text"] for p in passages}

    cache_path = DATA / "synthetic_cache.jsonl"
    done = {}
    if cache_path.exists():
        for l in cache_path.open():
            r = json.loads(l)
            done[r["ref"]] = r
    todo = [ref for ref in chosen if ref not in done]
    print(f"synthetic: {len(done)} cached, {len(todo)} to generate")
    key = get_key()
    total_cost = sum(r.get("cost", 0.0) for r in done.values())
    halted = False
    with cache_path.open("a") as cache:
        with ThreadPoolExecutor(max_workers=4) as ex:
            futs = {ex.submit(gen_one, key, text_by_ref[ref]): ref
                    for ref in todo}
            n = 0
            for fut in as_completed(futs):
                ref = futs[fut]
                try:
                    entry, cost = fut.result()
                except urllib.error.HTTPError as e:
                    if e.code == 429:
                        print("HTTP 429 — halting (rate-limit hard stop)")
                        halted = True
                        break
                    print(f"  skip {ref}: HTTP {e.code}")
                    continue
                except Exception as e:  # noqa: BLE001
                    print(f"  skip {ref}: {e}")
                    continue
                total_cost += cost
                rec = {"ref": ref, "entry": entry, "cost": cost}
                cache.write(json.dumps(rec) + "\n")
                cache.flush()
                done[ref] = rec
                n += 1
                if n % 250 == 0:
                    print(f"  {n} generated, cost so far ${total_cost:.3f}",
                          flush=True)
    rows = []
    for i, ref in enumerate(chosen):
        if ref in done and len(done[ref]["entry"].split()) >= 12:
            rows.append({"id": f"synth-{i:05d}", "source": "synthetic",
                         "query": done[ref]["entry"],
                         "positive_refs": [ref]})
    with (DATA / "synthetic.jsonl").open("w") as f:
        for r in rows:
            f.write(json.dumps(r) + "\n")
    ledger = {"model": MODEL, "generated": len(rows),
              "total_cost_usd": round(total_cost, 4), "halted_429": halted}
    (DATA / "synthetic_ledger.json").write_text(json.dumps(ledger, indent=1))
    print(json.dumps(ledger, indent=1))


if __name__ == "__main__":
    main()
