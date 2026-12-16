#!/usr/bin/env python3
"""3-in-1 Architecture Probe for Resonance (PR #145).

Runs three focused, low-cost probes under strict ZDR:
  1. OpenRouter `/api/v1/decisions` Multimodal Payload Probe (PNG image, WAV audio, PDF)
     to verify what multimodal blocks OpenRouter actually forwards to `google/gemini-decision-2`.
  2. Optimized Gemini Decision 2 (Top-30 + rubric once in shared `state`) on the 50-entry
     golden set + Silence Calibration on 10 mundane entries vs. DeepSeek Flash.
  3. DeepSeek Flash Arm F3 (Parallel 2-Track) + Local Hub-Cooldown Sweep (No cap, Cap <= 3x,
     Cap <= 2x, Soft decay) to verify whether local SQLite cooldown crushes MaxHub (14x -> <=5x)
     without hurting AnyEcho@5.
"""
import argparse
import base64
import gzip
import io
import json
import math
import os
import re
import struct
import sys
import time
import urllib.error
import urllib.request
import wave
import zlib
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
import bench_deepseek_selector as bds  # noqa: E402
import bench_gemini_decision2 as bd2  # noqa: E402
import run_retriever as rr  # noqa: E402
from evaluate_and_pdf import evaluate_model, parse_golden_set  # noqa: E402

DECISION_MODEL = "google/gemini-decision-2"
SHORT_CRITERIA = ["0", "1", "2", "3"]
RUBRIC_BLOCK = (
    "SCORING RUBRIC (0-3):\n"
    "0 = Unrelated or shallow literal-keyword trap whose tone contradicts the writer\n"
    "1 = Loose topical overlap without real emotional or spiritual resonance\n"
    "2 = Genuine thematic or pastoral echo fitting the writer's situation\n"
    "3 = Deep, piercing resonance with the writer's exact posture, metaphor, and spiritual need"
)

MUNDANE_ENTRIES = [
    {"id": "M01", "journal": "Pick up milk, eggs, paper towels, dish soap, and dog food from Costco after work."},
    {"id": "M02", "journal": "Renew car registration before Friday. Oil change due at 65,000 miles, check tire pressure."},
    {"id": "M03", "journal": "Wi-Fi router kept dropping on 5GHz. Rebooted modem and switched channel from auto to 36."},
    {"id": "M04", "journal": "Staff meeting moved to 2:30 PM in Conference Room B. Remember to bring the Q3 budget spreadsheet."},
    {"id": "M05", "journal": "Flight AA 1482 departs at 7:15 AM from Gate C12, confirmation code K7Q4M9."},
    {"id": "M06", "journal": "Need to buy 2x4 lumber, wood glue, 3-inch deck screws, and 120-grit sandpaper at Lowe's."},
    {"id": "M07", "journal": "Dentist cleaning confirmed for Tuesday at 10:00 AM. Update insurance card before check-in."},
    {"id": "M08", "journal": "Chicken marinade: olive oil, lemon juice, garlic powder, smoked paprika, salt, pepper. Bake 400F 25 min."},
    {"id": "M09", "journal": "Submit expense report for the Austin trip: hotel $214, Uber $38, airport parking $45."},
    {"id": "M10", "journal": "Trash pickup moved to Thursday because of the holiday. Put recycling bin out Wednesday night."},
]


def _png_chunk(tag: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(tag + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)


def make_sunrise_png(w: int = 64, h: int = 64) -> bytes:
    raw = bytearray()
    for y in range(h):
        raw.append(0)
        t = y / max(h - 1, 1)
        r = int(255 * (1.0 - 0.15 * t))
        g = int(120 + 115 * (1.0 - t))
        b = int(40 + 60 * (1.0 - t))
        for _ in range(w):
            raw.extend((r, g, b))
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    idat = zlib.compress(bytes(raw), level=6)
    return b"\x89PNG\r\n\x1a\n" + _png_chunk(b"IHDR", ihdr) + _png_chunk(b"IDAT", idat) + _png_chunk(b"IEND", b"")


def make_tone_wav(seconds: float = 1.0, rate: int = 16000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        frames = bytearray()
        for i in range(int(seconds * rate)):
            val = int(8000 * math.sin(2.0 * math.pi * 440.0 * i / rate))
            frames.extend(struct.pack("<h", val))
        wf.writeframes(bytes(frames))
    return buf.getvalue()


def make_sample_pdf() -> bytes:
    stream = b"BT /F1 12 Tf 50 720 Td (Psalm 42: As the deer pants for water brooks, so my soul pants for you, God.) Tj ET"
    objs = [
        b"1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
        b"2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
        b"3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj\n",
        b"4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
        f"5 0 obj << /Length {len(stream)} >> stream\n".encode("ascii") + stream + b"\nendstream endobj\n",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for obj in objs:
        offsets.append(len(out))
        out.extend(obj)
    xref_pos = len(out)
    out.extend(f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode("ascii"))
    for off in offsets[1:]:
        out.extend(f"{off:010d} 00000 n \n".encode("ascii"))
    out.extend(
        f"trailer << /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("ascii")
    )
    return bytes(out)


def run_multimodal_probes(api_key: str) -> dict:
    png_b64 = base64.b64encode(make_sunrise_png()).decode("ascii")
    wav_b64 = base64.b64encode(make_tone_wav()).decode("ascii")
    pdf_b64 = base64.b64encode(make_sample_pdf()).decode("ascii")

    probes = {
        "image_state_array": {
            "model": DECISION_MODEL,
            "state": [
                {"type": "text", "text": "Diary photo attachment:"},
                {"type": "image_url", "image_url": {"url": f"data:image/png;base64,{png_b64}"}},
            ],
            "questions": {
                "warm_colors": {"type": "noul", "instructions": "Does this image show warm orange/gold sunrise-like colors?"},
                "spreadsheet": {"type": "noul", "instructions": "Is this image a spreadsheet or dense table of numbers?"},
            },
        },
        "audio_state_array": {
            "model": DECISION_MODEL,
            "state": [
                {"type": "text", "text": "Diary voice memo attachment:"},
                {"type": "input_audio", "input_audio": {"data": wav_b64, "format": "wav"}},
            ],
            "questions": {
                "has_speech": {"type": "noul", "instructions": "Does this audio contain human spoken words?"},
                "is_tone": {"type": "noul", "instructions": "Is this audio a steady musical tone or beep rather than speech?"},
            },
        },
        "pdf_state_array": {
            "model": DECISION_MODEL,
            "state": [
                {"type": "text", "text": "Personal library PDF attachment:"},
                {"type": "file", "file": {"filename": "psalm42.pdf", "file_data": f"data:application/pdf;base64,{pdf_b64}"}},
            ],
            "questions": {
                "mentions_psalm42": {"type": "noul", "instructions": "Does this PDF mention Psalm 42 or a deer panting for water?"},
                "is_invoice": {"type": "noul", "instructions": "Is this PDF a commercial invoice or tax form?"},
            },
        },
    }

    results = {}
    for name, body in probes.items():
        try:
            res, ms = bd2.or_post(api_key, "/decisions", body, strict_zdr=True, timeout=45)
            ans = res.get("answers") or {}
            results[name] = {
                "ok": len(ans) > 0,
                "status": 200,
                "latency_ms": round(ms, 1),
                "provider": res.get("provider"),
                "usage": res.get("usage"),
                "answers": ans,
            }
        except urllib.error.HTTPError as e:
            err = ""
            try:
                err = e.read().decode("utf-8", errors="replace")[:300]
            except Exception:
                pass
            results[name] = {"ok": False, "status": e.code, "error": err}
        except Exception as e:
            results[name] = {"ok": False, "status": None, "error": str(e)[:300]}
    return results


def score_optimized_decision2(api_key: str, journal: str, candidates: list):
    questions = {
        "has_spiritual_need": {
            "type": "noul",
            "instructions": (
                "Does this journal entry express a genuine emotional, moral, relational, or spiritual "
                "reflection/need where a Scripture or classic Christian passage would feel fitting—as "
                "opposed to a purely mundane errand, shopping list, or logistics reminder?"
            ),
        }
    }
    for i, c in enumerate(candidates):
        label = f"Scripture {c['ref']}" if c["source"] == "bible" else f"Witness {c['work_id'].split('__')[0]}"
        snippet = re.sub(r"\s+", " ", c["text"]).strip()[:340]
        questions[f"c_{i}"] = {
            "type": "score",
            "instructions": f"({label}): \"{snippet}\" — Score 0-3 per rubric.",
            "criteria": SHORT_CRITERIA,
        }

    body = {
        "model": DECISION_MODEL,
        "state": f"JOURNAL ENTRY:\n\"\"\"{journal.strip()[:2000]}\"\"\"\n\n{RUBRIC_BLOCK}",
        "questions": questions,
    }
    res, ms = bd2.or_post_with_retry(api_key, "/decisions", body, strict_zdr=True)
    answers = res.get("answers") or {}
    usage = res.get("usage") or {}
    cost = float(usage.get("cost") or 0.0)
    in_toks = int(usage.get("input_tokens") or usage.get("prompt_tokens") or 0)
    if cost == 0.0 and in_toks:
        cost = (in_toks / 1_000_000.0) * 0.10

    need_ans = answers.get("has_spiritual_need") or {}
    # OpenRouter/Decisions API returns boolean answer + probability/confidence
    need_prob = float(
        need_ans.get("probability")
        or (need_ans.get("probabilities") or {}).get("true")
        or (need_ans.get("probabilities") or {}).get("yes")
        or (1.0 if need_ans.get("answer") in (True, "true", "yes") else 0.0)
    )
    need_val = need_ans.get("answer")
    need_conf = float(need_ans.get("confidence") or 0.0)

    scored = []
    for i, c in enumerate(candidates):
        ans = answers.get(f"c_{i}") or {}
        d_score = float(ans.get("score") or 0.0)
        d_conf = float(ans.get("confidence") or 0.0)
        scored.append({**c, "decision_score": d_score, "decision_conf": d_conf})
    scored.sort(key=lambda x: (-x["decision_score"], -x["score"]))
    return scored, {
        "need_answer": need_val,
        "need_prob": need_prob,
        "need_conf": need_conf,
        "top_score": scored[0]["decision_score"] if scored else 0.0,
        "top_conf": scored[0]["decision_conf"] if scored else 0.0,
    }, ms, cost, in_toks, res.get("provider")


def call_deepseek_silence_check(api_key: str, journal: str, candidates: list):
    lines = []
    for i, c in enumerate(candidates):
        label = f"Scripture {c['ref']}" if c["source"] == "bible" else f"Witness {c['work_id']}"
        snippet = re.sub(r"\s+", " ", c["text"]).strip()[:240]
        lines.append(f"[{i}] ({label}) {snippet}")
    sys_prompt = (
        "You are a restrained spiritual librarian. Decide whether this journal entry expresses a genuine "
        "emotional, moral, relational, or spiritual reflection/need where a Scripture or classic Christian "
        "passage would feel fitting.\n"
        "If the entry is purely mundane logistics (groceries, errands, flights, receipts, tech troubleshooting, "
        "recipes, scheduling) with no emotional or spiritual weight, you MUST stay silent.\n"
        'Return STRICTLY valid JSON: {"silent": true/false, "ranked_ids": [int, ...]} '
        "(empty ranked_ids if silent=true, otherwise top 5 candidate indices)."
    )
    msgs = [
        {"role": "system", "content": sys_prompt},
        {"role": "user", "content": f'ENTRY:\n"""{journal.strip()[:1500]}"""\n\nCANDIDATES:\n' + "\n".join(lines)},
    ]
    res, ms = bds.or_chat_retry(api_key, msgs)
    parsed = bds.parse_json_obj(res)
    silent = bool(parsed.get("silent")) or len(parsed.get("ranked_ids") or []) == 0
    cost = float((res.get("usage") or {}).get("cost") or 0.0)
    return silent, ms, cost


def eval_f3_with_cooldown(queries, golden, canon_resolved, witness_ordered, mode: str):
    """Apply local SQLite-style hub cooldown across the 50 sequential entries."""
    usage_counts = {}
    results = []
    for qi, q in enumerate(queries):
        canon_bible = [c for c in canon_resolved[qi] if c["source"] == "bible"]
        w_list = witness_ordered[qi]

        # Build interleaved pool (same base priority as Arm F3)
        base = []
        seen = set()
        for it in canon_bible[:3] + w_list[:3] + canon_resolved[qi] + w_list:
            if it["idx"] not in seen:
                seen.add(it["idx"])
                base.append(it)

        if mode == "none":
            ordered = base
        elif mode == "cap3":
            fresh = [c for c in base if usage_counts.get(c["idx"], 0) < 3]
            overflow = [c for c in base if usage_counts.get(c["idx"], 0) >= 3]
            ordered = fresh + overflow
        elif mode == "cap2":
            fresh = [c for c in base if usage_counts.get(c["idx"], 0) < 2]
            overflow = [c for c in base if usage_counts.get(c["idx"], 0) >= 2]
            ordered = fresh + overflow
        elif mode == "soft":
            scored = [(rank + 3.0 * usage_counts.get(c["idx"], 0), rank, c) for rank, c in enumerate(base)]
            scored.sort(key=lambda x: (x[0], x[1]))
            ordered = [c for _, _, c in scored]
        else:
            ordered = base

        picks = bd2.apply_diversity_caps(ordered, 5)
        for p in picks:
            usage_counts[p["idx"]] = usage_counts.get(p["idx"], 0) + 1
        results.append({"id": q["id"], "journal": q["journal"], "picks": picks})

    return evaluate_model(f"Arm F3 ({mode})", results, golden)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--packs-dir", default="/tmp/packs")
    ap.add_argument("--pool", default="corpus/chunks_subset.jsonl")
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--out-json", default="probe-3in1-scorecard.json")
    ap.add_argument("--out-md", default="probe-3in1-scorecard.md")
    args = ap.parse_args()

    api_key = os.environ.get("OPENROUTER_API_KEY", "").strip()
    if not api_key:
        raise SystemExit("OPENROUTER_API_KEY is required")

    print("=== PROBE 1: OpenRouter /api/v1/decisions Multimodal Payload Probe (Strict ZDR) ===", flush=True)
    mm_res = run_multimodal_probes(api_key)
    print(json.dumps(mm_res, indent=2), flush=True)

    print("\n=== Loading Golden Set & Local Voyage-4-Nano 512d Packs ===", flush=True)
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
        vecs = bd2.read_rvec(vf)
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

    all_texts = [f"Represent the query for retrieving supporting documents: {q['journal']}" for q in queries] + [
        f"Represent the query for retrieving supporting documents: {m['journal']}" for m in MUNDANE_ENTRIES
    ]
    all_vecs = rr.embed_texts(tok, sess, cfg, all_texts)[:, :512]
    all_vecs /= np.maximum(np.linalg.norm(all_vecs, axis=1, keepdims=True), 1e-12)
    sims = all_vecs[: len(queries)] @ emb.T
    m_sims = all_vecs[len(queries) :] @ emb.T

    bible_by_bc = {}
    witness_by_work = {}
    work_catalog = {}
    for i, p in enumerate(pool):
        if p["source"] == "bible":
            pr = bd2.parse_ref(p.get("chunk_id") or "")
            if pr:
                bible_by_bc.setdefault((pr[0], pr[1]), []).append((i, pr[2], pr[3]))
        else:
            wid = p["work_id"]
            witness_by_work.setdefault(wid, []).append(i)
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

    top30_pools = []
    witness30_pools = []
    for qi in range(len(queries)):
        b_top = bible_idx[np.argsort(-sims[qi, bible_idx])[:15]]
        w_top15 = witness_idx[np.argsort(-sims[qi, witness_idx])[:15]]
        w_top30 = witness_idx[np.argsort(-sims[qi, witness_idx])[:30]]
        top30_pools.append(
            [make_c(int(j), float(sims[qi, j])) for j in b_top]
            + [make_c(int(j), float(sims[qi, j])) for j in w_top15]
        )
        witness30_pools.append([make_c(int(j), float(sims[qi, j])) for j in w_top30])

    mundane_pools = []
    for mi in range(len(MUNDANE_ENTRIES)):
        b_top = bible_idx[np.argsort(-m_sims[mi, bible_idx])[:8]]
        w_top = witness_idx[np.argsort(-m_sims[mi, witness_idx])[:7]]
        mundane_pools.append(
            [make_c(int(j), float(m_sims[mi, j])) for j in b_top]
            + [make_c(int(j), float(m_sims[mi, j])) for j in w_top]
        )

    print("\n=== PROBE 2A: Optimized Gemini Decision 2 (Top-30 + Rubric-Once) on 50 Golden Entries ===", flush=True)
    d2_opt_res = [None] * len(queries)
    d2_meta = [None] * len(queries)
    d2_lat, d2_cost, d2_toks = [], 0.0, []

    def run_d2_opt(qi):
        scored, meta, ms, cost, toks, _ = score_optimized_decision2(api_key, queries[qi]["journal"], top30_pools[qi])
        return qi, {"id": queries[qi]["id"], "journal": queries[qi]["journal"], "picks": bd2.apply_diversity_caps(scored, 5)}, meta, ms, cost, toks

    with ThreadPoolExecutor(max_workers=args.workers) as ex:
        for f in as_completed([ex.submit(run_d2_opt, i) for i in range(len(queries))]):
            qi, row, meta, ms, cost, toks = f.result()
            d2_opt_res[qi] = row
            d2_meta[qi] = meta
            d2_lat.append(ms)
            d2_cost += cost
            d2_toks.append(toks)

    ev_d2_opt = evaluate_model("Optimized Gemini Decision 2 (Top-30, Rubric-Once)", d2_opt_res, golden)

    print("\n=== PROBE 2B: Silence Calibration (10 Mundane vs Golden) ===", flush=True)
    d2_m_meta = [None] * len(MUNDANE_ENTRIES)
    d2_m_cost = 0.0
    ds_m_silent = [False] * len(MUNDANE_ENTRIES)
    ds_g_silent = [False] * 20
    ds_sil_cost = 0.0

    def run_d2_m(mi):
        _, meta, _, cost, _, _ = score_optimized_decision2(api_key, MUNDANE_ENTRIES[mi]["journal"], mundane_pools[mi])
        return mi, meta, cost

    def run_ds_m(mi):
        sil, _, cost = call_deepseek_silence_check(api_key, MUNDANE_ENTRIES[mi]["journal"], mundane_pools[mi])
        return mi, sil, cost

    def run_ds_g(qi):
        sil, _, cost = call_deepseek_silence_check(api_key, queries[qi]["journal"], top30_pools[qi][:15])
        return qi, sil, cost

    with ThreadPoolExecutor(max_workers=args.workers) as ex:
        f_d2m = [ex.submit(run_d2_m, i) for i in range(len(MUNDANE_ENTRIES))]
        f_dsm = [ex.submit(run_ds_m, i) for i in range(len(MUNDANE_ENTRIES))]
        f_dsg = [ex.submit(run_ds_g, i) for i in range(20)]
        for f in as_completed(f_d2m):
            mi, meta, cost = f.result()
            d2_m_meta[mi] = meta
            d2_m_cost += cost
        for f in as_completed(f_dsm):
            mi, sil, cost = f.result()
            ds_m_silent[mi] = sil
            ds_sil_cost += cost
        for f in as_completed(f_dsg):
            qi, sil, cost = f.result()
            ds_g_silent[qi] = sil
            ds_sil_cost += cost

    d2_m_silent_noul = sum(1 for m in d2_m_meta if m["need_answer"] in (False, "false", "no") or m["need_prob"] < 0.5)
    d2_g_false_silent_noul = sum(1 for m in d2_meta if m["need_answer"] in (False, "false", "no") or m["need_prob"] < 0.5)
    d2_m_avg_top = sum(m["top_score"] for m in d2_m_meta) / len(d2_m_meta)
    d2_g_avg_top = sum(m["top_score"] for m in d2_meta) / len(d2_meta)
    d2_m_silent_score = sum(1 for m in d2_m_meta if m["top_score"] < 1.5)
    d2_g_false_silent_score = sum(1 for m in d2_meta if m["top_score"] < 1.5)

    print("\n=== PROBE 3: DeepSeek Arm F3 + Local Hub-Cooldown Sweep ===", flush=True)
    canon_raw = [None] * len(queries)
    witness_ordered = [None] * len(queries)
    f3_canon_cost, f3_wit_cost = 0.0, 0.0
    f3_canon_lat, f3_wit_lat = [], []

    def run_canon(qi):
        brefs, wts, ms, cost = bd2.call_canonical_recall(api_key, queries[qi]["journal"], catalog_lines)
        return qi, brefs, wts, ms, cost

    def run_wit(qi):
        ordered_w, _, ms, cost, _ = bds.call_selector(api_key, queries[qi]["journal"], witness30_pools[qi], witness_only=True)
        return qi, ordered_w, ms, cost

    with ThreadPoolExecutor(max_workers=args.workers) as ex:
        fc = [ex.submit(run_canon, i) for i in range(len(queries))]
        fw = [ex.submit(run_wit, i) for i in range(len(queries))]
        for f in as_completed(fc):
            qi, brefs, wts, ms, cost = f.result()
            canon_raw[qi] = (brefs, wts)
            f3_canon_lat.append(ms)
            f3_canon_cost += cost
        for f in as_completed(fw):
            qi, ordered_w, ms, cost = f.result()
            witness_ordered[qi] = ordered_w
            f3_wit_lat.append(ms)
            f3_wit_cost += cost

    def resolve_canon(qi, brefs, wts):
        resolved, seen = [], set()
        for ref in brefs:
            pr = bd2.parse_ref(ref)
            if not pr:
                continue
            cands = bible_by_bc.get((pr[0], pr[1])) or []
            best_i, best_key = None, (-1, -999.0)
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
                    best_key, best_i = key, idx_i
            if best_i is not None:
                seen.add(best_i)
                resolved.append(make_c(best_i, max(float(sims[qi, best_i]), 0.88)))
        return resolved

    canon_resolved = [resolve_canon(qi, canon_raw[qi][0], canon_raw[qi][1]) for qi in range(len(queries))]
    ev_f3_none = eval_f3_with_cooldown(queries, golden, canon_resolved, witness_ordered, "none")
    ev_f3_cap3 = eval_f3_with_cooldown(queries, golden, canon_resolved, witness_ordered, "cap3")
    ev_f3_cap2 = eval_f3_with_cooldown(queries, golden, canon_resolved, witness_ordered, "cap2")
    ev_f3_soft = eval_f3_with_cooldown(queries, golden, canon_resolved, witness_ordered, "soft")

    total_cost = d2_cost + d2_m_cost + ds_sil_cost + f3_canon_cost + f3_wit_cost
    n = len(queries)

    def fmt_mm(key, label):
        r = mm_res[key]
        if r["ok"]:
            return f"| {label} | **PASS** (HTTP 200) | {r['latency_ms']} ms | `{json.dumps(r['answers'])[:120]}` |"
        return f"| {label} | **FAIL** (HTTP {r.get('status')}) | — | `{str(r.get('error') or '')[:120]}` |"

    def fmt_ev(name, ev, extra=""):
        return (
            f"| {name} | {ev['exact_bible_ref_top5']}/50 | {ev['bible_chapter_top5']}/50 | "
            f"{ev['expected_author_top5']}/50 | **{ev['any_expected_echo_top5']}/50** | "
            f"**{ev['max_hub_top5']}x** | {len(ev['hard_negative_violations'])} | {extra} |"
        )

    md_lines = [
        "## 3-in-1 Architecture Probe — Multimodal Decisions, Cost/Silence & F3 Hub-Cooldown (Strict ZDR)",
        "",
        "### Probe 1: OpenRouter `/api/v1/decisions` Multimodal Payload Support (`strict_zdr=True`)",
        "| Modality | Result | Latency | Details / Answers |",
        "|---|---|---:|---|",
        fmt_mm("image_state_array", "PNG Image (`image_url`)"),
        fmt_mm("audio_state_array", "WAV Audio (`input_audio`)"),
        fmt_mm("pdf_state_array", "PDF File (`file`)"),
        "",
        "### Probe 2A: Optimized Gemini Decision 2 (Top-30 + Rubric-Once in `state`)",
        "| Arm | ExactBible@5 | Chap@5 | Author@5 | **AnyEcho@5** | MaxHub | HardNeg | Avg Latency / Cost |",
        "|---|---:|---:|---:|---:|---:|---:|---:|",
        fmt_ev(
            "Decision 2 Optimized (Top-30, Rubric-Once)",
            ev_d2_opt,
            f"{sum(d2_lat)/n:.0f} ms · **${d2_cost/n:.5f}** ({sum(d2_toks)//n} in toks)",
        ),
        "| *Ref: Unoptimized Decision 2 (Top-100, Arm B)* | 15/50 | 17/50 | 7/50 | **24/50** | 8x | 1 | 872 ms · $0.00276 |",
        "",
        "### Probe 2B: Silence Calibration (10 Mundane Errands vs. Spiritual Golden Entries)",
        "| Silence Gate | Mundane Stayed Silent (↑ better) | Golden Wrongly Silenced (↓ better) | Notes |",
        "|---|---:|---:|---|",
        f"| Decision 2 `noul` (`has_spiritual_need`) | **{d2_m_silent_noul}/10** | **{d2_g_false_silent_noul}/50** | Atomic boolean check in same call |",
        f"| Decision 2 `top_score < 1.5` | **{d2_m_silent_score}/10** | **{d2_g_false_silent_score}/50** | Avg top score: mundane `{d2_m_avg_top:.2f}` vs golden `{d2_g_avg_top:.2f}` |",
        f"| DeepSeek Flash (`silent: true/false`) | **{sum(ds_m_silent)}/10** | **{sum(ds_g_silent)}/20** | JSON silence flag |",
        "",
        "### Probe 3: DeepSeek Flash Arm F3 + Local Hub-Cooldown Sweep",
        "| Cooldown Policy | ExactBible@5 | Chap@5 | Author@5 | **AnyEcho@5** | MaxHub | HardNeg | Parallel Latency / Cost |",
        "|---|---:|---:|---:|---:|---:|---:|---:|",
        fmt_ev("F3 Baseline (No cooldown)", ev_f3_none, f"{max(sum(f3_canon_lat)/n, sum(f3_wit_lat)/n):.0f} ms · ${(f3_canon_cost+f3_wit_cost)/n:.5f}"),
        fmt_ev("F3 Hard Cap <= 3x", ev_f3_cap3, "same call (local post-filter)"),
        fmt_ev("F3 Hard Cap <= 2x", ev_f3_cap2, "same call (local post-filter)"),
        fmt_ev("F3 Soft Decay (`+3.0 * count`)", ev_f3_soft, "same call (local post-filter)"),
        "",
        f"**Total 3-in-1 probe OpenRouter spend:** `${total_cost:.4f}`.",
    ]
    md = "\n".join(md_lines) + "\n"
    print("\n" + md, flush=True)

    Path(args.out_md).write_text(md, encoding="utf-8")
    Path(args.out_json).write_text(
        json.dumps(
            {
                "total_cost_usd": round(total_cost, 6),
                "probe1_multimodal": mm_res,
                "probe2a_decision2_opt": {
                    "eval": ev_d2_opt,
                    "avg_latency_ms": round(sum(d2_lat) / n, 1),
                    "cost_per_entry": round(d2_cost / n, 6),
                    "avg_input_tokens": round(sum(d2_toks) / n, 1),
                },
                "probe2b_silence": {
                    "decision2_noul_mundane_silent": d2_m_silent_noul,
                    "decision2_noul_golden_false_silent": d2_g_false_silent_noul,
                    "decision2_score_mundane_silent": d2_m_silent_score,
                    "decision2_score_golden_false_silent": d2_g_false_silent_score,
                    "decision2_avg_top_mundane": round(d2_m_avg_top, 3),
                    "decision2_avg_top_golden": round(d2_g_avg_top, 3),
                    "deepseek_mundane_silent": sum(ds_m_silent),
                    "deepseek_golden_false_silent_of_20": sum(ds_g_silent),
                },
                "probe3_f3_cooldown": {
                    "none": ev_f3_none,
                    "cap3": ev_f3_cap3,
                    "cap2": ev_f3_cap2,
                    "soft": ev_f3_soft,
                },
            },
            indent=2,
        ),
        encoding="utf-8",
    )


if __name__ == "__main__":
    main()
