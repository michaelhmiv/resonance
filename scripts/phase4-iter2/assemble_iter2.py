#!/usr/bin/env python3
"""Iteration 2, step 4: assemble the fixed-recipe training mix.

Mix design (each element answers a measured Phase 4 failure):
  - Phase 4 human pairings + journal entries (23,040 rows, PR #124)
    STAY — they carry the app's journal/topical signal; their Gemini
    teacher grades are kept where present.
  - Natural questions (gen_natq.py + prep_natq.py, ~12K rows) become a
    major component — the query-distribution fix.
  - MS MARCO replay slice (build_replay.py, 8K rows) — the
    anti-forgetting component.
New components train on multi-positive InfoNCE over CE-filtered (natq)
or BM25 (replay) negatives; only the Phase 4 rows carry teacher grades
(no new paid grading — balance is low and the loss already mixes both
paths, as Phase 4 did).

DEV HOLDOUT: a stratified 1,500-row dev set is split off BEFORE
training and never trained on. Checkpoint selection happens on this
dev set only — GutenBench is scored once per final arm, at the end
(brief: the exam is never a tuning signal).

Inputs:  ../phase4/data/train.jsonl, ../phase4/data/passages.jsonl,
         data/natq_prep.jsonl, data/replay.jsonl,
         data/replay_passages.jsonl
Outputs: data/train2.jsonl, data/dev.jsonl, data/passages2.jsonl,
         data/assemble_stats.json
"""
import json
import random
from collections import Counter
from pathlib import Path

HERE = Path(__file__).parent
DATA = HERE / "data"
P4 = HERE.parent / "phase4" / "data"
SEED = 777
DEV_QUOTA = {"natq": 400, "spurgeon": 100, "nave": 300, "tsk": 300,
             "synthetic": 100, "msmarco": 300}


def load(path):
    return [json.loads(l) for l in Path(path).open()]


def main():
    p4_rows = load(P4 / "train.jsonl")
    natq_rows = load(DATA / "natq_prep.jsonl")
    replay_rows = load(DATA / "replay.jsonl")
    all_rows = p4_rows + natq_rows + replay_rows
    print("inputs:", Counter(r["source"] for r in all_rows))

    rng = random.Random(SEED)
    by_source = {}
    for r in all_rows:
        by_source.setdefault(r["source"], []).append(r)
    dev_ids = set()
    for src, quota in DEV_QUOTA.items():
        pool = by_source.get(src, [])[:]
        rng.shuffle(pool)
        for r in pool[:quota]:
            dev_ids.add(r["id"])
    train_rows = [r for r in all_rows if r["id"] not in dev_ids]
    dev_rows = [r for r in all_rows if r["id"] in dev_ids]
    rng.shuffle(train_rows)

    with (DATA / "train2.jsonl").open("w") as f:
        for r in train_rows:
            f.write(json.dumps(r) + "\n")
    with (DATA / "dev.jsonl").open("w") as f:
        for r in dev_rows:
            f.write(json.dumps(r) + "\n")

    passages = load(P4 / "passages.jsonl")
    replay_passages = load(DATA / "replay_passages.jsonl")
    with (DATA / "passages2.jsonl").open("w") as f:
        for p in passages + replay_passages:
            f.write(json.dumps(p) + "\n")

    stats = {
        "train_rows": len(train_rows),
        "train_by_source": dict(Counter(r["source"] for r in train_rows)),
        "train_graded": sum(1 for r in train_rows if r.get("teacher")),
        "dev_rows": len(dev_rows),
        "dev_by_source": dict(Counter(r["source"] for r in dev_rows)),
        "passages_total": len(passages) + len(replay_passages),
        "dev_seed": SEED,
    }
    (DATA / "assemble_stats.json").write_text(json.dumps(stats, indent=1))
    print(json.dumps(stats, indent=1))


if __name__ == "__main__":
    main()
