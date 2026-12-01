#!/usr/bin/env python3
"""Build the fixed eval pool for the v2 head-to-head.

Pool = every chunk any golden echo or hard negative resolves to (guaranteed,
so a model can always hit or violate) + a stratified random fill across every
work and every Bible book, seed-fixed so every candidate embeds the identical
pool. Target 4,500 chunks, mirroring the bake-off v2 sampled-pool scale.
"""
import json, random, sys
from collections import Counter, defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from golden import ROOT

TARGET = 4500
SEED = 20261201
OUT = Path(__file__).parent / "eval_pool_v2.jsonl"


def main():
    chunks = [json.loads(l) for l in (ROOT / "corpus/chunks_v3.jsonl").open()]
    by_id = {c["chunk_id"]: c for c in chunks}
    anchors = json.loads((Path(__file__).parent / "anchors_v2.json").read_text())
    guaranteed = set()
    for rec in anchors.values():
        for e in rec["echoes"]:
            guaranteed.update(e["chunks"])
        if rec["negative"]:
            guaranteed.update(rec["negative"]["chunks"])
    guaranteed = sorted(guaranteed)
    print(f"guaranteed chunks: {len(guaranteed)}")

    strata = defaultdict(list)
    for c in chunks:
        if c["chunk_id"] in set(guaranteed):
            continue
        key = ("bible", c["division"]) if c["source"] == "bible" else ("work", c["work_id"])
        strata[key].append(c["chunk_id"])

    rng = random.Random(SEED)
    budget = TARGET - len(guaranteed)
    total = sum(len(v) for v in strata.values())
    picks = []
    for key, ids in sorted(strata.items()):
        share = max(8, round(budget * len(ids) / total))
        share = min(share, len(ids))
        picks.extend(rng.sample(sorted(ids), share))
    picks = picks[:budget]
    pool_ids = guaranteed + sorted(picks)
    with OUT.open("w") as f:
        for cid in pool_ids:
            f.write(json.dumps(by_id[cid]) + "\n")
    src = Counter(by_id[c]["source"] for c in pool_ids)
    print(f"pool: {len(pool_ids)} chunks | by source: {dict(src)}")
    print(f"strata covered: {len(strata)} | wrote {OUT.name}")


if __name__ == "__main__":
    main()
