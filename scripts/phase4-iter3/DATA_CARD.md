# Phase 4 — Iteration 3 Training Data Card

Iteration 3 exists for one reason: **license hygiene**. The
iteration-2 mix (PRs #126/#127, regenerated 2026-12-06 in PR #130)
scored INT4 + MiniLM-L6 @384d = 0.6366 nDCG@10 on GutenBench at
248.2 MB — past both bars — but 7,700 of its 39,422 training rows
(19.5%) were MS MARCO v2.1 replay, distributed under
non-commercial-research terms with no IP license. Weights trained on
it cannot be published. Iteration 3 reproduces the iteration-2 result
on a fully clean mix: the MS MARCO slice is replaced, row for row,
with **synthetic replay** — natural questions generated locally over
verified public-domain seed passages — and everything else is
byte-identical to iteration 2. Recipe unchanged (one epoch, lr 1e-5,
dev-set checkpoint selection); only the replay component's provenance
changes.

## The mix (assembled by `assemble_iter3.py`)

| Component | Rows (train) | What it is for |
|---|---:|---|
| Phase 4 human pairings + journal (PR #124) | 22,240 of 23,040 (800 in dev) | Unchanged from iteration 2: Spurgeon / Nave's / TSK pairings + synthetic journal entries, with their Gemini Embedding 2 listwise grades where present (13,994 of the assembled train rows). |
| Natural questions (iteration 2) | 9,482 of 9,882 (400 in dev) | Unchanged: one natural Bible-study question per sampled WEB passage, generated locally, mined + CE-filtered (`../phase4-iter2/data/natq_prep.jsonl`, committed). |
| **Synthetic replay (NEW, replaces MS MARCO)** | 7,700 of 8,000 (300 in dev) | The anti-forgetting replay slot, rebuilt clean: natural general-knowledge questions over public-domain nonfiction passages (below), mined + positive-aware CE-filtered per the natq pattern. |

**Totals: 39,422 train rows + 1,500 dev rows; 42,077 passages**
(phase-4 pool + the 13,830 seed passages the replay rows reference).
Natural questions are 24.1% of train; synthetic replay 19.5%; the
Phase 4 pairings 56.4% — the same proportions as iteration 2. Exact
counts: `data/assemble_stats.json`. Verified after assembly: every
positive/negative/graded ref in train3+dev3 resolves in
`passages3.jsonl` (321,842 refs, 0 missing), and no string "msmarco"
appears in any v3 data file.

## Synthetic replay — seeds, generation, filtering

### Seed corpus (`fetch_seeds.py`)

- Source: the Project Gutenberg catalog feed
  (`pg_catalog.csv.gz`), filtered to English plain-text books in
  nonfiction Library of Congress classes, with fiction / poetry /
  drama / juvenile subjects excluded.
- **Public-domain gate:** every listed author (including editors and
  translators) has a recorded death year ≤ 1928, and each book's
  Gutenberg header was scanned for a copyright claim. Selection rule,
  per-book record, and license note are in
  `data/seeds_manifest.json`.
- Result: **33 books, 14,204 passages** (median 150 words, ≤700
  passages per book) — history, travel, biography, natural history,
  reference. `data/synseed_passages.jsonl`.
- No Wikipedia, no CC BY-SA text, no MS MARCO in any form.

### Generation (`gen_synq.py`)

- Generator: `Qwen/Qwen3-4B-Instruct-2507` running **locally on the
  Colab T4 in fp16** — the natq pattern exactly (eight rotating style
  prompts, 3–40-word filter, meta-reference stripping). No paid API;
  OpenRouter spend $0.00.
- **9,127 questions from 10,500 sampled seed passages (86.9% yield)**,
  seed 2024. `data/synq_raw.jsonl`, `data/synq_gen_log.json`.

### Mining + CE filter (`prep_synq.py`)

- Negatives mined with the base EmbeddingGemma-2 student over the
  seed pool; filtered with the local Qwen3-Reranker-0.6B
  cross-encoder under the natq positive-aware rule (drop a mined
  negative whose yes-probability reaches 0.9× the positive's; keep 8
  per query).
- Of 146,032 mined candidates the filter dropped 5,527 (3.8%) as
  probable false negatives, keeping 72,628 (~8.0 per query); 6
  queries kept none. (The drop rate is lower than natq's 10.9% —
  synthetic questions over distinct nonfiction passages mine fewer
  near-duplicate candidates than Bible questions do.)
- The assembled component is capped at the first 8,000 prepped rows,
  matching the iteration-2 replay build size exactly.

## Dev holdout (checkpoint selection)

`assemble_iter3.py` splits off the same stratified 1,500-row dev set
(natq 400 / spurgeon 100 / nave 300 / tsk 300 / synthetic 100 /
**synreplay 300**, seed 777) **before** training; dev rows are never
trained on. The only change from iteration 2's split is the mandated
swap: the 300 msmarco dev rows become 300 synreplay rows, so dev-based
checkpoint selection is untainted by the removed component and stays
comparable. Checkpoints (25/50/75/100% of the epoch) are selected on
dev candidate-list nDCG@10 (`dev_eval3.py`). GutenBench is scored
once per final arm, after selection — never a tuning signal.

## License summary — every source

| Source | License / basis |
|---|---|
| Phase 4 pairings (Spurgeon, Nave's, TSK) + WEB Bible text | Public domain (pre-1929 works; World English Bible is public domain) |
| Phase 4 synthetic journal entries | Synthetic, generated for this project (iteration 1) |
| Natural questions component | Synthetic questions (local Qwen3-4B) over public-domain WEB passages |
| Synthetic replay questions | Synthetic questions (local Qwen3-4B) over public-domain Gutenberg passages |
| Synthetic replay seed passages | Public domain — Project Gutenberg; all listed authors died ≤ 1928; per-book record in `data/seeds_manifest.json` |
| Gemini Embedding 2 grades on carried-over Phase 4 rows | Teacher scores generated for this project (iteration 1/2), as in the v2 card |

The finished mix is 100% public-domain / CC BY 4.0 / synthetic, with
**zero MS MARCO lineage**.

## What is NOT in this data

- No MS MARCO — removed entirely, train and dev.
- No GutenBench content (topics, qrels, segmentation, paraphrases) —
  the exam rule is unchanged: GutenBench is scored, never trained on.
- No Wikipedia or other CC BY-SA text.
- No user data — same boundary as Phase 4.
- No new paid teacher grades: the synthetic-replay rows train on
  multi-positive InfoNCE over their filtered candidate lists, like
  the natq rows; only carried-over Phase 4 rows keep Gemini grades.

## Environment notes (data prep only — not recipe changes)

- The Colab image's sentence-transformers 5.7.0 cannot load
  `google/embeddinggemma-2`: the model's `modules.json` references
  `sentence_transformers.base.modules.normalize`, a path no released
  ST 5.x provides (5.2–5.6 also lack it). A one-file compat shim in
  the session's installed package re-exports the class from its 5.7
  home (`sentence_transformers.sentence_transformer.modules.
  normalize`). The class is a stateless L2-normalize module; behavior
  is identical.
- `prep_synq.py`'s cross-encoder batch was reduced 256→64 (with
  `attn_implementation="sdpa"` pinned) after two CUDA OOMs on this
  session's torch/transformers build; per-pair scores are
  batch-size independent modulo padding nondeterminism, and the
  resumable CE cache carried completed scores across the restarts.

## Files

- `fetch_seeds.py` / `gen_synq.py` / `prep_synq.py` /
  `assemble_iter3.py` — the pipeline (mirrors of the iter2 scripts)
- `data/seeds_manifest.json` — the 33 seed books + selection rule
- `data/synseed_passages.jsonl` — 14,204 public-domain seed passages
- `data/synq_raw.jsonl` + `data/synq_gen_log.json` — generated questions
- `data/synq_prep.jsonl` — after mining/CE filter (9,127 rows)
- `data/train3.jsonl` — the training mix (dev rows removed)
- `data/dev3.jsonl` — the held-out dev set
- `data/passages3.jsonl` — phase-4 passages + referenced seed passages
- `data/assemble_stats.json` — final counts
