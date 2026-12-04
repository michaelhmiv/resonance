#!/usr/bin/env python3
"""Phase 4 fine-tune — runs on a Colab T4.

Student: google/embeddinggemma-2 (text tower), full fine-tune at full
precision (bf16 autocast over fp32 weights), per the brief: teach first,
squeeze second.

Loss (per query, over its candidate list = positives + filtered hard
negatives):
  - If the ceiling teacher graded this list: KL divergence between the
    teacher's score distribution (Gemini Embedding 2 cosines) and the
    student's, i.e. listwise distillation.
  - Otherwise: multi-positive InfoNCE over the same list.
Both are computed at Matryoshka dims [768, 512, 256, 128] and weighted
toward 256, the shipping dimension.

Input:  data/train.jsonl (finalize_dataset.py output), data/passages.jsonl
Output: student_fp/ (SentenceTransformers checkpoint) + train_log.json
"""
import json
import math
import random
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

BASE = "google/embeddinggemma-2"
DATA = Path("data")
DIMS = [768, 512, 256, 128]
DIM_W = {768: 0.5, 512: 0.5, 256: 1.0, 128: 0.25}
TAU = 0.04
EPOCHS = 2
BATCH_Q = 16
LR = 2e-5
SEED = 2026


def main():
    torch.manual_seed(SEED)
    random.seed(SEED)
    from sentence_transformers import SentenceTransformer

    pas = {p["ref"]: p["text"] for p in
           (json.loads(l) for l in (DATA / "passages.jsonl").open())}
    rows = [json.loads(l) for l in (DATA / "train.jsonl").open()]
    print(f"train rows: {len(rows)} "
          f"(graded: {sum(1 for r in rows if r.get('teacher'))})", flush=True)

    model = SentenceTransformer(BASE)
    model.max_seq_length = 640
    model.cuda()
    model.train()
    core = model[0].auto_model  # gradient checkpointing on the backbone
    if hasattr(core, "gradient_checkpointing_enable"):
        core.gradient_checkpointing_enable()
        core.enable_input_require_grads()

    opt = torch.optim.AdamW(model.parameters(), lr=LR, weight_decay=0.01)
    steps_per_epoch = math.ceil(len(rows) / BATCH_Q)
    total_steps = steps_per_epoch * EPOCHS
    warmup = int(0.03 * total_steps)

    def lr_at(step):
        if step < warmup:
            return LR * step / max(1, warmup)
        t = (step - warmup) / max(1, total_steps - warmup)
        return LR * 0.5 * (1 + math.cos(math.pi * t))

    def encode(texts, prompt_name):
        # ST's configured prompts (EG2: query -> "task: search result |
        # query: ", Document -> "title: none | text: ")
        prefix = (model.prompts or {}).get(prompt_name, "")
        feats = model.tokenize([prefix + t for t in texts])
        feats = {k: v.cuda() for k, v in feats.items()}
        with torch.autocast("cuda", dtype=torch.bfloat16):
            out = model(feats)
        return out["sentence_embedding"].float()

    log = {"steps": [], "base": BASE, "epochs": EPOCHS, "lr": LR}
    step = 0
    t0 = time.time()
    for ep in range(EPOCHS):
        random.shuffle(rows)
        for bi in range(0, len(rows), BATCH_Q):
            batch = rows[bi:bi + BATCH_Q]
            for g in opt.param_groups:
                g["lr"] = lr_at(step)
            # flatten candidates
            q_texts, cand_texts, spans, teachers = [], [], [], []
            for r in batch:
                refs = r["positive_refs"] + r["negative_refs"]
                q_texts.append(r["query"])
                start = len(cand_texts)
                cand_texts += [pas[ref] for ref in refs]
                spans.append((start, len(cand_texts),
                              len(r["positive_refs"])))
                t = r.get("teacher")
                teachers.append(
                    [t[ref] for ref in refs]
                    if t and all(ref in t for ref in refs) else None)
            qemb = encode(q_texts, "query")
            cemb = encode(cand_texts, "Document")
            losses = []
            for qi, ((start, end, npos), tscores) in enumerate(
                    zip(spans, teachers)):
                q = qemb[qi]
                C = cemb[start:end]
                for d in DIMS:
                    qs = F.normalize(q[:d], dim=0)
                    Cs = F.normalize(C[:, :d], dim=1)
                    sims = (Cs @ qs) / TAU
                    if tscores is not None:
                        t = torch.tensor(tscores, device=sims.device,
                                         dtype=torch.float32) / TAU
                        losses.append(DIM_W[d] * F.cross_entropy(
                            sims.unsqueeze(0),
                            F.softmax(t, dim=0).unsqueeze(0)))
                    else:
                        # multi-positive InfoNCE
                        lse_all = torch.logsumexp(sims, dim=0)
                        lse_pos = torch.logsumexp(sims[:npos], dim=0)
                        losses.append(DIM_W[d] * (lse_all - lse_pos))
            loss = torch.stack(losses).mean()
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            opt.step()
            opt.zero_grad(set_to_none=True)
            step += 1
            if step % 100 == 0:
                msg = {"step": step, "epoch": ep, "loss": round(float(loss), 4),
                       "elapsed_min": round((time.time() - t0) / 60, 1)}
                log["steps"].append(msg)
                print(msg, flush=True)
    model.save("student_fp")
    log["total_min"] = round((time.time() - t0) / 60, 1)
    Path("train_log.json").write_text(json.dumps(log, indent=1))
    print("saved student_fp", log["total_min"], "min")


if __name__ == "__main__":
    main()
