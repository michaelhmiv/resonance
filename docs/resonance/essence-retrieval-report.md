# Conceptual "Essence" Retrieval — Empirical Before/After Report

**Date:** 2026-11-28  
**Benchmark Corpus:** 6,452-passage clean v3 subset aligned to shipped `corpus-packs-latest` 512d INT8 `.rvec` vectors, evaluated across all 50 golden entries ([`docs/resonance/golden-set-v1.md`](golden-set-v1.md)).  
**Evidence Runs:**
- Research Bake-Off (all 23 configurations): GitHub Actions Run [`46154514208`](https://github.com/michaelhmiv/resonance/actions/runs/46154514208)
- Production PR Verification (typecheck + live HF BPE parity + Union-Pool Essence + ID-Only Librarian): GitHub Actions Run [`46156408094`](https://github.com/michaelhmiv/resonance/actions/runs/46156408094)

---

## 1. Root-Cause Audits Confirmed Before Coding

1. **Mobile Tokenizer Drift (`embeddingService.ts` & `rerankerService.ts`):**
   - **Before:** Hand-rolled greedy whitespace split matched Hugging Face `AutoTokenizer` on only **20/50** golden queries (min query cosine dropped to `0.9672`).
   - **After (`packages/core/src/bpe-tokenizer.ts`):** Pure-TS ByteLevel BPE tokenizer achieved **50/50 (100%) exact token-ID parity** for both `onnx-community/voyage-4-nano-ONNX` and `n24q02m/Qwen3-Reranker-0.6B-ONNX`.
2. **Fusion Bug (`packages/core/src/embedding.ts` `perLibraryZScoreFuse`):**
   - **Before:** Normalized reranker logits per-library (inflating weak libraries) and inverted `alpha` (`0.40` dense / `0.60` rerank instead of `0.60` dense / `0.40` rerank), yielding `6/50` ExactBible@5 and `48/50` Scripture@5 on `confirm-512d-qwen3rr`.
   - **After:** Global `zRerank`, per-library `zDense`, corrected `alpha * zDense + (1 - alpha) * zRerank`, and `perBibleBookCap = 1` → **`8/50` ExactBible@5 (+33%)**, **`50/50` Scripture@5**.
3. **OpenRouter Re-Embed 512d Truncation Bug (`apps/mobile/src/openrouter/reembedService.ts`):**
   - **Before:** All 5 `quantizeVectorInt8(vec)` calls omitted `vec.length`, silently truncating 1024d+ vectors (`qwen3-embedding-8b`, `cohere/embed-5-pro`, `gemini-embedding-2`) to 512 bytes while storing `dim = 1024`.
   - **After:** All 5 sites pass `quantizeVectorInt8(vec, vec.length)` (verified via regression test in `scripts/verify-essence-retrieval.mjs`).
4. **ABTT / Style-Component Whitening — Empirically Rejected:**
   - Removing corpus mean + top-1/2/3 principal components *reduced* Bible Recall@50 (`19/50 → 13–17/50`) and Any Recall@50 (`33/50 → 26–29/50`). Deliberately NOT shipped.

---

## 2. Empirical Before/After Results (50 Golden Entries)

| Configuration | Exact Bible @5 | Chap @5 | Author @5 | Any Echo @5 | Unique /250 | Max Hub | HardNeg | G09 Job? |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| **BEFORE:** Mobile local (`S1_0`, buggy tokenizer, single vec) | 5/50 | 6/50 | 2/50 | **8/50** | 208 | 6× | 1 | False |
| **AFTER (100% Offline, zero pack change):** Exact BPE + Multi-Facet Sentences (`S1_2a`, `0.65 full + 0.35 max_sent`) | **6/50** | 7/50 | 4/50 | **11/50 (+37.5%)** | 206 | **3×** | **0** | False |
| **BEFORE:** Local `Qwen3-0.6B` with buggy TS fusion | 6/50 | 6/50 | 5/50 | 11/50 | 196 | 5× | 0 | False |
| **AFTER:** Local `Qwen3-0.6B` with fixed global-`zRerank` fusion | **8/50 (+33%)** | 8/50 | 3/50 | 11/50 | 200 | 7× | 0 | False |
| **AFTER (100% Offline Runtime, Build-Time Enriched Pack):** 50/50 Blended `[Raw + Semantic Index Card]` (`S1_4c`, zero reranker!) | **12/50 (+140%)** | **13/50** | 4/50 | **17/50 (+112.5%)** | **220** | **4×** | **0** | False |
| **AFTER (BYOK Zero Re-Embed, Shipped Packs):** Production Union `[Raw + Essence/HyDE]` + ID-Only Librarian (`46156408094`) | **9/50 (+80%)** | **11/50 (+83%)** | **9/50 (4.5×)** | **19/50 (+137.5%)** | 181 | 9× | 1* | False |
| **AFTER (BYOK + Enriched Pack Ceiling):** Enriched Pack + Essence + ID-Only Librarian (`S2_7`) | **13/50 (+160%)** | **15/50 (+150%)** | **8/50 (4×)** | **21/50 (+162.5%)** | 191 | 8× | **0** | False |

*\*The single flagged HardNeg on G01 is `Psalms 127:1-5`, which combines G01's expected echo (`v.2`) and hard negative (`vv.3–5`) in one chunk.*

---

## 3. Concrete Before vs. After Examples (Shipped Packs, Zero Re-Embed)

- **G02 — Money Anxiety** (*"Checked the bank account at midnight again. Mortgage, daycare, the car needs brakes..."*)
  - **Before:** `Isaiah 28:16-20`, `Unspoken Sermons`, `Spiritual Exercises` (missed anxiety/provision passages)
  - **After:** **`Luke 12:26-30`**, **`Matthew 6:26-30`** (*"do not be anxious about your life"*), `Abandonment to Divine Providence`, `Psalms 62:6-12`
- **G06 — Dry Prayer Life** (*"Prayed this morning and it felt like talking to the ceiling..."*)
  - **Before:** `Unspoken Sermons`, `Psalms 77:1-5`, `Power Through Prayer`
  - **After:** `Psalms 77:1-5`, `Psalms 42:1-5`, **`Teresa of Avila — Interior Castle`**, `Ruysbroeck`, `Spiritual Canticle` (and `John of the Cross — Dark Night` on `S2_4`/`S2_6`)
- **G18 — Secret Sin / Shame** (*"Nobody knows... The shame isn't even about the thing anymore, it's about the hiding."*)
  - **Before:** `Isaiah 29:11-15`, `The Reformed Pastor`, `The Hope of the Gospel`
  - **After:** **`Psalms 32:1-5`** (*"when I kept silent, my bones wasted away"*), **`Hebrews 4:11-16`** (*"nothing in all creation is hidden"*), `Dark Night of the Soul`
- **G25 — Friend's Betrayal** (*"Found out my closest friend has been talking about me for months..."*)
  - **Before:** `Psalms 41:6-10`, `Fénelon`, `Centuries of Meditations`
  - **After:** **`Psalms 55:11-15`** (*"it is you, my equal, my companion, my familiar friend"*), `Psalms 41:6-10`, `Henry Suso`

---

## 4. What Was Implemented

1. **Pure-TS ByteLevel BPE Tokenizer** (`packages/core/src/bpe-tokenizer.ts`) wired into `embeddingService.ts` and `rerankerService.ts` (50/50 HF parity).
2. **Local Multi-Facet Sentence Decomposition** (`splitJournalQueryFacets` in `packages/core/src/embedding.ts`) wired into `findResonance` and `findPassageEchoes` (`0.65 * fullSim + 0.35 * maxFacetSim`).
3. **Fixed `perLibraryZScoreFuse` + Sharpened Anti-Keyword Rubric + Per-Bible-Book Cap (1)** (`packages/core/src/embedding.ts`, `resonanceService.ts`).
4. **Fixed `reembedService.ts` 512d Truncation Bug** across all 5 quantization call sites.
5. **BYOK OpenRouter Conceptual Pipeline** (`openrouterClient.ts`, `openrouterStore.ts`, `resonanceService.ts`, `OpenRouterSettingsSection.tsx`, plus Web `/api/resonance` + `apps/web/lib/essence-search.ts`):
   - **Hidden Query Essence Distillation** (`google/gemini-2.5-flash-lite`, ZDR `deny`, zero user-facing prose) merged via **Union Stratified Retrieval** with raw multi-facet candidates.
   - **ID-Only Librarian Selection** (`google/gemini-2.5-flash`, ZDR `deny`, returns ONLY real passage IDs, zero prose), with seamless fallback to `Qwen3-Reranker-8B` / local `Qwen3-0.6B`.
6. **Build-Time Offline Pack Enrichment Tooling** (`scripts/corpus/build_packs.py enrich-pack` + `enrich_bible_pack` toggle in `.github/workflows/build-corpus-packs.yml`) implementing the 50/50 blended Semantic Index Card recipe (`+140%` offline ExactBible@5 at zero runtime cost).
