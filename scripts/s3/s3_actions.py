#!/usr/bin/env python3
"""S3 (GitHub Actions route) — full-corpus re-embed of the canonical
104,692 chunks (corpus/chunks_v3.jsonl) with the packaged student-3
embedder, and production pack assembly.

Method = Gate 2's CORRECTED v2 method (Gate 2 report,
docs: gate2-packaged-rescore-report.md; local lineage
work/embed_gb2.py + work/s3_embed.py in the iter3-packaged tree):

  - graph: embedder_dequant_graph.onnx (path-(b) dequant-in-graph,
    sha256 d5f00b5692202911...), downloaded from release
    `engine-student3-v1` and hash-verified before use
  - tokenizer: embedder_tokenizer.json (sha256 22c064aaa468855d...),
    truncation max_length=1024
  - each encoding stripped by its OWN attention_mask before batching —
    the Gate 2 v1 padding bug (padded positions treated as content)
    must never recur
  - doc prompt 'title: none | text: ' + text for every chunk
  - ORT session with ORT_DISABLE_ALL at creation (no constant folding —
    folding materializes the dequantized weights, the spike §7 hazard)
  - masked mean-pool -> slice 768->384 -> L2-normalize
  - length-sorted batching within 2,048-row blocks (padding waste
    x1.60 -> x1.01); embeddings are batch-composition invariant under
    correct masking, and rows are scattered back to file order

Subcommands:
  sanity      embed the Gate 2 section-7 sample fixture (315 docs +
              100 queries, scripts/s3/s3_sample_fixture.npz) and gate
              on mean cosine >= 0.9999 vs the PyTorch truth on BOTH
              sets (Gate 2 v2 measured 0.999968 / 0.999958)
  embed-shard embed one contiguous slice of chunks_v3.jsonl; writes
              shard-<i>.npz (global row indices + float32 embeddings)
              and shard-<i>.json (stats) to --out-dir
  assemble    merge all shard npz files with exact-coverage checks,
              verify count/dims/norms, then build the production packs
              (RVEC writer + manifest schema imported from the repo's
              scripts/corpus/build_packs.py) into --out-dir
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import sys
import time
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

EXPECTED_CHUNKS_SHA = "5ff0fd5577e3b4cf8c5d2c5e917acadad7918c80f8d77d8c37ce0aacee454b30"
EXPECTED_ROWS = 104_692
GRAPH_SHA = "d5f00b5692202911ebe6f8ec0c55454f8f6b3b935942072c4690a7813090f906"
TOKENIZER_SHA = "22c064aaa468855d6211fe5c2ec8fdec595c97c55eb2ffd3b9fdf71a93b16292"
MAXLEN = 1024
DIM = 384
BLOCK = 2048
DOC_PREFIX = "title: none | text: "
QUERY_PREFIX = "task: search result | query: "
SANITY_GATE = 0.9999

# Pack identity (staging only — the prospective release tag is NOT
# published by this pipeline; publishing is a separate gated step).
PACK_RELEASE_TAG = "corpus-packs-student-384d"
PACK_VERSION = "2.0.0"
MODEL_ID = "embeddinggemma-2-student-int4-384d"
REPO = "michaelhmiv/resonance"


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def verify_chunks(path: Path) -> int:
    digest = sha256_file(path)
    assert digest == EXPECTED_CHUNKS_SHA, (
        f"chunks sha256 {digest} != canonical {EXPECTED_CHUNKS_SHA} — "
        "refusing to embed a non-canonical corpus build")
    with path.open() as fh:
        n = sum(1 for line in fh if line.strip())
    assert n == EXPECTED_ROWS, f"chunks rows {n} != {EXPECTED_ROWS}"
    print(f"chunks verified: sha256 OK, {n} rows", flush=True)
    return n


def verify_engine_assets(graph: Path, tokenizer: Path) -> None:
    g = sha256_file(graph)
    t = sha256_file(tokenizer)
    assert g == GRAPH_SHA, f"graph sha256 {g} != {GRAPH_SHA}"
    assert t == TOKENIZER_SHA, f"tokenizer sha256 {t} != {TOKENIZER_SHA}"
    print("engine assets verified: graph + tokenizer sha256 OK", flush=True)


def make_tokenizer(tokenizer_path: Path):
    from tokenizers import Tokenizer
    tk = Tokenizer.from_file(str(tokenizer_path))
    tk.enable_truncation(max_length=MAXLEN)
    return tk


def encode(tk, texts):
    """Gate 2 v2 fix: strip each encoding by its own attention_mask."""
    return [[i for i, m in zip(e.ids, e.attention_mask) if m == 1]
            for e in tk.encode_batch(texts)]


def pad_batch(idss):
    n = max(len(x) for x in idss)
    ids = np.zeros((len(idss), n), dtype=np.int64)
    mask = np.zeros((len(idss), n), dtype=np.int64)
    for i, x in enumerate(idss):
        ids[i, :len(x)] = x
        mask[i, :len(x)] = 1
    return ids, mask


def pool_slice_norm(hidden, mask):
    m = mask.astype(np.float32)[..., None]
    pooled = (hidden * m).sum(1) / np.clip(m.sum(1), 1e-9, None)
    E = pooled[:, :384]
    return E / np.linalg.norm(E, axis=1, keepdims=True)


def make_session(graph_path: Path, threads: int):
    import onnxruntime as ort
    so = ort.SessionOptions()
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_DISABLE_ALL
    so.intra_op_num_threads = threads
    # Arena off mirrors the validated local S3 config (peak-RSS control);
    # optimization level above is the load-bearing setting.
    so.enable_cpu_mem_arena = False
    so.enable_mem_pattern = False
    return ort.InferenceSession(str(graph_path), sess_options=so,
                                providers=["CPUExecutionProvider"])


def embed_texts(sess, tk, texts, batch_size):
    """Embed texts (already prefixed) in order; returns (n, 384) f32."""
    idss = encode(tk, texts)
    out = np.zeros((len(idss), DIM), dtype=np.float32)
    order = np.argsort([len(x) for x in idss], kind="stable")
    for j in range(0, len(idss), batch_size):
        sel = order[j:j + batch_size]
        ids, mask = pad_batch([idss[k] for k in sel])
        h = sess.run(None, {"input_ids": ids, "attention_mask": mask})[0]
        out[sel] = pool_slice_norm(h.astype(np.float32), mask)
    return out


# ── sanity ────────────────────────────────────────────────────────────────

def cmd_sanity(args) -> int:
    import onnxruntime as ort
    import tokenizers
    print(f"versions: onnxruntime {ort.__version__}, "
          f"tokenizers {tokenizers.__version__}, numpy {np.__version__}",
          flush=True)
    verify_engine_assets(args.graph, args.tokenizer)
    z = np.load(args.fixture)
    tk = make_tokenizer(args.tokenizer)
    sess = make_session(args.graph, args.threads)
    print("session created (ORT_DISABLE_ALL)", flush=True)

    def stats(E, R):
        c = np.sum(E * R, axis=1)
        return {"mean": float(c.mean()), "min": float(c.min()),
                "frac<0.999": float((c < 0.999).mean()),
                "frac<0.99": float((c < 0.99).mean())}

    res = {}
    D = embed_texts(sess, tk, [DOC_PREFIX + t for t in z["doc_texts"]], 8)
    res["doc1024"] = stats(D, z["doc_truth"])
    print("doc:", res["doc1024"], flush=True)
    Q = embed_texts(sess, tk, [QUERY_PREFIX + t for t in z["query_texts"]], 32)
    res["query1024"] = stats(Q, z["query_truth"])
    print("query:", res["query1024"], flush=True)
    ok = (res["doc1024"]["mean"] >= SANITY_GATE
          and res["query1024"]["mean"] >= SANITY_GATE)
    res["gate"] = "PASS" if ok else "FAIL"
    print(json.dumps(res, indent=1), flush=True)
    print("S3 SANITY", res["gate"], flush=True)
    return 0 if ok else 1


# ── embed-shard ───────────────────────────────────────────────────────────

def cmd_embed_shard(args) -> int:
    verify_engine_assets(args.graph, args.tokenizer)
    n = verify_chunks(args.chunks)
    per = (n + args.num_shards - 1) // args.num_shards
    lo = args.shard * per
    hi = min(n, lo + per)
    assert lo < hi, f"empty shard {args.shard}"
    print(f"shard {args.shard}/{args.num_shards}: rows [{lo}, {hi}) "
          f"({hi - lo} rows)", flush=True)

    with args.chunks.open() as fh:
        lines = [line for i, line in enumerate(fh) if lo <= i < hi]
    assert len(lines) == hi - lo
    texts = [DOC_PREFIX + json.loads(l)["text"] for l in lines]

    tk = make_tokenizer(args.tokenizer)
    sess = make_session(args.graph, args.threads)
    print("session created (ORT_DISABLE_ALL)", flush=True)
    t0 = time.time()
    E = np.zeros((hi - lo, DIM), dtype=np.float32)
    for b0 in range(0, len(texts), BLOCK):
        E[b0:b0 + BLOCK] = embed_texts(sess, tk, texts[b0:b0 + BLOCK],
                                       args.batch_size)
        print(f"shard {args.shard}: {min(b0 + BLOCK, len(texts))}/"
              f"{len(texts)} rows ({time.time() - t0:.0f}s)", flush=True)
    norms = np.linalg.norm(E, axis=1)
    stats = {"shard": args.shard, "num_shards": args.num_shards,
             "rows": int(hi - lo), "first_row": int(lo),
             "last_row": int(hi - 1), "dim": DIM,
             "norm_min": float(norms.min()), "norm_max": float(norms.max()),
             "norm_mean": float(norms.mean()),
             "seconds": round(time.time() - t0, 1)}
    assert norms.min() > 0.999 and norms.max() < 1.001, stats
    args.out_dir.mkdir(parents=True, exist_ok=True)
    npz_path = args.out_dir / f"shard-{args.shard}.npz"
    with open(npz_path, "wb") as fh:  # file object: savez won't append .npz
        np.savez(fh, idx=np.arange(lo, hi, dtype=np.int64), emb=E)
    (args.out_dir / f"shard-{args.shard}.json").write_text(
        json.dumps(stats, indent=1) + "\n")
    print(json.dumps(stats), flush=True)
    print(f"S3 SHARD {args.shard} DONE", flush=True)
    return 0


# ── assemble ──────────────────────────────────────────────────────────────

def quantize_int8_384(vecs):
    """Symmetric per-vector int8 — identical math to build_packs /
    Gate 2 (scale = max_abs/127, rint, clip +-127)."""
    unit = np.asarray(vecs, dtype=np.float32)
    max_abs = np.max(np.abs(unit), axis=1)
    scales = np.where(max_abs > 1e-12, max_abs / 127.0, 1.0).astype(np.float32)
    inv = np.where(max_abs > 1e-12, 127.0 / max_abs, 0.0)[:, None]
    q = np.clip(np.rint(unit * inv), -127, 127).astype(np.int8)
    return q, scales


def cmd_assemble(args) -> int:
    repo_root = Path(__file__).resolve().parents[2]
    sys.path.insert(0, str(repo_root / "scripts" / "corpus"))
    import build_packs as bp

    n = verify_chunks(args.chunks)
    rows = bp.load_chunks(args.chunks)

    shard_files = sorted(args.shards_dir.glob("shard-*.npz"))
    assert shard_files, f"no shard-*.npz in {args.shards_dir}"
    E = np.zeros((n, DIM), dtype=np.float32)
    seen = np.zeros(n, dtype=bool)
    per_shard = []
    for sf in shard_files:
        z = np.load(sf)
        idx, emb = z["idx"], z["emb"]
        assert emb.shape == (len(idx), DIM) and emb.dtype == np.float32, \
            (sf, emb.shape, emb.dtype)
        assert not seen[idx].any(), f"duplicate rows from {sf}"
        seen[idx] = True
        E[idx] = emb
        per_shard.append({"file": sf.name, "rows": int(len(idx)),
                          "first_row": int(idx.min()),
                          "last_row": int(idx.max())})
    assert seen.all(), f"coverage: {(~seen).sum()} rows missing"
    norms = np.linalg.norm(E, axis=1)
    print(f"assembled {E.shape}; norms min {norms.min():.6f} "
          f"max {norms.max():.6f} mean {norms.mean():.6f}", flush=True)
    assert norms.min() > 0.999 and norms.max() < 1.001

    q, scales = quantize_int8_384(E)
    out = args.out_dir
    out.mkdir(parents=True, exist_ok=True)
    base_url = f"https://github.com/{REPO}/releases/download/{PACK_RELEASE_TAG}"

    # 1. Combined full-corpus index (chunk order) — byte-exact check.
    combined = out / "corpus-384d.vectors.rvec"
    bp.write_rvec(combined, q, scales)
    sz = combined.stat().st_size
    expected = 16 + n * 4 + n * DIM
    print(f"combined index: {sz} bytes (expected {expected})", flush=True)
    assert sz == expected == 40_620_512, (sz, expected)

    # Round-trip spot check on the combined index (int8 noise floor,
    # measured on the Gate 2 bench index: mean 0.999878, min 0.999822).
    deq = bp.read_rvec(combined)
    rng = np.random.default_rng(777)
    sel = rng.choice(n, size=512, replace=False)
    d = deq[sel] / np.linalg.norm(deq[sel], axis=1, keepdims=True)
    cos = np.sum(d * E[sel], axis=1)
    print(f"combined round-trip (512 sampled rows): mean cos "
          f"{cos.mean():.6f} min {cos.min():.6f}", flush=True)
    assert cos.mean() >= 0.9998 and cos.min() >= 0.9997, (cos.mean(), cos.min())

    # 2. Bible pack.
    bible_idxs = [i for i, r in enumerate(rows)
                  if r.get("source") == "bible" or r.get("work_id") == "web"]
    manifest_packs = []
    if bible_idxs:
        p_path = out / "bible-web.passages.jsonl.gz"
        v_path = out / "bible-web.vectors.rvec"
        with gzip.open(p_path, "wt", encoding="utf-8", compresslevel=6) as gz:
            for pos, row_idx in enumerate(bible_idxs):
                r = rows[row_idx]
                gz.write(json.dumps(
                    {"work_id": "web", "division": r.get("division"),
                     "chunk_index": pos, "text": r["text"]},
                    ensure_ascii=False) + "\n")
        bp.write_rvec(v_path, q[bible_idxs], scales[bible_idxs])
        manifest_packs.append({
            "id": "bible-web",
            "label": "World English Bible (384d vectors)",
            "description": "Scripture passages pre-embedded with the Resonance student engine (EmbeddingGemma-2 INT4, 384d).",
            "version": PACK_VERSION,
            "kind": "bible",
            "workCount": 66,
            "passageCount": len(bible_idxs),
            "dim": DIM,
            "quantization": "int8",
            "modelId": MODEL_ID,
            "passagesUrl": f"{base_url}/{p_path.name}",
            "passagesBytes": p_path.stat().st_size,
            "passagesSha256": bp.sha256_file(p_path),
            "vectorsUrl": f"{base_url}/{v_path.name}",
            "vectorsBytes": v_path.stat().st_size,
            "vectorsSha256": bp.sha256_file(v_path),
        })
        print(f"[pack bible-web] {len(bible_idxs):,} passages", flush=True)

    # 3. Per-work packs.
    work_indices = defaultdict(list)
    for i, r in enumerate(rows):
        if r.get("source") == "bible" or r.get("work_id") == "web":
            continue
        work_indices[r["work_id"]].append(i)

    used_slugs = set()
    manifest_works = []
    collection_work_ids = defaultdict(list)
    collection_passages = defaultdict(int)
    collection_bytes = defaultdict(int)
    for wid in sorted(work_indices.keys()):
        idxs = work_indices[wid]
        title, author, era, col_id = bp.metadata_for_work(wid)
        slug = bp.safe_slug(wid)
        if slug in used_slugs:
            slug = f"{slug}-{hashlib.sha1(wid.encode()).hexdigest()[:5]}"
        used_slugs.add(slug)
        p_path = out / f"work_{slug}.passages.jsonl.gz"
        v_path = out / f"work_{slug}.vectors.rvec"
        with gzip.open(p_path, "wt", encoding="utf-8", compresslevel=6) as gz:
            for pos, row_idx in enumerate(idxs):
                r = rows[row_idx]
                gz.write(json.dumps(
                    {"division": r.get("division"), "chapter": 1,
                     "chunk_index": pos, "text": r["text"]},
                    ensure_ascii=False) + "\n")
        bp.write_rvec(v_path, q[idxs], scales[idxs])
        p_bytes = p_path.stat().st_size
        v_bytes = v_path.stat().st_size
        manifest_works.append({
            "id": wid, "slug": slug, "title": title, "author": author,
            "era": era, "collectionId": col_id, "passageCount": len(idxs),
            "passagesUrl": f"{base_url}/{p_path.name}",
            "passagesBytes": p_bytes, "passagesSha256": bp.sha256_file(p_path),
            "vectorsUrl": f"{base_url}/{v_path.name}",
            "vectorsBytes": v_bytes, "vectorsSha256": bp.sha256_file(v_path),
        })
        collection_work_ids[col_id].append(wid)
        collection_passages[col_id] += len(idxs)
        collection_bytes[col_id] += p_bytes + v_bytes
    manifest_works.sort(key=lambda w: (w["collectionId"], w["author"], w["title"]))
    print(f"[packs] {len(manifest_works)} works", flush=True)

    manifest_collections = [{
        "id": col["id"], "label": col["label"], "era": col["era"],
        "description": col["description"],
        "workIds": collection_work_ids.get(col["id"], []),
        "passageCount": collection_passages.get(col["id"], 0),
        "totalBytes": collection_bytes.get(col["id"], 0),
    } for col in bp.COLLECTIONS]

    manifest = {
        "schemaVersion": 2,
        "releaseTag": PACK_RELEASE_TAG,
        "updatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "modelId": MODEL_ID,
        "modelRepo": "resonance-weights/iter3-packaged/graph/embedder_dequant_graph.onnx",
        "modelCommitSha": GRAPH_SHA,
        "dim": DIM,
        "quantization": "int8",
        "packs": manifest_packs,
        "collections": manifest_collections,
        "works": manifest_works,
    }
    (out / "packs-manifest.json").write_text(
        json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    total_vec = len(bible_idxs) + sum(len(v) for v in work_indices.values())
    print(f"vectors across packs: {total_vec} (corpus {n})", flush=True)
    assert total_vec == n

    # 4. Verification summary + sha256 inventory of everything staged.
    summary = {"vectors": int(n), "dim": DIM,
               "norm_min": float(norms.min()), "norm_max": float(norms.max()),
               "norm_mean": float(norms.mean()),
               "combined_index_bytes": int(sz),
               "roundtrip_mean_cos": float(cos.mean()),
               "roundtrip_min_cos": float(cos.min()),
               "shards": per_shard}
    (out / "s3-verification.json").write_text(
        json.dumps(summary, indent=1) + "\n")
    lines = []
    for f in sorted(out.iterdir()):
        if f.name == "SHA256SUMS":
            continue
        lines.append(f"{bp.sha256_file(f)}  {f.name}  {f.stat().st_size}")
    (out / "SHA256SUMS").write_text("\n".join(lines) + "\n")
    print(f"inventory: {len(lines)} files", flush=True)
    print("S3 ASSEMBLE DONE", flush=True)
    return 0


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="cmd", required=True)

    sp = sub.add_parser("sanity")
    sp.add_argument("--graph", type=Path, required=True)
    sp.add_argument("--tokenizer", type=Path, required=True)
    sp.add_argument("--fixture", type=Path, required=True)
    sp.add_argument("--threads", type=int, default=4)
    sp.set_defaults(fn=cmd_sanity)

    sp = sub.add_parser("embed-shard")
    sp.add_argument("--chunks", type=Path, required=True)
    sp.add_argument("--graph", type=Path, required=True)
    sp.add_argument("--tokenizer", type=Path, required=True)
    sp.add_argument("--shard", type=int, required=True)
    sp.add_argument("--num-shards", type=int, default=8)
    sp.add_argument("--out-dir", type=Path, required=True)
    sp.add_argument("--batch-size", type=int, default=32)
    sp.add_argument("--threads", type=int, default=4)
    sp.set_defaults(fn=cmd_embed_shard)

    sp = sub.add_parser("assemble")
    sp.add_argument("--chunks", type=Path, required=True)
    sp.add_argument("--shards-dir", type=Path, required=True)
    sp.add_argument("--out-dir", type=Path, required=True)
    sp.set_defaults(fn=cmd_assemble)

    args = p.parse_args()
    return args.fn(args)


if __name__ == "__main__":
    raise SystemExit(main())
