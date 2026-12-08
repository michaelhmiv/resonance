"""Iteration 3 fine-tune: EmbeddingGemma 2 on the CLEAN fixed-recipe mix.

Iteration 2's train_student2.py with only the data filenames changed
(train3.jsonl / passages3.jsonl): the mix is iteration 2's with the
MS MARCO replay slice replaced by synthetic replay over public-domain
text (assemble_iter3.py). Recipe, schedule, loss machinery, and the
exact-resume design are unchanged -- the data license is the only
variable under test.

What changed vs Phase 4 (each change answers a measured failure in
scorecard-phase4-2026-12-03.md; the Phase 4 run is the control):
  - DATA: natural questions are a major component + an MS MARCO replay
    slice rides along (assemble_iter2.py) — the distribution fix and
    the anti-forgetting fix. Phase 4 rows keep their Gemini grades.
  - ONE epoch (Phase 4's epoch 2 was worse than its epoch 1).
  - LR 1e-5 (half of Phase 4's 2e-5) — train conservatively.
  - Matryoshka weights: 512d raised to 1.0 alongside 256d — iteration 2
    measures the base at both dims and the shipping-dim choice is made
    on numbers, so both candidate dims are trained at full weight.
  - Checkpoints at 25/50/75/100% of the epoch; the best is selected on
    the held-out dev set (dev_eval.py), never on GutenBench.
  - Exact resume: each fractional checkpoint also saves
    train_state.pt (optimizer state + step/micro counters);
    P4_RESUME=<ckpt dir> continues the identical trajectory (the
    micro list is a deterministic function of the seed). Added after
    Colab runtimes died mid-run three times on 2026-12-04; checkpoints
    are mirrored off the VM as they land.
Loss machinery, memory design, and optimizer are Phase 4's, unchanged:
listwise distillation where teacher grades exist, multi-positive
InfoNCE elsewhere; gradient checkpointing; token-budgeted micros;
fp16 autocast; AdamW8bit.

Memory design (measured the hard way on the T4):
- Gradient checkpointing on the backbone is REQUIRED and DOES work
  via SentenceTransformer's forward path (~0.15 MB retained per token
  vs ~2.3 MB/token uncheckpointed — EG2's MLP intermediates are wide).
- Micro-batches are token-budgeted (~12K est. tokens) with
  length-sorted encode slices; 3 micros accumulate per optimizer step
  (~54 queries/step). A micro that still OOMs is split and retried.
- Autocast is fp16 (the T4 has no bf16 tensor cores; measured 1.7x
  faster than bf16 autocast at identical loss trajectory).
- Frozen towers are cast to bf16 (they are never in the forward path;
  this only shrinks the checkpoint on disk/in memory).
"""
import json, math, os, random, time
from pathlib import Path

import torch
import torch.nn.functional as F
from sentence_transformers import SentenceTransformer

BASE = os.environ.get("P4_RESUME") or os.environ.get(
    "P4_BASE_MODEL", "google/embeddinggemma-2")
DIMS = [768, 512, 256, 128]
DIM_W = {768: 0.5, 512: 1.0, 256: 1.0, 128: 0.25}
TAU = 0.04
LR = 1e-5
EPOCHS = 1
MICRO_TOKENS = 12000
ACCUM = 3
SEED = 42


def main():
    random.seed(SEED)
    torch.manual_seed(SEED)
    pas = {p["ref"]: p["text"] for p in
           (json.loads(l) for l in Path("data/passages3.jsonl").open())}
    rows = [json.loads(l) for l in Path("data/train3.jsonl").open()]
    graded = sum(1 for r in rows if r.get("teacher"))
    print(f"train rows: {len(rows)} (graded: {graded})", flush=True)

    model = SentenceTransformer(BASE)
    model.max_seq_length = 448
    frozen, trained = 0, 0
    for name, p in model.named_parameters():
        if "vision" in name or "audio" in name:
            p.requires_grad = False
            p.data = p.data.to(torch.bfloat16)
            frozen += p.numel()
        else:
            trained += p.numel()
    print(f"params frozen (vision/audio): {frozen/1e6:.0f}M; "
          f"training: {trained/1e6:.0f}M", flush=True)
    model.cuda()
    model.train()
    core = model[0].auto_model
    core.gradient_checkpointing_enable(
        gradient_checkpointing_kwargs={"use_reentrant": False})
    core.enable_input_require_grads()
    print("gradient checkpointing:", core.is_gradient_checkpointing,
          flush=True)

    try:
        import bitsandbytes as bnb
        opt = bnb.optim.AdamW8bit(model.parameters(), lr=LR,
                                  weight_decay=0.01)
        print("optimizer: AdamW8bit", flush=True)
    except Exception:
        opt = torch.optim.AdamW(model.parameters(), lr=LR,
                                weight_decay=0.01)
        print("optimizer: AdamW", flush=True)

    # Exact resume (Colab runtimes die mid-run; checkpoints are
    # mirrored off the VM as they land): P4_RESUME=<ckpt dir> reloads
    # the weights (via BASE above) plus the optimizer state saved in
    # train_state.pt, and the epoch loop skips the micros already
    # consumed. The micro list is a deterministic function of
    # (SEED, rows): seed 42 shuffle + token-budget packing, so a
    # resumed run follows the identical trajectory.
    resume_step = 0
    resume_micro = 0
    step_budget = int(os.environ.get("P4_STEP_BUDGET", "0"))
    if os.environ.get("P4_RESUME"):
        state = torch.load(Path(BASE) / "train_state.pt",
                           map_location="cpu", weights_only=False)
        opt.load_state_dict(state["opt"])
        for group in opt.param_groups:
            for p in group["params"]:
                st = opt.state[p]
                for k, v in list(st.items()):
                    if isinstance(v, torch.Tensor):
                        st[k] = v.cuda()
        resume_step = state["step"]
        resume_micro = state["micro"]
        print(f"resumed: step {resume_step}, micro {resume_micro}",
              flush=True)

    pas_words = {ref: len(t.split()) for ref, t in pas.items()}

    def row_tokens(r):
        return int(1.35 * (len(r["query"].split()) + sum(
            pas_words.get(ref, 40)
            for ref in r["positive_refs"] + r["negative_refs"])))

    micros_per_epoch = max(1, round(sum(row_tokens(r) for r in rows)
                                    / MICRO_TOKENS))
    total_steps = math.ceil(micros_per_epoch / ACCUM) * EPOCHS
    warmup = int(0.03 * total_steps)
    ckpt_marks = {max(1, int(round(f * total_steps))): f"ckpt_{int(f * 100)}"
                  for f in (0.25, 0.5, 0.75)}
    print(f"total_steps ~{total_steps}; checkpoints at {ckpt_marks}",
          flush=True)

    def lr_at(step):
        if step < warmup:
            return LR * step / max(1, warmup)
        t = (step - warmup) / max(1, total_steps - warmup)
        return LR * 0.5 * (1 + math.cos(math.pi * t))

    def encode(texts, prompt_name):
        prefix = (model.prompts or {}).get(prompt_name, "")
        order = sorted(range(len(texts)),
                       key=lambda i: len(texts[i].split()))
        sorted_texts = [texts[i] for i in order]
        outs = []
        for s in range(0, len(sorted_texts), 32):
            part = sorted_texts[s:s + 32]
            feats = model.tokenize([prefix + t for t in part])
            feats = {k: v.cuda() for k, v in feats.items()
                     if isinstance(v, torch.Tensor)}
            with torch.autocast("cuda", dtype=torch.float16):
                out = model(feats)
            outs.append(out["sentence_embedding"].float())
        emb = torch.cat(outs, dim=0)
        inv = torch.argsort(torch.tensor(order))
        return emb[inv.cuda()]

    def micro_loss(batch):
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
                    lse_all = torch.logsumexp(sims, dim=0)
                    lse_pos = torch.logsumexp(sims[:npos], dim=0)
                    losses.append(DIM_W[d] * (lse_all - lse_pos))
        return torch.stack(losses).mean()

    def run_micro(batch):
        try:
            loss = micro_loss(batch) / ACCUM
            loss.backward()
            return float(loss) * ACCUM
        except torch.cuda.OutOfMemoryError:
            torch.cuda.empty_cache()
            if len(batch) <= 1:
                raise
            mid = len(batch) // 2
            print(f"OOM: splitting micro {len(batch)} -> {mid}+"
                  f"{len(batch) - mid}", flush=True)
            a = run_micro(batch[:mid])
            b = run_micro(batch[mid:])
            return (a + b) / 2

    log = {"steps": [], "base": BASE, "epochs": EPOCHS, "lr": LR,
           "micro_tokens": MICRO_TOKENS, "accum": ACCUM,
           "resumed_from": os.environ.get("P4_RESUME")}
    step = resume_step
    steps_this_run = 0
    micro = 0
    t0 = time.time()
    for ep in range(EPOCHS):
        # token-budgeted micros; shuffle row order per epoch, then pack
        order = rows[:]
        random.shuffle(order)
        micros, cur, cur_tok = [], [], 0
        for r in order:
            rt = row_tokens(r)
            if cur and cur_tok + rt > MICRO_TOKENS:
                micros.append(cur)
                cur, cur_tok = [], 0
            cur.append(r)
            cur_tok += rt
        if cur:
            micros.append(cur)
        for bi, batch in enumerate(micros):
            if bi < resume_micro:
                micro += 1
                continue
            loss_val = run_micro(batch)
            micro += 1
            if micro % ACCUM == 0 or batch is micros[-1]:
                for g in opt.param_groups:
                    g["lr"] = lr_at(step)
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                opt.step()
                opt.zero_grad(set_to_none=True)
                step += 1
                steps_this_run += 1
                if step in ckpt_marks:
                    model.save(ckpt_marks[step])
                    torch.save({"step": step, "micro": micro,
                                "opt": opt.state_dict()},
                               Path(ckpt_marks[step]) / "train_state.pt")
                    log.setdefault("checkpoints", {})[ckpt_marks[step]] = step
                    print(f"saved {ckpt_marks[step]} at step {step}",
                          flush=True)
                if step % 20 == 0:
                    msg = {"step": step, "epoch": ep,
                           "loss": round(loss_val, 4),
                           "gpu_gb": round(
                               torch.cuda.max_memory_allocated()
                               / 2**30, 1),
                           "elapsed_min": round(
                               (time.time() - t0) / 60, 1)}
                    log["steps"].append(msg)
                    print(msg, flush=True)
                if step_budget and steps_this_run >= step_budget:
                    # Segment boundary: save a resumable checkpoint
                    # and exit cleanly; the driver relaunches with
                    # P4_RESUME=ckpt_seg (same VM if it is still
                    # alive, a fresh one if Colab reaped it).
                    model.save("ckpt_seg")
                    torch.save({"step": step, "micro": micro,
                                "opt": opt.state_dict()},
                               Path("ckpt_seg") / "train_state.pt")
                    log["segment_end"] = {"step": step, "micro": micro}
                    Path("train_log.json").write_text(
                        json.dumps(log, indent=1))
                    print(f"saved ckpt_seg at step {step} "
                          f"(segment budget {step_budget})", flush=True)
                    return
        model.save(f"student_ep{ep + 1}")
        print(f"saved student_ep{ep + 1}", flush=True)
    model.save("ckpt_100")
    model.save("student_fp")
    log["total_min"] = round((time.time() - t0) / 60, 1)
    Path("train_log.json").write_text(json.dumps(log, indent=1))
    print("saved student_fp", log["total_min"], "min", flush=True)


if __name__ == "__main__":
    main()
