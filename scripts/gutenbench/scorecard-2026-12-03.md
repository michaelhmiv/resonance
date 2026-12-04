# GutenBench scorecard — Phase 1 baseline + ceiling (2026-12-03)

First scored runs under the amended model-program brief (PR #121): the
shipped engine and the cloud ceiling, both measured on **GutenBench**
exclusively (pinned revision `332bace214a48e58578c2acbfa9b756f2cd96e80`,
CC BY 4.0; 2,170 topics, 10,753 graded qrels, 2,813 pericopes with text
paired from `corpus/bible/web.json`). Machine-readable numbers:
`scorecard-2026-12-03.json`. Harness: `scripts/gutenbench/` (PR #122).
The three best-in-category reranker arms (PR #123) were completed and
added to this scorecard on 2026-12-03; see the PR #123 section below.

## Results

| Arm | Topics | nDCG@10 | recall@10 | hit@10 |
|---|---:|---:|---:|---:|
| shipped-voyage-int8 | 2170 | 0.6325 | 0.7152 | 0.8636 |
| **ceiling-gemini-embedding-2** | 2170 | **0.8047** | 0.8336 | 0.9539 |
| ceiling-plus-deep-rerank | 2170 | 0.7452 | 0.8230 | 0.9502 |
| ceiling-plus-qwen3-reranker-8b | 2170 | 0.8599 | 0.8640 | 0.9714 |
| ceiling-plus-cohere-rerank-5-pro | 2170 | 0.8711 | 0.8653 | 0.9700 |
| **ceiling-plus-voyage-rerank-3** | 2170 | **0.8874** | 0.8734 | 0.9728 |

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
| ceiling-plus-qwen3-reranker-8b | L1 | 1446 | 0.9264 | 0.9487 | 0.9765 |
| ceiling-plus-qwen3-reranker-8b | L2 | 407 | 0.8364 | 0.9008 | 0.9435 |
| ceiling-plus-qwen3-reranker-8b | L3 | 214 | 0.6252 | 0.5098 | 0.9813 |
| ceiling-plus-qwen3-reranker-8b | L4 | 103 | 0.5058 | 0.2662 | 0.9903 |
| ceiling-plus-cohere-rerank-5-pro | L1 | 1446 | 0.9314 | 0.9495 | 0.9751 |
| ceiling-plus-cohere-rerank-5-pro | L2 | 407 | 0.8169 | 0.8851 | 0.9337 |
| ceiling-plus-cohere-rerank-5-pro | L3 | 214 | 0.6959 | 0.5280 | 0.9907 |
| ceiling-plus-cohere-rerank-5-pro | L4 | 103 | 0.6020 | 0.3061 | 0.9903 |
| ceiling-plus-voyage-rerank-3 | L1 | 1446 | 0.9422 | 0.9527 | 0.9765 |
| ceiling-plus-voyage-rerank-3 | L2 | 407 | 0.8632 | 0.9076 | 0.9459 |
| ceiling-plus-voyage-rerank-3 | L3 | 214 | 0.7032 | 0.5460 | 0.9907 |
| ceiling-plus-voyage-rerank-3 | L4 | 103 | 0.5963 | 0.3049 | 0.9903 |

## The gap Phase 4 must close

- **Ceiling of record (embeddings): 0.8047 nDCG@10** (Gemini Embedding 2,
  embeddings only) — the Phase 4 target named in the brief.
- **Ceiling of record (full stack): 0.8874** (embeddings + Voyage
  rerank-3, below) — what the best measured cloud stack reaches.
- Shipped baseline: 0.6325. **Gap to the embeddings ceiling: 0.1722
  nDCG@10 points** (0.2549 to the full-stack ceiling).
- Per level, the shipped engine's largest deficit is **L2 semantic**
  (0.4863 vs 0.7442, gap 0.2579); its strongest relative showing is L1
  lexical (gap 0.1453). L3 gap 0.1988; L4 gap 0.1561.

## Finding: best-in-category rerankers *raise* the ceiling (PR #123 arms)

The three best-in-category rerankers, each given its maker's intended
query shape and the same Gemini top-50, all **improve** on the
embeddings-only ceiling — the opposite of the Deep-as-shipped arm:

| Reranker | Query shape | nDCG@10 | Δ vs 0.8047 |
|---|---|---:|---:|
| Qwen3-Reranker-8B | app Qwen construction (Instruct + rubric) | 0.8599 | +0.0552 |
| Cohere Rerank 5 Pro | plain | 0.8711 | +0.0664 |
| Voyage rerank-3 | plain | **0.8874** | +0.0827 |

So the Phase 1 finding narrows: reranking itself is worth +0.06–0.08
nDCG@10 on this benchmark; what hurt was the shipped Deep preset's
combination (rerank-4-pro + journal-posture rubric applied to factual
queries). All three arms cover all 2,170 topics (final caches contain a
rerank order for every topic; the ledgers' `failed_topics` counters are
stale cumulative counts from the blocked first attempts and are
superseded by the caches).

Completion note: the arms were blocked mid-run on 2026-12-03 when the
OpenRouter account balance hit zero (see Spend), resumed the same day
after a $20 top-up, and finished from cache. The Voyage rerank-3 arm's
final pass ran from a Colab session after this VM's egress proxy
repeatedly truncated its responses (`IncompleteRead`); `rerank_ceiling.py`
now treats `http.client.HTTPException` as a retryable transport error —
it previously escaped the retry tuple and killed the arm twice.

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
- **PR #123 rerank arms:** same top-50; `qwen/qwen3-reranker-8b` with
  the app Qwen query construction, `cohere/rerank-5-pro` and
  `mongodb/rerank-3` with plain queries (makers' intended shapes), all
  via OpenRouter `/rerank` under the repo key.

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

### PR #123 reranker arms (added 2026-12-03, same scorecard)

- **Per-arm ledgers** (`runs/rerank_usage_*.json`, final):
  Qwen3-Reranker-8B $11.0718 (2,280 calls — this arm is simply expensive:
  $0.20/M tokens over ~13.5K tokens per topic), Cohere Rerank 5 Pro
  $1.7227 (2,177 calls), Voyage rerank-3 $1.7151 (2,090 calls).
  **Arms total ≈ $14.51.**
- **Disclosure:** the ledgers understate the blocked era. The three arms
  first ran in parallel on 2026-12-03 and their concurrent ledger
  writers overwrote each other before the account balance hit zero at
  $55.20 total usage; the figures above are the clean final-run ledgers
  (each arm's last run resumed from its per-topic cache, so no topic was
  bought twice in the final accounting). Account-level truth: credits
  $75.00 ($55 + Michael's $20 top-up), usage $74.08 as of this commit —
  the ~$4 above the itemized arms+Phase 1 figures is the overwritten
  blocked-era partial spend plus other same-day key use (CI live suites,
  Phase 4 synthetic generation $0.76).
- **Colab:** the Voyage rerank-3 arm's final pass ran inside the Phase 4
  prep session (no separate session or charge beyond that session's
  T4 time).
