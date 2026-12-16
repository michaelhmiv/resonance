#!/usr/bin/env python3
"""Benchmark Gemini Decision 2 (OpenRouter /api/v1/decisions) on Resonance's 50-entry golden set.

Runs:
  1. Live Strict ZDR Probe on POST https://openrouter.ai/api/v1/decisions
     (`google/gemini-decision-2` with `provider: { data_collection: "deny", zdr: true }`).
  2. 50-entry golden-set head-to-head on `corpus/chunks_subset.jsonl` + shipped
     `corpus-packs-latest` 512d INT8 vectors:
       - Arm A: Local Voyage-4-Nano 512d vectors only (baseline)
       - Arm B: Local Vectors Top-100 (50 Bible + 50 Witness) -> Gemini Decision 2
       - Arm C: Parallel [Local Vectors Top-90 + DeepSeek Flash Canonical Recall]
                -> Gemini Decision 2 unified judge
       - Arm D: DeepSeek Flash Canonical Recall + vector backfill (reference)

Outputs:
  - decision2-golden-scorecard.md
  - decision2-golden-scorecard.json
"""
import argparse
import gzip
import json
import os
import re
import struct
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
import run_retriever as rr  # noqa: E402
from evaluate_and_pdf import evaluate_model, parse_golden_set, score_item_match  # noqa: E402

OPENROUTER_BASE = "https://openrouter.ai/api/v1"
DECISION_MODEL = "google/gemini-decision-2"
CANONICAL_MODEL = "~deepseek/deepseek-flash-latest"

DECISION_CRITERIA = [
    "0 - Unrelated or a shallow literal-keyword trap whose tone/posture contradicts the writer",
    "1 - Loose topical overlap without real emotional or spiritual resonance",
    "2 - Genuine thematic or pastoral echo that fits the writer's situation",
    "3 - Deep, piercing resonance with the writer's exact posture, metaphor, and spiritual need",
]

BOOK_ALIASES = {
    "psalm": "psalms",
    "ps": "psalms",
    "psa": "psalms",
    "song of songs": "song of solomon",
    "canticles": "song of solomon",
    "1 sam": "1 samuel",
    "2 sam": "2 samuel",
    "1 kgs": "1 kings",
    "2 kgs": "2 kings",
    "1 chr": "1 chronicles",
    "2 chr": "2 chronicles",
    "1 cor": "1 corinthians",
    "2 cor": "2 corinthians",
    "1 thess": "1 thessalonians",
    "2 thess": "2 thessalonians",
    "1 tim": "1 timothy",
    "2 tim": "2 timothy",
    "1 pet": "1 peter",
    "2 pet": "2 peter",
    "1 jn": "1 john",
    "2 jn": "2 john",
    "3 jn": "3 john",
    "gen": "genesis",
    "ex": "exodus",
    "exod": "exodus",
    "lev": "leviticus",
    "num": "numbers",
    "deut": "deuteronomy",
    "josh": "joshua",
    "judg": "judges",
    "neh": "nehemiah",
    "esth": "esther",
    "prov": "proverbs",
    "eccl": "ecclesiastes",
    "isa": "isaiah",
    "jer": "jeremiah",
    "lam": "lamentations",
    "ezek": "ezekiel",
    "dan": "daniel",
    "hos": "hosea",
    "hab": "habakkuk",
    "zech": "zechariah",
    "mal": "malachi",
    "matt": "matthew",
    "mk": "mark",
    "lk": "luke",
    "jn": "john",
    "rom": "romans",
    "gal": "galatians",
    "eph": "ephesians",
    "phil": "philippians",
    "col": "colossians",
    "heb": "hebrews",
    "jas": "james",
    "rev": "revelation",
}


def norm_book(raw: str) -> str:
    s = re.sub(r"[._-]+", " ", (raw or "").lower()).strip()
    s = re.sub(r"^web\s+", "", s).strip()
    s = re.sub(r"\s+", " ", s)
    return BOOK_ALIASES.get(s, s)


def parse_ref(raw: str):
    if not raw:
        return None
    s = re.sub(r"\s*\((?:WEB|KJV|ESV|NIV|ASV|NRSV|NKJV|NLT|NASB)\)\s*$", "", raw, flags=re.I)
    s = s.replace("\u2013", "-").replace("\u2014", "-").strip()
    m = re.match(r"^([1-3]?\s*[A-Za-z][A-Za-z.\s]+?)\s+(\d+)(?::(\d+)(?:\s*-\s*(\d+))?)?", s)
    if not m:
        return None
    book = norm_book(m.group(1))
    chap = int(m.group(2))
    v1 = int(m.group(3)) if m.group(3) else None
    v2 = int(m.group(4)) if m.group(4) else v1
    return (book, chap, v1, v2)


def bible_book_key(item: dict) -> str:
    ref = item.get("ref") or ""
    p = parse_ref(ref)
    if p:
        return p[0]
    return norm_book(item.get("work_id") or "")


def read_rvec(path: Path) -> np.ndarray:
    raw = path.read_bytes()
    _, _, _, dim, count, _ = struct.unpack_from("<4sBBHII", raw, 0)
    scales = np.frombuffer(raw, dtype="<f4", count=count, offset=16)
    q = np.frombuffer(raw, dtype=np.int8, count=count * dim, offset=16 + count * 4).reshape(count, dim)
    return q.astype(np.float32) * scales[:, None]


def or_post(api_key: str, endpoint: str, body: dict, strict_zdr: bool = True, timeout: int = 90):
    provider = {"data_collection": "deny", "zdr": True} if strict_zdr else {"data_collection": "deny"}
    payload = {**body}
    if "provider" not in payload:
        payload["provider"] = provider
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        f"{OPENROUTER_BASE}{endpoint}",
        data=data,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "HTTP-Referer": "https://resonance.app",
            "X-Title": "Resonance Gemini Decision 2 Benchmark",
        },
        method="POST",
    )
    t0 = time.perf_counter()
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8")
        ms = (time.perf_counter() - t0) * 1000.0
        return json.loads(raw), ms


def or_post_with_retry(api_key: str, endpoint: str, body: dict, strict_zdr: bool = True, retries: int = 4):
    last_err = None
    for attempt in range(retries):
        try:
            return or_post(api_key, endpoint, body, strict_zdr=strict_zdr)
        except urllib.error.HTTPError as e:
            err_body = ""
            try:
                err_body = e.read().decode("utf-8", errors="replace")[:400]
            except Exception:
                pass
            last_err = RuntimeError(f"HTTP {e.code}: {err_body}")
            if e.code in (402, 429, 500, 502, 503, 504) and attempt < retries - 1:
                time.sleep((8 if e.code == 402 else 3) * (2 ** attempt))
                continue
            raise last_err
        except Exception as e:
            last_err = e
            if attempt < retries - 1:
                time.sleep(3 * (2 ** attempt))
                continue
            raise last_err
    raise last_err


def run_zdr_probe(api_key: str) -> dict:
    probe_body = {
        "model": DECISION_MODEL,
        "state": 'Journal entry:\n"""I feel exhausted, hollow, and spiritually dry today, like I am going through the motions."""',
        "questions": {
            "ps42": {
                "type": "score",
                "instructions": (
                    'Candidate passage (Scripture: Psalms 42:1-5):\n'
                    '"As the deer pants for the water brooks, so my soul pants after you, God. '
                    'My soul thirsts for God, for the living God. My tears have been my food day and night."\n\n'
                    "Rate how deeply this passage resonates with the writer's emotional posture and spiritual need."
                ),
                "criteria": DECISION_CRITERIA,
            },
            "shallow": {
                "type": "score",
                "instructions": (
                    'Candidate passage (Scripture: Proverbs 25:25):\n'
                    '"Like cold water to a thirsty soul, so is good news from a far country."\n\n'
                    "Rate how deeply this passage resonates with the writer's emotional posture and spiritual need."
                ),
                "criteria": DECISION_CRITERIA,
            },
        },
    }

    result = {"strict_zdr": None, "deny_only": None, "use_strict_zdr": False}
    for mode, strict in [("strict_zdr", True), ("deny_only", False)]:
        try:
            res, ms = or_post(api_key, "/decisions", probe_body, strict_zdr=strict, timeout=45)
            ans = res.get("answers") or {}
            ps42_score = (ans.get("ps42") or {}).get("score")
            shallow_score = (ans.get("shallow") or {}).get("score")
            result[mode] = {
                "ok": ps42_score is not None and shallow_score is not None,
                "provider": res.get("provider"),
                "model": res.get("model"),
                "latency_ms": round(ms, 1),
                "usage": res.get("usage"),
                "ps42_score": ps42_score,
                "shallow_score": shallow_score,
                "ordered_correctly": (
                    ps42_score is not None
                    and shallow_score is not None
                    and float(ps42_score) > float(shallow_score)
                ),
            }
            if strict and result[mode]["ok"]:
                result["use_strict_zdr"] = True
                break
        except urllib.error.HTTPError as e:
            err_txt = ""
            try:
                err_txt = e.read().decode("utf-8", errors="replace")[:400]
            except Exception:
                pass
            result[mode] = {"ok": False, "status": e.code, "error": err_txt}
        except Exception as e:
            result[mode] = {"ok": False, "error": str(e)}
    return result


def apply_diversity_caps(candidates: list, max_picks: int = 5) -> list:
    """Addendum A diversity caps: max 2 per Bible book, max 2 per non-Scripture work."""
    picks = []
    seen_idx = set()
    book_counts = {}
    work_counts = {}
    for c in candidates:
        if len(picks) >= max_picks:
            break
        if c["idx"] in seen_idx:
            continue
        if c["source"] == "bible":
            bk = bible_book_key(c)
            if book_counts.get(bk, 0) >= 2:
                continue
            book_counts[bk] = book_counts.get(bk, 0) + 1
        else:
            wk = c["work_id"]
            if work_counts.get(wk, 0) >= 2:
                continue
            work_counts[wk] = work_counts.get(wk, 0) + 1
        seen_idx.add(c["idx"])
        picks.append(c)
    return picks


def score_pool_with_decision2(
    api_key: str,
    journal: str,
    candidates: list,
    strict_zdr: bool,
):
    questions = {}
    for i, c in enumerate(candidates):
        label = f"Scripture: {c['ref']}" if c["source"] == "bible" else f"Witness: {c['work_id'].split('__')[0]}"
        snippet = re.sub(r"\s+", " ", c["text"]).strip()[:380]
        questions[f"c_{i}"] = {
            "type": "score",
            "instructions": (
                f"Candidate ({label}):\n\"{snippet}\"\n\n"
                "Rate how deeply this passage resonates with the writer's underlying emotional posture, "
                "metaphor, and spiritual need in the journal entry. Reject shallow literal-keyword traps "
                "whose tone or direction contradicts the writer."
            ),
            "criteria": DECISION_CRITERIA,
        }

    body = {
        "model": DECISION_MODEL,
        "state": f"JOURNAL ENTRY:\n\"\"\"{journal.strip()[:2000]}\"\"\"",
        "questions": questions,
    }
    res, ms = or_post_with_retry(api_key, "/decisions", body, strict_zdr=strict_zdr)
    answers = res.get("answers") or {}
    usage = res.get("usage") or {}
    cost = float(usage.get("cost") or 0.0)
    if cost == 0.0 and usage.get("input_tokens"):
        cost = (float(usage["input_tokens"]) / 1_000_000.0) * 0.10

    scored = []
    for i, c in enumerate(candidates):
        ans = answers.get(f"c_{i}") or {}
        d_score = float(ans.get("score") or 0.0)
        probs = ans.get("probabilities") or {}
        p_resonate = float(probs.get("2", 0.0)) + float(probs.get("3", 0.0))
        scored.append({**c, "decision_score": d_score, "p_resonate": p_resonate})
    scored.sort(key=lambda x: (-x["decision_score"], -x["score"]))
    return scored, ms, cost, res.get("provider")


def call_canonical_recall(api_key: str, journal: str, catalog_lines: str):
    sys_prompt = (
        "You are a deeply learned, restrained spiritual librarian with encyclopedic knowledge of "
        "Christian Scripture (66-book Protestant canon, World English Bible) and classic Christian literature.\n"
        "Given a personal journal entry, your ONLY job is to identify passages that resonate with the "
        "DEEP HUMAN ESSENCE, METAPHOR, EMOTIONAL POSTURE, and SPIRITUAL NEED beneath the surface words.\n"
        "STRICT RULES:\n"
        "1. NEVER pick shallow literal-keyword matches whose tone or posture contradicts the writer.\n"
        "2. For Scripture, return up to 5 specific, real chapter-and-verse references (e.g. 'Psalms 42:1-5', "
        "'1 Kings 19:4-12', 'Luke 15:11-32') from DIFFERENT Bible books (max 1 per book). Only cite references you are confident exist.\n"
        "3. For classic witnesses, pick up to 4 works ONLY from the installed work_id catalog below, paired with "
        "a concise conceptual theme phrase (6-14 words) to locate the best verbatim passage inside that work.\n"
        '4. Return STRICTLY valid JSON (no commentary, no prose advice) with schema:\n'
        '{"bible_refs": ["Book Chapter:Start-End", ...], "witness_targets": [{"work_id": "...", "theme_query": "..."}]}'
        f"\n\nINSTALLED CLASSIC WORKS CATALOG:\n{catalog_lines}"
    )
    body = {
        "model": CANONICAL_MODEL,
        "temperature": 0.1,
        "max_tokens": 900,
        "reasoning": {"enabled": False},
        "response_format": {"type": "json_object"},
        "usage": {"include": True},
        "messages": [
            {"role": "system", "content": sys_prompt},
            {"role": "user", "content": f'Journal entry:\n"""{journal.strip()[:2000]}"""'},
        ],
    }
    res, ms = or_post_with_retry(api_key, "/chat/completions", body, strict_zdr=True)
    content = (res.get("choices") or [{}])[0].get("message", {}).get("content") or "{}"
    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", content.strip(), flags=re.I)
    try:
        parsed = json.loads(cleaned)
    except Exception:
        m = re.search(r"\{.*\}", cleaned, flags=re.S)
        parsed = json.loads(m.group(0)) if m else {}
    usage = res.get("usage") or {}
    cost = float(usage.get("cost") or 0.0)
    return (
        parsed.get("bible_refs") or [],
        parsed.get("witness_targets") or [],
        ms,
        cost,
    )


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--packs-dir", default="/tmp/packs")
    ap.add_argument("--pool", default="corpus/chunks_subset.jsonl")
    ap.add_argument("--workers", type=int, default=6)
    ap.add_argument("--out-json", default="decision2-golden-scorecard.json")
    ap.add_argument("--out-md", default="decision2-golden-scorecard.md")
    args = ap.parse_args()

    api_key = os.environ.get("OPENROUTER_API_KEY", "").strip()
    if not api_key:
        raise SystemExit("OPENROUTER_API_KEY is required")

    print("=== TEST 1: Live OpenRouter Decisions API Strict ZDR Probe ===", flush=True)
    zdr_probe = run_zdr_probe(api_key)
    print(json.dumps(zdr_probe, indent=2), flush=True)

    use_strict_zdr = zdr_probe["use_strict_zdr"]
    if not use_strict_zdr and not (zdr_probe.get("deny_only") or {}).get("ok"):
        raise SystemExit("Gemini Decision 2 probe failed under both strict ZDR and data_collection: deny!")

    print("\n=== TEST 2: Loading 50 Golden Entries & Shipped 512d INT8 Packs ===", flush=True)
    golden = parse_golden_set()
    queries = rr.golden_queries()
    pool = [json.loads(l) for l in Path(args.pool).open(encoding="utf-8")]
    bible_idx = np.array([i for i, p in enumerate(pool) if p["source"] == "bible"], dtype=np.int32)
    witness_idx = np.array([i for i, p in enumerate(pool) if p["source"] != "bible"], dtype=np.int32)

    packs = Path(args.packs_dir)
    manifest = json.loads((packs / "packs-manifest.json").read_text(encoding="utf-8"))
    lookup = {}

    def ingest(wid, pf: Path, vf: Path):
        if not pf.exists() or not vf.exists():
            return
        vecs = read_rvec(vf)
        with gzip.open(pf, "rt", encoding="utf-8") as gz:
            for idx, line in enumerate(gz):
                if idx >= vecs.shape[0]:
                    break
                row = json.loads(line)
                lookup[(wid, (row.get("text") or "").strip()[:180])] = vecs[idx]

    for pk in manifest.get("packs") or []:
        if pk.get("kind") == "bible":
            ingest("web", packs / f"{pk['id']}.passages.jsonl.gz", packs / f"{pk['id']}.vectors.rvec")
    for w in manifest.get("works") or []:
        ingest(w["id"], packs / f"work_{w['slug']}.passages.jsonl.gz", packs / f"work_{w['slug']}.vectors.rvec")

    tok, sess, cfg = rr.load("voyage-4-nano")
    emb = np.zeros((len(pool), 512), dtype=np.float32)
    miss = []
    for i, p in enumerate(pool):
        v = lookup.get((p["work_id"], (p.get("text") or "").strip()[:180]))
        if v is not None:
            emb[i] = v
        else:
            miss.append(i)
    if miss:
        mf = rr.embed_texts(tok, sess, cfg, [rr.format_doc("voyage-4-nano", pool[i]) for i in miss])[:, :512]
        mf /= np.maximum(np.linalg.norm(mf, axis=1, keepdims=True), 1e-12)
        for j, oi in enumerate(miss):
            emb[oi] = mf[j]

    q_texts = [f"Represent the query for retrieving supporting documents: {q['journal']}" for q in queries]
    q_vecs = rr.embed_texts(tok, sess, cfg, q_texts)[:, :512]
    q_vecs /= np.maximum(np.linalg.norm(q_vecs, axis=1, keepdims=True), 1e-12)
    sims = q_vecs @ emb.T

    bible_by_bc = {}
    witness_by_work = {}
    work_catalog = {}
    for i, p in enumerate(pool):
        if p["source"] == "bible":
            pr = parse_ref(p.get("chunk_id") or "")
            if pr:
                bible_by_bc.setdefault((pr[0], pr[1]), []).append((i, pr[2], pr[3]))
        else:
            wid = p["work_id"]
            witness_by_work.setdefault(wid, []).append(i)
            if wid not in work_catalog:
                work_catalog[wid] = wid

    catalog_lines = "\n".join(f"- {wid}" for wid in sorted(work_catalog.keys())[:120])

    def make_c(j: int, s: float) -> dict:
        p = pool[j]
        return {
            "idx": int(j),
            "score": float(s),
            "work_id": p["work_id"],
            "source": p["source"],
            "ref": p["chunk_id"] if p["source"] == "bible" else None,
            "text": p["text"][:420],
        }

    def resolve_canonical(qi: int, bible_refs: list, witness_targets: list) -> list:
        resolved = []
        seen = set()
        for ref in bible_refs:
            pr = parse_ref(ref)
            if not pr:
                continue
            cands = bible_by_bc.get((pr[0], pr[1])) or []
            if not cands:
                continue
            best_i = None
            best_key = (-1, -999.0)
            for idx_i, vs, ve in cands:
                if idx_i in seen:
                    continue
                ov = 0
                if pr[2] is not None and vs is not None:
                    rs, re_ = pr[2], pr[3] or pr[2]
                    cs, ce = vs, ve or vs
                    ov = max(0, min(re_, ce) - max(rs, cs) + 1)
                key = (ov, float(sims[qi, idx_i]))
                if key > best_key:
                    best_key = key
                    best_i = idx_i
            if best_i is not None:
                seen.add(best_i)
                resolved.append(make_c(best_i, max(float(sims[qi, best_i]), 0.88)))

        valid_wt = [
            t for t in witness_targets
            if isinstance(t, dict) and t.get("work_id") in witness_by_work and t.get("theme_query")
        ][:4]
        if valid_wt:
            t_texts = [f"Represent the query for retrieving supporting documents: {t['theme_query']}" for t in valid_wt]
            t_vecs = rr.embed_texts(tok, sess, cfg, t_texts)[:, :512]
            t_vecs /= np.maximum(np.linalg.norm(t_vecs, axis=1, keepdims=True), 1e-12)
            for ti, t in enumerate(valid_wt):
                idxs = np.array(witness_by_work[t["work_id"]], dtype=np.int32)
                w_sims = t_vecs[ti] @ emb[idxs].T
                best_pos = int(np.argmax(w_sims))
                best_i = int(idxs[best_pos])
                if best_i not in seen:
                    seen.add(best_i)
                    resolved.append(make_c(best_i, float(w_sims[best_pos])))
        return resolved

    arm_a_res = []
    top100_pools = []
    for qi, q in enumerate(queries):
        b_top = bible_idx[np.argsort(-sims[qi, bible_idx])[:50]]
        w_top = witness_idx[np.argsort(-sims[qi, witness_idx])[:50]]
        pool_100 = [make_c(int(j), float(sims[qi, j])) for j in b_top] + [
            make_c(int(j), float(sims[qi, j])) for j in w_top
        ]
        top100_pools.append(pool_100)
        merged_a = sorted(pool_100, key=lambda x: -x["score"])
        arm_a_res.append({"id": q["id"], "journal": q["journal"], "picks": apply_diversity_caps(merged_a, 5)})

    g_by_id = {g["id"]: g for g in golden}
    r100_bib, r100_any = 0, 0
    for qi, q in enumerate(queries):
        g = g_by_id[q["id"]]
        sl = top100_pools[qi]
        rh = any(score_item_match(it, g)[0] for it in sl)
        ch = any(score_item_match(it, g)[1] for it in sl)
        ah = any(score_item_match(it, g)[2] for it in sl)
        r100_bib += int(rh)
        r100_any += int(rh or ch or ah)
    print(f"Local Voyage-4-Nano Recall@100: ExactBible={r100_bib}/50 | AnyEcho={r100_any}/50", flush=True)

    print("\nRunning Arm B: Local Vectors Top-100 -> Gemini Decision 2...", flush=True)
    arm_b_res = [None] * len(queries)
    arm_b_lat, arm_b_cost = [], 0.0
    arm_b_providers = set()

    def run_b(qi):
        scored, ms, cost, prov = score_pool_with_decision2(
            api_key, queries[qi]["journal"], top100_pools[qi], strict_zdr=use_strict_zdr
        )
        picks = apply_diversity_caps(scored, 5)
        return qi, {"id": queries[qi]["id"], "journal": queries[qi]["journal"], "picks": picks}, ms, cost, prov

    with ThreadPoolExecutor(max_workers=args.workers) as ex:
        futs = [ex.submit(run_b, i) for i in range(len(queries))]
        for f in as_completed(futs):
            qi, row, ms, cost, prov = f.result()
            arm_b_res[qi] = row
            arm_b_lat.append(ms)
            arm_b_cost += cost
            if prov:
                arm_b_providers.add(prov)

    print("Running DeepSeek Flash Canonical Recall for Arms C & D...", flush=True)
    canon_data = [None] * len(queries)
    canon_lat, canon_cost = [], 0.0

    def run_canon(qi):
        brefs, wts, ms, cost = call_canonical_recall(api_key, queries[qi]["journal"], catalog_lines)
        return qi, brefs, wts, ms, cost

    with ThreadPoolExecutor(max_workers=args.workers) as ex:
        futs = [ex.submit(run_canon, i) for i in range(len(queries))]
        for f in as_completed(futs):
            qi, brefs, wts, ms, cost = f.result()
            canon_data[qi] = (brefs, wts)
            canon_lat.append(ms)
            canon_cost += cost

    canon_resolved = []
    arm_d_res = []
    for qi, q in enumerate(queries):
        brefs, wts = canon_data[qi]
        res_items = resolve_canonical(qi, brefs, wts)
        canon_resolved.append(res_items)
        combined_d = res_items + sorted(top100_pools[qi], key=lambda x: -x["score"])
        arm_d_res.append({"id": q["id"], "journal": q["journal"], "picks": apply_diversity_caps(combined_d, 5)})

    print("Running Arm C: Parallel [Local Top-90 + Canonical Recall] -> Gemini Decision 2...", flush=True)
    arm_c_res = [None] * len(queries)
    arm_c_lat, arm_c_cost = [], 0.0

    def run_c(qi):
        seen = set()
        merged = []
        for it in canon_resolved[qi]:
            if it["idx"] not in seen:
                seen.add(it["idx"])
                merged.append(it)
        b_pool = [c for c in top100_pools[qi] if c["source"] == "bible"][:45]
        w_pool = [c for c in top100_pools[qi] if c["source"] != "bible"][:45]
        for it in b_pool + w_pool:
            if it["idx"] not in seen:
                seen.add(it["idx"])
                merged.append(it)
        scored, ms, cost, _ = score_pool_with_decision2(
            api_key, queries[qi]["journal"], merged, strict_zdr=use_strict_zdr
        )
        picks = apply_diversity_caps(scored, 5)
        return qi, {"id": queries[qi]["id"], "journal": queries[qi]["journal"], "picks": picks}, ms, cost

    with ThreadPoolExecutor(max_workers=args.workers) as ex:
        futs = [ex.submit(run_c, i) for i in range(len(queries))]
        for f in as_completed(futs):
            qi, row, ms, cost = f.result()
            arm_c_res[qi] = row
            arm_c_lat.append(ms)
            arm_c_cost += cost

    ev_a = evaluate_model("Arm A: Local Voyage-4-Nano 512d Only", arm_a_res, golden)
    ev_b = evaluate_model("Arm B: Local Top-100 -> Gemini Decision 2", arm_b_res, golden)
    ev_c = evaluate_model("Arm C: Parallel [Local Top-90 + DeepSeek Canonical] -> Gemini Decision 2", arm_c_res, golden)
    ev_d = evaluate_model("Arm D: DeepSeek Canonical Recall + Local Backfill (Ref)", arm_d_res, golden)

    avg_b_ms = sum(arm_b_lat) / max(len(arm_b_lat), 1)
    avg_c_dec_ms = sum(arm_c_lat) / max(len(arm_c_lat), 1)
    avg_canon_ms = sum(canon_lat) / max(len(canon_lat), 1)

    def row_md(name, ev, lat_str, cost_entry):
        return (
            f"| {name} | {ev['exact_bible_ref_top5']}/50 | {ev['bible_chapter_top5']}/50 | "
            f"{ev['expected_author_top5']}/50 | **{ev['any_expected_echo_top5']}/50** | "
            f"{ev['scripture_top5']}/50 | {ev['max_hub_top5']}x | "
            f"{len(ev['hard_negative_violations'])} | {ev['g09'].get('has_job_bitterness')} | "
            f"{lat_str} | {cost_entry} |"
        )

    zdr_status = (
        f"PASS (`provider={zdr_probe['strict_zdr'].get('provider')}`, "
        f"`{zdr_probe['strict_zdr'].get('latency_ms')} ms`, "
        f"Ps42={zdr_probe['strict_zdr'].get('ps42_score')} vs Shallow={zdr_probe['strict_zdr'].get('shallow_score')})"
        if use_strict_zdr
        else f"FAIL (`{zdr_probe['strict_zdr']}` — fell back to `data_collection: deny`: `{zdr_probe['deny_only']}`)"
    )

    md_lines = [
        "## Gemini Decision 2 — Golden-Set & Strict ZDR Benchmark",
        "",
        f"- **Strict ZDR Probe (`provider: {{data_collection: 'deny', zdr: true}}`):** {zdr_status}",
        f"- **Local `Voyage-4-Nano` 512d Recall@100 Ceiling:** ExactBible={r100_bib}/50 | AnyEcho={r100_any}/50",
        f"- **Providers observed (Arm B):** {', '.join(sorted(arm_b_providers)) or 'n/a'}",
        "",
        "| Arm | ExactBible@5 | Chap@5 | Author@5 | **AnyEcho@5** | Scripture@5 | MaxHub | HardNeg | G09 Job? | Avg Latency | Est. Cost / Entry |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|",
        row_md("Arm A: Local Voyage-4-Nano 512d Only", ev_a, "<50 ms", "$0.00000"),
        row_md(
            "Arm B: Local Top-100 -> Gemini Decision 2",
            ev_b,
            f"{avg_b_ms:.0f} ms",
            f"${arm_b_cost / len(queries):.5f}",
        ),
        row_md(
            "Arm C: [Local Top-90 + DeepSeek Canonical] -> Decision 2",
            ev_c,
            f"{avg_canon_ms + avg_c_dec_ms:.0f} ms",
            f"${(canon_cost + arm_c_cost) / len(queries):.5f}",
        ),
        row_md(
            "Arm D: DeepSeek Canonical Recall + Local Backfill",
            ev_d,
            f"{avg_canon_ms:.0f} ms",
            f"${canon_cost / len(queries):.5f}",
        ),
        "",
        f"**Total benchmark OpenRouter spend:** `${arm_b_cost + arm_c_cost + canon_cost:.4f}` "
        f"(Arm B `${arm_b_cost:.4f}`, Arm C `${arm_c_cost:.4f}`, Canonical Recall `${canon_cost:.4f}`).",
    ]
    md = "\n".join(md_lines) + "\n"
    print("\n" + md, flush=True)

    Path(args.out_md).write_text(md, encoding="utf-8")
    Path(args.out_json).write_text(
        json.dumps(
            {
                "zdr_probe": zdr_probe,
                "recall100": {"exact_bible": r100_bib, "any_echo": r100_any},
                "arms": {
                    "arm_a": {"eval": ev_a},
                    "arm_b": {
                        "eval": ev_b,
                        "avg_latency_ms": round(avg_b_ms, 1),
                        "total_cost_usd": round(arm_b_cost, 6),
                        "providers": sorted(arm_b_providers),
                    },
                    "arm_c": {
                        "eval": ev_c,
                        "avg_decision_latency_ms": round(avg_c_dec_ms, 1),
                        "avg_canonical_latency_ms": round(avg_canon_ms, 1),
                        "total_cost_usd": round(canon_cost + arm_c_cost, 6),
                    },
                    "arm_d": {
                        "eval": ev_d,
                        "avg_latency_ms": round(avg_canon_ms, 1),
                        "total_cost_usd": round(canon_cost, 6),
                    },
                },
            },
            indent=2,
        ),
        encoding="utf-8",
    )


if __name__ == "__main__":
    main()
