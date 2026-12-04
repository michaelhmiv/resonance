#!/usr/bin/env python3
"""Build the Phase 4 training dataset from human pairings (brief, PR #121).

Sources (all public domain / openly licensed; fetched under sources/):
  - Spurgeon's Morning and Evening (CCEL cache text) — devotional -> verse
  - Nave's Topical Bible (SWORD rawld naves.dat, Bible Foundation text)
    — topic/subtopic -> verses
  - Treasury of Scripture Knowledge via OpenBible.info cross-references
    (CC BY 4.0) — verse -> cross-referenced verse

Positives are resolved to passage text from the WEB Bible the app ships
(corpus/bible/web.json). Output: train_raw.jsonl (one row per query:
{id, source, query, positive_refs}) + passages.jsonl ({ref, text}) +
build_stats.json. Negatives, cross-encoder filtering, and ceiling grading
happen in later steps (prep_training.py / grade_teacher.py); this script is
the deterministic, no-network backbone build.

GutenBench content is never read here — it is the exam, not training data.
"""
import json
import random
import re
import sys
from pathlib import Path

HERE = Path(__file__).parent
REPO = HERE.parents[1]
SRC = HERE / "sources"
OUT = HERE / "data"
MAX_VERSES_PER_PASSAGE = 10

# ---------------------------------------------------------------- WEB index
web = json.loads((REPO / "corpus/bible/web.json").read_text())
BOOK_NAME = {}   # book number -> name
VERSE = {}       # (book, chapter, verse) -> text
for v in web["verses"]:
    BOOK_NAME[v["book"]] = v["book_name"]
    VERSE[(v["book"], v["chapter"], v["verse"])] = v["text"]
BOOK_BY_NAME = {name: n for n, name in BOOK_NAME.items()}

ALIASES = {
    # Nave / SWORD abbreviations
    "Ge": "Genesis", "Ex": "Exodus", "Le": "Leviticus", "Nu": "Numbers",
    "De": "Deuteronomy", "Jos": "Joshua", "Jud": "Judges", "Ru": "Ruth",
    "1Sa": "1 Samuel", "2Sa": "2 Samuel", "1Ki": "1 Kings", "2Ki": "2 Kings",
    "1Ch": "1 Chronicles", "2Ch": "2 Chronicles", "Ezr": "Ezra",
    "Ne": "Nehemiah", "Es": "Esther", "Job": "Job", "Ps": "Psalms",
    "Pr": "Proverbs", "Ec": "Ecclesiastes", "So": "Song of Solomon",
    "Isa": "Isaiah", "Jer": "Jeremiah", "La": "Lamentations",
    "Eze": "Ezekiel", "Da": "Daniel", "Ho": "Hosea", "Joe": "Joel",
    "Am": "Amos", "Ob": "Obadiah", "Jon": "Jonah", "Mic": "Micah",
    "Na": "Nahum", "Hab": "Habakkuk", "Zep": "Zephaniah", "Hag": "Haggai",
    "Zec": "Zechariah", "Mal": "Malachi", "Mt": "Matthew", "Mr": "Mark",
    "Lu": "Luke", "Joh": "John", "Ac": "Acts", "Ro": "Romans",
    "1Co": "1 Corinthians", "2Co": "2 Corinthians", "Ga": "Galatians",
    "Eph": "Ephesians", "Php": "Philippians", "Col": "Colossians",
    "1Th": "1 Thessalonians", "2Th": "2 Thessalonians", "1Ti": "1 Timothy",
    "2Ti": "2 Timothy", "Tit": "Titus", "Phm": "Philemon", "Heb": "Hebrews",
    "Jas": "James", "1Pe": "1 Peter", "2Pe": "2 Peter", "1Jo": "1 John",
    "2Jo": "2 John", "3Jo": "3 John", "Jude": "Jude", "Re": "Revelation",
    # OpenBible / OSIS codes
    "Gen": "Genesis", "Exod": "Exodus", "Lev": "Leviticus", "Num": "Numbers",
    "Deut": "Deuteronomy", "Josh": "Joshua", "Judg": "Judges", "Ruth": "Ruth",
    "1Sam": "1 Samuel", "2Sam": "2 Samuel", "1Kgs": "1 Kings",
    "2Kgs": "2 Kings", "1Chr": "1 Chronicles", "2Chr": "2 Chronicles",
    "Ezra": "Ezra", "Neh": "Nehemiah", "Esth": "Esther", "Ps": "Psalms",
    "Prov": "Proverbs", "Eccl": "Ecclesiastes", "Song": "Song of Solomon",
    "Isa": "Isaiah", "Jer": "Jeremiah", "Lam": "Lamentations",
    "Ezek": "Ezekiel", "Dan": "Daniel", "Hos": "Hosea", "Joel": "Joel",
    "Amos": "Amos", "Obad": "Obadiah", "Jonah": "Jonah", "Mic": "Micah",
    "Nah": "Nahum", "Hab": "Habakkuk", "Zeph": "Zephaniah", "Hag": "Haggai",
    "Zech": "Zechariah", "Mal": "Malachi", "Matt": "Matthew", "Mark": "Mark",
    "Luke": "Luke", "John": "John", "Acts": "Acts", "Rom": "Romans",
    "1Cor": "1 Corinthians", "2Cor": "2 Corinthians", "Gal": "Galatians",
    "Eph": "Ephesians", "Phil": "Philippians", "Col": "Colossians",
    "1Thess": "1 Thessalonians", "2Thess": "2 Thessalonians",
    "1Tim": "1 Timothy", "2Tim": "2 Timothy", "Titus": "Titus",
    "Phlm": "Philemon", "Heb": "Hebrews", "Jas": "James",
    "1Pet": "1 Peter", "2Pet": "2 Peter", "1John": "1 John",
    "2John": "2 John", "3John": "3 John", "Rev": "Revelation",
    # Spurgeon / general abbreviations
    "Gen.": "Genesis", "Ex.": "Exodus", "Lev.": "Leviticus",
    "Num.": "Numbers", "Deut.": "Deuteronomy", "Josh.": "Joshua",
    "Judg.": "Judges", "1 Sam.": "1 Samuel", "2 Sam.": "2 Samuel",
    "1 Kings": "1 Kings", "2 Kings": "2 Kings", "1 Chron.": "1 Chronicles",
    "2 Chron.": "2 Chronicles", "Neh.": "Nehemiah", "Est.": "Esther",
    "Ps.": "Psalms", "Psalm": "Psalms", "Prov.": "Proverbs",
    "Eccl.": "Ecclesiastes", "Cant.": "Song of Solomon",
    "Canticles": "Song of Solomon", "Isa.": "Isaiah", "Jer.": "Jeremiah",
    "Lam.": "Lamentations", "Ezek.": "Ezekiel", "Dan.": "Daniel",
    "Hos.": "Hosea", "Mic.": "Micah", "Zeph.": "Zephaniah",
    "Zech.": "Zechariah", "Mal.": "Malachi", "Matt.": "Matthew",
    "Mat.": "Matthew", "Mk.": "Mark", "Lk.": "Luke", "Jn.": "John",
    "Rom.": "Romans", "1 Cor.": "1 Corinthians", "2 Cor.": "2 Corinthians",
    "Gal.": "Galatians", "Eph.": "Ephesians", "Phil.": "Philippians",
    "Col.": "Colossians", "1 Thess.": "1 Thessalonians",
    "2 Thess.": "2 Thessalonians", "1 Tim.": "1 Timothy",
    "2 Tim.": "2 Timothy", "Heb.": "Hebrews", "Jas.": "James",
    "1 Pet.": "1 Peter", "2 Pet.": "2 Peter", "1 Jn.": "1 John",
    "Rev.": "Revelation",
}
for name in BOOK_BY_NAME:
    ALIASES.setdefault(name, name)
# longest-first so "1 Samuel" wins over "Samuel"-ish prefixes
ALIAS_KEYS = sorted(ALIASES, key=len, reverse=True)


def book_num(alias):
    name = ALIASES.get(alias)
    return BOOK_BY_NAME.get(name) if name else None


def passage_text(book, ch, v1, v2):
    """(ref_string, text) or (None, None) when the range is invalid.
    Ranges are capped at MAX_VERSES_PER_PASSAGE verses."""
    if v2 is None:
        v2 = v1
    if (book, ch, v1) not in VERSE or (book, ch, v2) not in VERSE:
        return None, None
    vs = list(range(v1, min(v2, v1 + MAX_VERSES_PER_PASSAGE - 1) + 1))
    text = " ".join(VERSE[(book, ch, v)] for v in vs)
    name = BOOK_NAME[book]
    ref = f"{name} {ch}:{v1}" if v1 == vs[-1] else f"{name} {ch}:{v1}-{vs[-1]}"
    return ref, text


PASSAGES = {}  # ref -> text


def register_passage(book, ch, v1, v2=None):
    ref, text = passage_text(book, ch, v1, v2)
    if ref:
        PASSAGES[ref] = text
    return ref


# ------------------------------------------------------------ ref parsing
def split_book_prefix(s):
    """'Ex 6:16-20' -> (book_num, '6:16-20'); (None, s) when no book leads."""
    s = s.strip()
    for k in ALIAS_KEYS:
        if s == k:
            return book_num(k), ""
        if s.startswith(k) and len(s) > len(k) and s[len(k)] in " .":
            rest = s[len(k):].strip().lstrip(".").strip()
            return book_num(k), rest
    return None, s


def parse_cv_list(book, rest, cur_chapter=None):
    """Parse the part after a book name: '6:16-20; ...' handled by caller for
    ';' splits; here rest is one ';'-item like '6:2,3', '24', '6:3-15,50-53',
    or a verse continuation '12' under cur_chapter. Yields (ch, v1, v2)."""
    out = []
    rest = rest.strip().rstrip(".")
    if not rest:
        return out
    parts = [p.strip() for p in rest.split(",")]
    chapter = cur_chapter
    for i, p in enumerate(parts):
        if not p:
            continue
        if ":" in p:
            c, v = p.split(":", 1)
            chapter = int(c)
            rng = v.split("-")
            v1 = int(rng[0])
            v2 = int(rng[1]) if len(rng) > 1 else v1
            out.append((chapter, v1, v2))
        else:
            n = int(p.split("-")[0])
            n2 = int(p.split("-")[1]) if "-" in p else n
            if i == 0 and cur_chapter is None:
                # bare number with no chapter context = whole chapter(s)
                out.append((n, 1, 1))
                if n2 != n:
                    out.append((n2, 1, 1))
                chapter = n
            elif chapter is not None:
                out.append((chapter, n, n2))
            else:
                out.append((n, 1, 1))
                chapter = n
    return out, chapter


def parse_reference_list(text):
    """Full Nave-style list 'Ex 6:16-20; Jos 21:4,10; 1Ch 6:2,3; 23:13|'
    -> list of canonical refs (registered into PASSAGES)."""
    refs = []
    text = text.replace("|", " ").replace("\n", " ")
    cur_book, cur_chapter = None, None
    for item in text.split(";"):
        item = item.strip()
        if not item:
            continue
        b, rest = split_book_prefix(item)
        if b is not None:
            cur_book, cur_chapter = b, None
        else:
            rest = item
        if cur_book is None:
            continue
        try:
            spans, cur_chapter = parse_cv_list(cur_book, rest, cur_chapter)
        except (ValueError, IndexError):
            continue
        for ch, v1, v2 in spans:
            r = register_passage(cur_book, ch, v1, v2)
            if r:
                refs.append(r)
    return refs


SINGLE_REF = re.compile(
    r"^(?P<book>.+?)\s+(?P<ch>\d+):(?P<v1>\d+)(?:\s*[-–]\s*(?P<v2>\d+))?$")


def parse_single_reference(text):
    m = SINGLE_REF.match(text.strip())
    if not m:
        return None
    b = book_num(m.group("book").strip())
    if b is None:
        return None
    v2 = int(m.group("v2")) if m.group("v2") else None
    return register_passage(b, int(m.group("ch")), int(m.group("v1")), v2)


# ---------------------------------------------------------------- Spurgeon
def build_spurgeon(stats):
    raw = (SRC / "spurgeon-morneve.txt").read_text(errors="replace")
    # unwrap hard line breaks inside paragraphs, keep blank-line breaks
    lines = [l.rstrip() for l in raw.splitlines()]
    head = re.compile(r"^(Morning|Evening), ([A-Z][a-z]+) (\d{1,2})$")
    entries, cur = [], None
    for l in lines:
        m = head.match(l.strip())
        if m:
            if cur:
                entries.append(cur)
            cur = {"slot": m.group(1), "month": m.group(2),
                   "day": int(m.group(3)), "lines": []}
        elif cur is not None:
            cur["lines"].append(l)
    if cur:
        entries.append(cur)
    out = []
    for e in entries:
        body = [l.strip() for l in e["lines"]]
        body = [l for l in body if l and not re.match(r"^\[\d+\]Go To", l)]
        if len(body) < 3:
            stats["spurgeon_skipped"] += 1
            continue
        # find the reference line: first line that parses as a single ref
        ref, ref_i = None, None
        for i, l in enumerate(body[:4]):
            r = parse_single_reference(l.strip().strip('"“”'))
            if r:
                ref, ref_i = r, i
                break
        if not ref:
            stats["spurgeon_noref"] += 1
            continue
        devo = " ".join(" ".join(body[ref_i + 1:]).split())
        words = devo.split()
        if len(words) < 30:
            stats["spurgeon_short"] += 1
            continue
        query = " ".join(words[:170])
        out.append({
            "id": f"spurgeon-{e['month'][:3].lower()}{e['day']:02d}-"
                  f"{'am' if e['slot'] == 'Morning' else 'pm'}",
            "source": "spurgeon",
            "query": query,
            "positive_refs": [ref],
        })
    stats["spurgeon"] = len(out)
    return out


# ------------------------------------------------------------------- Nave
def build_nave(stats, cap=11000, seed=42):
    raw = (SRC / "naves.dat").read_text(errors="replace")
    blocks = re.split(r"\$\$T\d+", raw)[1:]
    examples = []
    for blk in blocks:
        m = re.search(r"\\(.+?)\\", blk, re.S)
        if not m:
            continue
        topic = " ".join(m.group(1).split()).title()
        rest = blk[m.end():]
        # segments: subtopic text lines start with ' -'; ref lists start '#'
        cur_sub, topic_examples = None, []

        def flush(sub, reftext):
            if sub is None or not reftext:
                return
            refs = parse_reference_list(reftext)
            if refs:
                topic_examples.append({
                    "id": f"nave-{len(examples) + len(topic_examples)}",
                    "source": "nave",
                    "query": f"{topic} — {sub}",
                    "positive_refs": refs[:3],
                })

        sub, refbuf = None, ""
        for line in rest.splitlines():
            s = line.strip()
            if s.startswith("-"):
                flush(sub, refbuf)
                sub, refbuf = " ".join(s.lstrip("- ").split()), ""
            elif s.startswith("#"):
                refbuf += " " + s.lstrip("#")
            elif refbuf:
                refbuf += " " + s
        flush(sub, refbuf)
        # bound per-topic contribution, prefer earlier (general) subtopics
        examples.extend(topic_examples[:10])
    rng = random.Random(seed)
    rng.shuffle(examples)
    examples = examples[:cap]
    for i, e in enumerate(examples):
        e["id"] = f"nave-{i:05d}"
    stats["nave"] = len(examples)
    return examples


# -------------------------------------------------------------------- TSK
def parse_osis(ref):
    """'Gen.1.1' or 'Gen.1.1-3' / 'Ps.42.5-Ps.42.6' -> (book, ch, v1, v2)."""
    m = re.match(r"^([0-9]?[A-Za-z]+)\.(\d+)\.(\d+)(?:-(?:([0-9]?[A-Za-z]+)\.)?"
                 r"(?:(\d+)\.)?(\d+))?$", ref.strip())
    if not m:
        return None
    b = book_num(m.group(1))
    if b is None:
        return None
    ch, v1 = int(m.group(2)), int(m.group(3))
    v2 = int(m.group(6)) if m.group(6) else v1
    if m.group(5):  # explicit second chapter (cross-chapter range): keep v1 only
        v2 = v1
    return b, ch, v1, v2


def build_tsk(stats, cap=9000, min_votes=20, seed=42):
    rows = []
    seen = set()
    for line in (SRC / "cross_references.txt").read_text().splitlines()[1:]:
        parts = line.split("\t")
        if len(parts) < 3:
            continue
        frm, to, votes = parts[0], parts[1], int(parts[2])
        if votes < min_votes or frm == to or (frm, to) in seen:
            continue
        seen.add((frm, to))
        pf, pt = parse_osis(frm), parse_osis(to)
        if not pf or not pt:
            continue
        rf = register_passage(*pf)
        rt = register_passage(*pt)
        if not rf or not rt or rf == rt:
            continue
        rows.append((votes, rf, rt))
    rows.sort(key=lambda x: -x[0])
    rng = random.Random(seed)
    top = rows[:cap * 2]
    rng.shuffle(top)
    out = []
    for i, (votes, rf, rt) in enumerate(top[:cap]):
        out.append({
            "id": f"tsk-{i:05d}",
            "source": "tsk",
            "query": PASSAGES[rf],
            "query_ref": rf,
            "positive_refs": [rt],
        })
    stats["tsk"] = len(out)
    stats["tsk_pool_votes_ge_20"] = len(rows)
    return out


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    from collections import defaultdict
    stats = defaultdict(int)
    rows = []
    rows += build_spurgeon(stats)
    rows += build_nave(stats)
    rows += build_tsk(stats)
    with (OUT / "passages.jsonl").open("w") as f:
        for ref in sorted(PASSAGES):
            f.write(json.dumps({"ref": ref, "text": PASSAGES[ref]}) + "\n")
    with (OUT / "train_raw.jsonl").open("w") as f:
        for r in rows:
            f.write(json.dumps(r) + "\n")
    stats["total_queries"] = len(rows)
    stats["total_passages"] = len(PASSAGES)
    (OUT / "build_stats.json").write_text(json.dumps(dict(stats), indent=1))
    print(json.dumps(stats, indent=1))


if __name__ == "__main__":
    main()
