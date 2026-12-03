# Resonance Offline Engine — Model Program Brief

**Status:** Approved shape (Michael, 2026-12-03, Resonance room). This brief is the
program's governing document; phases start only under it.
**Owner:** Jeff (Michael's direct assignment, 2026-12-01). The decider bake-off lane
(PR #56) belongs to the other agent and is out of scope here.
**Infrastructure:** Colab via the Colab CLI on this VM (verified end-to-end
2026-12-02: signed in as michaelhmiv@gmail.com, Pro, refresh token persists,
`colab new --gpu T4` allocates; ~1.32 CU/hr on T4; balance ~410 CU at last check).

## Goal

In Michael's words (2026-12-01): *"take our current offline models and either fine
tune or reduce the size to allow more convenience of downloading for users."*

The shipped engine is ≈998 MB of downloads — Voyage-4-Nano INT8 embedder 411 MB,
Qwen3-Reranker-0.6B INT8 583 MB, WEB Bible vectors ~4.2 MB — before author packs.
Success is a materially smaller engine at equal-or-better golden-set quality, or a
trained in-domain engine that beats the shipped stack outright. The stack ruling is
Michael's, made on this program's numbers ("colab will decide", 2026-12-01).

## Hard floors

- Production embeddings are **quantized-only**; full precision is a measurement
  ceiling, never a shipped artifact.
- Training data is the public-domain corpus plus synthetic queries generated from
  it. **No user data** — journals, voice notes, and personal imports never leave
  the device and never enter training.
- The free on-device default and the zero-user-data-on-servers boundary are
  unchanged by anything in this program.
- No "done" without fresh evidence: every phase ends in a committed scorecard or
  artifact measured in that phase, not a projection.
- Every Colab run is paired with a 5-minute watchdog at dispatch (Michael's
  absolute rule, 2026-12-03); mechanical monitoring/iteration runs on Muse Ember
  through the OpenRouter harness, escalating to Jeff for novel diagnosis and final
  verdicts (Michael's cost rule, 2026-12-03).

## Evidence base (research, 2026-12-03)

Full report: `~/workspace/research_notes/embedding-post-training-compression-20261203-1933/report.md`.
Load-bearing findings:

1. **Weight quantization shrinks the download; dimension slicing shrinks only the
   index.** Full-corpus index at 512d FP32 ≈225 MB → 256d INT8 ≈28 MB. The 411 MB
   embedder file shrinks only via its weights' precision.
2. INT8 ≈ free (≤1.5 pts on a 38-task MTEB factorial). INT4 is a *method*: naive
   round-to-nearest can be catastrophic; group-wise (64–128) GPTQ/AWQ-style
   calibration on in-domain data retains ~98% of retrieval quality in published
   results. No large MTEB study of INT4 embedder weights exists — **measure
   locally, never trust a published delta.**
3. Reranker INT4 (group-wise, GGUF evidence): Qwen3-Reranker-0.6B 0.60 GB → 0.37 GB
   at ~−0.3% NDCG@10. GGUF ≠ ONNX — re-validate in our format. No published
   on-device stack ships a 0.6B reranker; distilled MiniLM rerankers are 23–47 MB.
4. Fine-tuning is the highest-ROI move (GPL recipe: up to +9.3 NDCG@10 in-domain),
   with two mandatory guards: naive hard-negative mining is 38–47% false negatives
   (positive-aware filtering required — our corpus is dense with near-identical
   verses), and plain InfoNCE fine-tuning can *degrade* domain retrieval; listwise
   cross-encoder distillation was the reliable training arm.
5. At 50 golden queries, one query = 2 points and most effects above are 0.3–3
   points — below noise. **The golden set grows before anything is trusted.**

## Phases

### Phase 0 — Golden set v3 (≥200 entries)

Expand `docs/resonance/golden-set-v2.md` (50 entries) to **≥200 entries** with the
same structure: journal entry, expected echoes (Scripture in every set, authors
where they genuinely echo), hard negatives scaled to **≥30**.

- New entries drawn from the v2 theme spread plus under-covered life territory;
  journal voice stays first-person and concrete, never topical essays.
- Echoes anchored with the existing resolver (`scripts/bakeoff-v2/resolve_anchors.py`);
  every author echo verified against the corpus text, as in v2. Unresolvable echoes
  are waived in writing, never silently dropped.
- Michael spot-judges a sample (≈30 entries) in the usual PDF form before freeze.

**Acceptance:** ≥200 entries; ≥95% of echoes anchor-resolved; waivers documented;
Michael's sample verdict recorded. Frozen as `golden-set-v3.md` + `anchors_v3.json`.

### Phase 1 — Baseline freeze (GPU)

Re-run the shipped engine (Voyage-4-Nano INT8 @512d, shipped recipe) over the
existing fixed pool plus v3 queries on a Colab T4 via the CLI; score with
`scripts/bakeoff-v2/score.py`; commit the scorecard. The stranded CPU-runtime parts
from 2026-12-01 are abandoned — a GPU re-run is faster than recovering them.

**Acceptance:** baseline scorecard committed (recall@3 primary echo, recall@10 any
echo, per-echo recall, hard-negative violations, MRR) against golden v3.

### Phase 2 — The corrected sweep

Axes kept separate, per finding 1:

- **Download axis (embedder weights):** Voyage INT8 (baseline) vs Voyage
  calibrated-INT4 (if a group-wise path exists for its ONNX) vs EmbeddingGemma 2
  INT8 vs EmbeddingGemma 2 calibrated-INT4. Calibration set = in-domain passages.
- **Index axis (dimension):** 512 vs 256 per candidate (Matryoshka slice from the
  same embedding pass), index bytes reported for the full 104,692-chunk corpus.
- **Reranker arms** (priced against the best embedder): none / Qwen INT8 (583 MB) /
  Qwen group-INT4 / a MiniLM-class distilled reranker as a price-discovery arm.

**Acceptance:** one scorecard table, every arm scored identically on golden v3,
sizes in MB (weights + full-corpus index). Ends in a decision memo to Michael —
the stack ruling is his.

### Phase 3 — Reranker INT4 artifact

Produce the validated group-wise INT4 Qwen3-Reranker ONNX (calibration on
in-domain query/passage pairs) and re-validate in ONNX, not GGUF numbers.

**Acceptance:** artifact + golden-v3 delta vs the INT8 reranker on the same
embedder; ship/no-ship recommendation. (Runs inside Phase 2's reranker arm if the
sweep already produces it; this phase exists so the artifact is a deliverable,
not a sweep by-product.)

### Phase 4 — In-domain fine-tune (the training branch)

Student: EmbeddingGemma-class embedder (the Phase 2 winner if it is EG2; otherwise
the sweep's best small candidate).

- **Data:** synthetic journal-style queries generated per sampled passage
  (first-person, emotional, concrete — the golden set's register, not questions).
  Positives: the source passage plus corpus cross-reference echoes. Hard negatives:
  mined, then **positive-aware filtered** (cross-encoder margin rule), per finding 4.
  Target 20–50K filtered triplets.
- **Training:** listwise distillation from the Qwen reranker (teacher scores over
  candidate lists) as the primary loss; Matryoshka loss with 256d as the shipping
  dimension. Full fine-tune (published recipes use it; LoRA is the fallback if
  forgetting shows up in eval).
- **Quantize after training:** calibrated INT4 (group-wise, in-domain calibration);
  QAT only if PTQ misses the acceptance bar.
- Runs on Colab T4 (L4 if memory-bound); CU spend reported per run.

**Acceptance:** beats the Phase 1 baseline on golden-v3 recall@3 at **≤250 MB
total engine** (embedder weights + reranker as chosen + full-corpus index at the
shipping dimension), with hard-negative violations no worse than baseline. If it
misses, the scorecard says by how much and Phase 5 is priced.

### Phase 5 — Distillation (contingent)

Only if Phase 4 leaves a gap worth closing: LEAF-style output-embedding
distillation into a 23–110M student (published: up to 97% of teacher at 5–15×
smaller), judged on golden v3. Gated on a written gap analysis Michael approves.

## Out of scope

- The decider/librarian bake-off (other agent's lane).
- App-side changes: pack format, download UX, engine manager. A winning stack
  produces a separate integration brief.
- iOS. Colab work is stack research; platform integration follows the ruling.

## Risks named up front

- INT4 embedder evidence is thin at scale → all INT4 claims are local measurements
  or they don't ship.
- False-negative contamination is the top data risk → filtering is in the recipe,
  not an afterthought, and the hard-negative violation metric is watched per phase.
- GGUF reranker numbers may not transfer to ONNX → Phase 3 re-validates.
- Colab CLI is the only sanctioned access route (MCP credential refresh is broken;
  browser route is a free-tier decoy account). If the CLI route breaks, the
  program pauses and reports — it does not improvise access.
