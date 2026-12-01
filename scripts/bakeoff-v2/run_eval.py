#!/usr/bin/env python3
"""Embed the v2 eval pool + golden queries with one candidate model.

Runs on a Colab runtime (or any machine with onnxruntime). Mirrors each
model's shipped recipe exactly:
- voyage: the app's recipe from apps/mobile/src/embedding/embeddingService.ts
  and packages/core/src/embedding.ts — pinned HF commit, query/doc prefixes,
  pooled output preferred, else masked mean-pool, MRL slice, L2-normalize.
- eg2: the bake-off v2 recipe — prompts from the model's own
  config_sentence_transformers.json, mean-pool, slice, normalize.

Embedding is partitioned (--part i/N) so a long CPU run fits inside the
Colab execute window; --combine merges the parts and writes ranked results
per dimension. Pooled vectors are saved unnormalized at full width so every
dimension variant is sliced from the same pass.
"""
import argparse, json, sys, time
from pathlib import Path

import numpy as np

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE))
from golden import parse_golden

VOYAGE_REPO = "onnx-community/voyage-4-nano-ONNX"
VOYAGE_SHA = "fb6f32cceb63b6eac92e1fdc08e00d03c41cdf5a"
VOYAGE_QUERY_PREFIX = "Represent the query for retrieving supporting documents: "
VOYAGE_DOC_PREFIX = "Represent the document for retrieval: "
EG2_REPO = "onnx-community/embeddinggemma-2-ONNX"


def load_model(model, onnx_file):
    from huggingface_hub import hf_hub_download
    import onnxruntime as ort
    repo = VOYAGE_REPO if model == "voyage" else EG2_REPO
    sha = VOYAGE_SHA if model == "voyage" else None
    kw = {"revision": sha} if sha else {}
    import shutil
    d = Path("/tmp/eval_model"); d.mkdir(exist_ok=True)
    local = {}
    for fn in [onnx_file, onnx_file + "_data"]:
        try:
            p = hf_hub_download(repo, fn, **kw)
            shutil.copy(p, d / Path(fn).name)
            local[fn] = (d / Path(fn).name).stat().st_size
        except Exception:
            if fn == onnx_file:
                raise
    sess = ort.InferenceSession(str(d / Path(onnx_file).name),
                                providers=["CPUExecutionProvider"])
    print("outputs:", [(o.name, o.shape) for o in sess.get_outputs()], flush=True)
    if model == "voyage":
        from tokenizers import Tokenizer
        tok_file = hf_hub_download(repo, "tokenizer.json", **kw)
        tok = Tokenizer.from_file(tok_file)
        tok.enable_padding()
        tok.enable_truncation(max_length=512)
        prompts = {"query": VOYAGE_QUERY_PREFIX, "document": VOYAGE_DOC_PREFIX}
    else:
        from transformers import AutoTokenizer
        cfg = json.loads(Path(hf_hub_download(repo, "config_sentence_transformers.json")).read_text())
        prompts = cfg.get("prompts", {})
        tok = AutoTokenizer.from_pretrained(repo)
    return tok, sess, prompts, sum(local.values())


def embed(model, tok, sess, texts, prefix, batch=32):
    out = []
    for i in range(0, len(texts), batch):
        chunk = [prefix + t for t in texts[i:i + batch]]
        if model == "voyage":
            encs = tok.encode_batch(chunk)
            maxlen = max(len(e.ids) for e in encs)
            ids = np.array([e.ids + [0] * (maxlen - len(e.ids)) for e in encs], dtype=np.int64)
            mask = np.array([e.attention_mask + [0] * (maxlen - len(e.attention_mask)) for e in encs], dtype=np.int64)
            enc = {"input_ids": ids, "attention_mask": mask}
        else:
            enc = tok(chunk, padding=True, truncation=True, max_length=512, return_tensors="np")
            enc = {k: v.astype(np.int64) for k, v in enc.items()}
        inputs = {inp.name: enc[inp.name] for inp in sess.get_inputs() if inp.name in enc}
        for inp in sess.get_inputs():  # inert extra inputs (EG2 modality feeds)
            if inp.name in inputs:
                continue
            shape = []
            for j, dd in enumerate(inp.shape):
                shape.append(dd if isinstance(dd, int) else (len(chunk) if j == 0 else 0))
            dt = np.float16 if "float16" in (inp.type or "") else np.float32
            inputs[inp.name] = np.zeros(shape, dtype=dt)
        res = sess.run(None, inputs)
        names = [o.name for o in sess.get_outputs()]
        pooled = None
        for n, r in zip(names, res):
            if r.ndim == 2 and ("sentence" in n or "pooler" in n):
                pooled = r
                break
        if pooled is None:
            r = res[0]
            m = enc["attention_mask"][..., None].astype(np.float32)
            pooled = (r * m).sum(1) / m.sum(1)
        out.append(pooled.astype(np.float32))
        if i and i % (batch * 20) == 0:
            print(f"  {i:,}/{len(texts):,}", flush=True)
    return np.concatenate(out)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True, choices=["voyage", "eg2"])
    ap.add_argument("--onnx-file", default="onnx/model_quantized.onnx")
    ap.add_argument("--tag", required=True)
    ap.add_argument("--part", type=int, default=0)
    ap.add_argument("--nparts", type=int, default=1)
    ap.add_argument("--combine", action="store_true")
    ap.add_argument("--dims", default="512,256")
    args = ap.parse_args()

    work = Path("/tmp/eval_work"); work.mkdir(exist_ok=True)
    pool = [json.loads(l) for l in (HERE / "eval_pool_v2.jsonl").open()]
    queries = parse_golden()

    if not args.combine:
        tok, sess, prompts, nbytes = load_model(args.model, args.onnx_file)
        print(f"model bytes: {nbytes:,}", flush=True)
        (work / f"{args.tag}_meta.json").write_text(json.dumps(
            {"model": args.model, "onnx_file": args.onnx_file, "bytes": nbytes}))
        lo = args.part * len(pool) // args.nparts
        hi = (args.part + 1) * len(pool) // args.nparts
        t0 = time.time()
        emb = embed(args.model, tok, sess, [p["text"] for p in pool[lo:hi]],
                    prompts.get("document", ""))
        np.save(work / f"{args.tag}_pool_{args.part}.npy", emb)
        print(f"pool part {args.part}: rows {lo}-{hi} in {time.time()-t0:.0f}s", flush=True)
        if args.part == 0:
            q = embed(args.model, tok, sess, [x["journal"] for x in queries],
                      prompts.get("query", ""))
            np.save(work / f"{args.tag}_query.npy", q)
            print(f"queries embedded {q.shape}", flush=True)
        return

    parts = [np.load(work / f"{args.tag}_pool_{k}.npy") for k in range(args.nparts)]
    pool_emb = np.concatenate(parts)
    query_emb = np.load(work / f"{args.tag}_query.npy")
    assert pool_emb.shape[0] == len(pool), (pool_emb.shape, len(pool))
    for dim in [int(x) for x in args.dims.split(",")]:
        if dim > pool_emb.shape[1]:
            print(f"skip dim {dim} > width {pool_emb.shape[1]}")
            continue
        P = pool_emb[:, :dim]; Q = query_emb[:, :dim]
        P = P / np.linalg.norm(P, axis=1, keepdims=True)
        Q = Q / np.linalg.norm(Q, axis=1, keepdims=True)
        sims = Q @ P.T
        results = {}
        for i, x in enumerate(queries):
            top = np.argsort(-sims[i])[:25]
            results[x["id"]] = [{"chunk_id": pool[j]["chunk_id"],
                                 "score": round(float(sims[i][j]), 4)} for j in top]
        out = work / f"{args.tag}_{dim}.json"
        out.write_text(json.dumps(results))
        print(f"wrote {out.name} ({out.stat().st_size:,} bytes)", flush=True)


if __name__ == "__main__":
    main()
