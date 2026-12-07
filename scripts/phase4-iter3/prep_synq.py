#!/usr/bin/env python3
"""Iteration 3 data prep for the synthetic-replay component -- runs on
a Colab T4. The iteration-2 natq mining + positive-aware cross-encoder
filtering pipeline (prep_natq.py, which see for the full rationale),
applied to the synthetic replay questions from gen_synq.py, with
negatives mined from the public-domain seed pool itself.

Note the deliberate difference from BOTH iteration-2 components:
  - natq mined over the Bible pool and CE-filtered (this pipeline).
  - the MS MARCO replay slice was NOT CE-filtered (its negatives were
    BM25 candidates from the same retrieved list).
The owner's iteration-3 brief directs CE filtering for the synthetic
replay following the natq pattern: mined negatives the cross-encoder
likes almost as much as the positive are unlabelled positives, and
teaching against them would corrupt the replay signal the same way.

Steps:
  1. Embed every seed passage and query with the BASE student.
  2. Mine hard negatives per query: top-40 cosine neighbours in the
     seed pool, excluding the positive.
  3. Positive-aware filtering: score the positive and the top-16
     mined negatives with Qwen3-Reranker-0.6B; DROP any negative whose
     CE probability >= 0.9 x the positive's.
  4. Keep the 8 hardest surviving negatives per query.

Input:  data/synq_raw.jsonl, data/synseed_passages.jsonl
Output: data/synq_prep.jsonl + data/synq_prep_stats.json
"""
import json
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


def main():
    import torch
    from sentence_transformers import SentenceTransformer

    passages = [json.loads(l) for l in (DATA / "synseed_passages.jsonl").open()]
    rows = [json.loads(l) for l in (DATA / "synq_raw.jsonl").open()]
    ref_idx = {p["ref"]: i for i, p in enumerate(passages)}
    ptexts = [p["text"] for p in passages]

    import os
    if os.path.exists("data/syn_passage_emb_base.npy"):
        pemb = np.load("data/syn_passage_emb_base.npy")
        qemb = np.load("data/syn_query_emb_base.npy")
        print("loaded cached base embeddings", pemb.shape, qemb.shape,
              flush=True)
    else:
        model = SentenceTransformer(STUDENT_ID, trust_remote_code=False)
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
        np.save("data/syn_passage_emb_base.npy", pemb)
        np.save("data/syn_query_emb_base.npy", qemb)

    print("mining negatives...", flush=True)
    mined = {}
    P = pemb.astype(np.float32)
    for qi, r in enumerate(rows):
        sims = P @ qemb[qi]
        pos_idx = {ref_idx[x] for x in r["positive_refs"] if x in ref_idx}
        top = np.argpartition(-sims, TOP_MINE + len(pos_idx) + 8)
        top = top[np.argsort(-sims[top])]
        cand = []
        for j in top:
            if j in pos_idx:
                continue
            cand.append(passages[j]["ref"])
            if len(cand) >= CE_CHECK:
                break
        mined[r["id"]] = cand
        if qi % 5000 == 0:
            print(f"  mined {qi}/{len(rows)}", flush=True)

    print("loading cross-encoder...", flush=True)
    from transformers import AutoModelForCausalLM, AutoTokenizer
    tok = AutoTokenizer.from_pretrained(CE_ID)
    if tok.pad_token is None:
        tok.pad_token = tok.eos_token
    tok.padding_side = "left"
    ce = AutoModelForCausalLM.from_pretrained(
        CE_ID, torch_dtype=torch.float16,
        attn_implementation="sdpa").cuda().eval()
    yes_id = tok.convert_tokens_to_ids("yes")
    no_id = tok.convert_tokens_to_ids("no")
    PREFIX = ("<|im_start|>system\nJudge whether the Document meets the "
              "requirements based on the Query and the Instruct provided. "
              "Note that the answer can only be \"yes\" or \"no\"."
              "<|im_end|>\n<|im_start|>user\n")
    SUFFIX = "<|im_end|>\n<|im_start|>assistant\n"
    INSTRUCT = ("Given a general knowledge question, retrieve the "
                "passage that answers it")

    def ce_probs(pairs):
        import os
        order = sorted(range(len(pairs)),
                       key=lambda i: len(pairs[i][0]) + len(pairs[i][1]))
        probs = [None] * len(pairs)
        cache_path = "data/syn_ce_cache.jsonl"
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
            # B=64 (iter3 robustness fix, 2026-12-07): the natq-era
            # B=256/48 schedule OOM'd twice on this session's torch/
            # transformers build (memory creep to the 14.5 GiB ceiling
            # mid-run). Per-pair scores are batch-size independent
            # modulo padding nondeterminism; the cache makes reruns
            # resume where the crash stopped.
            B = 64
            idxs = order[s:s + B]
            chunk = [pairs[i] for i in idxs]
            texts = [PREFIX + f"<Instruct>: {INSTRUCT}\n<Query>: {q}\n"
                     f"<Document>: {d}" + SUFFIX for q, d in chunk]
            enc = tok(texts, padding=True, truncation=True, max_length=512,
                      return_tensors="pt").to("cuda")
            with torch.no_grad():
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
            if s % 12800 < B:
                print(f"    ce {s}/{len(pairs)}", flush=True)
        cache_f.close()
        return probs

    print("scoring pairs with cross-encoder (flat batches)...", flush=True)
    pas_text = {p["ref"]: p["text"] for p in passages}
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
    with (DATA / "synq_prep.jsonl").open("w") as f:
        for r in out_rows:
            f.write(json.dumps(r) + "\n")
    (DATA / "synq_prep_stats.json").write_text(json.dumps(stats, indent=1))
    print(json.dumps(stats, indent=1))


if __name__ == "__main__":
    main()
