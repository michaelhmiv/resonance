#!/usr/bin/env python3
"""Iteration 3, step 4: assemble the clean fixed-recipe training mix.

Identical to assemble_iter2.py except the replay component:
  - Phase 4 human pairings + journal entries (23,040 rows, PR #124)
    STAY, with their Gemini teacher grades where present.
  - Natural questions (iteration 2's committed natq_prep.jsonl,
    9,882 rows) STAY, byte-identical.
  - MS MARCO replay is REMOVED ENTIRELY (license: non-commercial
    research terms, no IP license -- the trained weights would be
    unpublishable).
  - SYNTHETIC replay (gen_synq.py + prep_synq.py) takes the replay
    slot at the same size: the first 8,000 prepped rows in file
    order (deterministic generation order), natural questions over
    verified public-domain Gutenberg passages, mined + CE-filtered
    negatives from the same seed pool.

DEV HOLDOUT: the same stratified 1,500-row dev set discipline as
iteration 2 (seed 777), with the 300 msmarco dev rows swapped to
synreplay so dev-based checkpoint selection stays untainted by the
removed component and comparable across iterations. Dev rows are
never trained on; GutenBench is scored once per final arm, at the
end -- the exam is never a tuning signal.

Inputs:  ../phase4/data/train.jsonl, ../phase4/data/passages.jsonl,
         ../phase4-iter2/data/natq_prep.jsonl,
         data/synq_prep.jsonl, data/synseed_passages.jsonl
Outputs: data/train3.jsonl, data/dev3.jsonl, data/passages3.jsonl,
         data/assemble_stats.json
"""
import json
import random
from collections import Counter
from pathlib import Path

HERE = Path(__file__).parent
DATA = HERE / "data"
P4 = HERE.parent / "phase4" / "data"
I2 = HERE.parent / "phase4-iter2" / "data"
SEED = 777
REPLAY_CAP = 8000
DEV_QUOTA = {"natq": 400, "spurgeon": 100, "nave": 300, "tsk": 300,
             "synthetic": 100, "synreplay": 300}


def load(path):
    return [json.loads(l) for l in Path(path).open()]


def main():
    p4_rows = load(P4 / "train.jsonl")
    natq_rows = load(I2 / "natq_prep.jsonl")
    syn_rows = load(DATA / "synq_prep.jsonl")[:REPLAY_CAP]
    all_rows = p4_rows + natq_rows + syn_rows
    print("inputs:", Counter(r["source"] for r in all_rows))
    assert not any(r["source"] == "msmarco" for r in all_rows), \
        "MS MARCO rows present in the clean mix"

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

    with (DATA / "train3.jsonl").open("w") as f:
        for r in train_rows:
            f.write(json.dumps(r) + "\n")
    with (DATA / "dev3.jsonl").open("w") as f:
        for r in dev_rows:
            f.write(json.dumps(r) + "\n")

    seed_passages = {p["ref"]: p for p in load(DATA / "synseed_passages.jsonl")}
    referenced = set()
    for r in syn_rows:
        referenced.update(r["positive_refs"])
        referenced.update(r["negative_refs"])
    passages = load(P4 / "passages.jsonl")
    with (DATA / "passages3.jsonl").open("w") as f:
        for p in passages:
            f.write(json.dumps(p) + "\n")
        for ref in sorted(referenced):
            f.write(json.dumps(seed_passages[ref]) + "\n")

    stats = {
        "train_rows": len(train_rows),
        "train_by_source": dict(Counter(r["source"] for r in train_rows)),
        "train_graded": sum(1 for r in train_rows if r.get("teacher")),
        "dev_rows": len(dev_rows),
        "dev_by_source": dict(Counter(r["source"] for r in dev_rows)),
        "passages_total": len(passages) + len(referenced),
        "seed_passages_referenced": len(referenced),
        "dev_seed": SEED,
        "replay_component": "synthetic (gen_synq + prep_synq), "
                            "8,000-row cap, zero MS MARCO lineage",
    }
    (DATA / "assemble_stats.json").write_text(json.dumps(stats, indent=1))
    print(json.dumps(stats, indent=1))


if __name__ == "__main__":
    main()
