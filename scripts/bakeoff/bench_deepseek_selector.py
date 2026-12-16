#!/usr/bin/env python3
"""Benchmark DeepSeek Flash as a single-model stack (Canonical Recall + Local Top-30 Selector).

Tests whether Resonance can drop Gemini Decision 2 completely and run online mode
on a single model (`~deepseek/deepseek-flash-latest`, strict ZDR, reasoning off):
  - Arm F1: Local Top-30 (15 Bible + 15 Witness) -> DeepSeek Flash Selector
            (head-to-head vs Gemini Decision 2 Arm B & Muse Ember 1.1 Arm E2)
  - Arm F2: Single-Model Unified [DeepSeek Canonical + Local Top-30] -> DeepSeek Flash Selector
            (head-to-head vs Decision 2 Arm C & Muse Ember 1.1 Arm E3)
  - Arm F3: Parallel Two-Track Single Model: DeepSeek Canonical (Scripture) +
            DeepSeek Selector on Local Top-30 Witnesses ONLY (exact proposed prod Track A + Track B)
"""
import argparse
import gzip
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
import bench_gemini_decision2 as bd2  # noqa: E402
import run_retriever as rr  # noqa: E402
from evaluate_and_pdf import evaluate_model, parse_golden_set  # noqa: E402

OPENROUTER_BASE = "https://openrouter.ai/api/v1"
MODEL = "~deepseek/deepseek-flash-latest"


def or_chat_retry(api_key: str, messages: list, retries: int = 5):
    body = {
        "model": MODEL,
        "temperature": 0.1,
        "reasoning": {"enabled": False},
        "response_format": {"type": "json_object"},
        "usage": {"include": True},
        "provider": {"data_collection": "deny", "zdr": True},
        "messages": messages,
    }
    last_err = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(
                f"{OPENROUTER_BASE}/chat/completions",
                data=json.dumps(body).encode("utf-8"),
                headers={
                    "Authorization": f"Bearer {api_key}",
                    "Content-Type": "application/json",
                    "HTTP-Referer": "https://resonance.app",
                    "X-Title": "Resonance DeepSeek Single-Model Benchmark",
                },
                method="POST",
            )
            t0 = time.perf_counter()
            with urllib.request.urlopen(req, timeout=90) as resp:
                raw = resp.read().decode("utf-8")
                ms = (time.perf_counter() - t0) * 1000.0
                return json.loads(raw), ms
        except urllib.error.HTTPError as e:
            err_body = ""
            try:
                err_body = e.read().decode("utf-8", errors="replace")[:400]
            except Exception:
                pass
            last_err = RuntimeError(f"HTTP {e.code}: {err_body}")
            if e.code in (402, 429, 500, 502, 503, 504) and attempt < retries - 1:
                time.sleep(min(30, 3 * (2 ** attempt)))
                continue
            raise last_err
        except Exception as e:
            last_err = e
            if attempt < retries - 1:
                time.sleep(min(20, 3 * (2 ** attempt)))
                continue
            raise last_err
    raise last_err


def parse_json_obj(res: dict) -> dict:
    content = ((res.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", content.strip(), flags=re.I)
    try:
        obj = json.loads(cleaned)
        if isinstance(obj, dict):
            return obj
    except Exception:
        pass
    m = re.search(r"\{.*\}", cleaned, flags=re.S)
    if m:
        try:
            obj = json.loads(m.group(0))
            if isinstance(obj, dict):
                return obj
        except Exception:
            pass
    return {}


def call_selector(api_key: str, journal: str, candidates: list, witness_only: bool = False):
    lines = []
    for i, c in enumerate(candidates):
        label = f"Scripture {c['ref']}" if c["source"] == "bible" else f"Witness {c['work_id']}"
        snippet = re.sub(r"\s+", " ", c["text"]).strip()[:300]
        lines.append(f"[{i}] ({label}) {snippet}")
    cand_block = "\n".join(lines)

    if witness_only:
        sys_prompt = (
            "You are a deeply perceptive, restrained spiritual librarian selecting classic Christian witness passages "
            "that echo a writer's journal entry.\n"
            "Select the 5 BEST candidate indices ordered from strongest to weakest resonance with the writer's "
            "underlying emotional posture, metaphor, and spiritual need.\n"
            "STRICT RULES:\n"
            "1. Reject shallow literal-keyword traps whose tone or direction contradicts the writer.\n"
            '2. Return STRICTLY valid JSON with no prose: {"ranked_ids": [int, ...]}'
        )
    else:
        sys_prompt = (
            "You are a deeply perceptive, restrained spiritual librarian selecting passages that echo a writer's "
            "journal entry.\n"
            "Select the 8 BEST candidate indices ordered from strongest to weakest resonance with the writer's "
            "underlying emotional posture, metaphor, and spiritual need.\n"
            "STRICT RULES:\n"
            "1. Reject shallow literal-keyword traps whose tone or direction contradicts the writer.\n"
            "2. Prefer a balanced mix of deeply fitting Scripture and classic Christian witness passages when both fit.\n"
            '3. Return STRICTLY valid JSON with no prose: {"ranked_ids": [int, ...]}'
        )
    msgs = [
        {"role": "system", "content": sys_prompt},
        {"role": "user", "content": f'JOURNAL ENTRY:\n"""{journal.strip()[:2000]}"""\n\nCANDIDATES:\n{cand_block}'},
    ]
    res, ms = or_chat_retry(api_key, msgs)
    parsed = parse_json_obj(res)
    raw_ids = parsed.get("ranked_ids") or []
    ordered = []
    seen = set()
    for x in raw_ids:
        try:
            ix = int(x)
        except Exception:
            continue
        if 0 <= ix < len(candidates) and ix not in seen:
            seen.add(ix)
            ordered.append(candidates[ix])
    valid = len(ordered) > 0
    for i, c in enumerate(candidates):
        if i not in seen:
            ordered.append(c)
    cost = float((res.get("usage") or {}).get("cost") or 0.0)
    return ordered, valid, ms, cost, res.get("provider")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--packs-dir", default="/tmp/packs")
    ap.add_argument("--pool", default="corpus/chunks_subset.jsonl")
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--out-json", default="deepseek-selector-scorecard.json")
    ap.add_argument("--out-md", default="deepseek-selector-scorecard.md")
    args = ap.parse_args()

    api_key = os.environ.get("OPENROUTER_API_KEY", "").strip()
    if not api_key:
        raise SystemExit("OPENROUTER_API_KEY is required")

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

    q_texts = [f"Represent the query for retrieving supporting documents: {q['journal']}" for q in queries]
    q_vecs = rr.embed_texts(tok, sess, cfg, q_texts)[:, :512]
    q_vecs /= np.maximum(np.linalg.norm(q_vecs, axis=1, keepdims=True), 1e-12)
    sims = q_vecs @ emb.T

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

    def resolve_canonical(qi: int, bible_refs: list, witness_targets: list) -> list:
        resolved = []
        seen = set()
        for ref in bible_refs:
            pr = bd2.parse_ref(ref)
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

    top30_pools = []
    witness30_pools = []
    for qi, q in enumerate(queries):
        b_top = bible_idx[np.argsort(-sims[qi, bible_idx])[:15]]
        w_top15 = witness_idx[np.argsort(-sims[qi, witness_idx])[:15]]
        w_top30 = witness_idx[np.argsort(-sims[qi, witness_idx])[:30]]
        top30_pools.append(
            [make_c(int(j), float(sims[qi, j])) for j in b_top]
            + [make_c(int(j), float(sims[qi, j])) for j in w_top15]
        )
        witness30_pools.append([make_c(int(j), float(sims[qi, j])) for j in w_top30])

    providers = set()

    print("Running Arm F1: Local Top-30 -> DeepSeek Flash Selector...", flush=True)
    f1_res = [None] * len(queries)
    f1_lat, f1_cost, f1_valid = [], 0.0, 0

    def run_f1(qi):
        ordered, valid, ms, cost, prov = call_selector(api_key, queries[qi]["journal"], top30_pools[qi])
        return qi, {"id": queries[qi]["id"], "journal": queries[qi]["journal"], "picks": bd2.apply_diversity_caps(ordered, 5)}, valid, ms, cost, prov

    with ThreadPoolExecutor(max_workers=args.workers) as ex:
        for f in as_completed([ex.submit(run_f1, i) for i in range(len(queries))]):
            qi, row, valid, ms, cost, prov = f.result()
            f1_res[qi] = row
            f1_lat.append(ms)
            f1_cost += cost
            f1_valid += int(valid)
            if prov:
                providers.add(prov)

    print("Running DeepSeek Canonical Recall...", flush=True)
    canon_raw = [None] * len(queries)
    canon_lat, canon_cost = [], 0.0

    def run_canon(qi):
        brefs, wts, ms, cost = bd2.call_canonical_recall(api_key, queries[qi]["journal"], catalog_lines)
        return qi, brefs, wts, ms, cost

    with ThreadPoolExecutor(max_workers=args.workers) as ex:
        for f in as_completed([ex.submit(run_canon, i) for i in range(len(queries))]):
            qi, brefs, wts, ms, cost = f.result()
            canon_raw[qi] = (brefs, wts)
            canon_lat.append(ms)
            canon_cost += cost

    canon_resolved = [resolve_canonical(qi, canon_raw[qi][0], canon_raw[qi][1]) for qi in range(len(queries))]

    print("Running Arm F2: [DeepSeek Canonical + Local Top-30] -> DeepSeek Selector...", flush=True)
    f2_res = [None] * len(queries)
    f2_lat, f2_cost, f2_valid = [], 0.0, 0

    def run_f2(qi):
        seen = set()
        merged = []
        for it in canon_resolved[qi] + top30_pools[qi]:
            if it["idx"] not in seen:
                seen.add(it["idx"])
                merged.append(it)
        ordered, valid, ms, cost, prov = call_selector(api_key, queries[qi]["journal"], merged)
        return qi, {"id": queries[qi]["id"], "journal": queries[qi]["journal"], "picks": bd2.apply_diversity_caps(ordered, 5)}, valid, ms, cost, prov

    with ThreadPoolExecutor(max_workers=args.workers) as ex:
        for f in as_completed([ex.submit(run_f2, i) for i in range(len(queries))]):
            qi, row, valid, ms, cost, prov = f.result()
            f2_res[qi] = row
            f2_lat.append(ms)
            f2_cost += cost
            f2_valid += int(valid)
            if prov:
                providers.add(prov)

    print("Running Arm F3: Parallel Two-Track Single Model (Canonical Bible + Top-30 Witness Selector)...", flush=True)
    f3_res = [None] * len(queries)
    f3_lat, f3_cost, f3_valid = [], 0.0, 0

    def run_f3(qi):
        ordered_w, valid, ms, cost, prov = call_selector(api_key, queries[qi]["journal"], witness30_pools[qi], witness_only=True)
        # Merge top 3 Scripture from Canonical Recall + top 2 judged Witnesses (then backfill)
        canon_bible = [c for c in canon_resolved[qi] if c["source"] == "bible"][:3]
        interleaved = []
        seen = set()
        for it in canon_bible + ordered_w[:3] + canon_resolved[qi] + ordered_w:
            if it["idx"] not in seen:
                seen.add(it["idx"])
                interleaved.append(it)
        return qi, {"id": queries[qi]["id"], "journal": queries[qi]["journal"], "picks": bd2.apply_diversity_caps(interleaved, 5)}, valid, ms, cost, prov

    with ThreadPoolExecutor(max_workers=args.workers) as ex:
        for f in as_completed([ex.submit(run_f3, i) for i in range(len(queries))]):
            qi, row, valid, ms, cost, prov = f.result()
            f3_res[qi] = row
            f3_lat.append(ms)
            f3_cost += cost
            f3_valid += int(valid)
            if prov:
                providers.add(prov)

    ev_f1 = evaluate_model("Arm F1: Local Top-30 -> DeepSeek Flash Selector", f1_res, golden)
    ev_f2 = evaluate_model("Arm F2: [DeepSeek Canonical + Local Top-30] -> DeepSeek Selector", f2_res, golden)
    ev_f3 = evaluate_model("Arm F3: Parallel Two-Track DeepSeek (Bible Canon + Witness Top-30)", f3_res, golden)

    n = len(queries)
    avg_c = sum(canon_lat) / n
    avg_f1 = sum(f1_lat) / n
    avg_f2 = sum(f2_lat) / n
    avg_f3 = sum(f3_lat) / n
    par_f3 = max(avg_c, avg_f3)

    def row_md(name, ev, valid_str, lat_str, cost_entry):
        return (
            f"| {name} | {valid_str} | {ev['exact_bible_ref_top5']}/50 | {ev['bible_chapter_top5']}/50 | "
            f"{ev['expected_author_top5']}/50 | **{ev['any_expected_echo_top5']}/50** | "
            f"{ev['scripture_top5']}/50 | {ev['max_hub_top5']}x | "
            f"{len(ev['hard_negative_violations'])} | {lat_str} | {cost_entry} |"
        )

    md_lines = [
        "## DeepSeek Flash Single-Model Stack — Golden-Set Benchmark (Strict ZDR)",
        "",
        f"- **Model:** `{MODEL}` (`strict_zdr=True`, `reasoning=disabled`, no `max_tokens` cap)",
        f"- **Providers Observed:** {', '.join(sorted(providers)) or 'n/a'}",
        "",
        "| Arm | Valid JSON | ExactBible@5 | Chap@5 | Author@5 | **AnyEcho@5** | Scripture@5 | MaxHub | HardNeg | Avg Latency | Cost / Entry |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
        row_md("Arm F1: Local Top-30 -> DeepSeek Selector", ev_f1, f"{f1_valid}/50", f"{avg_f1:.0f} ms", f"${f1_cost / n:.5f}"),
        row_md("Arm F2: [DS Canon + Local Top-30] -> DS Selector", ev_f2, f"{f2_valid}/50", f"{avg_c + avg_f2:.0f} ms", f"${(canon_cost + f2_cost) / n:.5f}"),
        row_md("Arm F3: Parallel 2-Track DeepSeek (Bible + Witness-30)", ev_f3, f"{f3_valid}/50", f"{par_f3:.0f} ms (par)", f"${(canon_cost + f3_cost) / n:.5f}"),
        "| *Ref: DeepSeek Canonical Only (Arm D)* | 50/50 | 28/50 | 42/50 | 3/50 | **44/50** | 50/50 | 18x | 0 | 1674 ms | $0.00010 |",
        "| *Ref: Local Top-100 -> Gemini Decision 2 (Arm B)* | 50/50 | 15/50 | 17/50 | 7/50 | **24/50** | 50/50 | 8x | 1 | 872 ms | $0.00276 |",
        "| *Ref: [Ember Canon + Top-30] -> Ember (Arm E3)* | 50/50 | 24/50 | 30/50 | 10/50 | **36/50** | 50/50 | 6x | 1 | 9714 ms | $0.00102* |",
        "",
        f"**Total benchmark OpenRouter spend:** `${f1_cost + canon_cost + f2_cost + f3_cost:.4f}`.",
    ]
    md = "\n".join(md_lines) + "\n"
    print("\n" + md, flush=True)

    Path(args.out_md).write_text(md, encoding="utf-8")
    Path(args.out_json).write_text(
        json.dumps(
            {
                "model": MODEL,
                "providers": sorted(providers),
                "total_cost_usd": round(f1_cost + canon_cost + f2_cost + f3_cost, 6),
                "arms": {
                    "arm_f1": {"eval": ev_f1, "valid_json": f1_valid, "avg_latency_ms": round(avg_f1, 1), "cost_usd": round(f1_cost, 6)},
                    "arm_f2": {"eval": ev_f2, "valid_json": f2_valid, "avg_latency_ms": round(avg_c + avg_f2, 1), "cost_usd": round(canon_cost + f2_cost, 6)},
                    "arm_f3": {"eval": ev_f3, "valid_json": f3_valid, "parallel_latency_ms": round(par_f3, 1), "cost_usd": round(canon_cost + f3_cost, 6)},
                },
            },
            indent=2,
        ),
        encoding="utf-8",
    )


if __name__ == "__main__":
    main()
