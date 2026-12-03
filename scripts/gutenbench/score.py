#!/usr/bin/env python3
"""Score one or more rankings files against GutenBench qrels.

Usage:
  python3 score.py runs/voyage_rankings.jsonl runs/ceiling_rankings.jsonl \
      --labels shipped-voyage-int8 ceiling-gemini-embedding-2 \
      --out scorecard.json --md scorecard.md
"""
import argparse
import json
from pathlib import Path

HERE = Path(__file__).parent
import sys
sys.path.insert(0, str(HERE))
from common import load_qrels, load_rankings, load_topics, score_rankings  # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("rankings", nargs="+")
    ap.add_argument("--labels", nargs="+", required=True)
    ap.add_argument("--out", default="")
    ap.add_argument("--md", default="")
    args = ap.parse_args()
    assert len(args.rankings) == len(args.labels)

    topics = load_topics()
    qrels = load_qrels()
    card = {}
    for path, label in zip(args.rankings, args.labels):
        card[label] = score_rankings(load_rankings(path), topics, qrels)
        print(f"{label}: {json.dumps(card[label]['overall'])}")
        for lv in ("L1", "L2", "L3", "L4"):
            if lv in card[label]:
                print(f"  {lv}: {json.dumps(card[label][lv])}")

    if args.out:
        Path(args.out).write_text(json.dumps(card, indent=2) + "\n")
        print(f"wrote {args.out}")
    if args.md:
        lines = [
            "| Arm | Topics | nDCG@10 | recall@10 | hit@10 |",
            "|---|---:|---:|---:|---:|",
        ]
        for label in args.labels:
            o = card[label]["overall"]
            lines.append(
                f"| {label} | {o['topics']} | {o['ndcg@10']} | "
                f"{o['recall@10']} | {o['hit@10']} |")
        lines += ["", "| Arm | Level | Topics | nDCG@10 | recall@10 | hit@10 |",
                  "|---|---|---:|---:|---:|---:|"]
        for label in args.labels:
            for lv in ("L1", "L2", "L3", "L4"):
                if lv in card[label]:
                    r = card[label][lv]
                    lines.append(
                        f"| {label} | {lv} | {r['topics']} | {r['ndcg@10']} | "
                        f"{r['recall@10']} | {r['hit@10']} |")
        Path(args.md).write_text("\n".join(lines) + "\n")
        print(f"wrote {args.md}")


if __name__ == "__main__":
    main()
