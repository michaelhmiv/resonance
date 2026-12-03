#!/usr/bin/env python3
"""Fetch the pinned GutenBench dataset and build the pericope corpus.

Downloads documents/topics/qrels JSONL from Hugging Face at the pinned
revision (CC BY 4.0 — attribution in README.md), then constructs each
pericope's text from this repo's WEB Bible (corpus/bible/web.json, public
domain): the dataset ships verse boundaries (e.g. GEN.1.1–GEN.2.7), not
text, and the brief requires pairing them with our WEB text.

Outputs (scripts/gutenbench/data/):
- documents.jsonl, topics.jsonl, qrels.jsonl — verbatim pinned downloads
- corpus.jsonl — {doc_id, start, end, text} with WEB text joined per range

Verse references use the dataset's book codes (66 codes, Protestant canon
order), mapped here to the WEB file's book numbers 1–66 in the same order.
Ranges never cross books in this dataset; a range that did would raise.
"""
import json
import urllib.request
from pathlib import Path

HERE = Path(__file__).parent
DATA = HERE / "data"
REPO_ROOT = HERE.parent.parent
PINNED_REVISION = "332bace214a48e58578c2acbfa9b756f2cd96e80"
BASE = f"https://huggingface.co/datasets/contemmcm/gutenbench/resolve/{PINNED_REVISION}/data"
FILES = ["documents.jsonl", "topics.jsonl", "qrels.jsonl"]

# Dataset book codes in canonical order == WEB book numbers 1..66.
BOOK_CODES = [
    "GEN", "EXO", "LEV", "NUM", "DEU", "JOS", "JDG", "RUT", "1SA", "2SA",
    "1KI", "2KI", "1CH", "2CH", "EZR", "NEH", "EST", "JOB", "PSA", "PRO",
    "ECC", "SNG", "ISA", "JER", "LAM", "EZK", "DAN", "HOS", "JOL", "AMO",
    "OBA", "JON", "MIC", "NAM", "HAB", "ZEP", "HAG", "ZEC", "MAL", "MAT",
    "MRK", "LUK", "JHN", "ACT", "ROM", "1CO", "2CO", "GAL", "EPH", "PHP",
    "COL", "1TH", "2TH", "1TI", "2TI", "TIT", "PHM", "HEB", "JAS", "1PE",
    "2PE", "1JN", "2JN", "3JN", "JUD", "REV",
]
BOOK_NUM = {code: i + 1 for i, code in enumerate(BOOK_CODES)}


def parse_ref(ref):
    if ref in REF_OVERRIDES:
        return REF_OVERRIDES[ref]
    code, chapter, verse = ref.split(".")
    return BOOK_NUM[code], int(chapter), int(verse)


# The dataset's boundaries follow an edition that prints the Romans
# doxology at 16:25-27. The WEB (Majority Text) prints the same text at
# 14:24-26 and ends Romans 16 at v25, so doc2384's range does not exist
# in WEB numbering. Pair it with the doxology's WEB location — same text.
REF_OVERRIDES = {
    "ROM.16.25": (45, 14, 24),
    "ROM.16.27": (45, 14, 26),
}


def main():
    DATA.mkdir(exist_ok=True)
    for fn in FILES:
        dest = DATA / fn
        if dest.exists() and dest.stat().st_size > 0:
            print(f"cached {fn} ({dest.stat().st_size:,} bytes)")
            continue
        url = f"{BASE}/{fn}"
        print(f"downloading {url}")
        urllib.request.urlretrieve(url, dest)
        print(f"  -> {dest.stat().st_size:,} bytes")

    web = json.loads((REPO_ROOT / "corpus" / "bible" / "web.json").read_text())
    ordered = sorted(
        ((v["book"], v["chapter"], v["verse"]), v["text"]) for v in web["verses"]
    )
    index = {key: i for i, (key, _) in enumerate(ordered)}
    print(f"WEB verses loaded: {len(ordered):,}")

    docs = [json.loads(l) for l in (DATA / "documents.jsonl").open()]
    out = []
    missing = 0
    for d in docs:
        b0, c0, v0 = parse_ref(d["start"])
        b1, c1, v1 = parse_ref(d["end"])
        assert b0 == b1, f"range crosses books: {d}"
        lo = index.get((b0, c0, v0))
        hi = index.get((b1, c1, v1))
        if lo is None or hi is None or hi < lo:
            missing += 1
            print(f"WARNING: range not found for {d['doc_id']} {d['start']}-{d['end']}")
            texts = []
        else:
            texts = [t for _, t in ordered[lo:hi + 1]]
        out.append({
            "doc_id": d["doc_id"],
            "start": d["start"],
            "end": d["end"],
            "text": " ".join(texts),
        })
    with (DATA / "corpus.jsonl").open("w") as f:
        for row in out:
            f.write(json.dumps(row) + "\n")
    lens = [len(r["text"].split()) for r in out]
    print(f"corpus: {len(out)} pericopes, {missing} empty, "
          f"words min/med/max = {min(lens)}/{sorted(lens)[len(lens)//2]}/{max(lens)}")


if __name__ == "__main__":
    main()
