# GutenBench harness — the model program's exclusive benchmark

Per Michael's ruling of 2026-12-03 (see `docs/resonance/model-program-brief.md`,
"Amendment — 2026-12-03 rulings"), **GutenBench is the only benchmark the
Resonance model program scores against.** The golden set survives only as a
qualitative pastor-test spot-check; nothing is accepted or rejected on it.

## Dataset

- **GutenBench** — Monteiro et al., "GutenBench: A Taxonomy-Based Dataset
  for Evaluation of Information Retrieval Models" (EMNLP 2026).
  Hugging Face: `contemmcm/gutenbench`, **pinned revision
  `332bace214a48e58578c2acbfa9b756f2cd96e80`**, license **CC BY 4.0**.
- 2,170 human-adjudicated queries; 10,753 graded relevance judgments
  (0/1/2); corpus = the Protestant canon segmented into 2,813 pericopes.
  Queries are stratified by the retrieval capability they demand:
  L1 lexical (1,446), L2 semantic (407), L3 explicit multi-document
  aggregation (214), L4 latent conceptual bridging (103).
- The dataset ships pericope **boundaries only** (e.g. `GEN.1.1`–`GEN.2.7`),
  not text. `fetch_data.py` constructs each pericope's text from this
  repo's public-domain WEB Bible (`corpus/bible/web.json`).
- Named blind spot (accepted with the ruling): GutenBench is Bible-only.
  It measures Scripture retrieval; author-library echo quality is not
  measured by this benchmark.

## Arms

| Script | Arm | Recipe |
|---|---|---|
| `embed_voyage.py` | Shipped baseline | Voyage-4-Nano INT8 ONNX @ pinned commit `fb6f32cc…`, shipped prefixes, max len 512, pooled output preferred else masked mean-pool, MRL slice 512d, L2 norm — identical to `packages/core/src/embedding.ts` / `scripts/bakeoff-v2/run_eval.py` |
| `embed_ceiling.py` | Ceiling (embeddings) | `google/gemini-embedding-2` via OpenRouter, `dimensions=1024` (the app's Deep-preset shape), L2 norm. A measurement target, never a shipped artifact |
| `rerank_ceiling.py --model …` | Ceiling (reranked) | Best-in-category rerankers over the ceiling top-50, all via OpenRouter `/rerank` under the existing key: `qwen/qwen3-reranker-8b` (app Qwen instructed shape), `mongodb/rerank-3` and `cohere/rerank-5-pro` (plain query), `cohere/rerank-4-pro` (the Deep preset's shipped reranker, app instructed shape). Per-model caches/ledgers in `runs/` |

## Metrics (`score.py`, `common.py`)

- **nDCG@10 — primary.** Graded gain `2^rel − 1`, standard log discount.
  Topics whose judgments contain no positive (ideal DCG = 0) are excluded
  from the nDCG mean and counted in `ndcg_topics`.
- **recall@10 — secondary.** Mean per-topic fraction of judged-relevant
  docs (rel ≥ 1) appearing in the top 10. `hit@10` (any relevant doc in
  top 10) is reported alongside.
- All metrics reported overall and per level (L1–L4).

## Run it

```bash
cd scripts/gutenbench
python3 fetch_data.py                  # pinned download + corpus build
python3 embed_voyage.py                # Colab T4 or any onnxruntime host
python3 embed_ceiling.py --key-status  # OpenRouter; caches .npy, never re-spends
python3 rerank_ceiling.py              # optional rerank arm; resumable cache
python3 score.py runs/voyage_rankings.jsonl runs/ceiling_rankings.jsonl \
    runs/ceiling_reranked_rankings.jsonl \
    --labels shipped-voyage-int8 ceiling-gemini-embedding-2 \
             ceiling-plus-rerank \
    --out scorecard.json --md scorecard.md
```

Python deps: `numpy`, and for the Voyage arm `onnxruntime`, `tokenizers`,
`huggingface_hub`. The ceiling scripts need an OpenRouter key
(`OPENROUTER_API_KEY` env, else the local harness store — read in-process,
never printed or written).

`runs/` caches (embeddings, per-topic rerank results, usage ledgers) are
git-ignored except the usage ledgers; the committed scorecard is the
artifact of record.

## Scorecards

- `scorecard-2026-12-03.md` / `.json` — Phase 1 baseline + ceiling:
  shipped Voyage INT8 nDCG@10 **0.6325**, ceiling (Gemini Embedding 2)
  **0.8047**, gap **0.1722**; the Deep rerank arm scored *below* its own
  embedder (0.7452) — see the scorecard's finding section.
