# Online Echo Architecture v2 (DeepSeek Flash F3 + Gemini Decision 2 Multimodal)

## Decision Summary
Benchmarked on [PR #145](https://github.com/michaelhmiv/resonance/pull/145) across the 50-entry Resonance golden set, 10 mundane silence-calibration entries, and OpenRouter multimodal payload probes—all under strict Zero Data Retention (`provider: { data_collection: "deny", zdr: true }`):

1. **Single API Provider (OpenRouter, strict ZDR):** Both `~deepseek/deepseek-flash-latest` and `google/gemini-decision-2` (including `image_url`, `input_audio`, and `file` PDF payloads) pass strict ZDR through OpenRouter. No separate Google AI Studio/Vertex client is required.
2. **Single Local Vector Space (`Voyage-4-Nano` 512d INT8 in SQLite):** DeepSeek Flash Parallel 2-Track (Arm F3) lifts local `Voyage-4-Nano` from `6/50` to `39–41/50 AnyEcho@5` without cloud re-embedding. Text retrieval no longer requires a secondary cloud embedding space.
3. **Route by Segment Type (`packages/core/src/online-echo-router.ts`):**
   - **Text (`segment_type = 'text'`) → DeepSeek Flash Parallel 2-Track (Arm F3) + Hard Cap ≤ 3× Hub Cooldown + Silence Flag:**
     - **39/50 AnyEcho@5** (`8/50` Author@5, `36/50` Chap@5), **MaxHub 3×** (down from 10–14×), **10/10** mundane silence, **~1.46s**, **\$0.00028/entry**.
   - **Multimodal (`photo`, `video`, `voice`) → Optimized Gemini Decision 2 (Top-30, Rubric-Once in `state`, `top_score < 1.5` silence gate):**
     - **3/3 PASS** on OpenRouter `/api/v1/decisions` for PNG (`888 ms`), WAV (`472 ms`), and PDF (`584 ms`) under `strict_zdr=True`.
     - **364 ms**, **\$0.00054/entry** (5× cheaper than unoptimized Top-100), **10/10** mundane silence / **0/50** golden false silence (avg top score `0.45` mundane vs. `2.26` golden).
   - **Offline / Timeout / No Credits → Local `Voyage-4-Nano` 512d + MiniLM reranker.**

## Wiring Checklist (Follow-up Mobile Integration)
1. **Export from `@resonance/core`:** Re-export `online-echo-router.ts` in `packages/core/src/index.ts`.
2. **OpenRouter Client (`apps/mobile/src/openrouter/openrouterClient.ts`):**
   - Add `callOpenRouterDecisions(apiKey, payload)` posting to `https://openrouter.ai/api/v1/decisions` with `strict_zdr=True`.
   - Use `buildDeepSeekCanonicalRequest` + `buildDeepSeekWitnessSelectorRequest` in parallel (`Promise.all`) for `text` entries.
3. **Resonance Service (`apps/mobile/src/embedding/resonanceService.ts`):**
   - Route `segment_type === 'text'` through DeepSeek F3 (`mergeAndApplyHubCooldown` backed by recent shown passage counts from SQLite).
   - Route `photo` / `video` / `voice` through `buildDecision2MultimodalRequest` + `parseDecision2Response` (honoring `silent: true` when `topScore < 1.5`).
   - Note: OpenRouter `/api/v1/decisions` returns `noul` probabilities under the `"noul"` key (handled in `parseDecision2Response`).
4. **Settings & Credits (`openrouterStore.ts`, `apps/credits-api/src/openrouter.ts`):**
   - Allow `/api/v1/decisions` in `credits-api` proxy allowlist alongside `/api/v1/chat/completions`.
   - Optional cleanup: retire dual-space cloud re-embedding (`google/gemini-embedding-2`) once media entries route through `Voyage-4-Nano` caption/transcript + Gemini Decision 2 multimodal judging.
