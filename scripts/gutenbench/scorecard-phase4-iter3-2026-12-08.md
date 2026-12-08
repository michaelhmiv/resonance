# GutenBench scorecard — Phase 4 iteration 3: clean-mix retrain (2026-12-08)

Iteration 2 and its 2026-12-06 regeneration produced a student that
clears both acceptance bars (INT4 + MiniLM-L6 @384d = 0.6366 at
248.2 MB), but 7,700 of its 39,422 training rows (19.5%) were
MS MARCO v2.1 replay — distributed under non-commercial-research
terms with no IP license — so those weights are unpublishable.
Iteration 3 reproduces the result on a **fully clean mix**: the
MS MARCO slot (7,700 train rows + 300 dev rows) is filled with
**synthetic replay** — teacher-generated natural questions over
verified public-domain seed passages (Project Gutenberg
nonfiction/reference; 33 books, 14,204 passages, every listed author
deceased ≤ 1928), generated locally on Colab (Qwen3-4B-Instruct-2507,
$0 OpenRouter) and CE-filtered following the natq pattern
(146,032 mined → 5,527 dropped at the 0.9×-positive margin → 72,628
kept). Data v3 + DATA_CARD: PR #133 (`scripts/phase4-iter3/`). The
finished mix is 100% public-domain / CC BY 4.0 / synthetic — **zero
MS MARCO lineage**. Everything else is identical to v2: 39,422 train
rows, 1,500-row stratified dev holdout (seed 777, the 300 msmarco
dev rows swapped to synreplay), exact iter2 recipe (one epoch,
lr 1e-5, dev-set checkpoint selection, committed GPTQ INT4 path).
GutenBench remained exam-only throughout — never in training data
in any form.

Benchmark: **GutenBench** exclusively (pinned revision
`332bace214a48e58578c2acbfa9b756f2cd96e80`, CC BY 4.0; 2,170 topics,
10,753 graded qrels, 2,813 pericopes, WEB text). Same committed
harness, unchanged settings (embeddings at max-len 1024, batch 4;
MiniLM-L6 rerank of the top 50, fp16). Machine-readable numbers:
`scorecard-phase4-iter3-2026-12-08.json`.

**Acceptance framing (Michael's ruling, 2026-12-07 ~14:09 ET):**
the 250 MB size bar is a goal, not a hard gate — a config modestly
over 250 MB (e.g. INT4 + MiniLM @512d at ~261.6 MB) counts as an
acceptable ship candidate if it beats 0.6325; the 384d arm at
248.2 MB remains the preferred landing if it clears quality. The
verdict below is stated under the original bar first and the
relaxed framing second, so the record shows the bar was relaxed by
ruling, not missed silently. (As it happens, the preferred landing
clears the original bar anyway.)

## Results

| Arm | nDCG@10 | recall@10 | hit@10 |
|---|---:|---:|---:|
| shipped-voyage-int8 (baseline) | 0.6325 | 0.7152 | 0.8636 |
| ceiling-gemini-embedding-2 | 0.8047 | 0.8336 | 0.9539 |
| student3 FP, final (512d) | 0.6071 | 0.7009 | 0.8484 |
| student3 FP, final (256d) | 0.5759 | 0.6746 | 0.8203 |
| student3 INT4, final (512d) | 0.5980 | 0.6948 | 0.8424 |
| student3 INT4, final (384d) | 0.5895 | 0.6853 | 0.8290 |
| student3 INT4, final (256d) | 0.5708 | 0.6746 | 0.8184 |
| student3 INT4 + MiniLM-L6 (512d) | 0.6399 | 0.7267 | 0.8710 |
| **student3 INT4 + MiniLM-L6 (384d)** | **0.6386** | 0.7275 | 0.8733 |
| student3 INT4 + MiniLM-L6 (256d) | 0.6342 | 0.7193 | 0.8645 |

Per-level detail for every arm: see the JSON.

## Acceptance — MET at 384d under the ORIGINAL bar, on publishable weights

- **INT4 + MiniLM-L6 at 384d scores 0.6386 — beating the baseline
  by +0.0061 — at a total engine size of 248.2 MB, inside the
  original ≤250 MB bar by 1.8 MB.** Both bars cleared, this time on
  a training mix with no license encumbrance: these weights can be
  published.
- Under Michael's relaxed framing, the 512d arm (0.6399 at
  261.6 MB) is also an acceptable ship candidate; the 384d arm
  remains the preferred landing per the ruling — it gives up only
  −0.0013 quality for 13.4 MB.
- The 256d + MiniLM arm also clears quality inside the bar
  (0.6342, +0.0017, 234.8 MB).
- Embedder-only arms trail the baseline, as in every prior
  measurement; the MiniLM-L6 rerank carries the student over.
- **The clean mix costs nothing measurable.** Against the regen
  (MS MARCO-tainted mix), iter3 is level or better on every arm —
  @384d+MiniLM 0.6386 vs 0.6366 (+0.0020); @512d+MiniLM 0.6399 vs
  0.6373 (+0.0026); FP 512d 0.6071 vs 0.5917 (+0.0154). Synthetic
  replay over public-domain text fully substitutes for the
  MS MARCO replay slot.

## Checkpoint selection (dev set, not the exam)

Selection ran on the held-out dev set (1,500 training-distribution
rows, candidate-list nDCG@10; `scripts/phase4-iter3/dev_eval3.py`),
mean over the 256d/512d candidate shipping dims, per the committed
rule:

| Checkpoint | dev @256d | dev @512d | mean |
|---|---:|---:|---:|
| ckpt_seg (step 720) | 0.7261 | 0.7329 | 0.7295 |
| **student_fp (step 757, final) — selected** | **0.7265** | **0.7327** | **0.7296** |

A dead heat (+0.0001); the committed rule picks student_fp, and all
arms above are measured on it.

**Selection-pool note (infrastructure casualty, stated plainly):**
the iter2-pattern quarter checkpoints ckpt_25 (step 189) and
ckpt_50 (step 378) were saved during training but were lost with
reaped Colab sessions before mirroring; ckpt_75 (step 568) was lost
the same way twice. The mirror-every-segment discipline preserved
segment checkpoints at steps 60–720, and selection ran over the two
latest (720 and the final 757), which bracket the plateau region of
the dev curve in both prior runs. The un-evaluated preserved segment
checkpoints remain on the VM if a wider dev sweep is ever wanted.

## Engine size (the ≤250 MB bar)

Measured artifact bytes (`student_int4/`, quantize_log.json —
structure identical to iter2/regen: mean relative GPTQ weight error
0.1141 across 218 layers, iter2 0.1141 / regen 0.1140; embedding RTN
error 0.0913, identical; every artifact file byte-identical in size
to the regen's):

| Component | MB |
|---|---:|
| INT4 linear weights, packed 2-per-byte + scales/zeros (218 layers, GPTQ) | 77.0 |
| INT4 embedding (262,144 × 512, group-wise RTN) + scales/zeros | 75.5 |
| Unquantized remainder (norms, biases, buffers) | 0.2 |
| Tokenizer (tokenizer.json + config) | 32.2 |
| **Embedder subtotal** | **184.8** |
| Passage index, 512d INT8 × 104,692 chunks (computed) | 53.6 |
| Passage index, 384d INT8 × 104,692 chunks (computed) | 40.2 |
| Passage index, 256d INT8 × 104,692 chunks (computed) | 26.8 |
| **Engine @512d, no reranker** | **238.4** |
| **Engine @384d, no reranker** | **225.0** |
| **Engine @256d, no reranker** | **211.6** |
| MiniLM-L6 reranker, INT8 ONNX | 23.2 |
| **Engine @512d + reranker** | **261.6 — over original bar by 11.6; acceptable under the 2026-12-07 relaxed framing** |
| **Engine @384d + reranker** | **248.2 — inside bar by 1.8 (preferred landing)** |
| **Engine @256d + reranker** | **234.8** |

## Training record

- Data, recipe, schedule: iter2's committed recipe on data v3
  (PR #133). One epoch = 757 optimizer steps under the committed
  token-budget packing (v3's synthetic-replay passages are longer
  than MS MARCO's, so the same packing yields more steps than v2's
  524; the packing and recipe themselves are unchanged), lr 1e-5,
  AdamW8bit, seed 42. Nothing was re-tuned.
- Execution approval: Michael's explicit go-ahead, 2026-12-07
  06:52 ET — "Go ahead — run the repo scripts" — covering execution
  of the repo's committed pipeline scripts for this task.
- Quantization: the committed GPTQ path (quantize_resumable.py
  driving quantize_int4_v2.py's own capture_hessian/gptq_quantize
  in committed order over the committed 512-passage calibration,
  then quantize_embed.py), applied to the dev-selected final
  checkpoint.
- Infrastructure note: Colab T4 sessions were reaped aggressively
  on 2026-12-07/08 (lifetimes ~35–60 min; 11 sessions across
  training, quantization, and scoring; one further session had a
  dead contents API — HTTP 500 on every upload — and was abandoned
  unused). Training ran as 60-step exactly-resumable segments and
  every segment checkpoint was mirrored off-session and
  sha256-verified as it landed; the final artifacts were likewise
  pulled and hash-verified before the scoring session ends.

## Artifact preservation

All artifacts are on this VM under
`~/workspace/resonance-weights/iter3-clean/`, sha256-verified
against session-side files:

- `student_int4/` — the packed INT4 artifact, 184,814,525 B total
  (weights_int4.safetensors 76,965,832 B, sha256 cabc61f3…;
  weights_embed_int4.safetensors 75,497,776 B, sha256 5eab6923…;
  weights_rest.safetensors 176,936 B, sha256 910f538b…;
  tokenizer.json 32,170,665 B).
- `student_int4_pt/` — the dequantized scoring checkpoint
  (model.safetensors sha256 356c92dc…).
- `student_fp/` — the dev-selected FP checkpoint (final, step 757;
  model.safetensors sha256 9772eea8…).
- `ckpt_seg_s{60,120,180,240,300,360,420,480,540,600,660,720}/` —
  the mirrored segment checkpoints (model + train_state, each
  hash-verified at mirror time).
- `qstate/` — the GPTQ resumable-driver state (437 files).
- `scores/` — the eight ranking files behind this scorecard +
  the raw score JSON.

## Spend

- OpenRouter: **$0.00** (all generation local on Colab).
- Colab: **25.72 compute units** (balance 347.67 → 321.95),
  spread across the reaped T4 sessions of 2026-12-07/08.
