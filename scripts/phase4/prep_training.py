#!/usr/bin/env python3
"""Phase 4 data prep — runs on a Colab T4 (see runbook in DATA_CARD.md).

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

Input (uploaded):  data/train_all.jsonl, data/passages.jsonl
Output:            data/prep.jsonl + data/prep_stats.json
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
    rows = [json.loads(l) for l in (DATA / "train_all.jsonl").open()]
    ref_idx = {p["ref"]: i for i, p in enumerate(passages)}
    ptexts = [p["text"] for p in passages]

    model = SentenceTransformer(STUDENT_ID, trust_remote_code=False)
    model.max_seq_length = 512
    print("embedding passages...", flush=True)
    pemb = model.encode(ptexts, batch_size=256, show_progress_bar=False,
                        normalize_embeddings=True,
                        prompt_name="Document")
    print("embedding queries...", flush=True)
    qemb = model.encode([r["query"] for r in rows], batch_size=256,
                        show_progress_bar=False, normalize_embeddings=True,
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
    INSTRUCT = ("Given a passage from a devotional or topical Bible study, "
                "retrieve the Scripture passage that it points to or echoes")

    def ce_probs(pairs):
        probs = []
        B = 64
        for i in range(0, len(pairs), B):
            chunk = pairs[i:i + B]
            texts = [PREFIX + f"<Instruct>: {INSTRUCT}\n<Query>: {q}\n"
                     f"<Document>: {d}" + SUFFIX for q, d in chunk]
            enc = tok(texts, padding=True, truncation=True, max_length=640,
                      return_tensors="pt").to("cuda")
            with torch.no_grad():
                logits = ce(**enc).logits[:, -1, :]
            pair = torch.stack([logits[:, no_id], logits[:, yes_id]], dim=1)
            probs.extend(torch.softmax(pair, dim=1)[:, 1]
                         .float().cpu().tolist())
        return probs

    print("scoring pairs with cross-encoder...", flush=True)
    out_rows, stats = [], {"queries": 0, "neg_mined": 0, "neg_dropped_fn": 0,
                           "neg_kept": 0, "queries_no_negs": 0}
    pas_text = {p["ref"]: p["text"] for p in passages}
    for qi, r in enumerate(rows):
        cand = mined[r["id"]]
        pairs = [(r["query"], pas_text[r["positive_refs"][0]])]
        pairs += [(r["query"], pas_text[c]) for c in cand]
        probs = ce_probs(pairs)
        pos_p, neg_ps = probs[0], probs[1:]
        kept = []
        for ref, p in zip(cand, neg_ps):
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
        if qi % 2000 == 0:
            print(f"  filtered {qi}/{len(rows)}", flush=True)
    with (DATA / "prep.jsonl").open("w") as f:
        for r in out_rows:
            f.write(json.dumps(r) + "\n")
    (DATA / "prep_stats.json").write_text(json.dumps(stats, indent=1))
    print(json.dumps(stats, indent=1))


if __name__ == "__main__":
    main()
