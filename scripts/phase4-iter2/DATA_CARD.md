# Phase 4 — Iteration 2 Training Data Card

The fixed-recipe rerun of the Phase 4 fine-tune. Phase 4's scorecard
(`scripts/gutenbench/scorecard-phase4-2026-12-03.md`) diagnosed the
miss as narrow-distribution forgetting: the training queries were
Nave's topic headers, TSK verse-to-verse matches, and devotional
snippets, while the benchmark asks natural questions. Iteration 2
changes the data mix, the schedule (one epoch, lr 1e-5), and the
checkpoint discipline (dev-set selection) — and nothing else about
the loss machinery.

## The mix (assembled by `assemble_iter2.py`)

| Component | Rows (train) | What it is for |
|---|---:|---|
| Phase 4 human pairings + journal (PR #124) | 22,240 of 23,040 (800 in dev) | The backbone stays: Spurgeon / Nave's / TSK pairings + synthetic journal entries, with their Gemini Embedding 2 listwise grades where present (13,994 of the assembled train rows). Carries the app's journal/topical signal. |
| **Natural questions (NEW)** | 9,482 of 9,882 (400 in dev) | The query-distribution fix. One natural Bible-study question per sampled WEB passage, generated locally (below), mined + positive-aware CE-filtered exactly like the Phase 4 data (`prep_natq.py`). The largest single Bible-domain component after Nave's. |
| **MS MARCO replay slice (NEW)** | 7,700 of 8,000 (300 in dev) | The anti-forgetting fix. General-domain retrieval (human-selected positives, BM25 non-selected candidates as negatives) so specialization stops erasing general retrieval skill. |

**Totals: 39,422 train rows + 1,500 dev rows; 99,980 passages.**
Natural questions are 24.1% of train; replay 19.5%; the Phase 4
pairings 56.4%. Exact counts: `data/assemble_stats.json`.

## Natural questions — generation and the exam rule

- Generator: `Qwen/Qwen3-4B-Instruct-2507` running **locally on the
  Colab T4 in fp16** (`gen_natq.py`). No paid API was used for this
  component (the OpenRouter balance was ~$0.92 at iteration-2 start;
  local compute was sufficient). fp16 is load-bearing on a T4: its
  tensor cores accelerate fp16, not bf16 — a bf16 load measured ~9x
  slower per batch (66s vs 7.4s for a 32-prompt batch).
- Prompts present one WEB passage (from the Phase 4 passage pool) and
  one of eight rotating style instructions (who / what / why / how /
  where-when / meaning / keyword-style / find-this-passage). Output is
  filtered: 3–40 words, no meta references ("the passage", "verse",
  "Bible says"), deduplicated. Yield: **9,882 questions from 12,000
  sampled passages** (82.4%); median question length 12 words.
- **Exam rule (brief amendment): no GutenBench content anywhere.**
  No GutenBench topic, qrel, pericope boundary, or paraphrase of one
  was read or used. Questions are generated from the passage text
  alone, in the *style* of real information-seeking queries; topics
  come from the corpus itself.
- Negatives: mined with the base student and filtered with the local
  Qwen3-Reranker-0.6B cross-encoder under the same 0.9x-positive
  margin rule as Phase 4 (`prep_natq.py`). Of 158,112 mined candidates
  the filter dropped 17,240 (10.9%) as probable false negatives —
  a much lower rate than Phase 4's 46%, because natural questions mine
  fewer near-duplicate cross-references than TSK verse-matching did —
  keeping 76,985 negatives (~7.8 per query); 58 queries kept none.
  Full stats in `data/natq_prep_stats.json`.

## MS MARCO replay slice

- `microsoft/ms_marco` v2.1, train split, streamed in order; the
  first 8,000 usable examples (≥1 human-selected passage, ≥3
  non-selected candidates, query 3–60 words after stripping occasional
  leading junk characters) — `build_replay.py`.
- Positives: up to 2 selected passages. Negatives: up to 8
  non-selected candidates from the same retrieved list (real BM25 hard
  negatives). No CE filtering: a different corpus, and replay's job is
  retention, not precision.
- MS MARCO is Microsoft's research dataset; it is used here as
  training data only and is not redistributed beyond this repo's
  training files.

## Dev holdout (checkpoint selection)

`assemble_iter2.py` splits off a stratified 1,500-row dev set
(natq 400 / spurgeon 100 / nave 300 / tsk 300 / synthetic 100 /
msmarco 300, seed 777) **before** training; dev rows are never trained
on. Checkpoints (25/50/75/100% of the epoch) are selected on dev
candidate-list nDCG@10 (`dev_eval.py`). GutenBench is scored once per
final arm, after selection — it is never a tuning signal.

## What is NOT in this data

- No GutenBench content (topics, qrels, segmentation, paraphrases).
- No user data — same boundary as Phase 4.
- No new paid teacher grades: new components train on multi-positive
  InfoNCE over their filtered candidate lists; only the carried-over
  Phase 4 rows keep their Gemini grades. (The Phase 4 run already
  mixed graded and ungraded rows the same way.)

## Files

- `data/natq_raw.jsonl` — generated questions (pre-filtering)
- `data/natq_prep.jsonl` + `natq_prep_stats.json` — after mining/CE filter
- `data/replay.jsonl` + `replay_passages.jsonl` + `replay_stats.json`
- `data/train2.jsonl` — the training mix (dev rows removed)
- `data/dev.jsonl` — the held-out dev set
- `data/passages2.jsonl` — Phase 4 passages + replay passages
- `data/assemble_stats.json` — final counts
