#!/usr/bin/env python3
"""Resolve every golden-set v3 echo and hard negative to concrete chunk IDs.

Bible echoes resolve by citation, exactly as v2. G01–G50 author echoes reuse the
v2 hand anchors (imported from resolve_anchors). G51–G200 author echoes resolve
from the `<!-- verified: "phrase" in corpus/.../file.txt -->` comments embedded
in golden-set-v3.md: the comment's phrase is searched in the chunks of the work
named by the comment's file (work_id = file basename minus .txt). Anything that
cannot resolve is reported, never silently dropped.

Outputs scripts/bakeoff-v2/anchors_v3.json and prints an audit report.
"""
import json, os, re, sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from golden import parse_golden, ROOT
import resolve_anchors as v2

# The rebuilt chunk corpus (104,692 chunks, incl. the six works fetched in
# PRs #105/#106) currently lives in the resonance-gs worktree; the main clone's
# corpus/chunks_v3.jsonl is the older Nov 23 build without those works. Until
# the rebuild is promoted, point RESONANCE_CHUNKS at the rebuilt file.
if os.environ.get("RESONANCE_CHUNKS"):
    v2.CHUNKS = Path(os.environ["RESONANCE_CHUNKS"])

GOLDEN_V3 = ROOT / "docs/resonance/golden-set-v3.md"
OUT = Path(__file__).parent / "anchors_v3.json"

VERIFIED = re.compile(r'<!-- verified: "(.*?)" in corpus/staging_v4_clean/\S+?/([^/\s]+)\.txt -->')

# v3 waivers: echoes whose works are in the clean corpus but absent from the
# current chunk build (the gs rebuild). Excluded from recall denominators until
# the chunk rebuild is promoted; the echoes themselves stay in the set.
WAIVED_V3 = {
    ("G94", 2): "Chrysostom, On the Priesthood: in the clean corpus but not in the current chunk build",
    ("G109", 2): "Teresa of Avila, Life: in the clean corpus but not in the current chunk build",
}
WAIVED_ALL = {**v2.WAIVED, **WAIVED_V3}


def verified_comments():
    """entry_id -> ordered [(phrase, work_id)] from the v3 file's comments."""
    text = GOLDEN_V3.read_text()
    out = {}
    for block in re.split(r"\n### ", text)[1:]:
        head = block.splitlines()[0].strip()
        gid = head.split(" — ")[0].strip()
        if not re.fullmatch(r"G\d+", gid):
            continue
        out[gid] = [(m.group(1), m.group(2)) for m in VERIFIED.finditer(block)]
    return out


def resolve_author_v3(phrase, work, by_work):
    chunks = by_work.get(work)
    if not chunks:
        return None, f"work {work} has no chunks"
    p = v2.norm(phrase)
    hits = [c["chunk_id"] for c in chunks if p in v2.norm(c["text"])]
    if not hits:
        return None, f"phrase not found in {work}: {phrase[:60]}"
    return hits, None


def main():
    entries = parse_golden(GOLDEN_V3)
    comments = verified_comments()
    rows, bible, by_work = v2.load_chunks()
    idx = v2.bible_index(bible)
    out, problems = {}, []
    for e in entries:
        rec = {"echoes": [], "negative": None}
        cursor = 0  # position in this entry's verified comments (author echoes only)
        for i, line in enumerate(e["echoes"]):
            key = (e["id"], i)
            if key in WAIVED_ALL:
                rec["echoes"].append({"line": line, "chunks": [], "waived": WAIVED_ALL[key]})
                if key in WAIVED_V3:
                    cursor += 1  # the waived echo's verified comment is accounted for
                continue
            if key in v2.HAND:
                a, err = v2.resolve_author(e["id"], i, line, by_work)
                hits = a or []
            else:
                b = v2.resolve_bible(line, idx)
                if b:
                    hits, err = b, None
                elif int(e["id"][1:]) >= 51:
                    if cursor >= len(comments.get(e["id"], [])):
                        hits, err = [], "no verified comment left for this author echo"
                    else:
                        phrase, work = comments[e["id"]][cursor]
                        cursor += 1
                        a, err = resolve_author_v3(phrase, work, by_work)
                        hits = a or []
                else:
                    a, err = v2.resolve_author(e["id"], i, line, by_work)
                    hits = a or []
            rec["echoes"].append({"line": line, "chunks": hits})
            if not hits:
                problems.append(f"{e['id']} echo[{i}]: {err or 'no bible citation'} :: {line[:90]}")
        if int(e["id"][1:]) >= 51 and cursor != len(comments.get(e["id"], [])):
            problems.append(f"{e['id']}: {len(comments[e['id']])} verified comments but {cursor} author echoes consumed them")
        if e["negative"]:
            nb = v2.resolve_bible(e["negative"], idx)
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
    print(f"entries {len(out)} | echoes resolved {ok_e}/{total_e} ({waived_e} waived with reasons) | negatives resolved {ok_n}/{total_n}")
    sizes = sorted((len(x["chunks"]) for v in out.values() for x in v["echoes"] if x["chunks"]), reverse=True)
    print("largest match sets:", sizes[:8])
    for p in problems:
        print("UNRESOLVED:", p)


if __name__ == "__main__":
    main()
