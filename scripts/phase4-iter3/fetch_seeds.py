#!/usr/bin/env python3
"""Iteration 3, step 1: PUBLIC-DOMAIN seed passages for synthetic replay.

Replaces iteration 2's MS MARCO replay slice (build_replay.py), whose
license (Microsoft research terms: non-commercial use only, no IP
license) makes the trained weights unpublishable. Michael's ruling
(2026-12-07): synthetic replay -- natural questions generated locally
over verified public-domain general text.

Seed source: Project Gutenberg nonfiction/reference. Selection is
deliberately conservative, and every rule is mechanical:

  - English, Type=Text, from the official pg_catalog.csv feed.
  - Nonfiction LoCC classes only (history, geography, science,
    philosophy, social sciences, technology, agriculture, medicine,
    law, education, military, fine arts, auxiliary sciences).
  - Subject-keyword exclusion of fiction/poetry/drama/juvenile/etc.
  - COPYRIGHT GATE: every listed author/translator/editor must have a
    parseable death year <= 1928 (life+70 long expired; pre-1929
    publication era). Books with any unparseable or later author are
    rejected.
  - The downloaded text's own header is scanned: any book whose
    header declares a copyright claim is rejected.

Output: data/synseed_passages.jsonl {ref: "syn:<n>", text}
        data/seeds_manifest.json (per-book provenance + license)
Runs LOCALLY (gutenberg.org is reachable from this VM). Deterministic:
catalog order + fixed quotas + fixed caps.
"""
import csv
import gzip
import json
import random
import re
import urllib.request
from pathlib import Path

HERE = Path(__file__).parent
DATA = HERE / "data"
CATALOG = Path("/tmp/pg_catalog.csv.gz")
UA = {"User-Agent": "Mozilla/5.0 (Resonance research; public-domain "
                    "corpus builder)"}

QUOTAS = {"D": 4, "E": 2, "F": 2, "G": 3, "Q": 5, "H": 3, "B": 3,
          "T": 2, "S": 2, "R": 1, "U": 1, "V": 1, "K": 1, "L": 1,
          "C": 1, "N": 1}
MAX_DEATH_YEAR = 1928
EXCLUDE_SUBJECT = re.compile(
    r"fiction|poetry|poems|drama|plays|short stories|novel|children|"
    r"juvenile|fairy|fantasy|science fiction|love stories|adventure "
    r"stories|detective|horror|western|humorous|satire|songs|nursery|"
    r"operas|librettos", re.IGNORECASE)
PER_BOOK_CAP = 700
WORD_MIN, WORD_MAX = 70, 190
WORD_TARGET = 165


def author_death_years(authors_field):
    deaths = []
    for seg in authors_field.split(";"):
        seg = seg.strip()
        if not seg:
            continue
        if "BCE" in seg or "B.C." in seg:
            deaths.append(0)
            continue
        m = re.findall(r"(\d{3,4})\s*[-\u2013]\s*(\d{3,4})", seg)
        if not m:
            return None
        deaths.append(int(m[-1][1]))
    return deaths or None


def fetch(url):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read().decode("utf-8", errors="replace")


def book_text(book_id):
    for url in (
            f"https://www.gutenberg.org/cache/epub/{book_id}/"
            f"pg{book_id}.txt",
            f"https://www.gutenberg.org/files/{book_id}/{book_id}-0.txt",
            f"https://www.gutenberg.org/files/{book_id}/{book_id}-8.txt",
            f"https://www.gutenberg.org/cache/epub/{book_id}/"
            f"pg{book_id}-8.txt"):
        try:
            return fetch(url), url
        except Exception:
            continue
    return None, None


START_RE = re.compile(r"\*\*\* START OF (THE|THIS) PROJECT GUTENBERG "
                      r"EBOOK.*?\*\*\*", re.DOTALL)
END_RE = re.compile(r"\*\*\* END OF (THE|THIS) PROJECT GUTENBERG "
                    r"EBOOK.*", re.DOTALL)


def strip_gutenberg(raw):
    m = START_RE.search(raw)
    header = raw[:m.start()] if m else raw[:4000]
    body = raw[m.end():] if m else raw
    body = END_RE.sub("", body)
    return header, body


def chunk_passages(body):
    paras = []
    for p in re.split(r"\n\s*\n", body):
        p = re.sub(r"\s+", " ", p).strip()
        if len(p) < 40:
            continue
        if p.startswith("[Illustration") or p.startswith("***"):
            continue
        paras.append(p)
    sents = []
    for p in paras:
        for s in re.split(r"(?<=[.!?])\s+(?=[A-Z0-9\"])", p):
            s = s.strip()
            if s:
                sents.append(s)
    passages, cur = [], []
    cur_w = 0
    for s in sents:
        w = len(s.split())
        if w > WORD_MAX:
            continue
        if cur and cur_w + w > WORD_TARGET:
            if cur_w >= WORD_MIN:
                passages.append(" ".join(cur))
            cur, cur_w = [], 0
        cur.append(s)
        cur_w += w
    if cur_w >= WORD_MIN:
        passages.append(" ".join(cur))
    out = []
    for t in passages:
        if "gutenberg" in t.lower() or "***" in t:
            continue
        letters = sum(c.isalpha() for c in t)
        if letters / max(1, len(t)) < 0.68:
            continue
        out.append(t)
    return out


def main():
    DATA.mkdir(parents=True, exist_ok=True)
    rows = []
    with gzip.open(CATALOG, "rt", encoding="utf-8", errors="replace") as f:
        for r in csv.DictReader(f):
            if r["Type"] != "Text" or r["Language"] != "en":
                continue
            locc = (r["LoCC"] or "").strip()
            if not locc:
                continue
            cls = locc[0].upper()
            if cls not in QUOTAS:
                continue
            if EXCLUDE_SUBJECT.search(r["Subjects"] or ""):
                continue
            if EXCLUDE_SUBJECT.search(r["Title"] or ""):
                continue
            deaths = author_death_years(r["Authors"] or "")
            if deaths is None or max(deaths) > MAX_DEATH_YEAR:
                continue
            rows.append((cls, int(r["Text#"]), r))
    print(f"catalog candidates after gates: {len(rows)}", flush=True)

    by_class = {}
    for cls, tid, r in rows:
        by_class.setdefault(cls, []).append((tid, r))
    for cls in by_class:
        by_class[cls].sort()

    manifest, pool = [], []
    for cls, quota in QUOTAS.items():
        cands = by_class.get(cls, [])
        picked, tried = 0, 0
        stride = max(1, len(cands) // (quota * 3)) if cands else 1
        order = list(range(0, len(cands), stride)) + \
            [i for i in range(len(cands)) if i % stride != 0]
        for idx in order:
            if picked >= quota or tried >= quota * 4:
                break
            tried += 1
            tid, r = cands[idx]
            raw, url = book_text(tid)
            if raw is None:
                continue
            header, body = strip_gutenberg(raw)
            head_scan = header.lower()
            if "copyright" in head_scan and \
                    "public domain" not in head_scan:
                print(f"  #{tid} REJECTED: header copyright claim",
                      flush=True)
                continue
            passages = chunk_passages(body)[:PER_BOOK_CAP]
            if len(passages) < 60:
                print(f"  #{tid} skipped: only {len(passages)} passages",
                      flush=True)
                continue
            manifest.append({
                "gutenberg_id": tid, "title": r["Title"],
                "authors": r["Authors"], "subjects": r["Subjects"],
                "locc": r["LoCC"], "url": url,
                "passages": len(passages),
                "license": "Public domain (Project Gutenberg; all "
                           "listed authors died <= 1928; header "
                           "carries no copyright claim)"})
            pool += passages
            picked += 1
            print(f"  [{cls}] #{tid} {r['Title'][:60]!r}: "
                  f"{len(passages)} passages", flush=True)
        print(f"class {cls}: {picked}/{quota} books", flush=True)

    rng = random.Random(777)
    rng.shuffle(pool)
    with (DATA / "synseed_passages.jsonl").open("w") as f:
        for i, t in enumerate(pool):
            f.write(json.dumps({"ref": f"syn:{i}", "text": t}) + "\n")
    (DATA / "seeds_manifest.json").write_text(json.dumps(
        {"books": manifest, "total_passages": len(pool),
         "total_books": len(manifest),
         "selection": "pg_catalog feed; LoCC nonfiction classes; "
                      "subject fiction/poetry/drama/juvenile exclusion; "
                      "all-authors death year <= 1928; header copyright "
                      "scan; per-book cap 700 passages"},
        indent=1))
    print(json.dumps({"books": len(manifest), "passages": len(pool)},
                     indent=1))


if __name__ == "__main__":
    main()
