# GutenBench scorecard — Phase 1 baseline + ceiling (2026-12-03)

First scored runs under the amended model-program brief (PR #121): the
shipped engine and the cloud ceiling, both measured on **GutenBench**
exclusively (pinned revision `332bace214a48e58578c2acbfa9b756f2cd96e80`,
CC BY 4.0; 2,170 topics, 10,753 graded qrels, 2,813 pericopes with text
paired from `corpus/bible/web.json`). Machine-readable numbers:
`scorecard-2026-12-03.json`. Harness: `scripts/gutenbench/` (PR #122).

## Results

| Arm | Topics | nDCG@10 | recall@10 | hit@10 |
|---|---:|---:|---:|---:|
| shipped-voyage-int8 | 2170 | 0.6325 | 0.7152 | 0.8636 |
| **ceiling-gemini-embedding-2** | 2170 | **0.8047** | 0.8336 | 0.9539 |
| ceiling-plus-deep-rerank | 2170 | 0.7452 | 0.8230 | 0.9502 |

| Arm | Level | Topics | nDCG@10 | recall@10 | hit@10 |
|---|---|---:|---:|---:|---:|
| shipped-voyage-int8 | L1 | 1446 | 0.7234 | 0.8324 | 0.8983 |
| shipped-voyage-int8 | L2 | 407 | 0.4863 | 0.6216 | 0.7052 |
| shipped-voyage-int8 | L3 | 214 | 0.4408 | 0.3612 | 0.9065 |
| shipped-voyage-int8 | L4 | 103 | 0.3322 | 0.1748 | 0.9126 |
| ceiling-gemini-embedding-2 | L1 | 1446 | 0.8687 | 0.9191 | 0.9606 |
| ceiling-gemini-embedding-2 | L2 | 407 | 0.7442 | 0.8488 | 0.8968 |
| ceiling-gemini-embedding-2 | L3 | 214 | 0.6396 | 0.5035 | 0.9953 |
| ceiling-gemini-embedding-2 | L4 | 103 | 0.4883 | 0.2586 | 1.0000 |
| ceiling-plus-deep-rerank | L1 | 1446 | 0.8115 | 0.9128 | 0.9578 |
| ceiling-plus-deep-rerank | L2 | 407 | 0.6928 | 0.8442 | 0.8993 |
| ceiling-plus-deep-rerank | L3 | 214 | 0.5315 | 0.4509 | 0.9813 |
| ceiling-plus-deep-rerank | L4 | 103 | 0.4664 | 0.2522 | 0.9806 |

## The gap Phase 4 must close

- **Ceiling of record: 0.8047 nDCG@10** (Gemini Embedding 2, embeddings only).
- Shipped baseline: 0.6325. **Gap: 0.1722 nDCG@10 points.**
- Per level, the shipped engine's largest deficit is **L2 semantic**
  (0.4863 vs 0.7442, gap 0.2579); its strongest relative showing is L1
  lexical (gap 0.1453). L3 gap 0.1988; L4 gap 0.1561.

## Finding: the Deep rerank arm makes the ceiling *worse*

Reranking the Gemini top-50 with the Deep preset's reranker
(`cohere/rerank-4-pro`) **lowered** nDCG@10 at every level (0.8047 →
0.7452 overall). The rerank call mirrors the app as shipped, including its
journal-posture rubric ("essence over keywords… Journal entry: {query}").
Applied to Bible-study questions, that rubric steers the reranker away
from literal/factual matches toward thematic ones — the wrong pressure
for L1/L2 queries. Two consequences:

1. The ceiling of record is the embeddings arm; the reranked arm is
   reported for the record and is **not** the Phase 4 target.
2. This is evidence about the *shipped Deep preset's* rerank step on
   factual queries, not about reranking in general — the Phase 2 sweep's
   reranker arms should be measured with and without the journal rubric.

## Recipes (mirrored, not approximated)

- **Shipped:** Voyage-4-Nano INT8 ONNX @ `fb6f32cc…`, query/doc prefixes,
  max length 512, pooler output (present in the graph), MRL slice 512d,
  L2 norm. Run on a Colab T4 (CUDA provider; docs 200 s, queries 14 s).
- **Ceiling embeddings:** `google/gemini-embedding-2` via OpenRouter,
  `dimensions=1024` (the app's Deep-preset shape), no prefixes/input_type,
  L2 norm — the app client's exact call shape.
- **Ceiling rerank:** top-50 per topic from the ceiling embeddings,
  `cohere/rerank-4-pro` via OpenRouter `/rerank`, app request shape.

## Caveats

- **Truncation asymmetry:** the shipped recipe truncates at 512 tokens;
  pericopes run to ~6,000 words (median 203), so long pericopes are
  head-truncated for the baseline while the ceiling embeds full text.
  That asymmetry is a real property of the shipped stack (its context
  limit) and is part of what the ceiling measures — but it means some of
  the gap is context length, not embedding quality.
- **Edition pairing:** pericope text is WEB; the dataset's boundaries
  come from a different edition. One range needed a placement override
  (dataset ROM.16.25–27 = WEB ROM.14.24–26, the doxology). Verse-level
  wording differences elsewhere are inherent to the pairing.
- The reranked arm can only reorder the embeddings arm's top-50; its
  recall is bounded accordingly.

## Spend

- **OpenRouter (this harness, response-cost ledgers in `runs/`):**
  embeddings $0.194 (52 calls, 967,876 tokens — includes the shared doc
  pass); rerank $5.387 persisted (2,064 calls logged; 2,170 topics were
  reranked — a first run was killed after parking in proxied network
  reads and its final ~106 completions never reached the ledger file;
  true rerank total ≈ $5.43 at the observed $0.0025/call).
  **Harness total ≈ $5.62.**
- The repo OpenRouter key's total usage rose $8.28 across the same
  wall-clock window (8.106 → 16.388 of its $50 limit). The difference
  (~$2.66) is not itemized here: the window also contained two CI
  verify-all runs (PRs #121, #122) whose live OpenRouter suite bills the
  same key.
- **Colab:** one T4 session, ~22 min at the posted 1.32 CU/hr;
  `colab usage` read 409.65 CU balance after the session was stopped.
  Session created, used, and terminated in one sitting; no detached jobs.
