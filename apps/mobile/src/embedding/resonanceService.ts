/**
 * Resonance service — thin public facade over the modular retrieval pipeline:
 *   - `resonanceVectorStore.ts`    — multi-space int8 matrices, LRU cache & dedup
 *   - `resonanceFeedback.ts`       — dismissal penalties, cooldown history & "why"
 *   - `resonanceDiarySearch.ts`    — past-self & Life Diary semantic search + store
 *   - `resonanceLocalRetrieval.ts` — dense scoring, bounded top-K & semantic search
 *   - `resonanceOnlineHandoff.ts`  — DeepSeek F3, Decision 2 multimodal & orchestration
 *
 * Preserves the exact public API surface identically across all callers.
 */

export type { ResonanceCard, ResonanceResult } from '@resonance/core';

export {
  loadLibraryVectors,
  loadHighlightVectors,
  clearLibraryVectors,
  clearHighlightVectors,
} from './resonanceVectorStore';

export { invalidateDismissedEchoPenalties } from './resonanceFeedback';

export {
  searchDiarySemantic,
  storeSegmentVector,
} from './resonanceDiarySearch';

export {
  searchInBookSemantic,
  searchLibrarySemantic,
  type SemanticPassageMatch,
} from './resonanceLocalRetrieval';

export {
  findResonance,
  findPassageEchoes,
  type FindResonanceOptions,
} from './resonanceOnlineHandoff';
