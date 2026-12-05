# GutenBench scorecard — Phase 4 iteration 2 (2026-12-04)

The fixed-recipe rerun of the Phase 4 fine-tune, measured on
**GutenBench** exclusively (pinned revision
`332bace214a48e58578c2acbfa9b756f2cd96e80`, CC BY 4.0; 2,170 topics,
10,753 graded qrels, 2,813 pericopes, WEB text). Same harness,
unchanged settings (`scripts/gutenbench/`). Machine-readable numbers:
`scorecard-phase4-iter2-2026-12-04.json`.

Iteration 2 changes exactly what Phase 4's scorecard indicted
(`scorecard-phase4-2026-12-03.md`): the query distribution
(natural-question training data), forgetting (an MS MARCO replay
slice), and the schedule (one epoch, lr 1e-5, dev-set checkpoint
selection). The acceptance bar is unchanged: **beat the shipped
baseline 0.6325 nDCG@10 at ≤250 MB total engine**, closing toward the
0.8047 embeddings ceiling.

## Results

| Arm | nDCG@10 | recall@10 | hit@10 |
|---|---:|---:|---:|
| shipped-voyage-int8 (baseline) | 0.6325 | 0.7152 | 0.8636 |
| ceiling-gemini-embedding-2 | 0.8047 | 0.8336 | 0.9539 |
| ceiling + voyage-rerank-3 (best full stack) | 0.8874 | 0.8734 | 0.9728 |
| base EG2, undistilled (512d) | 0.6036 | 0.7071 | 0.8548 |
| base EG2, undistilled (256d) | 0.5752 | 0.6797 | 0.8281 |
| Phase 4 student INT4 + MiniLM-L6 (prior student best) | 0.5557 | 0.6199 | 0.7544 |
| student FP, ckpt_75 (512d) | 0.5918 | 0.6873 | 0.8373 |
| student FP, ckpt_75 (256d) | 0.5665 | 0.6706 | 0.8203 |
| student INT4, ckpt_75 (512d) | 0.5895 | 0.6895 | 0.8392 |
| student INT4, ckpt_75 (256d) | 0.5610 | 0.6673 | 0.8147 |
| **student INT4 + MiniLM-L6 (512d)** | **0.6397** | 0.7251 | 0.8705 |
| **student INT4 + MiniLM-L6 (256d)** | **0.6322** | 0.7137 | 0.8594 |

Per-level detail for every arm: see the JSON. (Base arms were
measured twice — a T4 pass early in the iteration and the L4 final
pass scored here: 512d 0.6044 → 0.6036, 256d 0.5741 → 0.5752,
within ±0.001.)

## Acceptance — MISSED, by 11.6 MB in one direction and 0.0003 in the other

The bar has two halves, and iteration 2 satisfies each half with a
*different* configuration — but no single configuration satisfies
both:

- **Quality winner:** INT4 + MiniLM-L6 at 512d scores **0.6397,
  beating the baseline by +0.0072** — the first student
  configuration in either phase to clear 0.6325. Its engine totals
  **261.6 MB, which is 11.6 MB over the size bar.**
- **In-bar configuration:** INT4 + MiniLM-L6 at 256d totals
  **234.8 MB** and scores **0.6322 — 0.0003 behind the baseline**,
  a tie within any reasonable noise band on 2,170 topics, but not
  a beat.

So the bar is missed, narrowly, twice over. What the numbers say
about why:

1. **The Phase 4 disease is cured; the teach is now neutral, not
   positive.** The fine-tune's self-harm collapsed from −0.1464
   (Phase 4, 256d) to **−0.0087 at 256d and −0.0118 at 512d**
   (student FP vs its own undistilled base). L2 semantic — where
   Phase 4 fell 0.4032 → 0.2468 — now holds at 0.4467 → 0.4233
   (512d). Natural questions + replay + one epoch at lr 1e-5 did
   exactly what the recipe promised. But the student still does
   not *exceed* its base on GutenBench at either dimension: the
   iteration's gains over Phase 4's student come from the stronger
   measured base dimension and the reranker, not from retrieval
   skill the exam can see beyond the base's own. (On the training
   distribution itself the teach plainly works — dev candidate
   nDCG 0.6864 at 512d — GutenBench's adjudicated topics simply
   reward what the base already has.)
2. **The base starts behind.** At the better dimension the
   undistilled EG2 sits −0.0289 under the Voyage baseline before
   any training. Phase 4's "no sub-400M model measured reaches the
   baseline" observation still stands for embedder-only arms; the
   reranker is what carries the 512d configuration past it.
3. **The size bar binds exactly at the winning configuration.**
   The 512d index costs +26.8 MB over 256d (53.6 vs 26.8 MB);
   that increment alone is the overage. Quantization is again
   nearly free (−0.0023 at 512d, −0.0055 at 256d), and MiniLM-L6
   remains worth +0.0502 (512d) / +0.0712 (256d).

What would change the answer (not attempted here): the untested
middle point is a **384d Matryoshka slice** — index 40.2 MB,
engine with reranker 248.2 MB, inside the bar — a pure measurement
on the existing INT4 checkpoint, no retraining. Alternatively,
accepting 261.6 MB ships a configuration that beats the baseline
today. Both are the owner's call; this scorecard's job is to make
the trade exact.

## What the re-baseline settled

Phase 4 assumed 256d and scored the base only there. Measured at
both dimensions under identical settings (max-len 1024, batch 4),
the undistilled base scores **0.6036 at 512d vs 0.5752 at 256d** —
512d starts −0.0289 behind the baseline instead of −0.0573, and
the dev set agrees (512d ≥ 256d at every checkpoint). Training
weights were adjusted to match (512d Matryoshka weight raised to
1.0 alongside 256d).

## Checkpoint selection (dev set, not the exam)

Checkpoints at 25/50/75/100% of the epoch, scored on the held-out
dev set (1,500 training-distribution rows, candidate-list
nDCG@10; `scripts/phase4-iter2/dev_eval.py`):

| Checkpoint | dev @256d | dev @512d |
|---|---:|---:|
| ckpt_25 (step 131) | 0.6671 | 0.6742 |
| ckpt_50 (step 262) | 0.6755 | 0.6840 |
| **ckpt_75 (step 393) — selected** | **0.6794** | **0.6864** |
| ckpt_100 (final, ≈step 550) | 0.6793 | 0.6861 |

Dev quality rises to 75% of the epoch and plateaus — no
late-training collapse to select against (Phase 4's epoch-2
regression does not recur under the conservative schedule).
ckpt_75 and ckpt_100 are within noise; the dev winner is the arm
scored above. GutenBench was scored once per final arm, after
selection.

## Engine size (the ≤250 MB bar)

Measured artifact bytes (`student_int4/`, quantize_log.json —
identical structure to Phase 4: mean relative GPTQ weight error
0.1141 across 218 layers; embedding RTN error 0.0913):

| Component | MB |
|---|---:|
| INT4 linear weights, packed 2-per-byte + scales/zeros (218 layers, GPTQ) | 77.0 |
| INT4 embedding (262,144 × 512, group-wise RTN) + scales/zeros | 75.5 |
| Unquantized remainder (norms, biases, buffers) | 0.2 |
| Tokenizer (tokenizer.json + config) | 32.2 |
| **Embedder subtotal** | **184.8** |
| Passage index, 512d INT8 × 104,692 chunks (computed) | 53.6 |
| Passage index, 256d INT8 × 104,692 chunks (computed) | 26.8 |
| **Engine @512d, no reranker** | **238.4** |
| **Engine @256d, no reranker** | **211.6** |
| MiniLM-L6 reranker, INT8 ONNX | 23.2 |
| **Engine @512d + reranker (quality winner)** | **261.6 — over bar by 11.6** |
| **Engine @256d + reranker (in-bar)** | **234.8** |

## Training record

- Data: 39,422 train rows — Phase 4 pairings 22,240 (Nave's 10,474 /
  TSK 8,700 / synthetic journal 2,459 / Spurgeon 607; 13,994 rows
  keep their Gemini listwise grades), natural questions 9,482,
  MS MARCO replay 7,700; 1,500-row stratified dev holdout removed
  before training; 99,980 passages. Natural questions: 9,882
  generated locally by Qwen3-4B-Instruct-2507 from corpus passages
  (style only — no GutenBench content anywhere), 158,112 mined
  negatives → 17,240 dropped as false negatives (10.9%) → 76,985
  kept. See `scripts/phase4-iter2/DATA_CARD.md` (PR #126).
- Fine-tune: full text-tower FT of the same EG2 base, fp16
  autocast, Matryoshka [768, 512, 256, 128] weights
  {0.5, 1.0, 1.0, 0.25}, τ = 0.04, AdamW8bit lr 1e-5 cosine, ONE
  epoch (≈550 optimizer steps; the 524-step packing estimate ran
  ~5% light), ≈110 min of GPU time on a Colab L4.
- Quantization: the PR #125 PyTorch GPTQ path, unchanged
  (group-wise INT4, block 64, asymmetric, 512-passage in-domain
  calibration) + embedding RTN INT4 with true 2-per-byte packing,
  applied to the dev-selected ckpt_75.
- Infrastructure note: Colab runtimes died mid-run repeatedly on
  2026-12-04 (eight sessions used over the day; most were reaped
  mid-run, lifetimes 20 min – ~4.7 h). Generation
  resumed from its cache; training was made exactly resumable
  (per-checkpoint optimizer state; the micro list is a
  deterministic function of the seed) and ran as ~45-step segments
  chained on one long-lived L4 runtime. Loss values at matched
  steps are identical across segmented and uninterrupted runs
  (step 60: 1.2366 in both), confirming the segmented trajectory
  is the single-run trajectory.

## Spend

- OpenRouter: **$0.00** this iteration. All generation and
  filtering ran on local Colab models (the balance was ~$0.92 at
  iteration start; no paid step was needed).
- Colab: **24.87 compute units** (balance 390.48 → 365.61),
  across T4 (1.32 CU/h) and L4 (2.73 CU/h) sessions — including
  the sessions Colab reaped mid-run and the duplicate work they
  forced.
