# Resonance Offline Engine — Model Program Brief

**Status:** Approved shape (Michael, 2026-12-03, Resonance room). This brief is the
program's governing document; phases start only under it.
**Amended 2026-12-03** (Michael's rulings, same day, Resonance room) — GutenBench
is the exclusive benchmark, a cloud ceiling arm is added to Phase 1, and Phase 4
training data leads with human pairings. See "Amendment — 2026-12-03 rulings"
below; where phase text and the original draft conflict, the amendment governs.
**Owner:** Jeff (Michael's direct assignment, 2026-12-01). The decider bake-off lane
(PR #56) belongs to the other agent and is out of scope here.
**Infrastructure:** Colab via the Colab CLI on this VM (verified end-to-end
2026-12-02: signed in as michaelhmiv@gmail.com, Pro, refresh token persists,
`colab new --gpu T4` allocates; ~1.32 CU/hr on T4; balance ~410 CU at last check).

## Amendment — 2026-12-03 rulings (Michael, Resonance room)

Three rulings from Michael, made after the golden-set v3 sample review:

1. **GutenBench is the exclusive benchmark.** All phase scoring and acceptance in
   this program run on GutenBench (Hugging Face `contemmcm/gutenbench`, CC BY
   4.0, pinned revision): 2,170 human-adjudicated queries with 10,753 graded
   relevance judgments over the Protestant canon segmented into 2,813 pericopes,
   stratified L1 lexical / L2 semantic / L3 multi-document / L4 latent conceptual
   bridging. Pericope text is paired from this repo's WEB Bible
   (`corpus/bible/web.json`) — the dataset ships boundaries, not text. Primary
   metric: nDCG@10; secondary: recall@10; both reported overall and per level.
   Rationale (Michael): the golden set was AI-authored, and an AI-written
   scoreboard might skew the data. **Golden set v3 is demoted to a qualitative
   pastor-test spot-check artifact: it gates nothing, and no phase acceptance
   hangs on it.** Named blind spot, accepted with the ruling: GutenBench is
   Bible-only — it measures Scripture retrieval and says nothing about the
   author-library echoes, half of Resonance's surface. Revisit only if
   author-side measurement is ever needed.
2. **Ceiling arm.** Phase 1 also scores the cloud Deep stack on the same
   benchmark: `google/gemini-embedding-2` embeddings (1024d, the app's Deep
   preset shape) plus reranker arms, both via the repo OpenRouter key. The
   ceiling is a measurement target, never a shipped artifact. Phase 4
   acceptance becomes: **close the shipped→ceiling gap on GutenBench at ≤250 MB
   total engine.** The ceiling model's rankings are also the fine-tune's
   distillation teacher (upgrading the Qwen-reranker-only teacher below).
   **Ceiling principle (Michael, 2026-12-03): the ceiling is a yardstick and
   a teacher, never a shipped artifact, so it is best-in-category regardless
   of open or closed. The production constraints in the hard floors
   (quantized-only, open weights, on-device) bind what ships on the phone —
   never the ceiling.** Accordingly the ceiling reranker arms are the best
   available: `qwen/qwen3-reranker-8b`, `mongodb/rerank-3` (Voyage), and
   `cohere/rerank-5-pro`, alongside the Deep preset's shipped
   `cohere/rerank-4-pro`. All of them run through the existing OpenRouter
   key's `/rerank` endpoint (verified live 2026-12-03) — no separate
   Voyage/Cohere accounts or keys are needed or used.
3. **Phase 4 training data leads with human pairings**, ahead of synthetic
   queries: Spurgeon's *Morning and Evening* (CCEL, public domain — 732
   verse↔reflection pairs), Nave's Topical Bible (~100K topic→verse references,
   public domain), and the Treasury of Scripture Knowledge cross-references via
   OpenBible.info (~340K verse→verse links, CC BY 4.0). Synthetic journal-style
   queries remain as a supplement, not the backbone.

Housekeeping note: Michael's ChatGPT subscription (the Codex lane) ends
**2026-12-06**; any Codex-judge experiments are use-it-or-lose-it before that
date, but nothing in this program depends on that lane — the ceiling runs on
OpenRouter and the training runs on Colab.

## Goal

In Michael's words (2026-12-01): *"take our current offline models and either fine
tune or reduce the size to allow more convenience of downloading for users."*

The shipped engine is ≈998 MB of downloads — Voyage-4-Nano INT8 embedder 411 MB,
Qwen3-Reranker-0.6B INT8 583 MB, WEB Bible vectors ~4.2 MB — before author packs.
Success is a materially smaller engine at equal-or-better benchmark quality
(GutenBench — see the amendment), or a
trained in-domain engine that beats the shipped stack outright. The stack ruling is
Michael's, made on this program's numbers ("colab will decide", 2026-12-01).

## Hard floors

- Production embeddings are **quantized-only**; full precision is a measurement
  ceiling, never a shipped artifact.
- Training data is the public-domain corpus, the human-curated public-domain
  pairings named in the amendment (Spurgeon, Nave's, TSK), plus synthetic
  queries generated from the corpus. **No user data** — journals, voice notes,
  and personal imports never leave the device and never enter training.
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
   (The set did grow to 200 — then the 2026-12-03 amendment moved the program
   to GutenBench's 2,170 queries as the exclusive benchmark; the statistical
   point stands and is better satisfied there.)

## Phases

### Phase 0 — Golden set v3 (≥200 entries)

> **Demoted by the 2026-12-03 amendment:** the set was built (200 entries,
> anchors resolved 598/602) and Michael reviewed the sample, but per his ruling
> it is a qualitative pastor-test spot-check artifact only. It gates nothing;
> the phase text below is retained as the record of how it was built.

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

### Phase 1 — Baseline freeze + ceiling (GPU/API)

Score two arms on **GutenBench** (see the amendment) with the harness in
`scripts/gutenbench/`:

- **Baseline (shipped):** Voyage-4-Nano INT8 @512d, shipped recipe (pinned HF
  commit, query/doc prefixes, max length 512, pooled output preferred else
  masked mean-pool, MRL slice to 512d, L2-normalize), embedded on a Colab T4
  via the CLI.
- **Ceiling (cloud, best-in-category):** `google/gemini-embedding-2` at 1024d
  via the repo OpenRouter key, plus reranker arms over its top candidates —
  `qwen/qwen3-reranker-8b`, `mongodb/rerank-3`, `cohere/rerank-5-pro`, and
  the Deep preset's shipped `cohere/rerank-4-pro` — all via OpenRouter's
  `/rerank` endpoint. The ceiling is a measurement target, never a shipped
  artifact; OpenRouter spend is reported in the scorecard.

**Acceptance:** scorecard committed with both arms — nDCG@10 (primary) and
recall@10, overall and per level (L1–L4) — plus the shipped→ceiling gap that
Phase 4 must close. (The original golden-v3 baseline plan is superseded by the
amendment; the stranded CPU-runtime parts from 2026-12-01 stay abandoned.)

### Phase 2 — The corrected sweep

Axes kept separate, per finding 1:

- **Download axis (embedder weights):** Voyage INT8 (baseline) vs Voyage
  calibrated-INT4 (if a group-wise path exists for its ONNX) vs EmbeddingGemma 2
  INT8 vs EmbeddingGemma 2 calibrated-INT4. Calibration set = in-domain passages.
- **Index axis (dimension):** 512 vs 256 per candidate (Matryoshka slice from the
  same embedding pass), index bytes reported for the full 104,692-chunk corpus.
- **Reranker arms** (priced against the best embedder): none / Qwen INT8 (583 MB) /
  Qwen group-INT4 / a MiniLM-class distilled reranker as a price-discovery arm.

**Acceptance:** one scorecard table, every arm scored identically on GutenBench,
sizes in MB (weights + full-corpus index). Ends in a decision memo to Michael —
the stack ruling is his.

### Phase 3 — Reranker INT4 artifact

Produce the validated group-wise INT4 Qwen3-Reranker ONNX (calibration on
in-domain query/passage pairs) and re-validate in ONNX, not GGUF numbers.

**Acceptance:** artifact + GutenBench delta vs the INT8 reranker on the same
embedder; ship/no-ship recommendation. (Runs inside Phase 2's reranker arm if the
sweep already produces it; this phase exists so the artifact is a deliverable,
not a sweep by-product.)

### Phase 4 — In-domain fine-tune (the training branch)

Student: EmbeddingGemma-class embedder (the Phase 2 winner if it is EG2; otherwise
the sweep's best small candidate).

- **Data (human pairings lead, per the amendment):** Spurgeon's *Morning and
  Evening* reflection↔verse pairs (732), Nave's topic→verse references (~100K),
  and TSK cross-reference links (~340K) form the training backbone. Synthetic
  journal-style queries generated per sampled passage (first-person, emotional,
  concrete — the golden set's register, not questions) supplement them.
  Positives: the source passage plus corpus cross-reference echoes. Hard negatives:
  mined, then **positive-aware filtered** (cross-encoder margin rule), per finding 4.
  Target 20–50K filtered triplets.
- **Training:** listwise distillation from the Phase 1 ceiling stack's rankings
  (Gemini Embedding 2 + Deep reranker; the Qwen reranker is the fallback
  teacher) as the primary loss; Matryoshka loss with 256d as the shipping
  dimension. Full fine-tune (published recipes use it; LoRA is the fallback if
  forgetting shows up in eval).
- **Quantize after training:** calibrated INT4 (group-wise, in-domain calibration);
  QAT only if PTQ misses the acceptance bar.
- Runs on Colab T4 (L4 if memory-bound); CU spend reported per run.

**Acceptance:** closes the shipped→ceiling gap on GutenBench nDCG@10 at
**≤250 MB total engine** (embedder weights + reranker as chosen + full-corpus
index at the shipping dimension) — the scorecard reports baseline, ceiling,
and the tuned artifact side by side, with the fraction of the gap closed. If it
misses, the scorecard says by how much and Phase 5 is priced.

### Phase 5 — Distillation (contingent)

Only if Phase 4 leaves a gap worth closing: LEAF-style output-embedding
distillation into a 23–110M student (published: up to 97% of teacher at 5–15×
smaller), judged on GutenBench. Gated on a written gap analysis Michael approves.

## Out of scope

- The decider/librarian bake-off (other agent's lane).
- App-side changes: pack format, download UX, engine manager. A winning stack
  produces a separate integration brief.
- iOS. Colab work is stack research; platform integration follows the ruling.

## Risks named up front

- **Benchmark blind spot (accepted 2026-12-03):** GutenBench covers Scripture
  only; author-library echo quality is unmeasured by the program's exclusive
  benchmark. The golden set remains available as a qualitative spot-check.
- INT4 embedder evidence is thin at scale → all INT4 claims are local measurements
  or they don't ship.
- False-negative contamination is the top data risk → filtering is in the recipe,
  not an afterthought, and the hard-negative violation metric is watched per phase.
- GGUF reranker numbers may not transfer to ONNX → Phase 3 re-validates.
- Colab CLI is the only sanctioned access route (MCP credential refresh is broken;
  browser route is a free-tier decoy account). If the CLI route breaks, the
  program pauses and reports — it does not improvise access.
