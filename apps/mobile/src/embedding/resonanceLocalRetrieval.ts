/**
 * Local dense vector retrieval, bounded top-K scoring, sub-facet pruning,
 * highlight matching, and card-building helpers for Resonance.
 */

import {
  DEFAULT_LOCAL_EMBEDDING_MODEL,
  OFFLINE_ENGINE_MANIFEST,
  diversityWorkKey,
  dotProductFloat32Int8,
  extractBibleBookKey,
  isVoyage4SharedSpace,
  type EchoCandidate,
  type ResonanceCard,
} from '@resonance/core';
import {
  embedQueryWithSpace,
  embedTextLocalOnly,
  ensureEmbeddingReady,
  isLocalEmbedderAvailable,
} from './embeddingService';
import {
  loadEffectiveLibraryMatrices,
  loadHighlightVectors,
  normAnchor,
  stripSourceTranslation,
  toCanonicalBookKey,
  yieldToUi,
  type PackedHighlightMatrix,
  type PackedVectorMatrix,
} from './resonanceVectorStore';
import {
  getDismissedBookPenalty,
  isCandidateDismissed,
  type DismissedEchoPenalties,
} from './resonanceFeedback';

export const MIN_SIMILARITY = 0.15;
export const STRATIFIED_SCRIPTURE_K = 20;
export const STRATIFIED_WITNESS_K = 30;
export const MAX_PER_CATEGORY = 3;
export const MIN_TEXT_LENGTH = 12;

export const HIGHLIGHT_AFFINITY_THRESHOLD = 0.24;
export const HIGHLIGHT_AFFINITY_BOOST = 0.065;
export const NOTE_ECHO_THRESHOLD = 0.34;
export const HIGHLIGHT_ECHO_THRESHOLD = 0.40;
const MAX_POSSIBLE_AFFINITY_BOOST = HIGHLIGHT_AFFINITY_BOOST + 0.032; // highlight + recency ceiling
// Conservative float slack for unit-norm sub-facet upper bound: `0.65 * fullSim + 0.35 * maxSub`.
const SUB_FACET_MAX_CONTRIB = 0.35 * 1.02;

export interface RawHit {
  library: 'scripture' | 'witness' | 'personal';
  passageId: number;
  bookId: string;
  workId: string;
  source: string;
  text: string;
  translation: string | null;
  denseScore: number;
  provenance?: string | null;
}

export interface EnrichedEchoCandidate extends EchoCandidate {
  passageId: number;
  bookId: string;
  sourceLabel: string;
  translation: string | null;
  provenance: string | null;
}

export interface SemanticPassageMatch {
  passageId: number;
  bookId: string;
  source: string;
  text: string;
  translation: string | null;
  similarity: number;
  library: 'scripture' | 'witness' | 'personal' | 'highlight';
  highlightNote?: string | null;
  highlightColor?: string | null;
  highlightId?: string | null;
}

/**
 * Bounded descending top-K insertion (maintains `buf` sorted descending by `scoreFn`).
 * Avoids allocating and sorting thousands of below-cutoff candidates on every query.
 */
export function pushTopK<T>(
  buf: T[],
  item: T,
  cap: number,
  score: number,
  getScore: (x: T) => number
): void {
  if (cap <= 0) return;
  if (buf.length >= cap && score <= getScore(buf[buf.length - 1])) return;
  let lo = 0;
  let hi = buf.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (getScore(buf[mid]) >= score) lo = mid + 1;
    else hi = mid;
  }
  buf.splice(lo, 0, item);
  if (buf.length > cap) buf.pop();
}

const rawHitScore = (h: RawHit): number => h.denseScore;
const enrichedScore = (c: EnrichedEchoCandidate): number => c.localScore;
const semanticMatchScore = (m: SemanticPassageMatch): number => m.similarity;

export function createBookBoostLookup(
  recentBooks: Map<string, number>
): (bookId: string, bookIdLower?: string, canonicalBook?: string) => number {
  if (recentBooks.size === 0) return () => 0;
  const cache = new Map<string, number>();
  return (bookId: string, preLower?: string, preCanon?: string): number => {
    let cached = cache.get(bookId);
    if (cached !== undefined) return cached;
    const lower = preLower ?? bookId.toLowerCase();
    const canon = preCanon ?? toCanonicalBookKey(bookId);
    cached = recentBooks.get(lower) ?? recentBooks.get(canon) ?? 0;
    cache.set(bookId, cached);
    return cached;
  };
}

export function createDismissedPenaltyLookup(
  dismissed: DismissedEchoPenalties | undefined
): (
  bookId: string,
  sourceLabel: string,
  bookIdLower?: string,
  canonicalBook?: string
) => number {
  if (!dismissed || dismissed.bookCounts.size === 0) return () => 0;
  const cache = new Map<string, number>();
  return (
    bookId: string,
    sourceLabel: string,
    preLower?: string,
    preCanon?: string
  ): number => {
    let cached = cache.get(bookId);
    if (cached !== undefined) return cached;
    cached = getDismissedBookPenalty(dismissed, bookId, sourceLabel, preLower, preCanon);
    cache.set(bookId, cached);
    return cached;
  };
}

export function searchHighlightMatrix(
  queryVec: Float32Array,
  matrix: PackedHighlightMatrix,
  excludeHighlightId?: string | null,
  maxResults = 3,
  extraQueryVecs: Float32Array[] = []
): ResonanceCard[] {
  if (matrix.count === 0 || matrix.dim !== queryVec.length) return [];
  const bestByHl = new Map<
    string,
    { sim: number; meta: PackedHighlightMatrix['meta'][number] }
  >();
  const hasExtras = extraQueryVecs.length > 0;

  for (let i = 0; i < matrix.count; i++) {
    const m = matrix.meta[i];
    if (excludeHighlightId && m.highlightId === excludeHighlightId) continue;
    const offset = i * matrix.dim;
    const scale = matrix.scales[i];
    const threshold = m.kind === 'note' ? NOTE_ECHO_THRESHOLD : HIGHLIGHT_ECHO_THRESHOLD;
    const fullSim = dotProductFloat32Int8(
      queryVec,
      matrix.vectors,
      offset,
      scale,
      matrix.dim
    );
    if (hasExtras && 0.65 * fullSim + SUB_FACET_MAX_CONTRIB < threshold) continue;
    let sim = fullSim;
    if (hasExtras) {
      let maxExtra = fullSim;
      for (let e = 0; e < extraQueryVecs.length; e++) {
        const ev = extraQueryVecs[e];
        if (ev.length !== matrix.dim) continue;
        const s = dotProductFloat32Int8(ev, matrix.vectors, offset, scale, matrix.dim);
        if (s > maxExtra) maxExtra = s;
      }
      sim = 0.65 * fullSim + 0.35 * maxExtra;
    }
    if (sim < threshold) continue;
    const effective = m.kind === 'note' ? sim + 0.04 : sim;
    const prev = bestByHl.get(m.highlightId);
    if (!prev || effective > prev.sim) {
      bestByHl.set(m.highlightId, { sim: effective, meta: m });
    }
  }

  return Array.from(bestByHl.values())
    .sort((a, b) => b.sim - a.sim)
    .slice(0, maxResults)
    .map(({ sim, meta }) => ({
      passageId: 0,
      bookId: meta.bookId ?? meta.verseRef,
      text: meta.selectedText,
      source: meta.sourceLabel,
      translation: null,
      similarity: Math.min(1, sim),
      kind: 'highlight' as const,
      provenance:
        meta.kind === 'note'
          ? 'Echoes a margin note you wrote'
          : 'A passage you highlighted',
      noteText: meta.noteText,
      highlightId: meta.highlightId,
    }));
}

export function mergeUnionPools(
  primaryHits: RawHit[],
  essenceHits: RawHit[],
  primaryK: number,
  essenceK: number
): RawHit[] {
  const byId = new Map<string, RawHit>();
  const addFrom = (list: RawHit[], limit: number) => {
    let added = 0;
    for (const h of list) {
      if (added >= limit) break;
      const key = `${h.library}:${h.passageId}`;
      const existing = byId.get(key);
      if (!existing || h.denseScore > existing.denseScore) {
        byId.set(key, h);
      }
      added++;
    }
  };
  addFrom(primaryHits, primaryK);
  addFrom(essenceHits, essenceK);
  return Array.from(byId.values()).sort((a, b) => b.denseScore - a.denseScore);
}

export function buildCardsFromLibrarianSelection(
  selectedIds: string[],
  hitById: Map<string, RawHit>,
  maxPerCategory: number
): { scripture: ResonanceCard[]; voices: ResonanceCard[] } {
  const scripture: ResonanceCard[] = [];
  const voices: ResonanceCard[] = [];
  const workCounts = new Map<string, number>();
  const totalSelected = Math.max(1, selectedIds.length);

  for (let rank = 0; rank < selectedIds.length; rank++) {
    const hit = hitById.get(selectedIds[rank]);
    if (!hit) continue;

    // Addendum A (extension): each Bible book is its own work — Scripture
    // counts per Bible book at perWorkCap, with no whole-Bible ceiling.
    const workKey = diversityWorkKey(
      hit.library,
      hit.workId,
      hit.library === 'scripture' ? extractBibleBookKey(hit.source) : null
    );
    const wCount = workCounts.get(workKey) ?? 0;
    if (wCount >= OFFLINE_ENGINE_MANIFEST.perWorkCap) continue;

    workCounts.set(workKey, wCount + 1);

    const rankBoost = 0.88 - (rank / totalSelected) * 0.24;
    const card: ResonanceCard = {
      passageId: hit.passageId,
      bookId: hit.bookId,
      text: hit.text,
      source: hit.source,
      translation: hit.translation,
      similarity: Math.max(hit.denseScore, Math.min(0.96, rankBoost)),
      kind: hit.library === 'scripture' ? 'scripture' : 'voice',
      provenance: hit.provenance ?? null,
    };

    if (card.kind === 'scripture' && scripture.length < maxPerCategory) {
      scripture.push(card);
    } else if (card.kind === 'voice' && voices.length < maxPerCategory) {
      voices.push(card);
    }
  }

  return { scripture, voices };
}

export function enrichedCandidatesToCards(
  picks: EnrichedEchoCandidate[],
  maxPerCategory: number,
  overrideScores?: ReadonlyMap<string, number>
): { scripture: ResonanceCard[]; voices: ResonanceCard[] } {
  const scripture: ResonanceCard[] = [];
  const voices: ResonanceCard[] = [];

  for (let i = 0; i < picks.length; i++) {
    const c = picks[i];
    const override = overrideScores?.get(c.id);
    const calibrated = override ?? Math.min(0.96, Math.max(c.localScore, 0.90 - i * 0.04));
    const card: ResonanceCard = {
      passageId: c.passageId,
      bookId: c.bookId,
      text: c.text,
      source: c.sourceLabel,
      translation: c.translation,
      similarity: calibrated,
      kind: c.source === 'bible' ? 'scripture' : 'voice',
      provenance: c.provenance,
    };

    if (card.kind === 'scripture' && scripture.length < maxPerCategory) {
      scripture.push(card);
    } else if (card.kind === 'voice' && voices.length < maxPerCategory) {
      voices.push(card);
    }
  }

  return { scripture, voices };
}

export async function scoreLocalMatricesToCandidates(
  matrices: PackedVectorMatrix[],
  queryVec: Float32Array | null,
  subFacetVecs: Float32Array[],
  highlightedRefs: Set<string>,
  recentBooks: Map<string, number>,
  options: {
    maxScripture: number;
    maxWitness: number;
    dismissed?: DismissedEchoPenalties;
    signal?: AbortSignal;
  }
): Promise<{
  topScripture: EnrichedEchoCandidate[];
  topWitness: EnrichedEchoCandidate[];
}> {
  if (!queryVec || options.signal?.aborted) {
    return { topScripture: [], topWitness: [] };
  }

  const maxScripture = options.maxScripture;
  const maxWitness = options.maxWitness;
  if (maxScripture <= 0 && maxWitness <= 0) {
    return { topScripture: [], topWitness: [] };
  }

  const scriptureTop: EnrichedEchoCandidate[] = [];
  const witnessTop: EnrichedEchoCandidate[] = [];
  const hasSubFacets = subFacetVecs.length > 0;
  const hasHighlights = highlightedRefs.size > 0;
  const getRecencyBoost = createBookBoostLookup(recentBooks);
  const getBookPenalty = createDismissedPenaltyLookup(options.dismissed);
  const hasDismissed =
    Boolean(options.dismissed) &&
    (options.dismissed!.passageIds.size > 0 || options.dismissed!.sources.size > 0);
  const maxBoost =
    (hasHighlights ? HIGHLIGHT_AFFINITY_BOOST : 0) +
    (recentBooks.size > 0 ? 0.032 : 0);

  let scannedCount = 0;

  for (const mat of matrices) {
    if (mat.dim !== queryVec.length) continue;
    const isScripture = mat.library === 'scripture';
    if (isScripture && maxScripture <= 0) continue;
    if (!isScripture && maxWitness <= 0) continue;

    const targetBuf = isScripture ? scriptureTop : witnessTop;
    const targetCap = isScripture ? maxScripture : maxWitness;
    const vectors = mat.vectors;
    const scales = mat.scales;
    const meta = mat.meta;
    const dim = mat.dim;
    const isPersonal = mat.library === 'personal';

    for (let i = 0; i < mat.count; i++) {
      if ((++scannedCount & 2047) === 0) {
        if (options.signal?.aborted) {
          return { topScripture: [], topWitness: [] };
        }
        await yieldToUi();
        if (options.signal?.aborted) {
          return { topScripture: [], topWitness: [] };
        }
      }

      const offset = i * dim;
      const scale = scales[i];
      const fullSim = dotProductFloat32Int8(queryVec, vectors, offset, scale, dim);

      // Early-exit sub-facet & top-K upper-bound pruning (never skips a valid top-K hit)
      const floor = targetBuf.length >= targetCap ? targetBuf[targetBuf.length - 1].localScore : -1;
      const reqMin = floor > -1 ? Math.max(MIN_SIMILARITY, floor - maxBoost) : MIN_SIMILARITY;
      let sim = fullSim;
      if (hasSubFacets) {
        if (0.65 * fullSim + SUB_FACET_MAX_CONTRIB < reqMin) continue;
        let maxSub = fullSim;
        for (let f = 0; f < subFacetVecs.length; f++) {
          const s = dotProductFloat32Int8(subFacetVecs[f], vectors, offset, scale, dim);
          if (s > maxSub) maxSub = s;
        }
        sim = 0.65 * fullSim + 0.35 * maxSub;
      }
      if (sim < MIN_SIMILARITY) continue;
      if (targetBuf.length >= targetCap && sim + maxBoost <= floor) continue;

      const m = meta[i];
      const sourceBase = m.sourceBase ?? stripSourceTranslation(m.source);
      if (hasDismissed && isCandidateDismissed(options.dismissed, m.passageId, m.source, sourceBase)) {
        continue;
      }

      let provenance: string | null = null;
      let boost = 0;

      if (hasHighlights && sim >= HIGHLIGHT_AFFINITY_THRESHOLD) {
        if (
          highlightedRefs.has(normAnchor(String(m.passageId))) ||
          highlightedRefs.has(normAnchor(sourceBase))
        ) {
          boost += HIGHLIGHT_AFFINITY_BOOST;
          provenance = 'A passage you highlighted';
        }
      }
      if (sim >= 0.22) {
        const recBoost = getRecencyBoost(m.bookId, m.bookIdLower, m.canonicalBook);
        if (recBoost > 0) {
          boost += recBoost;
          if (!provenance) provenance = 'From your recent reading';
        }
      }
      if (!provenance && isPersonal) {
        provenance = 'From your personal library';
      }

      const penalty = getBookPenalty(m.bookId, m.source, m.bookIdLower, m.canonicalBook);
      const localScore = sim + boost - penalty;
      if (targetBuf.length >= targetCap && localScore <= targetBuf[targetBuf.length - 1].localScore) {
        continue;
      }

      pushTopK(
        targetBuf,
        {
          id: String(m.passageId),
          source: isScripture ? 'bible' : mat.library === 'personal' ? 'personal' : 'witness',
          workId: m.workId,
          ref: isScripture ? sourceBase : null,
          bibleBook: isScripture ? extractBibleBookKey(m.source) : null,
          text: m.text,
          localScore,
          passageId: m.passageId,
          bookId: m.bookId,
          sourceLabel: m.source,
          translation: m.translation,
          provenance,
        },
        targetCap,
        localScore,
        enrichedScore
      );
    }
  }

  return {
    topScripture: scriptureTop,
    topWitness: witnessTop,
  };
}

/** Semantic concept search scoped to a single book currently open in ReadingView. */
export async function searchInBookSemantic(
  bookId: string,
  query: string,
  limit = 30,
  signal?: AbortSignal
): Promise<SemanticPassageMatch[]> {
  if (signal?.aborted || query.trim().length < 2 || !(await ensureEmbeddingReady())) return [];
  const embedRes = await embedQueryWithSpace(query.trim(), 'general');
  if (signal?.aborted) return [];
  const libRes = await loadEffectiveLibraryMatrices(embedRes.modelId);
  if (signal?.aborted) return [];

  let queryVec = embedRes.vector;
  if (libRes.fellBackToLocalLibrary && !embedRes.usedLocalFallback) {
    queryVec = isLocalEmbedderAvailable()
      ? await embedTextLocalOnly(query.trim(), 'query')
      : null;
  }
  if (!queryVec || signal?.aborted) return [];

  const matrices = libRes.matrices;
  const targetNorm = bookId.toLowerCase();
  const targetSuffix = `_${targetNorm.replace(/\s+/g, '_')}`;
  const hits: SemanticPassageMatch[] = [];
  let scannedCount = 0;

  for (const mat of matrices) {
    if (signal?.aborted) return [];
    const dim = mat.dim;
    if (dim !== queryVec.length) continue;
    const vectors = mat.vectors;
    const scales = mat.scales;
    const meta = mat.meta;
    for (let i = 0; i < mat.count; i++) {
      if ((++scannedCount & 2047) === 0) {
        if (signal?.aborted) return [];
        await yieldToUi();
        if (signal?.aborted) return [];
      }
      const m = meta[i];
      const mBookNorm = m.bookIdLower ?? m.bookId.toLowerCase();
      if (mBookNorm !== targetNorm && !mBookNorm.endsWith(targetSuffix)) continue;

      const sim = dotProductFloat32Int8(queryVec, vectors, i * dim, scales[i], dim);
      if (sim < 0.22) continue;
      if (hits.length >= limit && sim <= hits[hits.length - 1].similarity) continue;
      pushTopK(
        hits,
        {
          passageId: m.passageId,
          bookId: m.bookId,
          source: m.source,
          text: m.text,
          translation: m.translation,
          similarity: sim,
          library: mat.library,
        },
        limit,
        sim,
        semanticMatchScore
      );
    }
  }

  return hits;
}

/** Global semantic search across Scripture, Library, and Highlights for Hybrid Search. */
export async function searchLibrarySemantic(
  query: string,
  scope: 'scripture' | 'library' | 'all' | 'highlights',
  limit = 40,
  signal?: AbortSignal
): Promise<SemanticPassageMatch[]> {
  if (signal?.aborted || query.trim().length < 2 || !(await ensureEmbeddingReady())) return [];
  const cleaned = query.trim();
  const embedRes = await embedQueryWithSpace(cleaned, 'general');
  if (signal?.aborted || !embedRes.vector) return [];

  const hits: SemanticPassageMatch[] = [];
  let cachedLocalVec: Float32Array | null | undefined;
  const getLocalVec = async (): Promise<Float32Array | null> => {
    if (embedRes.usedLocalFallback || isVoyage4SharedSpace(embedRes.modelId)) {
      return embedRes.vector;
    }
    if (cachedLocalVec === undefined) {
      cachedLocalVec = isLocalEmbedderAvailable()
        ? await embedTextLocalOnly(cleaned, 'query')
        : null;
    }
    return cachedLocalVec;
  };

  if (scope === 'highlights' || scope === 'all') {
    let { matrix: hlMatrix } = await loadHighlightVectors(embedRes.modelId);
    if (signal?.aborted) return [];
    let hlQueryVec: Float32Array | null = embedRes.vector;
    if (hlMatrix.count === 0 && !isVoyage4SharedSpace(embedRes.modelId)) {
      const localQ = await getLocalVec();
      if (localQ) {
        const localHl = await loadHighlightVectors(DEFAULT_LOCAL_EMBEDDING_MODEL);
        if (localHl.matrix.count > 0) {
          hlMatrix = localHl.matrix;
          hlQueryVec = localQ;
        }
      }
    }
    if (hlQueryVec && hlMatrix.dim === hlQueryVec.length) {
      for (let i = 0; i < hlMatrix.count; i++) {
        if ((i & 511) === 511) {
          if (signal?.aborted) return [];
          await yieldToUi();
          if (signal?.aborted) return [];
        }
        const sim = dotProductFloat32Int8(
          hlQueryVec,
          hlMatrix.vectors,
          i * hlMatrix.dim,
          hlMatrix.scales[i],
          hlMatrix.dim
        );
        if (sim < 0.24) continue;
        if (hits.length >= limit && sim <= hits[hits.length - 1].similarity) continue;
        const m = hlMatrix.meta[i];
        pushTopK(
          hits,
          {
            passageId: 0,
            bookId: m.bookId ?? m.verseRef,
            source: m.sourceLabel,
            text: m.selectedText,
            translation: null,
            similarity: sim,
            library: 'highlight',
            highlightNote: m.noteText,
            highlightColor: m.color,
            highlightId: m.highlightId,
          },
          limit,
          sim,
          semanticMatchScore
        );
      }
    }
  }

  if (scope !== 'highlights' && !signal?.aborted) {
    const libRes = await loadEffectiveLibraryMatrices(embedRes.modelId);
    if (signal?.aborted) return [];
    const libQueryVec = libRes.fellBackToLocalLibrary
      ? await getLocalVec()
      : embedRes.vector;
    if (libQueryVec && !signal?.aborted) {
      let scannedLib = 0;
      for (const mat of libRes.matrices) {
        if (signal?.aborted) return [];
        if (scope === 'scripture' && mat.library !== 'scripture') continue;
        if (scope === 'library' && mat.library === 'scripture') continue;
        const dim = mat.dim;
        if (dim !== libQueryVec.length) continue;
        const vectors = mat.vectors;
        const scales = mat.scales;
        const meta = mat.meta;
        for (let i = 0; i < mat.count; i++) {
          if ((++scannedLib & 2047) === 0) {
            if (signal?.aborted) return [];
            await yieldToUi();
            if (signal?.aborted) return [];
          }
          const sim = dotProductFloat32Int8(
            libQueryVec,
            vectors,
            i * dim,
            scales[i],
            dim
          );
          if (sim < 0.24) continue;
          if (hits.length >= limit && sim <= hits[hits.length - 1].similarity) continue;
          const m = meta[i];
          pushTopK(
            hits,
            {
              passageId: m.passageId,
              bookId: m.bookId,
              source: m.source,
              text: m.text,
              translation: m.translation,
              similarity: sim,
              library: mat.library,
            },
            limit,
            sim,
            semanticMatchScore
          );
        }
      }
    }
  }

  return hits;
}

export { MAX_POSSIBLE_AFFINITY_BOOST, SUB_FACET_MAX_CONTRIB, rawHitScore };
