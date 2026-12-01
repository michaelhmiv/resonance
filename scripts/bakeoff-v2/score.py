#!/usr/bin/env python3
"""Score ranked results against anchors_v2.json.

Per model/dimension, over the 50 golden entries:
- recall@10 (any): share of entries with at least one scored echo in the top 10
- recall@3 (primary): share whose first-listed echo appears in the top 3
- echo recall@10: share of all scored echoes found in the top 10
- hard-negative violations: entries whose top 10 contains a negative chunk
- MRR: mean reciprocal rank of each entry's best-ranked scored echo (top-25 window)

Usage: score.py label=results.json [label=results.json ...]
"""
import json, sys
from pathlib import Path

HERE = Path(__file__).parent


def score(results, anchors):
    per_entry = {}
    n_entries = n_prim = n_any = 0
    echoes_total = echoes_hit = 0
    hn_entries = 0
    rr_sum = 0.0
    for gid, rec in anchors.items():
        ranked = [r["chunk_id"] for r in results.get(gid, [])]
        rank_of = {cid: i + 1 for i, cid in enumerate(ranked)}
        scored = [e for e in rec["echoes"] if e["chunks"]]
        if not scored:
            continue
        n_entries += 1
        best = None
        any_hit = False
        for e in scored:
            echoes_total += 1
            ranks = [rank_of[c] for c in e["chunks"] if c in rank_of]
            if ranks:
                r = min(ranks)
                if r <= 10:
                    echoes_hit += 1
                    any_hit = True
                if best is None or r < best:
                    best = r
        prim_ranks = [rank_of[c] for c in scored[0]["chunks"] if c in rank_of]
        prim_hit = bool(prim_ranks) and min(prim_ranks) <= 3
        n_prim += prim_hit
        n_any += any_hit
        rr_sum += 1.0 / best if best else 0.0
        hn = []
        if rec["negative"]:
            hn = [c for c in rec["negative"]["chunks"] if c in rank_of and rank_of[c] <= 10]
            hn_entries += bool(hn)
        per_entry[gid] = {"best_echo_rank": best, "primary@3": prim_hit,
                          "hn_in_top10": hn}
    return {
        "entries": n_entries,
        "recall@10_any": round(n_any / n_entries, 3) if n_entries else 0,
        "recall@3_primary": round(n_prim / n_entries, 3) if n_entries else 0,
        "echo_recall@10": round(echoes_hit / echoes_total, 3) if echoes_total else 0,
        "echoes": echoes_total,
        "hn_violation_entries": hn_entries,
        "mrr": round(rr_sum / n_entries, 3) if n_entries else 0,
        "per_entry": per_entry,
    }


def main():
    anchors = json.loads((HERE / "anchors_v2.json").read_text())
    print(f"{'model':28} {'R@10 any':>9} {'R@3 prim':>9} {'echoR@10':>9} {'HN viol':>8} {'MRR':>6}")
    detail = {}
    for arg in sys.argv[1:]:
        label, path = arg.split("=", 1)
        results = json.loads(Path(path).read_text())
        s = score(results, anchors)
        detail[label] = s
        print(f"{label:28} {s['recall@10_any']:>9} {s['recall@3_primary']:>9} "
              f"{s['echo_recall@10']:>9} {s['hn_violation_entries']:>8} {s['mrr']:>6}")
    if detail:
        (HERE / "scorecard.json").write_text(json.dumps(detail, indent=1))
        print("wrote scorecard.json")


if __name__ == "__main__":
    main()
