#!/usr/bin/env python3
"""Resolve every golden-set v2 echo and hard negative to concrete chunk IDs.

Bible echoes resolve by citation -> the verse-group chunks whose ranges overlap.
Author echoes resolve by work + a distinctive phrase anchor found in the chunk
text. Anything that cannot resolve is reported, never silently dropped: an
unresolvable echo would corrupt recall scoring for every model.

Outputs scripts/bakeoff-v2/anchors_v2.json and prints an audit report.
"""
import json, re, sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from golden import parse_golden, ROOT

CHUNKS = ROOT / "corpus/chunks_v3.jsonl"
OUT = Path(__file__).parent / "anchors_v2.json"

# Echo-line substring -> work_id in chunks_v3.
WORK_MAP = [
    ("Brother Lawrence", "brother-lawrence-practice"),
    ("Kempis", "kempis-imitation-of-christ"),
    ("Imitation", "kempis-imitation-of-christ"),
    ("Confessions", "the-confessions-of-st-augustin__st-augustine-the-confessions-and-letters-of-st-augustine-with-a-sketch-of-his-life-and-work"),
    ("City of God", "the-city-of-god__npnf1-02-st-augustine-city-of-god-and-christian-doctrine"),
    ("On Christian Doctrine", "the-city-of-god__npnf1-02-st-augustine-city-of-god-and-christian-doctrine"),
    ("Dark Night", "john-of-the-cross-dark-night"),
    ("Spiritual Canticle", "a-spiritual-canticle-of-the-soul-and-the-bridegroom-christ__spiritualcanticl0000john"),
    ("Teresa", "teresa-interior-castle"),
    ("Julian", "julian-revelations"),
    ("Pascal", "pascal-pensees"),
    ("Ignatius", "ignatius-spiritual-exercises"),
    ("Cassian", "the-conferences-of-john-cassian__npnf2-11-sulpitius-severus-vincent-of-lerins-john-cassian"),
    ("Pilgrim's Progress", "bunyan-pilgrims-progress"),
    ("Pilgrim\u2019s Progress", "bunyan-pilgrims-progress"),
    ("Grace Abounding", "grace-abounding-to-the-chief-of-sinners__bwb-t3-cbt-732"),
    ("Luther", "luther-galatians"),
    ("Herbert", "herbert-the-temple"),
    ("Origen", "the-philocalia-of-origen__thephilocaliaofo00origuoft"),
    ("Eckhart", "eckhart-selected-sermons"),
    ("Desert Fathers", "desert-fathers-paradise-budge"),
    ("Athanasius", "select-writings-and-letters-of-athanasius-bishop-of-alexandria__npnf2-04-athanasius-select-works-and-letters"),
]

# Hand anchors: (entry_id, echo_index) -> distinctive phrase in the chunk text.
# Every phrase below was verified against the chunk corpus by direct search
# (hit counts audited 2026-12-01); the audit prints match counts so a wrong
# anchor is visible. Bible echoes resolve by citation and need no anchor.
HAND = {
    ("G01", 2): "little things for the love of god",
    ("G02", 2): "hearts are restless",
    ("G03", 2): "lay this body",
    ("G04", 2): "bear patiently",
    ("G05", 2): "house being now at rest",
    ("G06", 1): "dryness",
    ("G06", 2): "signs by which it may be known",
    ("G07", 2): "little things for the love of god",
    ("G08", 2): "chastity and continency",
    ("G09", 2): "injury",
    ("G10", 2): "indifferent to all created things",
    ("G10", 3): "separation from all creatures",
    ("G11", 2): "friend in thee",
    ("G13", 2): "heart has its reasons",
    ("G13", 3): "offences and impossibilities to be embedded",
    ("G15", 2): "vanity of vanities",
    ("G18", 2): "thou theft of mine",
    ("G18", 3): "made the brother reveal his thoughts",
    ("G23", 1): "article of justification",
    ("G23", 2): "toad",
    ("G24", 1): "let go externals",
    ("G24", 2): "vanity of vanities",
    ("G25", 2): "on friendship",
    ("G26", 1): "interpretation of scripture depends",
    ("G26", 2): "offences and impossibilities to be embedded",
    ("G26", 3): "former treatise",
    ("G27", 2): "lay this body",
    ("G28", 2): "bodily sickness",
    ("G29", 2): "affairs of others",
    ("G30", 2): "wooden rule",
    ("G31", 2): "indifferent to all created things",
    ("G32", 2): "iron will",
    ("G33", 2): "bells in the city rang",
    ("G36", 1): "two loves",
    ("G37", 2): "little things for the love of god",
    ("G39", 2): "take up and read",
    ("G42", 2): "in no wise cast out",
    ("G50", 2): "little things for the love of god",
}

# Echoes that cannot be scored against this corpus, with the reason recorded
# rather than silently dropped. Excluded from recall denominators.
WAIVED = {
    ("G20", 2): "Herbert, The Temple: the IA djvu text's long-s OCR garble defeats passage anchoring",
    ("G41", 2): "Ignatius discernment of spirits: absent from the corpus's adapted eight-days-retreat edition of the Exercises",
}

SINGLE_CHAPTER_BOOKS = {"Jude", "Obadiah", "Philemon", "2 John", "3 John"}

BOOK_ALIASES = {"Psalm": "Psalms", "Song of Solomon": "Song of Solomon",
                "Canticles": "Song of Solomon"}


def norm(s):
    return re.sub(r"\s+", " ", s.lower()).strip()


def load_chunks():
    rows = [json.loads(l) for l in CHUNKS.open()]
    bible, by_work = [], {}
    for r in rows:
        if r["source"] == "bible":
            bible.append(r)
        else:
            by_work.setdefault(r["work_id"], []).append(r)
    return rows, bible, by_work


def bible_index(bible):
    """book -> list of (chapter, v1, v2, chunk_id)."""
    idx = {}
    pat = re.compile(r"^(.+?) (\d+):(\d+)-(\d+)$")
    for r in bible:
        m = pat.match(r["chunk_id"])
        if m:
            idx.setdefault(m.group(1), []).append(
                (int(m.group(2)), int(m.group(3)), int(m.group(4)), r["chunk_id"]))
    return idx


CIT = re.compile(
    r"(?P<book>(?:[123] )?[A-Z][a-zA-Z]+(?: [a-zA-Z]+)?(?: [a-zA-Z]+)?)\s+"
    r"(?P<ch>\d+)(?:\s*[-–]\s*(?P<ch2>\d+))?"
    r"(?::\s*(?P<v1>\d+)(?:\s*[-–]\s*(?P<v2>\d+))?(?:\s*,\s*(?P<v3>\d+))?)?")


def resolve_bible(line, idx):
    """Return chunk_ids for every citation found in the line."""
    found = []
    books = sorted(idx.keys(), key=len, reverse=True)
    for m in CIT.finditer(line):
        book = m.group("book").strip()
        book = BOOK_ALIASES.get(book, book)
        if book not in idx:
            # try trimming trailing words (e.g. 'Hannah dedicating Samuel' noise)
            cand = [b for b in books if line[m.start():].startswith(b)]
            if not cand:
                continue
            book = cand[0]
        ch, ch2 = int(m.group("ch")), m.group("ch2")
        v1 = int(m.group("v1")) if m.group("v1") else None
        if book in SINGLE_CHAPTER_BOOKS and v1 is None and ch2 is None and ch > 1:
            # "Jude 22" means verse 22 of the single chapter, not chapter 22.
            v1, ch = ch, 1
        v2 = int(m.group("v2")) if m.group("v2") else v1
        v3 = int(m.group("v3")) if m.group("v3") else None
        for (c, a, b, cid) in idx[book]:
            if ch2:  # chapter range, any chunk in range
                if ch <= c <= int(ch2):
                    found.append(cid)
            elif c != ch:
                continue
            elif v1 is None:
                found.append(cid)
            else:
                verses = {v1, v2} if v2 else {v1}
                if v3:
                    verses.add(v3)
                if any(a <= v <= b for v in verses):
                    found.append(cid)
    return sorted(set(found))


def resolve_author(gid, i, line, by_work):
    work = None
    for key, wid in WORK_MAP:
        if key in line:
            work = wid
            break
    if not work:
        return None, "no work matched"
    chunks = by_work.get(work)
    if not chunks:
        return None, f"work {work} has no chunks"
    phrase = HAND.get((gid, i))
    if not phrase:
        q = re.search(r"[\"“]([^\"”]{25,}?)[\"”]", line)
        phrase = q.group(1) if q else None
    if not phrase:
        return None, f"no phrase anchor for work {work}"
    p = norm(phrase)
    hits = [c["chunk_id"] for c in chunks if p in norm(c["text"])]
    if not hits:
        return None, f"phrase not found in {work}: {phrase[:60]}"
    return hits, None


def main():
    entries = parse_golden()
    rows, bible, by_work = load_chunks()
    idx = bible_index(bible)
    out, problems = {}, []
    for e in entries:
        rec = {"echoes": [], "negative": None}
        for i, line in enumerate(e["echoes"]):
            if (e["id"], i) in WAIVED:
                rec["echoes"].append({"line": line, "chunks": [], "waived": WAIVED[(e["id"], i)]})
                continue
            if (e["id"], i) in HAND:
                # A hand anchor outranks citation matching: e.g. G10's Eckhart
                # echo cites Luke 10:42 but the target is the sermon ON it.
                a, err = resolve_author(e["id"], i, line, by_work)
                hits = a or []
            else:
                b = resolve_bible(line, idx)
                a, err = (None, None)
                if not b:
                    a, err = resolve_author(e["id"], i, line, by_work)
                hits = b if b else (a or [])
            rec["echoes"].append({"line": line, "chunks": hits})
            if not hits:
                problems.append(f"{e['id']} echo[{i}]: {err or 'no bible citation'} :: {line[:90]}")
        if e["negative"]:
            nb = resolve_bible(e["negative"], idx)
            rec["negative"] = {"line": e["negative"], "chunks": nb}
            if not nb:
                problems.append(f"{e['id']} NEGATIVE unresolved :: {e['negative'][:90]}")
        out[e["id"]] = rec
    OUT.write_text(json.dumps(out, indent=1))
    total_e = sum(len(v["echoes"]) for v in out.values())
    waived_e = sum(1 for v in out.values() for x in v["echoes"] if x.get("waived"))
    ok_e = sum(1 for v in out.values() for x in v["echoes"] if x["chunks"])
    total_n = sum(1 for v in out.values() if v["negative"])
    ok_n = sum(1 for v in out.values() if v["negative"] and v["negative"]["chunks"])
    print(f"echoes resolved {ok_e}/{total_e} ({waived_e} waived with reasons) | negatives resolved {ok_n}/{total_n}")
    sizes = sorted((len(x["chunks"]) for v in out.values() for x in v["echoes"] if x["chunks"]), reverse=True)
    print("largest match sets:", sizes[:8])
    for p in problems:
        print("UNRESOLVED:", p)


if __name__ == "__main__":
    main()
