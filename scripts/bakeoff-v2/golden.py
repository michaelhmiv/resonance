#!/usr/bin/env python3
"""Parse golden-set-v2.md into structured entries (shared by the v2 eval tools)."""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def parse_golden(path=None):
    text = (path or ROOT / "docs/resonance/golden-set-v2.md").read_text()
    entries = []
    for block in re.split(r"\n### ", text)[1:]:
        head = block.splitlines()[0].strip()
        gid = head.split(" — ")[0].strip()
        if not re.fullmatch(r"G\d+", gid):
            continue
        jm = re.search(r"\*\*Journal:\*\* \"(.+?)\"", block, re.S)
        echoes, negative = [], None
        in_echoes = False
        for line in block.splitlines():
            s = line.strip()
            if s.startswith("**Expected echoes:**"):
                in_echoes = True
                continue
            if s.startswith("<!--"):
                continue  # v3 verified-anchor comments ride along; never end the list
            if in_echoes and s and not s.startswith("- "):
                in_echoes = False  # list is contiguous; anything else ends it
            if in_echoes and s.startswith("- "):
                echoes.append(s[2:].strip())
            if s.startswith("**Hard negative:**"):
                negative = s[len("**Hard negative:**"):].strip()
                in_echoes = False
        entries.append({
            "id": gid,
            "title": head,
            "journal": jm.group(1).replace("\n", " ") if jm else "",
            "echoes": echoes,
            "negative": negative,
        })
    return entries


if __name__ == "__main__":
    es = parse_golden()
    print(f"{len(es)} entries")
    for e in es:
        print(e["id"], "echoes:", len(e["echoes"]), "neg:", bool(e["negative"]))
