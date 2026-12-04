#!/usr/bin/env python3
"""Merge the Phase 4 pipeline outputs into the final training file.

train_all.jsonl (backbone + synthetic) --prep_training.py (Colab)-->
prep.jsonl (+ prep_synth.jsonl for the synthetic supplement, prepped in
a second pass) --grade_teacher.py--> teacher.jsonl
finalize_dataset.py joins them into data/train.jsonl:
  {id, source, query, positive_refs, negative_refs, teacher?}
where teacher maps candidate ref -> Gemini Embedding 2 cosine.
"""
import json
from pathlib import Path

DATA = Path(__file__).parent / "data"


def main():
    teacher = {}
    tp = DATA / "teacher.jsonl"
    if tp.exists():
        for l in tp.open():
            r = json.loads(l)
            teacher[r["id"]] = r["teacher"]
    rows, seen = [], set()
    for name in ("prep.jsonl", "prep_synth.jsonl"):
        p = DATA / name
        if not p.exists():
            continue
        for l in p.open():
            r = json.loads(l)
            if r["id"] in seen:
                continue
            seen.add(r["id"])
            out = {"id": r["id"], "source": r["source"], "query": r["query"],
                   "positive_refs": r["positive_refs"],
                   "negative_refs": r["negative_refs"]}
            if r["id"] in teacher:
                out["teacher"] = teacher[r["id"]]
            rows.append(out)
    with (DATA / "train.jsonl").open("w") as f:
        for r in rows:
            f.write(json.dumps(r) + "\n")
    from collections import Counter
    print("rows:", len(rows), Counter(r["source"] for r in rows))
    print("graded:", sum(1 for r in rows if "teacher" in r))
    print("total triplets (pos x neg pairs):",
          sum(len(r["positive_refs"]) * len(r["negative_refs"])
              for r in rows))
    print("total (query,positive,negative) list rows with >=1 neg:",
          sum(1 for r in rows if r["negative_refs"]))


if __name__ == "__main__":
    main()
