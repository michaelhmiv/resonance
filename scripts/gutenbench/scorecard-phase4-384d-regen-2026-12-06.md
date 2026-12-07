# GutenBench scorecard — Phase 4 iteration 2 REGENERATION + 384d measurement (2026-12-06)

Iteration 2 (PRs #126/#127, scorecard 2026-12-04) produced a student
that beat the baseline at 512d but was 11.6 MB over the size bar, and
tied it at 256d inside the bar. The configuration predicted to clear
**both** bars — the **384d Matryoshka slice** (engine 248.2 MB) — was
never measured, because the checkpoint weights were lost when the
Colab session was stopped before download (confirmed unrecoverable
2026-12-04: nothing on the VM, the repo, releases, or HF).

This run regenerates the student from the committed recipe exactly
(data v2, one epoch, lr 1e-5, dev-set checkpoint selection, committed
GPTQ INT4 path), re-scores the neighboring arms on the regenerated
checkpoint, and measures 384d. Benchmark: **GutenBench** exclusively
(pinned revision `332bace214a48e58578c2acbfa9b756f2cd96e80`, CC BY
4.0; 2,170 topics, 10,753 graded qrels, 2,813 pericopes, WEB text).
Same harness, unchanged settings (embeddings at max-len 1024,
batch 4; MiniLM-L6 rerank of the top 50, fp16). Machine-readable
numbers: `scorecard-phase4-384d-regen-2026-12-06.json`.

Acceptance bar (unchanged): **beat the shipped baseline 0.6325
nDCG@10 at ≤250 MB total engine.**

## Results

| Arm | nDCG@10 | recall@10 | hit@10 |
|---|---:|---:|---:|
| shipped-voyage-int8 (baseline) | 0.6325 | 0.7152 | 0.8636 |
| ceiling-gemini-embedding-2 | 0.8047 | 0.8336 | 0.9539 |
| student FP, ckpt_100 (512d) | 0.5917 | 0.6867 | 0.8359 |
| student FP, ckpt_100 (256d) | 0.5661 | 0.6707 | 0.8212 |
| student INT4, ckpt_100 (512d) | 0.5842 | 0.6825 | 0.8318 |
| student INT4, ckpt_100 (384d) | 0.5733 | 0.6710 | 0.8189 |
| student INT4, ckpt_100 (256d) | 0.5594 | 0.6623 | 0.8115 |
| student INT4 + MiniLM-L6 (512d) | 0.6373 | 0.7238 | 0.8710 |
| **student INT4 + MiniLM-L6 (384d)** | **0.6366** | 0.7238 | 0.8705 |
| student INT4 + MiniLM-L6 (256d) | 0.6335 | 0.7194 | 0.8664 |

Per-level detail for every arm: see the JSON.

## Acceptance — MET at 384d, both bars, by +0.0041 and 1.8 MB

- **INT4 + MiniLM-L6 at 384d scores 0.6366 — beating the baseline
  by +0.0041 — at a total engine size of 248.2 MB, inside the
  ≤250 MB bar by 1.8 MB.** This is the first student configuration
  in the program that satisfies both halves of the bar with a
  single configuration.
- The quality cost of dropping from 512d to 384d is −0.0007
  (0.6373 → 0.6366) — the 384d slice keeps essentially all of the
  512d arm's quality while shedding 13.4 MB of index.
- INT4 alone at 384d (0.5733, 225.0 MB) does not beat the baseline;
  as in every prior measurement, the embedder-only arms trail and
  the MiniLM-L6 rerank is what carries the student over the bar.
- The re-scored 256d+MiniLM arm also clears the quality bar this
  time (0.6335, +0.0010 over baseline, 234.8 MB) — see the
  neighbor comparison below for why that differs from iter2's
  0.6322 near-tie.

## Regeneration fidelity — the recipe reproduces

The regenerated student is not bit-identical to the lost one (it
cannot be — the run spans resumed segments), but every measurable
signature of the recipe lands on top of iter2's:

- **Dev curve** (held-out dev set, candidate-list nDCG@10):
  ckpt_50 0.6755/0.6842 and ckpt_75 0.6788/0.6855 vs iter2's
  0.6755/0.6840 and 0.6794/0.6864 — max deviation 0.0009.
- **Training trajectory:** loss at matched steps identical across
  independently resumed sessions (step 60: 1.2367 vs iter2's
  documented 1.2366; steps 420/440/500/520 matched to ≤0.0001
  across two separate regen sessions).
- **Quantization:** mean GPTQ relative weight error 0.1140
  (iter2: 0.1141); embedding RTN error 0.0913 (identical); every
  artifact file byte-identical in size to iter2's (weights_int4
  76,965,832 B; weights_embed_int4 75,497,776 B; tokenizer.json
  32,170,665 B; embedder total 184.8 MB).

### Checkpoint selection note

The committed dev-selection rule (best mean dev nDCG across 256d
and 512d) picks **ckpt_100** on the regenerated run (0.6796/0.6866,
mean 0.6831) over ckpt_75 (0.6788/0.6855, mean 0.6822). Iter2 picked
ckpt_75 over ckpt_100 by an even smaller margin (0.6829 vs 0.6827)
and itself noted the two are "within noise." The selection is
therefore the same plateau, called the other way by a coin-flip
margin; all arms below are the dev-selected ckpt_100.

### Re-scored neighbors vs the original iter2 numbers

| Arm (+MiniLM unless noted) | iter2 (ckpt_75) | regen (ckpt_100) | Δ |
|---|---:|---:|---:|
| FP 512d | 0.5918 | 0.5917 | −0.0001 |
| FP 256d | 0.5665 | 0.5661 | −0.0004 |
| INT4 512d | 0.5895 | 0.5842 | −0.0053 |
| INT4 256d | 0.5610 | 0.5594 | −0.0016 |
| INT4 + MiniLM 512d | 0.6397 | 0.6373 | −0.0024 |
| INT4 + MiniLM 256d | 0.6322 | 0.6335 | +0.0013 |

All within ±0.0053 of the lost checkpoint's numbers — the
regenerated checkpoint is a faithful stand-in, and the 384d verdict
above is measured on it directly, not extrapolated.

## Checkpoint selection (dev set, not the exam)

Checkpoints at 25/50/75/100% of the epoch, scored on the held-out
dev set (1,500 training-distribution rows, candidate-list nDCG@10;
`scripts/phase4-iter2/dev_eval.py`):

| Checkpoint | dev @256d | dev @512d |
|---|---:|---:|
| ckpt_25 (step 131) | (0.6671 in iter2; regen curve consistent — printed line lost with a reaped session before the log was pulled) | |
| ckpt_50 (step 262) | 0.6755 | 0.6842 |
| ckpt_75 (step 393) | 0.6788 | 0.6855 |
| **ckpt_100 (step 524) — selected** | **0.6796** | **0.6866** |

GutenBench was scored once per final arm, after selection.

## Engine size (the ≤250 MB bar)

Measured artifact bytes (`student_int4/`, quantize_log.json —
identical structure to iter2: mean relative GPTQ weight error
0.1140 across 218 layers; embedding RTN error 0.0913):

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
| **Engine @512d + reranker** | **261.6 — over bar by 11.6** |
| **Engine @384d + reranker** | **248.2 — inside bar by 1.8** |
| **Engine @256d + reranker** | **234.8** |

## Training record

- Data, recipe, schedule: exactly iter2's committed recipe
  (PR #126 data v2: 39,422 train rows; one epoch, 524 optimizer
  steps under the committed token-budget packing; lr 1e-5 cosine;
  AdamW8bit; τ = 0.04; Matryoshka weights {768:0.5, 512:1.0,
  256:1.0, 128:0.25}; fp16 autocast). Nothing was re-tuned.
- Quantization: the committed GPTQ path (quantize_int4_v2.py +
  quantize_embed.py; group-wise INT4, block 64, asymmetric,
  512-passage in-domain calibration), applied to the dev-selected
  ckpt_100. Because Colab reaped three consecutive sessions
  mid-quantization (~50 min into the pass each time), the pass was
  driven by a resumable wrapper that calls the committed module's
  own `capture_hessian`/`gptq_quantize` functions in the committed
  order and persists each linear's result; the artifact
  construction tail (packed safetensors, rest file, tokenizer,
  quantize_log, dequantized scoring checkpoint) is the committed
  code verbatim. Algorithm, settings, and calibration are
  unchanged — evidenced by the byte-identical artifact sizes and
  matching error statistics above.
- Infrastructure note: Colab runtimes died mid-run repeatedly on
  2026-12-06 (nine T4 sessions used; lifetimes ~25 min – ~3.8 h;
  L4 allocation unavailable all day). Training ran as exactly
  resumable ~45-step segments (PR #127 machinery) and every
  checkpoint was mirrored off the session as it landed. This
  session's `colab download` path returned HTTP 500 for every file
  (including tiny logs) on the long-lived session, so artifacts
  were pulled over the exec channel in base64 slices and verified
  by sha256 against session-side hashes.

## Artifact preservation (the reason this rerun exists)

All artifacts are on this VM under
`~/workspace/resonance-weights/iter2-regen/`, byte-verified
(sha256) against the session-side files **before** the final
session was stopped:

- `final/student_int4/` — the packed INT4 artifact, 184,814,525 B
  total (weights_int4.safetensors 76,965,832 B;
  weights_embed_int4.safetensors 75,497,776 B; tokenizer.json
  32,170,665 B; weights_rest.safetensors 176,936 B).
- `final/student_int4_pt/` — the dequantized scoring checkpoint,
  1,521,119,112 B.
- `final/ckpt_100_fp/` — the FP dev-selected checkpoint,
  1,521,119,210 B.
- `mirror/` — per-checkpoint tars for ckpt_25/50/75/100 and the
  GPTQ resumable-driver state, all sha256-verified.
- `scores/` — the ranking files and `regen_scores.json` behind
  this scorecard.

## Spend

- OpenRouter: **$0.00** this run.
- Colab: **16.66 compute units** (balance 365.61 → 348.95),
  spread across nine reaped T4 sessions.
