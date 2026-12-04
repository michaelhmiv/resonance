#!/usr/bin/env python3
"""Iteration 2 data prep for the natural-question component — runs on a
Colab T4. Same mining + positive-aware cross-encoder filtering pipeline
as Phase 4's prep_training.py (which see for the full rationale),
applied to the synthetic natural questions from gen_natq.py.

Steps:
  1. Embed every passage and query with the BASE student (pre-fine-tune).
  2. Mine hard negatives per query: top-40 cosine neighbours, excluding
     positives and near-duplicates of positives (same book+chapter within
     3 verses — this corpus is dense with near-identical verses).
  3. Positive-aware filtering (mandatory, brief finding 4; NV-Retriever
     style): score the best positive and the top-16 mined negatives with
     the Qwen3-Reranker-0.6B cross-encoder; DROP any negative whose CE
     probability >= 0.9 x the best positive's CE probability — in this
     corpus naive mining runs 38-47% false negatives, and a "negative"
     the cross-encoder likes almost as much as the positive is not a
     negative, it is an unlabelled positive.
  4. Keep the 8 hardest surviving negatives per query.

Input (uploaded):  data/natq_raw.jsonl, data/passages.jsonl
Output:            data/natq_prep.jsonl + data/natq_prep_stats.json
"""
import json
import re
import sys
from pathlib import Path

import numpy as np

STUDENT_ID = sys.argv[1] if len(sys.argv) > 1 else "google/embeddinggemma-2"
CE_ID = "Qwen/Qwen3-Reranker-0.6B"
DATA = Path("data")
TOP_MINE = 40
CE_CHECK = 16
KEEP_NEGS = 8
MARGIN = 0.9

REF_RE = re.compile(r"^(.+?) (\d+):(\d+)(?:-(\d+))?$")


def ref_span(ref):
    m = REF_RE.match(ref)
    if not m:
        return None
    return m.group(1), int(m.group(2)), int(m.group(3)), \
        int(m.group(4) or m.group(3))


def near_positive(ref, pos_spans):
    s = ref_span(ref)
    if not s:
        return False
    book, ch, v1, v2 = s
    for pb, pch, pv1, pv2 in pos_spans:
        if pb == book and pch == ch and not (v2 < pv1 - 3 or v1 > pv2 + 3):
            return True
    return False


def main():
    import torch
    from sentence_transformers import SentenceTransformer

    passages = [json.loads(l) for l in (DATA / "passages.jsonl").open()]
    rows = [json.loads(l) for l in (DATA / "natq_raw.jsonl").open()]
    ref_idx = {p["ref"]: i for i, p in enumerate(passages)}
    ptexts = [p["text"] for p in passages]

    import os
    model = None
    if os.path.exists("data/passage_emb_base.npy"):
        pemb = np.load("data/passage_emb_base.npy")
        qemb = np.load("data/query_emb_base.npy")
        print("loaded cached base embeddings", pemb.shape, qemb.shape,
              flush=True)
    else:
        model = SentenceTransformer(STUDENT_ID, trust_remote_code=False)
        # fp16, not bf16: T4 tensor cores accelerate fp16 only (Phase 4
        # used bf16 here; fp16 is the faster half-precision on a T4 and
        # halves RAM vs fp32 the same way).
        model = model.to(torch.float16)
        model.max_seq_length = 512
        print("embedding passages...", flush=True)
        pemb = model.encode(ptexts, batch_size=64, show_progress_bar=False,
                            normalize_embeddings=True,
                            prompt_name="Document")
        print("embedding queries...", flush=True)
        qemb = model.encode([r["query"] for r in rows], batch_size=64,
                            show_progress_bar=False,
                            normalize_embeddings=True,
                            prompt_name="query")
        np.save("data/passage_emb_base.npy", pemb)
        np.save("data/query_emb_base.npy", qemb)

    # ---- mine candidates -------------------------------------------------
    print("mining negatives...", flush=True)
    mined = {}
    P = pemb.astype(np.float32)
    for qi, r in enumerate(rows):
        sims = P @ qemb[qi]
        pos_idx = {ref_idx[x] for x in r["positive_refs"] if x in ref_idx}
        pos_spans = [s for s in (ref_span(x) for x in r["positive_refs"]) if s]
        if r.get("query_ref") and r["query_ref"] in ref_idx:
            pos_idx.add(ref_idx[r["query_ref"]])
        top = np.argpartition(-sims, TOP_MINE + len(pos_idx) + 8)
        top = top[np.argsort(-sims[top])]
        cand = []
        for j in top:
            if j in pos_idx:
                continue
            ref = passages[j]["ref"]
            if near_positive(ref, pos_spans):
                continue
            cand.append(ref)
            if len(cand) >= CE_CHECK:
                break
        mined[r["id"]] = cand
        if qi % 5000 == 0:
            print(f"  mined {qi}/{len(rows)}", flush=True)

    # ---- cross-encoder positive-aware filter -----------------------------
    print("loading cross-encoder...", flush=True)
    from transformers import AutoModelForCausalLM, AutoTokenizer
    tok = AutoTokenizer.from_pretrained(CE_ID)
    if tok.pad_token is None:
        tok.pad_token = tok.eos_token
    tok.padding_side = "left"
    ce = AutoModelForCausalLM.from_pretrained(
        CE_ID, torch_dtype=torch.float16).cuda().eval()
    yes_id = tok.convert_tokens_to_ids("yes")
    no_id = tok.convert_tokens_to_ids("no")
    PREFIX = ("<|im_start|>system\nJudge whether the Document meets the "
              "requirements based on the Query and the Instruct provided. "
              "Note that the answer can only be \"yes\" or \"no\"."
              "<|im_end|>\n<|im_start|>user\n")
    SUFFIX = "<|im_end|>\n<|im_start|>assistant\n"
    INSTRUCT = ("Given a natural Bible-study question, retrieve the "
                "Scripture passage that answers it")

    def ce_probs(pairs):
        # Length-sorted batching: pairs in a chunk share a padded length,
        # which roughly halves wasted compute on this mixed-length data.
        # Chunked results are checkpointed to data/ce_cache.jsonl — a
        # crash (OOM on the longest tail chunks) resumes instead of
        # losing the whole scoring pass.
        import os
        order = sorted(range(len(pairs)),
                       key=lambda i: len(pairs[i][0]) + len(pairs[i][1]))
        probs = [None] * len(pairs)
        cache_path = "data/ce_cache.jsonl"
        done_until = 0
        if os.path.exists(cache_path):
            for l in open(cache_path):
                rec = json.loads(l)
                for i, v in zip(rec["idxs"], rec["vals"]):
                    probs[i] = v
                done_until = max(done_until, rec["end"])
            print(f"    ce cache: resuming at {done_until}/{len(pairs)}",
                  flush=True)
        cache_f = open(cache_path, "a")
        s = done_until
        while s < len(order):
            # adaptive chunk: the longest tail pairs get small chunks
            B = 256 if s < 0.9 * len(order) else 48
            idxs = order[s:s + B]
            chunk = [pairs[i] for i in idxs]
            texts = [PREFIX + f"<Instruct>: {INSTRUCT}\n<Query>: {q}\n"
                     f"<Document>: {d}" + SUFFIX for q, d in chunk]
            enc = tok(texts, padding=True, truncation=True, max_length=512,
                      return_tensors="pt").to("cuda")
            with torch.no_grad():
                # logits_to_keep=1: score only the final position; the
                # full-vocab logits for all positions OOM the T4.
                logits = ce(**enc, logits_to_keep=1).logits[:, -1, :]
            pair = torch.stack([logits[:, no_id], logits[:, yes_id]], dim=1)
            vals = torch.softmax(pair, dim=1)[:, 1].float().cpu().tolist()
            for i, v in zip(idxs, vals):
                probs[i] = v
            cache_f.write(json.dumps({"idxs": idxs, "vals": vals,
                                      "end": s + len(chunk)}) + "\n")
            cache_f.flush()
            del enc, logits, pair
            torch.cuda.empty_cache()
            s += len(chunk)
            if (s // 256) % 50 == 0:
                print(f"    ce {s}/{len(pairs)}", flush=True)
        cache_f.close()
        return probs

    print("scoring pairs with cross-encoder (flat batches)...", flush=True)
    pas_text = {p["ref"]: p["text"] for p in passages}
    # Flat pair list across all queries: per query, its first positive
    # then its mined candidates. Per-query batching starved the GPU.
    flat_pairs, flat_meta = [], []
    for qi, r in enumerate(rows):
        flat_meta.append((qi, "pos", r["positive_refs"][0]))
        flat_pairs.append((r["query"], pas_text[r["positive_refs"][0]]))
        for c in mined[r["id"]]:
            flat_meta.append((qi, "cand", c))
            flat_pairs.append((r["query"], pas_text[c]))
    print(f"pairs to score: {len(flat_pairs)}", flush=True)
    flat_probs = ce_probs(flat_pairs)
    pos_prob, cand_probs = {}, {}
    for (qi, kind, ref), p in zip(flat_meta, flat_probs):
        if kind == "pos":
            pos_prob[qi] = p
        else:
            cand_probs.setdefault(qi, []).append((ref, p))

    out_rows, stats = [], {"queries": 0, "neg_mined": 0, "neg_dropped_fn": 0,
                           "neg_kept": 0, "queries_no_negs": 0}
    for qi, r in enumerate(rows):
        pos_p = pos_prob[qi]
        kept = []
        for ref, p in cand_probs.get(qi, []):
            stats["neg_mined"] += 1
            if p >= MARGIN * pos_p:
                stats["neg_dropped_fn"] += 1
            else:
                kept.append((ref, p))
        kept.sort(key=lambda x: -x[1])
        kept = [ref for ref, _ in kept[:KEEP_NEGS]]
        stats["neg_kept"] += len(kept)
        stats["queries"] += 1
        if not kept:
            stats["queries_no_negs"] += 1
        out_rows.append({"id": r["id"], "source": r["source"],
                         "query": r["query"],
                         "positive_refs": r["positive_refs"],
                         "negative_refs": kept,
                         "ce_pos_prob": round(pos_p, 4)})
    with (DATA / "natq_prep.jsonl").open("w") as f:
        for r in out_rows:
            f.write(json.dumps(r) + "\n")
    (DATA / "natq_prep_stats.json").write_text(json.dumps(stats, indent=1))
    print(json.dumps(stats, indent=1))


if __name__ == "__main__":
    main()
