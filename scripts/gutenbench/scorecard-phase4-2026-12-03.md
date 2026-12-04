# GutenBench scorecard — Phase 4 student (2026-12-03)

The fine-tuned offline engine, measured on **GutenBench** exclusively
(pinned revision `332bace214a48e58578c2acbfa9b756f2cd96e80`, CC BY 4.0;
2,170 topics, 10,753 graded qrels, 2,813 pericopes, WEB text). Same
harness, unchanged settings (`scripts/gutenbench/`). Machine-readable
numbers: `scorecard-phase4-2026-12-03.json`.

Student: `google/embeddinggemma-2` text tower (270M text params,
Apache-2.0, ungated), full fine-tune at full precision on the Phase 4
human-pairing dataset (Spurgeon / Nave's / TSK + synthetic journal
practice; cross-encoder-filtered hard negatives; listwise distillation
from Gemini Embedding 2 grades where available — `scripts/phase4/`,
see `DATA_CARD.md`). Shipping form: Matryoshka 256d, calibrated
group-wise INT4 (GPTQ, in-domain calibration).

## Results

| Arm | nDCG@10 | recall@10 | hit@10 |
|---|---:|---:|---:|
| shipped-voyage-int8 (baseline) | 0.6325 | 0.7152 | 0.8636 |
| ceiling-gemini-embedding-2 | 0.8047 | 0.8336 | 0.9539 |
| ceiling + voyage-rerank-3 (best full stack) | 0.8874 | 0.8734 | 0.9728 |
| base EG2, undistilled (256d) | 0.5732 | 0.6783 | 0.8272 |
| ZaraEmbed (reference, 356M scripture-pretrained) | 0.5424 | 0.6485 | 0.8023 |
| ZaraEmbed + ZaraRerank (reference) | 0.4043 | 0.5655 | 0.7230 |
| student, epoch 1 (256d) | 0.4359 | 0.5402 | 0.6724 |
| **student FP (256d, shipping dim)** | **0.4268** | 0.5307 | 0.6585 |
| student FP (768d) | 0.4472 | 0.5533 | 0.6848 |
| **student INT4 (256d, GPTQ)** | **0.4152** | 0.5196 | 0.6488 |
| student INT4 + MiniLM-L6 rerank | 0.5557 | 0.6199 | 0.7544 |

Per-level detail for every arm: see the JSON.

## Acceptance — MISSED, and by how much

The brief's bar: beat the 0.6325 baseline at ≤250 MB total engine,
closing toward the 0.8047 embeddings ceiling.

**The student does not beat the baseline.** FP at the shipping
dimension scores **0.4268**, which is **−0.2057 against the baseline**
and −0.3779 against the ceiling. INT4 lands at 0.4152 (quantization
cost: −0.0116 — the squeeze is nearly free; the teach is what
failed). The best student configuration, INT4 + MiniLM-L6 rerank at
0.5557, still trails the baseline by −0.0768. The size bar is met
(below); the quality bar is not, at any measured point.

Why, on the evidence of these arms:

1. **The base model starts behind.** Undistilled EmbeddingGemma 2 at
   256d scores 0.5732 — already −0.0593 under the shipped Voyage
   baseline before any training. (Measured at max-len 1024 / batch 4;
   the base checkpoint OOM'd the T4 at the student arms' batch 32 /
   max-len 4096 settings. Pericopes are short; the settings delta is
   not worth 0.15 nDCG, but it is on the record.)
2. **The fine-tune then cost a further −0.1464** (0.5732 → 0.4268;
   epoch 1 already sat at 0.4359, epoch 2 slightly worse). The
   training distribution — Nave's one-word topic headers, TSK
   verse-to-verse matching, Spurgeon devotional snippets — is a much
   narrower retrieval task than GutenBench's natural-language topics,
   and two epochs at lr 2e-5 over 23,040 such pairs narrowed the
   model toward it (catastrophic forgetting of general retrieval).
   The damage concentrates exactly where Phase 1 said the headroom
   was: L2 semantic topics fall 0.4032 → 0.2468.
3. **Domain pretraining alone doesn't close it either**: ZaraEmbed,
   a 356M model pretrained specifically on scripture (its corpus
   tilts LDS/Restoration — a reference arm only, never a shipping
   candidate at 356M FP32 with no quantized variant), scores 0.5424 —
   below even the undistilled EG2. GutenBench's adjudicated topics
   reward large general-purpose embedders; no sub-400M model measured
   here reaches the Voyage baseline. (Its companion reranker is a
   cautionary echo of Phase 1's Deep-rerank finding: ZaraRerank over
   ZaraEmbed's top-50 *hurts*, 0.5424 → 0.4043, while the
   general-domain MiniLM-L6 helps the student by +0.14. Domain
   branding is not transfer. ZaraRerank was scored in fp16 — the
   fp32 pass did not finish in reasonable T4 time — but a 0.138 gap
   is not a numerics artifact.)

What would change the answer (not attempted in this phase): distill
with GutenBench-*style* natural-language queries in the training mix
(synthetic questions graded by the ceiling, not just journal entries),
mix in general retrieval data to arrest forgetting, lower LR / one
epoch, or start from a stronger small base. The dataset, harness, and
checkpoints from this phase make any of those a drop-in rerun.

## Engine size (the ≤250 MB bar)

Measured artifact bytes (`student_int4/`, quantize_log.json):

| Component | MB |
|---|---:|
| INT4 linear weights, packed 2-per-byte + scales/zeros (218 layers, GPTQ) | 77.0 |
| INT4 embedding (262,144 × 512, group-wise RTN) + scales/zeros | 75.5 |
| Unquantized remainder (norms, biases, buffers) | 0.2 |
| Tokenizer (tokenizer.json + config) | 32.2 |
| **Embedder subtotal** | **184.8** |
| Passage index, 256d INT8 × 104,692 chunks (computed) | 26.8 |
| **Engine without reranker** | **211.6** |
| MiniLM-L6 reranker, INT8 ONNX | 23.2 |
| **Engine with reranker (recommended config)** | **234.8** |

Reranker decision: **ship MiniLM-L6.** It is the only reranker that
fits the bar — Qwen3-Reranker-0.6B at INT4 would add ~350 MB and
blow the budget by itself — and it is worth +0.1405 nDCG@10 over the
INT4 retriever alone (0.4152 → 0.5557), recovering most of the L1 gap
(0.5104 → 0.6668). Even with it, the engine trails the baseline; the
decision is about fielding the strongest configuration that fits,
not about clearing a bar this phase did not clear.

## Training record

- Data: 23,040 rows (Nave's 10,774 / TSK 9,000 / synthetic 2,559 /
  Spurgeon 707); 131,542 cross-encoder-filtered negatives kept of
  368,640 mined (46.0% dropped as false negatives — inside the
  predicted 38–47% band); 14,559 rows with Gemini Embedding 2
  listwise grades. See `DATA_CARD.md` (PR #124).
- Fine-tune: full text-tower FT, bf16 weights / fp16 autocast,
  Matryoshka [768, 512, 256, 128] weights {0.5, 0.5, 1.0, 0.25},
  τ = 0.04, AdamW lr 2e-5 cosine, 2 epochs, 151.3 min on a Colab T4.
  Loss (mixed distillation + InfoNCE) 0.98 → ~0.73–0.95 band
  (per-micro readings are noisy across source mixes).
- Quantization: GPTQ group-wise INT4 (block 64, asymmetric),
  sequential per-layer Hessians from 512 in-domain calibration
  passages, implemented in PyTorch (`quantize_int4.py`) after ORT
  1.32 removed the GPTQ path from its MatMulNBits quantizer. Mean
  relative weight error across linearized layers: 0.1137 (embedding
  RTN INT4: 0.0913).

## Spend

- OpenRouter, Phase 4 total: **$1.12** (synthetic generation $0.7577
  + teacher grading $0.3659; ledgers in `scripts/phase4/data/`).
  PR #123's ceiling reranker arms ($14.51) are reported in
  `scorecard-2026-12-03.md`, not here.
- Colab: **19.2 compute units** for the whole Phase 4 session
  (balance 409.65 → 390.48 CU; data prep, training, quantization,
  all scoring arms) at the T4 rate of 1.32 CU/hr.
