# Phase 4 Training Data Card

The training set for the Resonance offline-engine student
(`google/embeddinggemma-2`, fine-tuned). Built by
`scripts/phase4/build_dataset.py` (deterministic, seed-pinned) from
public-domain human pairings, extended by `prep_training.py` (hard
negative mining + positive-aware cross-encoder filtering) and
`gen_synthetic.py` (model-written journal practice entries).

## Sources (all human-made pairings lead)

| Source | What it provides | License / provenance |
|---|---|---|
| Spurgeon's *Morning and Evening* | Devotional reflection (query) → the verse(s) Spurgeon chose for it (positives). 707 of 732 entries (25 skipped: no parseable reference) | Public domain; CCEL text (`ccel.org/ccel/s/spurgeon/morneve`) |
| Nave's *Topical Bible* | Topic + subtopic description (query) → the passages Nave's editors filed under it (≤3 positives per subtopic, ≤10 subtopics per topic). 10,774 queries | Public domain; SWORD module text (Bible Foundation) via the Launchpad mirror |
| Treasury of Scripture Knowledge | Verse (query, its WEB text) → cross-references (positives), restricted to pairs with ≥20 OpenBible community votes. 9,000 queries sampled from a 17,867-pair pool | Public domain text; vote data CC BY 4.0, OpenBible.info |
| Synthetic journal entries | First-person journal-style entries (query) → the passage that prompted them (positive). 2,559 entries | Model-written for this project (`meta/muse-ember` via OpenRouter); no user data, no copyrighted text |

Positives are always resolved to the **WEB Bible text the app ships**
(`corpus/bible/web.json`), as passages of at most 10 verses
(28,247 unique passages; median 27 words).

**Backbone total: 20,481 queries (707 Spurgeon + 10,774 Nave's +
9,000 TSK) + 2,559 synthetic = 23,040 queries.**

## Hard negatives and the false-negative guard (mandatory)

Naive nearest-neighbour negatives in a Bible corpus run 38–47% *false*
— thematically adjacent passages are often genuinely relevant (this is
also why Phase 0 needed human adjudication). Pipeline per query:

1. Embed every passage and query with the base student
   (EmbeddingGemma 2, its own query/document prompts).
2. Mine the top-40 cosine neighbours, excluding positives and
   near-duplicates of positives (same book + chapter within ±3 verses).
3. Score the best positive and the top-16 mined candidates with a
   cross-encoder (Qwen3-Reranker-0.6B, yes-probability). **Drop any
   candidate whose cross-encoder score reaches 0.9 × the best
   positive's score** — it is treated as a probable false negative.
4. Keep the 8 hardest surviving negatives per query.

Observed filtering effect (measured, both prep passes): of 368,640
mined candidates, the cross-encoder guard **dropped 169,458 (46.0%)**
as probable false negatives — backbone 148,433/327,696 (45.3%),
synthetic supplement 21,025/40,944 (51.3%) — squarely inside the
38–47% false-negative band the brief's research predicted for naive
mining in this corpus. 131,542 hard negatives survived (≤8 per query);
2,748 queries ended with no surviving negative and train on positives
alone. Final training file: 23,040 rows, of which 14,559 carry
ceiling grades (next section).

Independent validation of this design: BYU-Idaho's ZaraEmbed (MIT,
scripture-pretrained) was trained with NV-Retriever-style
positive-aware hard-negative filtering for the same reason. A cheap
sanity floor that TSK triplets teach at small scale:
LoveJesus/intertextual-embedder-chirho (MIT, 33.4M MiniLM) trained
*purely* on TSK triplets reports 86.75% self-eval triplet accuracy.

## Ceiling-graded practice lists

Gemini Embedding 2 (via the repo OpenRouter key, `grade_teacher.py`)
grades the candidate list (positives + filtered negatives) for a
stratified 12,000-query sample of the prepped data, producing listwise
distillation targets: per-candidate teacher cosines stored in
`data/teacher.jsonl` and joined into `train.jsonl` by
`finalize_dataset.py`. Embeddings are cached (`teacher_cache.npz`,
resumable) so no computation is ever bought twice. Training rows
without teacher grades fall back to multi-positive InfoNCE over the
same filtered lists.

Two process notes, for the record:

- Generation of the synthetic supplement was interrupted at 364
  entries when the OpenRouter **account balance** hit zero on
  2026-12-03 (total credits $55.00 vs usage $55.20; HTTP 402,
  `limit_source: openrouter_credits` — the key's own $50 cap still
  showed headroom; the account balance behind it was empty). Michael
  topped up $20 the same day and generation resumed from cache,
  reaching 2,559 of the planned 3,000 entries across three runs (the
  remainder were lost to egress-proxy transport failures, not to any
  content filter; total synthetic spend $0.76).
- Spend for this dataset's API work is itemized in the Phase 4
  scorecard (`scripts/gutenbench/scorecard-*.md`).

## What is NOT in this data

- **No GutenBench content anywhere.** GutenBench is the exam: its
  topics, qrels, and pericope segmentation never enter training data.
  (Training passages are verse-level spans from the public-domain WEB
  text itself, drawn only from the three pairings above.)
- **No user data.** No journal entries, highlights, or any
  user-generated content — the "journal" rows are model-written
  practice text.
- No copyrighted Bible translation: positives are WEB (public domain)
  only.

## Files

- `data/train_raw.jsonl` — backbone queries + positive refs
- `data/synthetic.jsonl` — synthetic supplement (2,559)
- `data/passages.jsonl` — the 28,247 unique WEB passages
- `data/prep.jsonl` — after mining + filtering (adds negative_refs)
- `data/train.jsonl` — final training file (finalize_dataset.py)
