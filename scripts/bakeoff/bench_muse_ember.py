#!/usr/bin/env python3
"""Benchmark Meta Muse Ember 1.1 on Resonance's 50-entry golden set.

Runs:
  1. Live Strict ZDR Probe on POST https://openrouter.ai/api/v1/chat/completions
     testing `meta/muse-ember-1.1` and `meta/muse-ember-1.1:free` under
     `provider: { data_collection: "deny", zdr: true }` (with deny-only fallback),
     verifying non-empty JSON output with NO max_tokens cap.
  2. 50-entry golden-set head-to-head on `corpus/chunks_subset.jsonl` + shipped
     `corpus-packs-latest` 512d INT8 vectors:
       - Arm E1: Muse Ember 1.1 Direct Canonical Recall + Local Backfill
                 (head-to-head vs DeepSeek Flash Arm D)
       - Arm E2: Local Top-30 (15 Bible + 15 Witness) -> Muse Ember 1.1 Selector
                 (head-to-head vs Gemini Decision 2 Arm B)
       - Arm E3: [Muse Ember 1.1 Canonical + Local Top-30] -> Muse Ember 1.1 Selector
                 (single-model unified architecture)

Tracks valid JSON parse rate (X/50) per arm to guarantee no silent fallbacks.
"""
import argparse
import gzip
import json
import os
import re
import sys
import threading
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
CANDIDATE_MODELS = [
    "meta/muse-ember-1.1",
    "meta/muse-ember-1.1:free",
]
PAID_IN_PER_M = 0.07
PAID_OUT_PER_M = 0.35

_RATE_LOCK = threading.Lock()
_LAST_CALL_TS = 0.0


def _pace(min_interval_s: float):
    global _LAST_CALL_TS
    if min_interval_s <= 0:
        return
    with _RATE_LOCK:
        now = time.monotonic()
        wait = min_interval_s - (now - _LAST_CALL_TS)
        if wait > 0:
            time.sleep(wait)
        _LAST_CALL_TS = time.monotonic()


def or_chat(
    api_key: str,
    model: str,
    messages: list,
    strict_zdr: bool = True,
    reasoning_cfg=None,
    timeout: int = 120,
    min_interval_s: float = 0.0,
):
    _pace(min_interval_s)
    provider = {"data_collection": "deny", "zdr": True} if strict_zdr else {"data_collection": "deny"}
    body = {
        "model": model,
        "temperature": 0.1,
        "response_format": {"type": "json_object"},
        "usage": {"include": True},
        "provider": provider,
        "messages": messages,
    }
    if reasoning_cfg is not None:
        body["reasoning"] = reasoning_cfg
    req = urllib.request.Request(
        f"{OPENROUTER_BASE}/chat/completions",
        data=json.dumps(body).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "HTTP-Referer": "https://resonance.app",
            "X-Title": "Resonance Muse Ember 1.1 Benchmark",
        },
        method="POST",
    )
    t0 = time.perf_counter()
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8")
        ms = (time.perf_counter() - t0) * 1000.0
        return json.loads(raw), ms


def or_chat_retry(
    api_key: str,
    model: str,
    messages: list,
    strict_zdr: bool = True,
    reasoning_cfg=None,
    retries: int = 6,
    min_interval_s: float = 0.0,
):
    last_err = None
    for attempt in range(retries):
        try:
            return or_chat(
                api_key,
                model,
                messages,
                strict_zdr=strict_zdr,
                reasoning_cfg=reasoning_cfg,
                min_interval_s=min_interval_s,
            )
        except urllib.error.HTTPError as e:
            err_body = ""
            try:
                err_body = e.read().decode("utf-8", errors="replace")[:400]
            except Exception:
                pass
            last_err = RuntimeError(f"HTTP {e.code}: {err_body}")
            if e.code in (402, 429, 500, 502, 503, 504) and attempt < retries - 1:
                time.sleep(min(45, (8 if e.code == 429 else 4) * (2 ** attempt)))
                continue
            raise last_err
        except Exception as e:
            last_err = e
            if attempt < retries - 1:
                time.sleep(min(30, 3 * (2 ** attempt)))
                continue
            raise last_err
    raise last_err


def parse_json_content(res: dict):
    msg = (res.get("choices") or [{}])[0].get("message") or {}
    content = msg.get("content") or ""
    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", content.strip(), flags=re.I)
    try:
        obj = json.loads(cleaned)
        if isinstance(obj, dict):
            return obj, content
    except Exception:
        pass
    m = re.search(r"\{.*\}", cleaned, flags=re.S)
    if m:
        try:
            obj = json.loads(m.group(0))
            if isinstance(obj, dict):
                return obj, content
        except Exception:
            pass
    return {}, content


def usage_costs(res: dict):
    u = res.get("usage") or {}
    actual = float(u.get("cost") or 0.0)
    pt = int(u.get("prompt_tokens") or 0)
    ct = int(u.get("completion_tokens") or 0)
    projected = (pt / 1_000_000.0) * PAID_IN_PER_M + (ct / 1_000_000.0) * PAID_OUT_PER_M
    return actual, projected, pt, ct


def run_zdr_probes(api_key: str) -> dict:
    msgs = [
        {"role": "system", "content": 'Return strictly valid JSON: {"ok": true, "echo": "Psalms 42:1-5"}'},
        {"role": "user", "content": "I feel spiritually dry and exhausted today."},
    ]
    reasoning_modes = [
        ("effort_low", {"effort": "low"}),
        ("default", None),
    ]
    results = {}
    chosen = None

    for slug in CANDIDATE_MODELS:
        results[slug] = {}
        for mode, strict in [("strict_zdr", True), ("deny_only", False)]:
            for r_name, r_cfg in reasoning_modes:
                label = f"{mode}_{r_name}"
                try:
                    res, ms = or_chat(
                        api_key,
                        slug,
                        msgs,
                        strict_zdr=strict,
                        reasoning_cfg=r_cfg,
                        timeout=60,
                    )
                    parsed, raw_content = parse_json_content(res)
                    actual, proj, pt, ct = usage_costs(res)
                    ok = bool(parsed and (parsed.get("ok") is True or parsed.get("echo")))
                    results[slug][label] = {
                        "ok": ok,
                        "provider": res.get("provider"),
                        "model": res.get("model"),
                        "latency_ms": round(ms, 1),
                        "prompt_tokens": pt,
                        "completion_tokens": ct,
                        "actual_cost": actual,
                        "projected_paid_cost": round(proj, 7),
                        "parsed": parsed,
                        "raw_preview": raw_content[:160],
                    }
                    if ok:
                        if chosen is None or (strict and not chosen["strict_zdr"]):
                            chosen = {
                                "model": slug,
                                "strict_zdr": strict,
                                "reasoning_cfg": r_cfg,
                                "reasoning_label": r_name,
                            }
                        break
                except urllib.error.HTTPError as e:
                    err_txt = ""
                    try:
                        err_txt = e.read().decode("utf-8", errors="replace")[:350]
                    except Exception:
                        pass
                    results[slug][label] = {"ok": False, "status": e.code, "error": err_txt}
                    if e.code == 404:
                        break
                except Exception as e:
                    results[slug][label] = {"ok": False, "error": str(e)}
            if any(v.get("ok") for k, v in results[slug].items() if k.startswith("strict_zdr")):
                break

    return {
        "probes": results,
        "chosen_model": chosen["model"] if chosen else None,
        "chosen_strict_zdr": chosen["strict_zdr"] if chosen else False,
        "chosen_reasoning_cfg": chosen["reasoning_cfg"] if chosen else None,
        "chosen_reasoning_label": chosen["reasoning_label"] if chosen else "default",
    }


def call_ember_canonical(
    api_key: str,
    model: str,
    strict_zdr: bool,
    reasoning_cfg,
    min_interval_s: float,
    journal: str,
    catalog_lines: str,
):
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
    msgs = [
        {"role": "system", "content": sys_prompt},
        {"role": "user", "content": f'Journal entry:\n"""{journal.strip()[:2000]}"""'},
    ]
    res, ms = or_chat_retry(
        api_key,
        model,
        msgs,
        strict_zdr=strict_zdr,
        reasoning_cfg=reasoning_cfg,
        min_interval_s=min_interval_s,
    )
    parsed, raw_content = parse_json_content(res)
    brefs = parsed.get("bible_refs") or []
    wts = parsed.get("witness_targets") or []
    valid = bool(brefs or wts)
    actual, proj, pt, ct = usage_costs(res)
    return brefs, wts, valid, raw_content[:200], ms, actual, proj, res.get("provider")


def call_ember_rerank(
    api_key: str,
    model: str,
    strict_zdr: bool,
    reasoning_cfg,
    min_interval_s: float,
    journal: str,
    candidates: list,
):
    lines = []
    for i, c in enumerate(candidates):
        label = f"Scripture {c['ref']}" if c["source"] == "bible" else f"Witness {c['work_id']}"
        snippet = re.sub(r"\s+", " ", c["text"]).strip()[:300]
        lines.append(f"[{i}] ({label}) {snippet}")
    cand_block = "\n".join(lines)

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
    res, ms = or_chat_retry(
        api_key,
        model,
        msgs,
        strict_zdr=strict_zdr,
        reasoning_cfg=reasoning_cfg,
        min_interval_s=min_interval_s,
    )
    parsed, raw_content = parse_json_content(res)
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
    actual, proj, pt, ct = usage_costs(res)
    return ordered, valid, raw_content[:200], ms, actual, proj, res.get("provider")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--packs-dir", default="/tmp/packs")
    ap.add_argument("--pool", default="corpus/chunks_subset.jsonl")
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--out-json", default="muse-ember-golden-scorecard.json")
    ap.add_argument("--out-md", default="muse-ember-golden-scorecard.md")
    args = ap.parse_args()

    api_key = os.environ.get("OPENROUTER_API_KEY", "").strip()
    if not api_key:
        raise SystemExit("OPENROUTER_API_KEY is required")

    print("=== TEST 1: Live Muse Ember 1.1 Strict ZDR Probe (no max_tokens) ===", flush=True)
    probe = run_zdr_probes(api_key)
    print(json.dumps(probe, indent=2), flush=True)

    model = probe["chosen_model"]
    strict_zdr = probe["chosen_strict_zdr"]
    reasoning_cfg = probe["chosen_reasoning_cfg"]
    reasoning_label = probe["chosen_reasoning_label"]
    if not model:
        raise SystemExit("Muse Ember 1.1 probe failed for all candidate slugs!")

    is_free = model.endswith(":free")
    workers = 1 if is_free else args.workers
    min_interval_s = 3.2 if is_free else 0.0
    print(
        f"\nSelected model={model} strict_zdr={strict_zdr} reasoning={reasoning_label} "
        f"workers={workers} min_interval_s={min_interval_s}",
        flush=True,
    )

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
    for qi, q in enumerate(queries):
        b_top = bible_idx[np.argsort(-sims[qi, bible_idx])[:15]]
        w_top = witness_idx[np.argsort(-sims[qi, witness_idx])[:15]]
        top30_pools.append(
            [make_c(int(j), float(sims[qi, j])) for j in b_top]
            + [make_c(int(j), float(sims[qi, j])) for j in w_top]
        )

    errors_log = []
    bad_json_samples = []
    providers_seen = set()

    print(f"\nRunning Arm E1: {model} Direct Canonical Recall...", flush=True)
    e1_canon_raw = [None] * len(queries)
    e1_lat, e1_act, e1_proj, e1_errs, e1_valid = [], 0.0, 0.0, 0, 0

    def run_e1(qi):
        try:
            brefs, wts, valid, raw_prev, ms, act, proj, prov = call_ember_canonical(
                api_key, model, strict_zdr, reasoning_cfg, min_interval_s, queries[qi]["journal"], catalog_lines
            )
            return qi, brefs, wts, valid, raw_prev, ms, act, proj, prov, None
        except Exception as e:
            return qi, [], [], False, "", 0.0, 0.0, 0.0, None, f"E1[{qi}]: {e}"

    with ThreadPoolExecutor(max_workers=workers) as ex:
        for done, f in enumerate(as_completed([ex.submit(run_e1, i) for i in range(len(queries))]), 1):
            qi, brefs, wts, valid, raw_prev, ms, act, proj, prov, err = f.result()
            e1_canon_raw[qi] = (brefs, wts)
            if err:
                e1_errs += 1
                errors_log.append(err)
            else:
                e1_lat.append(ms)
                e1_act += act
                e1_proj += proj
                if valid:
                    e1_valid += 1
                elif len(bad_json_samples) < 5:
                    bad_json_samples.append(f"E1[{qi}] raw={raw_prev!r}")
                if prov:
                    providers_seen.add(prov)
            if done % 10 == 0 or done == len(queries):
                print(f"  Arm E1 progress: {done}/{len(queries)} (valid_json={e1_valid}, errs={e1_errs})", flush=True)

    e1_resolved = []
    arm_e1_res = []
    for qi, q in enumerate(queries):
        brefs, wts = e1_canon_raw[qi]
        res_items = resolve_canonical(qi, brefs, wts)
        e1_resolved.append(res_items)
        combined = res_items + sorted(top30_pools[qi], key=lambda x: -x["score"])
        arm_e1_res.append({"id": q["id"], "journal": q["journal"], "picks": bd2.apply_diversity_caps(combined, 5)})

    print(f"Running Arm E2: Local Top-30 -> {model} Rerank/Selector...", flush=True)
    arm_e2_res = [None] * len(queries)
    e2_lat, e2_act, e2_proj, e2_errs, e2_valid = [], 0.0, 0.0, 0, 0

    def run_e2(qi):
        try:
            ordered, valid, raw_prev, ms, act, proj, prov = call_ember_rerank(
                api_key, model, strict_zdr, reasoning_cfg, min_interval_s, queries[qi]["journal"], top30_pools[qi]
            )
            return qi, {"id": queries[qi]["id"], "journal": queries[qi]["journal"], "picks": bd2.apply_diversity_caps(ordered, 5)}, valid, raw_prev, ms, act, proj, prov, None
        except Exception as e:
            fallback = sorted(top30_pools[qi], key=lambda x: -x["score"])
            return qi, {"id": queries[qi]["id"], "journal": queries[qi]["journal"], "picks": bd2.apply_diversity_caps(fallback, 5)}, False, "", 0.0, 0.0, 0.0, None, f"E2[{qi}]: {e}"

    with ThreadPoolExecutor(max_workers=workers) as ex:
        for done, f in enumerate(as_completed([ex.submit(run_e2, i) for i in range(len(queries))]), 1):
            qi, row, valid, raw_prev, ms, act, proj, prov, err = f.result()
            arm_e2_res[qi] = row
            if err:
                e2_errs += 1
                errors_log.append(err)
            else:
                e2_lat.append(ms)
                e2_act += act
                e2_proj += proj
                if valid:
                    e2_valid += 1
                elif len(bad_json_samples) < 5:
                    bad_json_samples.append(f"E2[{qi}] raw={raw_prev!r}")
                if prov:
                    providers_seen.add(prov)
            if done % 10 == 0 or done == len(queries):
                print(f"  Arm E2 progress: {done}/{len(queries)} (valid_json={e2_valid}, errs={e2_errs})", flush=True)

    print(f"Running Arm E3: [Ember Canonical + Local Top-30] -> {model} Selector...", flush=True)
    arm_e3_res = [None] * len(queries)
    e3_lat, e3_act, e3_proj, e3_errs, e3_valid = [], 0.0, 0.0, 0, 0

    def run_e3(qi):
        seen = set()
        merged = []
        for it in e1_resolved[qi] + top30_pools[qi]:
            if it["idx"] not in seen:
                seen.add(it["idx"])
                merged.append(it)
        try:
            ordered, valid, raw_prev, ms, act, proj, prov = call_ember_rerank(
                api_key, model, strict_zdr, reasoning_cfg, min_interval_s, queries[qi]["journal"], merged
            )
            return qi, {"id": queries[qi]["id"], "journal": queries[qi]["journal"], "picks": bd2.apply_diversity_caps(ordered, 5)}, valid, raw_prev, ms, act, proj, prov, None
        except Exception as e:
            return qi, {"id": queries[qi]["id"], "journal": queries[qi]["journal"], "picks": bd2.apply_diversity_caps(merged, 5)}, False, "", 0.0, 0.0, 0.0, None, f"E3[{qi}]: {e}"

    with ThreadPoolExecutor(max_workers=workers) as ex:
        for done, f in enumerate(as_completed([ex.submit(run_e3, i) for i in range(len(queries))]), 1):
            qi, row, valid, raw_prev, ms, act, proj, prov, err = f.result()
            arm_e3_res[qi] = row
            if err:
                e3_errs += 1
                errors_log.append(err)
            else:
                e3_lat.append(ms)
                e3_act += act
                e3_proj += proj
                if valid:
                    e3_valid += 1
                elif len(bad_json_samples) < 5:
                    bad_json_samples.append(f"E3[{qi}] raw={raw_prev!r}")
                if prov:
                    providers_seen.add(prov)
            if done % 10 == 0 or done == len(queries):
                print(f"  Arm E3 progress: {done}/{len(queries)} (valid_json={e3_valid}, errs={e3_errs})", flush=True)

    ev_e1 = evaluate_model(f"Arm E1: {model} Canonical Recall + Local Backfill", arm_e1_res, golden)
    ev_e2 = evaluate_model(f"Arm E2: Local Top-30 -> {model} Selector", arm_e2_res, golden)
    ev_e3 = evaluate_model(f"Arm E3: [Ember Canonical + Local Top-30] -> {model} Selector", arm_e3_res, golden)

    avg_e1 = sum(e1_lat) / max(len(e1_lat), 1)
    avg_e2 = sum(e2_lat) / max(len(e2_lat), 1)
    avg_e3 = sum(e3_lat) / max(len(e3_lat), 1)
    n = len(queries)

    def row_md(name, ev, valid_str, lat_str, act_entry, proj_entry, errs):
        return (
            f"| {name} | {valid_str} | {ev['exact_bible_ref_top5']}/50 | {ev['bible_chapter_top5']}/50 | "
            f"{ev['expected_author_top5']}/50 | **{ev['any_expected_echo_top5']}/50** | "
            f"{ev['scripture_top5']}/50 | {ev['max_hub_top5']}x | "
            f"{len(ev['hard_negative_violations'])} | {lat_str} | {act_entry} | {proj_entry} | {errs} |"
        )

    md_lines = [
        "## Meta Muse Ember 1.1 (Unthrottled Output) — Golden-Set & Strict ZDR Benchmark",
        "",
        f"- **Selected Model:** `{model}` (`strict_zdr={strict_zdr}`, `reasoning={reasoning_label}`, no `max_tokens` cap)",
        f"- **Providers Observed:** {', '.join(sorted(providers_seen)) or 'n/a'}",
        "",
        "| Arm | Valid JSON | ExactBible@5 | Chap@5 | Author@5 | **AnyEcho@5** | Scripture@5 | MaxHub | HardNeg | Avg Latency | Actual Cost/Entry | Paid Cost/Entry ($0.07/$0.35) | API Errs |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
        row_md(
            "Arm E1: Muse Ember 1.1 Canonical Recall + Backfill",
            ev_e1,
            f"{e1_valid}/50",
            f"{avg_e1:.0f} ms",
            f"${e1_act / n:.5f}",
            f"${e1_proj / n:.5f}",
            e1_errs,
        ),
        row_md(
            "Arm E2: Local Top-30 -> Muse Ember 1.1 Selector",
            ev_e2,
            f"{e2_valid}/50",
            f"{avg_e2:.0f} ms",
            f"${e2_act / n:.5f}",
            f"${e2_proj / n:.5f}",
            e2_errs,
        ),
        row_md(
            "Arm E3: [Ember Canonical + Local Top-30] -> Ember Selector",
            ev_e3,
            f"{e3_valid}/50",
            f"{avg_e1 + avg_e3:.0f} ms",
            f"${(e1_act + e3_act) / n:.5f}",
            f"${(e1_proj + e3_proj) / n:.5f}",
            e1_errs + e3_errs,
        ),
        "| *Ref: DeepSeek Flash Canonical (PR #145 Arm D)* | 50/50 | 28/50 | 42/50 | 3/50 | **44/50** | 50/50 | 18x | 0 | 1674 ms | $0.00010 | $0.00010 | 0 |",
        "| *Ref: Local Top-100 -> Gemini Decision 2 (PR #145 Arm B)* | 50/50 | 15/50 | 17/50 | 7/50 | **24/50** | 50/50 | 8x | 1 | 872 ms | $0.00276 | $0.00276 | 0 |",
        "",
        f"**Total actual OpenRouter spend:** `${e1_act + e2_act + e3_act:.4f}` | "
        f"**Projected paid spend (150 calls):** `${e1_proj + e2_proj + e3_proj:.4f}`.",
    ]
    if bad_json_samples:
        md_lines += ["", "**Sample unparsed responses:**", "```", "\n".join(bad_json_samples), "```"]
    if errors_log:
        md_lines += ["", "**Sample API errors:**", "```", "\n".join(errors_log[:5]), "```"]
    md = "\n".join(md_lines) + "\n"
    print("\n" + md, flush=True)

    Path(args.out_md).write_text(md, encoding="utf-8")
    Path(args.out_json).write_text(
        json.dumps(
            {
                "probe": probe,
                "model": model,
                "strict_zdr": strict_zdr,
                "reasoning_label": reasoning_label,
                "providers": sorted(providers_seen),
                "bad_json_samples": bad_json_samples,
                "errors": errors_log[:20],
                "arms": {
                    "arm_e1": {"eval": ev_e1, "valid_json": e1_valid, "avg_latency_ms": round(avg_e1, 1), "actual_cost_usd": round(e1_act, 6), "projected_paid_usd": round(e1_proj, 6), "errors": e1_errs},
                    "arm_e2": {"eval": ev_e2, "valid_json": e2_valid, "avg_latency_ms": round(avg_e2, 1), "actual_cost_usd": round(e2_act, 6), "projected_paid_usd": round(e2_proj, 6), "errors": e2_errs},
                    "arm_e3": {"eval": ev_e3, "valid_json": e3_valid, "avg_latency_ms": round(avg_e1 + avg_e3, 1), "actual_cost_usd": round(e1_act + e3_act, 6), "projected_paid_usd": round(e1_proj + e3_proj, 6), "errors": e1_errs + e3_errs},
                },
            },
            indent=2,
        ),
        encoding="utf-8",
    )


if __name__ == "__main__":
    main()
