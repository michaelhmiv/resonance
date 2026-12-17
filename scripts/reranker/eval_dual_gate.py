#!/usr/bin/env python3
"""Dual-gate CPU ONNX evaluation for Track 1 reranker bundles (model_int8.onnx).

Strictly read-only / exam-only evaluation:
  - Gate A: Resonance 50-entry golden set (docs/resonance/golden-set-v2.md +
    scripts/bakeoff-v2/anchors_v2.json + eval_pool_v2.jsonl) + 10 mundane
    silence entries.
  - Gate B: Held-out GutenBench (scripts/gutenbench/data/{topics,corpus,qrels}.jsonl),
    scored both directly on the 10,753-pair qrels candidate pool AND via the
    repo's own `scripts/gutenbench/score.py` + `calibrate_gate3_fuse.mjs`.

Never modifies any model weights or training data.
"""

from __future__ import annotations

import argparse
import collections
import hashlib
import json
import math
import re
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

import numpy as np
import onnxruntime as ort
from scipy.stats import spearmanr
from sklearn.metrics import roc_auc_score
from transformers import AutoTokenizer

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts" / "bakeoff-v2"))
from golden import parse_golden  # noqa: E402
from score import score as score_golden  # noqa: E402

WORD_RE = re.compile(r"[a-z0-9]+")

# Fallback 10 mundane logistics/errand entries for Gate A silence testing
# (diverse topics: groceries, bills, appointments, chores, errands, transit).
DEFAULT_MUNDANE_ENTRIES = [
    "Picked up milk, eggs, and paper towels from the grocery store on the way home.",
    "Need to remember to drop off the dry cleaning and mail a package tomorrow morning.",
    "Paid the electric bill online; confirmation number saved in my inbox.",
    "Scheduled an oil change and tire rotation for next Tuesday at 2 PM.",
    "Ordered replacement AA batteries and printer ink; arriving Friday.",
    "Quick reminder to call the dentist office back to confirm Thursday's cleaning.",
    "Had leftover pasta for lunch and took the recycling out to the curb.",
    "Checked the HVAC air filter; it needs to be swapped next month.",
    "Returned the wrong phone charger at the desk and kept the receipt.",
    "Filled up the gas tank on the highway and checked the tire pressure.",
]


def _tokenize_bm25(text: str) -> list[str]:
    return WORD_RE.findall(text.lower())


class SimpleBM25:
    """Minimal pure-Python BM25 (k1=1.5, b=0.75) for deterministic CPU candidate pools."""

    def __init__(self, doc_ids: list[str], doc_texts: list[str], k1: float = 1.5, b: float = 0.75) -> None:
        self.doc_ids = doc_ids
        self.k1 = k1
        self.b = b
        self.doc_tfs: list[collections.Counter[str]] = []
        self.doc_lens: list[int] = []
        df: collections.Counter[str] = collections.Counter()
        for text in doc_texts:
            toks = _tokenize_bm25(text)
            tf = collections.Counter(toks)
            self.doc_tfs.append(tf)
            self.doc_lens.append(len(toks))
            for t in tf:
                df[t] += 1
        self.n_docs = len(doc_ids)
        self.avgdl = (sum(self.doc_lens) / self.n_docs) if self.n_docs else 1.0
        self.idf: dict[str, float] = {
            t: math.log(1.0 + (self.n_docs - freq + 0.5) / (freq + 0.5))
            for t, freq in df.items()
        }

    def top_k(self, query: str, k: int = 50) -> list[tuple[str, float]]:
        q_toks = _tokenize_bm25(query)
        scores = np.zeros(self.n_docs, dtype=np.float32)
        for t in q_toks:
            idf = self.idf.get(t)
            if idf is None:
                continue
            for i, tf_map in enumerate(self.doc_tfs):
                tf = tf_map.get(t, 0)
                if tf == 0:
                    continue
                dl = self.doc_lens[i]
                denom = tf + self.k1 * (1.0 - self.b + self.b * dl / self.avgdl)
                scores[i] += idf * (tf * (self.k1 + 1.0)) / denom
        if k >= self.n_docs:
            idx = np.argsort(-scores)
        else:
            part = np.argpartition(-scores, k)[:k]
            idx = part[np.argsort(-scores[part])]
        return [(self.doc_ids[int(i)], float(scores[int(i)])) for i in idx]


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _sigmoid(x: float) -> float:
    if x >= 0:
        z = math.exp(-x)
        return 1.0 / (1.0 + z)
    z = math.exp(x)
    return z / (1.0 + z)


def _prob_calibrated(logit: float) -> float:
    """Gate 3 calibrated MiniLM mapping: prob = sigmoid((logit + 2) / 2)."""
    return _sigmoid((logit + 2.0) / 2.0)


def _compute_ndcg_at_k(
    rankings_path: Path,
    qrels_map: dict[str, dict[str, int]],
    k: int = 10,
) -> dict[str, float]:
    """Direct nDCG@k / recall@k / hit@k cross-check matching GutenBench binary/graded qrels."""
    ndcgs: list[float] = []
    recalls: list[float] = []
    hits: list[float] = []
    with rankings_path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            row = json.loads(line)
            tid = row["topic_id"]
            rels_for_topic = qrels_map.get(tid)
            if not rels_for_topic:
                continue
            pos_rels = [r for r in rels_for_topic.values() if r > 0]
            if not pos_rels:
                continue
            ideal = sorted(pos_rels, reverse=True)[:k]
            idcg = sum(((2**r - 1) / math.log2(i + 2)) for i, r in enumerate(ideal))
            ranked = row.get("ranking", [])[:k]
            dcg = 0.0
            n_hit = 0
            for i, item in enumerate(ranked):
                r = rels_for_topic.get(item["doc_id"], 0)
                if r > 0:
                    dcg += (2**r - 1) / math.log2(i + 2)
                    n_hit += 1
            ndcgs.append(dcg / idcg if idcg > 0 else 0.0)
            recalls.append(n_hit / len(pos_rels))
            hits.append(1.0 if n_hit > 0 else 0.0)
    n = len(ndcgs) or 1
    return {
        "n_topics_with_pos": len(ndcgs),
        "ndcg@10": round(sum(ndcgs) / n, 4),
        "recall@10": round(sum(recalls) / n, 4),
        "hit@10": round(sum(hits) / n, 4),
    }


class OnnxReranker:
    def __init__(self, model_dir: Path, max_length: int = 384) -> None:
        self.model_path = model_dir / "model_int8.onnx"
        self.tok_path = model_dir / "tokenizer.json"
        self.max_length = max_length
        if not self.model_path.exists():
            raise FileNotFoundError(f"Missing {self.model_path}")
        if not self.tok_path.exists():
            raise FileNotFoundError(f"Missing {self.tok_path}")

        self.tokenizer = AutoTokenizer.from_pretrained(str(model_dir), use_fast=True)

        opts = ort.SessionOptions()
        opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        self.sess = ort.InferenceSession(
            str(self.model_path),
            sess_options=opts,
            providers=["CPUExecutionProvider"],
        )
        self.input_names = [inp.name for inp in self.sess.get_inputs()]
        self.output_names = [o.name for o in self.sess.get_outputs()]

    def score_pairs(self, pairs: list[tuple[str, str]], batch_size: int = 64) -> list[float]:
        if not pairs:
            return []
        # Sort by combined character length to minimize padding waste on CPU.
        order = sorted(range(len(pairs)), key=lambda i: len(pairs[i][0]) + len(pairs[i][1]))
        out_logits = [0.0] * len(pairs)
        for start in range(0, len(order), batch_size):
            idxs = order[start : start + batch_size]
            queries = [pairs[i][0] for i in idxs]
            passages = [pairs[i][1] for i in idxs]
            enc = self.tokenizer(
                queries,
                passages,
                padding=True,
                truncation=True,
                max_length=self.max_length,
                return_tensors="np",
            )
            feeds: dict[str, np.ndarray] = {}
            for name in self.input_names:
                if name in enc:
                    feeds[name] = enc[name].astype(np.int64)
            out = self.sess.run(None, feeds)[0]
            if out.ndim == 2 and out.shape[1] == 2:
                vals = (out[:, 1] - out[:, 0]).astype(np.float64).tolist()
            else:
                vals = out.reshape(-1).astype(np.float64).tolist()
            for idx, v in zip(idxs, vals):
                out_logits[idx] = float(v)
        return out_logits


def _eval_gate_a(reranker: OnnxReranker) -> dict[str, Any]:
    t0 = time.monotonic()
    entries = parse_golden()
    anchors = json.loads((ROOT / "scripts/bakeoff-v2/anchors_v2.json").read_text(encoding="utf-8"))

    pool_ids: list[str] = []
    pool_texts: list[str] = []
    pool_meta: dict[str, dict[str, Any]] = {}
    with (ROOT / "scripts/bakeoff-v2/eval_pool_v2.jsonl").open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            row = json.loads(line)
            cid = row["chunk_id"]
            pool_ids.append(cid)
            pool_texts.append(row["text"])
            pool_meta[cid] = row

    bm25 = SimpleBM25(pool_ids, pool_texts)

    # 1) End-to-end BM25 top-50 -> rerank over 50 golden entries (batch all pairs once)
    bm25_results: dict[str, list[dict[str, Any]]] = {}
    rerank_results: dict[str, list[dict[str, Any]]] = {}
    all_golden_pairs: list[tuple[str, str]] = []
    golden_slices: list[tuple[dict[str, Any], list[tuple[str, float]], int, int]] = []

    for entry in entries:
        gid = entry["id"]
        query = entry["journal"]
        top50 = bm25.top_k(query, k=50)
        bm25_results[gid] = [{"chunk_id": cid, "score": sc} for cid, sc in top50]
        s = len(all_golden_pairs)
        for cid, _ in top50:
            all_golden_pairs.append((query, pool_meta[cid]["text"]))
        golden_slices.append((entry, top50, s, len(all_golden_pairs)))

    print(f"[gate-a] Scoring {len(all_golden_pairs)} golden BM25 top-50 pairs on CPU...", flush=True)
    all_golden_logits = reranker.score_pairs(all_golden_pairs, batch_size=64)

    any_echo_at_5_bm25 = 0
    any_echo_at_5_rerank = 0
    n_scored = 0
    hub_works_top5: collections.Counter[str] = collections.Counter()

    for entry, top50, s, e in golden_slices:
        gid = entry["id"]
        logits = all_golden_logits[s:e]
        ranked = sorted(
            [
                {"chunk_id": cid, "logit": lg, "prob": _sigmoid(lg), "prob_cal": _prob_calibrated(lg)}
                for (cid, _), lg in zip(top50, logits)
            ],
            key=lambda x: x["logit"],
            reverse=True,
        )
        rerank_results[gid] = [{"chunk_id": r["chunk_id"], "score": r["logit"]} for r in ranked]

        rec = anchors.get(gid)
        if not rec:
            continue
        scored_echoes = [ec for ec in rec.get("echoes", []) if ec.get("chunks")]
        if not scored_echoes:
            continue
        n_scored += 1
        gold_chunks = {c for ec in scored_echoes for c in ec["chunks"]}
        if any(cid in gold_chunks for cid, _ in top50[:5]):
            any_echo_at_5_bm25 += 1
        if any(r["chunk_id"] in gold_chunks for r in ranked[:5]):
            any_echo_at_5_rerank += 1
        for r in ranked[:5]:
            hub_works_top5[pool_meta[r["chunk_id"]].get("work_id", "unknown")] += 1

    bm25_score = score_golden(bm25_results, anchors)
    rerank_score = score_golden(rerank_results, anchors)
    bm25_score.pop("per_entry", None)
    rerank_score.pop("per_entry", None)

    # 2) Direct anchor scoring (positives vs hard negatives & random pool negatives per entry)
    rng = np.random.default_rng(42)
    pos_logits: list[float] = []
    hn_logits: list[float] = []
    rand_logits: list[float] = []
    anchor_pairs: list[tuple[str, str]] = []
    anchor_tags: list[str] = []

    for entry in entries:
        gid = entry["id"]
        rec = anchors.get(gid)
        if not rec:
            continue
        query = entry["journal"]
        pos_cids = {c for ec in rec.get("echoes", []) for c in ec.get("chunks", []) if c in pool_meta}
        neg_cids = set()
        if rec.get("negative"):
            neg_cids = {c for c in rec["negative"].get("chunks", []) if c in pool_meta} - pos_cids
        for c in pos_cids:
            anchor_pairs.append((query, pool_meta[c]["text"]))
            anchor_tags.append("pos")
        for c in neg_cids:
            anchor_pairs.append((query, pool_meta[c]["text"]))
            anchor_tags.append("hn")
        for _ in range(min(5, len(pos_cids) * 2 or 3)):
            rc = pool_ids[int(rng.integers(0, len(pool_ids)))]
            if rc not in pos_cids:
                anchor_pairs.append((query, pool_meta[rc]["text"]))
                anchor_tags.append("rand")

    all_anchor_logits = reranker.score_pairs(anchor_pairs, batch_size=64)
    for lg, tag in zip(all_anchor_logits, anchor_tags):
        if tag == "pos":
            pos_logits.append(lg)
        elif tag == "hn":
            hn_logits.append(lg)
        else:
            rand_logits.append(lg)

    y_bin = [1] * len(pos_logits) + [0] * (len(hn_logits) + len(rand_logits))
    y_score = pos_logits + hn_logits + rand_logits
    anchor_auc = float(roc_auc_score(y_bin, y_score)) if len(set(y_bin)) > 1 else 0.0

    # 3) 10 mundane silence entries vs BM25 top-50 pool (batched)
    all_mundane_pairs: list[tuple[str, str]] = []
    mundane_slices: list[tuple[int, str, int, int]] = []
    for idx, q in enumerate(DEFAULT_MUNDANE_ENTRIES, start=1):
        top50 = bm25.top_k(q, k=50)
        s = len(all_mundane_pairs)
        for cid, _ in top50:
            all_mundane_pairs.append((q, pool_meta[cid]["text"]))
        mundane_slices.append((idx, q, s, len(all_mundane_pairs)))
    all_mundane_logits = reranker.score_pairs(all_mundane_pairs, batch_size=64)

    mundane_details = []
    silent_plain_006 = 0
    silent_plain_003 = 0
    silent_cal_006 = 0
    silent_cal_003 = 0
    silent_plain_050 = 0
    for idx, q, s, e in mundane_slices:
        logits = all_mundane_logits[s:e]
        max_lg = max(logits)
        p_plain = _sigmoid(max_lg)
        p_cal = _prob_calibrated(max_lg)
        if p_plain < 0.06:
            silent_plain_006 += 1
        if p_plain < 0.03:
            silent_plain_003 += 1
        if p_cal < 0.06:
            silent_cal_006 += 1
        if p_cal < 0.03:
            silent_cal_003 += 1
        if p_plain < 0.50:
            silent_plain_050 += 1
        mundane_details.append({
            "id": f"M{idx:02d}",
            "query": q,
            "max_logit": round(max_lg, 4),
            "max_prob_plain": round(p_plain, 4),
            "max_prob_cal_g3": round(p_cal, 4),
        })

    top_hubs = hub_works_top5.most_common(5)
    total_top5_slots = sum(hub_works_top5.values()) or 1
    res = {
        "elapsed_seconds": round(time.monotonic() - t0, 1),
        "n_golden_entries": len(entries),
        "n_scored_entries": n_scored,
        "bm25_top50_baseline": {
            **bm25_score,
            "any_echo_at_5": round(any_echo_at_5_bm25 / n_scored, 4) if n_scored else 0.0,
        },
        "bm25_top50_plus_minilm_rerank": {
            **rerank_score,
            "any_echo_at_5": round(any_echo_at_5_rerank / n_scored, 4) if n_scored else 0.0,
        },
        "hub_balance_top5": [
            {"work_id": w, "count": c, "share": round(c / total_top5_slots, 3)}
            for w, c in top_hubs
        ],
        "anchor_pair_discrimination": {
            "n_pos": len(pos_logits),
            "n_hard_neg": len(hn_logits),
            "n_rand_neg": len(rand_logits),
            "roc_auc_pos_vs_neg": round(anchor_auc, 4),
            "pos_mean_logit": round(float(np.mean(pos_logits)), 4) if pos_logits else 0.0,
            "pos_mean_prob_plain": round(float(np.mean([_sigmoid(x) for x in pos_logits])), 4) if pos_logits else 0.0,
            "hn_mean_logit": round(float(np.mean(hn_logits)), 4) if hn_logits else 0.0,
            "rand_mean_logit": round(float(np.mean(rand_logits)), 4) if rand_logits else 0.0,
        },
        "mundane_silence_10": {
            "source": "DEFAULT_MUNDANE_ENTRIES (10 logistics/errand entries)",
            "silent_plain_sigmoid_at_0_50": f"{silent_plain_050}/10",
            "silent_plain_sigmoid_at_0_06": f"{silent_plain_006}/10",
            "silent_plain_sigmoid_at_0_03": f"{silent_plain_003}/10",
            "silent_cal_g3_at_0_06": f"{silent_cal_006}/10",
            "silent_cal_g3_at_0_03": f"{silent_cal_003}/10",
            "entries": mundane_details,
        },
    }
    print(f"[gate-a] Done in {res['elapsed_seconds']}s: AnyEcho@5={res['bm25_top50_plus_minilm_rerank']['any_echo_at_5']}, anchor_auc={anchor_auc:.4f}, mundane_cal_0.06={silent_cal_006}/10", flush=True)
    return res


def _eval_gate_b(reranker: OnnxReranker, work_dir: Path) -> dict[str, Any]:
    t0 = time.monotonic()
    data_dir = ROOT / "scripts" / "gutenbench" / "data"

    corpus: dict[str, dict[str, Any]] = {}
    with (data_dir / "corpus.jsonl").open("r", encoding="utf-8") as f:
        for line in f:
            row = json.loads(line)
            corpus[row["doc_id"]] = row

    topics: dict[str, dict[str, Any]] = {}
    with (data_dir / "topics.jsonl").open("r", encoding="utf-8") as f:
        for line in f:
            row = json.loads(line)
            topics[row["id"]] = row

    qrels_by_topic: dict[str, list[dict[str, Any]]] = collections.defaultdict(list)
    qrels_map: dict[str, dict[str, int]] = collections.defaultdict(dict)
    all_pairs: list[tuple[str, str]] = []
    pair_meta: list[tuple[str, str, int]] = []
    with (data_dir / "qrels.jsonl").open("r", encoding="utf-8") as f:
        for line in f:
            row = json.loads(line)
            tid = row["topic_id"]
            did = row["doc_id"]
            rel = int(row["relevance"])
            if tid in topics and did in corpus:
                qrels_by_topic[tid].append(row)
                qrels_map[tid][did] = rel
                all_pairs.append((topics[tid]["text"], corpus[did]["text"][:1600]))
                pair_meta.append((tid, did, rel))

    print(f"[gate-b] Scoring {len(all_pairs)} held-out GutenBench qrels pairs on CPU...", flush=True)
    logits = reranker.score_pairs(all_pairs, batch_size=64)

    rels = [m[2] for m in pair_meta]
    y_bin = [1 if r > 0 else 0 for r in rels]
    auc = float(roc_auc_score(y_bin, logits)) if len(set(y_bin)) > 1 else 0.0
    corr = float(spearmanr(rels, logits).statistic or 0.0)

    scores_by_topic: dict[str, dict[str, float]] = collections.defaultdict(dict)
    for (tid, did, _), lg in zip(pair_meta, logits):
        scores_by_topic[tid][did] = lg

    pools = []
    for tid, qrows in qrels_by_topic.items():
        q_text = topics[tid]["text"]
        q_toks = set(_tokenize_bm25(q_text))
        cands = []
        for qr in qrows:
            did = qr["doc_id"]
            doc = corpus[did]
            d_toks = _tokenize_bm25(doc["text"])
            overlap = sum(1 for t in d_toks if t in q_toks) / max(1.0, math.sqrt(len(d_toks)))
            cands.append({
                "id": did,
                "workId": "web",
                "library": "scripture",
                "source": doc.get("start", "GEN.1.1"),
                "denseScore": round(float(overlap), 6),
                "rerankLogit": round(float(scores_by_topic[tid][did]), 6),
            })
        pools.append({"topic_id": tid, "candidates": cands})

    g3_dir = work_dir / "gate3_eval"
    g3_dir.mkdir(parents=True, exist_ok=True)
    pools_path = g3_dir / "pools.json"
    configs_path = g3_dir / "configs.json"
    pools_path.write_text(json.dumps(pools), encoding="utf-8")

    configs = [
        {
            "name": "pure_rerank_alpha0",
            "alpha": 0.0,
            "silenceThreshold": 0.0,
            "perWorkCap": 50,
            "perBibleBookCap": 0,
            "topK": 10,
            "probMap": {"kind": "offset_temperature", "b": -2.0, "T": 2.0},
        },
        {
            "name": "fused_alpha060_nosilence",
            "alpha": 0.60,
            "silenceThreshold": 0.0,
            "perWorkCap": 50,
            "perBibleBookCap": 0,
            "topK": 10,
            "probMap": {"kind": "offset_temperature", "b": -2.0, "T": 2.0},
        },
        {
            "name": "fused_alpha060_cal_thr006",
            "alpha": 0.60,
            "silenceThreshold": 0.06,
            "perWorkCap": 50,
            "perBibleBookCap": 0,
            "topK": 10,
            "probMap": {"kind": "offset_temperature", "b": -2.0, "T": 2.0},
        },
        {
            "name": "fused_alpha060_cal_thr003",
            "alpha": 0.60,
            "silenceThreshold": 0.03,
            "perWorkCap": 50,
            "perBibleBookCap": 0,
            "topK": 10,
            "probMap": {"kind": "offset_temperature", "b": -2.0, "T": 2.0},
        },
        {
            "name": "fused_alpha060_plain_thr006",
            "alpha": 0.60,
            "silenceThreshold": 0.06,
            "perWorkCap": 50,
            "perBibleBookCap": 0,
            "topK": 10,
            "probMap": {"kind": "sigmoid"},
        },
    ]
    configs_path.write_text(json.dumps(configs, indent=2), encoding="utf-8")

    fuse_out = g3_dir / "fuse_out"
    subprocess.check_call(
        [
            "node",
            str(ROOT / "scripts" / "gutenbench" / "calibrate_gate3_fuse.mjs"),
            "--pools", str(pools_path),
            "--configs", str(configs_path),
            "--outdir", str(fuse_out),
        ],
        cwd=str(ROOT),
    )

    score_results: dict[str, Any] = {}
    ranking_paths = [str(fuse_out / f"{cfg['name']}.jsonl") for cfg in configs]
    labels = [cfg["name"] for cfg in configs]

    # Call the repo's official GutenBench scorer with positional rankings BEFORE --labels
    official_json_path = g3_dir / "gutenbench_official.json"
    official_md_path = g3_dir / "gutenbench_official.md"
    official_stdout = ""
    official_error = None
    try:
        proc = subprocess.run(
            [
                sys.executable,
                str(ROOT / "scripts" / "gutenbench" / "score.py"),
                *ranking_paths,
                "--labels",
                *labels,
                "--out",
                str(official_json_path),
                "--md",
                str(official_md_path),
            ],
            cwd=str(ROOT),
            text=True,
            capture_output=True,
            check=True,
        )
        official_stdout = (proc.stdout or "").strip()
    except subprocess.CalledProcessError as e:
        official_error = f"rc={e.returncode}: {(e.stderr or e.stdout or '').strip()[:1000]}"

    for cfg in configs:
        name = cfg["name"]
        rankings_path = fuse_out / f"{name}.jsonl"
        topics_info_path = fuse_out / f"{name}.topics.json"
        tinfo = json.loads(topics_info_path.read_text(encoding="utf-8"))
        n_silent = sum(1 for v in tinfo.values() if v.get("silent"))
        score_results[name] = {
            "n_topics": len(tinfo),
            "n_silent": n_silent,
            "direct_metrics": _compute_ndcg_at_k(rankings_path, qrels_map, k=10),
        }

    official_md = official_md_path.read_text(encoding="utf-8").strip() if official_md_path.exists() else ""
    official_json = json.loads(official_json_path.read_text(encoding="utf-8")) if official_json_path.exists() else None

    return {
        "elapsed_seconds": round(time.monotonic() - t0, 1),
        "n_topics": len(qrels_by_topic),
        "n_qrels_pairs": len(all_pairs),
        "pool_note": (
            "Evaluated on the exact 10,753-pair held-out GutenBench qrels pool "
            "using a lexical-overlap denseScore proxy inside perLibraryZScoreFuse "
            "(packaged EmbeddingGemma-2 dense vectors are not bundled in this CPU job)."
        ),
        "qrels_pair_metrics": {
            "roc_auc": round(auc, 4),
            "spearman": round(corr, 4),
        },
        "gate3_fuse_configs": score_results,
        "official_score_py_stdout": official_stdout,
        "official_score_py_md": official_md,
        "official_score_py_json": official_json,
        "official_score_py_error": official_error,
        "reference_bars": {
            "gate2_pure_minilm_int8_ndcg10": 0.6389,
            "gate3_fused_alpha060_ndcg10": 0.6584,
            "gate3_journal_e2e_thr006_ndcg10": 0.6546,
            "gate3_reader_e2e_thr003_ndcg10": 0.6576,
        },
    }


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--model-dir", default="reranker_bundle")
    p.add_argument("--out-dir", default="eval_out")
    args = p.parse_args()

    model_dir = Path(args.model_dir)
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    manifest_path = model_dir / "onnx_manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.exists() else {}
    actual_sha = _sha256(model_dir / "model_int8.onnx")

    print(f"[eval] Loading {model_dir / 'model_int8.onnx'} (sha256={actual_sha[:16]}...)", flush=True)
    reranker = OnnxReranker(model_dir)

    gate_a = _eval_gate_a(reranker)
    (out_dir / "gate_a_results.json").write_text(json.dumps(gate_a, indent=2) + "\n", encoding="utf-8")

    gate_b = _eval_gate_b(reranker, out_dir)

    report = {
        "model": "reranker-minilm-v2",
        "sha256": actual_sha,
        "manifest_sha256_match": (manifest.get("sha256") == actual_sha) if manifest else None,
        "input_names": reranker.input_names,
        "output_names": reranker.output_names,
        "gate_a": gate_a,
        "gate_b": gate_b,
    }
    (out_dir / "dual_gate_results.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")

    ga_b = gate_a["bm25_top50_baseline"]
    ga_r = gate_a["bm25_top50_plus_minilm_rerank"]
    ga_d = gate_a["anchor_pair_discrimination"]
    ga_m = gate_a["mundane_silence_10"]
    lines = [
        "## Dual-Gate Evaluation — `reranker-minilm-v2` (`model_int8.onnx`)",
        "",
        f"- **SHA-256:** `{actual_sha}` (matches manifest: `{report['manifest_sha256_match']}`)",
        f"- **Contract:** `{reranker.input_names}` → `{reranker.output_names}`",
        f"- **Timing:** Gate A `{gate_a['elapsed_seconds']}s` | Gate B `{gate_b['elapsed_seconds']}s`",
        "",
        "### Gate A — 50-Entry Resonance Golden Set + 10 Mundane Silence Entries",
        "",
        "| Metric | BM25 top-50 | BM25 top-50 + `reranker-minilm-v2` |",
        "| --- | --- | --- |",
        f"| AnyEcho@5 | {ga_b['any_echo_at_5']} | **{ga_r['any_echo_at_5']}** |",
        f"| Recall@10 (any) | {ga_b['recall@10_any']} | **{ga_r['recall@10_any']}** |",
        f"| Recall@3 (primary) | {ga_b['recall@3_primary']} | **{ga_r['recall@3_primary']}** |",
        f"| Echo Recall@10 | {ga_b['echo_recall@10']} | **{ga_r['echo_recall@10']}** |",
        f"| HN violations @10 | {ga_b['hn_violation_entries']} | **{ga_r['hn_violation_entries']}** |",
        f"| MRR (top-25) | {ga_b['mrr']} | **{ga_r['mrr']}** |",
        "",
        f"- **Anchor pair discrimination:** ROC-AUC `{ga_d['roc_auc_pos_vs_neg']}` (pos mean logit `{ga_d['pos_mean_logit']}`, hard-neg `{ga_d['hn_mean_logit']}`, rand-neg `{ga_d['rand_mean_logit']}`)",
        f"- **Hub balance (top-5):** `{gate_a['hub_balance_top5']}`",
        f"- **10 Mundane Silence:** plain sigmoid `<0.50`: `{ga_m['silent_plain_sigmoid_at_0_50']}` | `<0.06`: `{ga_m['silent_plain_sigmoid_at_0_06']}` | `<0.03`: `{ga_m['silent_plain_sigmoid_at_0_03']}` | Gate 3 mapped `<0.06`: `{ga_m['silent_cal_g3_at_0_06']}` | `<0.03`: `{ga_m['silent_cal_g3_at_0_03']}`",
        "",
        "### Gate B — Held-Out GutenBench (10,753 qrels pairs, exam-only)",
        "",
        f"- **qrels pair ROC-AUC:** `{gate_b['qrels_pair_metrics']['roc_auc']}` | **Spearman:** `{gate_b['qrels_pair_metrics']['spearman']}`",
        f"- **Note:** {gate_b['pool_note']}",
        "- **Reference bars (EmbeddingGemma-2 top-50 pool):** Gate 2 pure MiniLM INT8 = `0.6389` | Gate 3 fused `α=0.60` = **`0.6584`** | Journal e2e (`0.06`) = `0.6546` | Reader e2e (`0.03`) = `0.6576`",
        "",
    ]
    if gate_b["official_score_py_md"]:
        lines.extend(["#### Official `scripts/gutenbench/score.py` Output", "", gate_b["official_score_py_md"], ""])
    elif gate_b["official_score_py_error"]:
        lines.extend([f"- **Official `score.py` error:** `{gate_b['official_score_py_error']}`", ""])

    lines.extend([
        "#### Gate 3 Fusion Configs (Direct Metrics + Silence Counts)",
        "",
        "| Config | Silenced | nDCG@10 | Recall@10 | Hit@10 |",
        "| --- | --- | --- | --- | --- |",
    ])
    for name, info in gate_b["gate3_fuse_configs"].items():
        dm = info["direct_metrics"]
        lines.append(
            f"| `{name}` | {info['n_silent']}/{info['n_topics']} | **{dm['ndcg@10']}** | {dm['recall@10']} | {dm['hit@10']} |"
        )

    (out_dir / "dual_gate_summary.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("[eval] DONE. Wrote eval_out/dual_gate_summary.md", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
