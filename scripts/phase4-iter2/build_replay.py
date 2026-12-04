#!/usr/bin/env python3
"""Iteration 2, step 3: general-retrieval REPLAY slice (anti-forgetting).

Phase 4's diagnosis: the fine-tune narrowed the student toward the
pairing distribution and it forgot general retrieval (L2 semantic fell
0.4032 -> 0.2468). Iteration 2 mixes in a slice of general-domain
retrieval data so specialization does not erase the base skill.

Source: MS MARCO passage ranking (microsoft/ms_marco, v2.1, train
split, streamed — Microsoft's research dataset). Per query we take the
human-selected passage(s) as positives and the non-selected candidates
from the same retrieved list (BM25 top-10) as negatives — real general
hard negatives, no cross-encoder filtering needed (different corpus,
and replay's job is retention, not precision).

Output: data/replay.jsonl {id, source: "msmarco", query,
        positive_refs, negative_refs}
        data/replay_passages.jsonl {ref, text} with refs "msmarco:<n>"
Deterministic: stream order + fixed caps; the stream is consumed in
order and the first N usable examples are taken.
"""
import json
import re
from pathlib import Path

DATA = Path("data")
TARGET = 8000
MAX_POS = 2
MAX_NEG = 8
MAX_PASS_WORDS = 200
MAX_QUERY_WORDS = 60


def main():
    from datasets import load_dataset

    ds = load_dataset("microsoft/ms_marco", "v2.1", split="train",
                      streaming=True)
    rows, passages, seen_text = [], {}, {}
    scanned = 0
    for ex in ds:
        if len(rows) >= TARGET:
            break
        scanned += 1
        q = (ex["query"] or "").strip()
        # MS MARCO queries carry occasional leading junk (")what was
        # the immediate impact...") — strip leading non-alphanumerics.
        q = re.sub(r"^[^A-Za-z0-9]+", "", q)
        if not q or len(q.split()) > MAX_QUERY_WORDS or len(q.split()) < 3:
            continue
        texts = ex["passages"]["passage_text"]
        flags = ex["passages"]["is_selected"]
        pos = [t.strip() for t, f in zip(texts, flags) if f == 1]
        neg = [t.strip() for t, f in zip(texts, flags) if f != 1]
        pos = [t for t in pos if t and len(t.split()) <= MAX_PASS_WORDS]
        neg = [t for t in neg if t and len(t.split()) <= MAX_PASS_WORDS]
        if not pos or len(neg) < 3:
            continue

        def ref_of(t):
            if t not in seen_text:
                ref = f"msmarco:{len(seen_text)}"
                seen_text[t] = ref
                passages[ref] = t
            return seen_text[t]

        rows.append({
            "id": f"msmarco-{len(rows):05d}", "source": "msmarco",
            "query": q,
            "positive_refs": [ref_of(t) for t in pos[:MAX_POS]],
            "negative_refs": [ref_of(t) for t in neg[:MAX_NEG]],
        })
        if len(rows) % 2000 == 0:
            print(f"  replay {len(rows)} rows ({scanned} scanned)",
                  flush=True)

    with (DATA / "replay.jsonl").open("w") as f:
        for r in rows:
            f.write(json.dumps(r) + "\n")
    with (DATA / "replay_passages.jsonl").open("w") as f:
        for ref, text in passages.items():
            f.write(json.dumps({"ref": ref, "text": text}) + "\n")
    stats = {"rows": len(rows), "unique_passages": len(passages),
             "scanned": scanned, "source": "microsoft/ms_marco v2.1 "
             "train (streamed, first usable examples)"}
    (DATA / "replay_stats.json").write_text(json.dumps(stats, indent=1))
    print(json.dumps(stats, indent=1))


if __name__ == "__main__":
    main()
