/**
 * Resonance service — matches journal text to Scripture, Voices of the Church,
 * user-imported Personal Library works, and past journal entries.
 *
 * Locked shipping pipeline (bake-off v2 confirmed 512d):
 *   1. Embed journal entry via Voyage-4-Nano INT8 -> 512d L2-normalized query
 *   2. Stratified Per-Library Fetch against 512d int8 vectors:
 *        - Top 20 Scripture passages (.rvec)
 *        - Top 30 Witness + Personal Library passages (.rvec + SQLite passage_vectors)
 *   3. Pointwise Yes/No reranking via Qwen3-Reranker-0.6B INT8 (when ready)
 *   4. Per-Library Z-Score Fusion (α = 0.60) + Calibrated Silence (τ = 0.06) +
 *      Per-Work Cap (2)
 *   5. Past-self echoes from SQLite `journal_segment_vectors`
 */

import * as FileSystem from 'expo-file-system/legacy';
import {
  DECISION_2_SILENCE_THRESHOLD,
  DEFAULT_HUB_COOLDOWN_CAP,
  DEFAULT_LOCAL_EMBEDDING_MODEL,
  EMBEDDING_DIM,
  OFFLINE_ENGINE_MANIFEST,
  VOYAGE4_SHARED_SPACE_MODELS,
  base64ToBytes,
  blobToVector,
  buildDecision2MultimodalRequest,
  cosineSimilarity,
  diversityWorkKey,
  dotProductFloat32Int8,
  extractBibleBookKey,
  extractEchoWhyExplanation,
  getVectorSpaceId,
  isVoyage4SharedSpace,
  mergeAndApplyHubCooldown,
  parseDecision2Response,
  parseRvec,
  parseScriptureReference,
  perLibraryZScoreFuse,
  quantizeVectorInt8,
  resolveBibleBookName,
  selectOnlineEchoRoute,
  splitJournalQueryFacets,
  type EchoCandidate,
  type FusionCandidate,
  type JournalSegmentKind,
  type MultimodalAttachment,
  type MultimodalEntryInput,
  type ResonanceCard,
  type ResonanceResult,
} from '@resonance/core';
import { getDatabase } from '../db/database';
import { useNetworkStore } from '../utils/networkStore';
import {
  embedQueriesBatchLocalOnly,
  embedQueriesBatchWithSpace,
  embedQueryWithSpace,
  embedTextLocalOnly,
  ensureEmbeddingReady,
  isLocalEmbedderAvailable,
} from './embeddingService';
import { rerankCandidatePool } from './rerankerService';
import {
  getPackLocalPaths,
  getWorkLocalPaths,
  useOfflineEngineStore,
} from '../packages/offlineEngineManager';
import {
  getActiveEmbeddingModelId,
  isOpenRouterEnabledForFeature,
  useOpenRouterStore,
} from '../openrouter/openrouterStore';
import {
  callOpenRouterDecisions,
  distillQueryEssenceViaOpenRouter,
  recallCanonicalEchoesViaOpenRouter,
  runDeepSeekF3Parallel,
  selectEchoesViaOpenRouterLibrarian,
  type CanonicalWitnessTarget,
  type InstalledCanonicalWork,
} from '../openrouter/openrouterClient';

export type { ResonanceCard, ResonanceResult };

// ── Unified in-memory multi-space int8 vector store ─────────────────────────
// Caches each vector space independently (e.g. `google/gemini-embedding-2` 1024d
// AND `voyage-4:512` local offline fallback) so dual-space switching is instant.

interface PackedVectorMatrix {
  library: 'scripture' | 'witness' | 'personal';
  dim: number;
  count: number;
  scales: Float32Array;
  vectors: Int8Array;
  meta: Array<{
    passageId: number;
    bookId: string;
    workId: string;
    source: string;
    text: string;
    translation: string | null;
    chapter: number | null;
    verseStart: number | null;
    verseEnd: number | null;
    title: string | null;
    author: string | null;
  }>;
}

const MAX_CACHED_VECTOR_SPACES = 2;
const LOCAL_VECTOR_SPACE_ID = getVectorSpaceId(DEFAULT_LOCAL_EMBEDDING_MODEL);

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function touchVectorSpaceCache<T>(cache: Map<string, T>, key: string): T | undefined {
  const val = cache.get(key);
  if (val !== undefined) {
    cache.delete(key);
    cache.set(key, val);
  }
  return val;
}

function setBoundedVectorSpaceCache<T>(cache: Map<string, T>, key: string, value: T): void {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > MAX_CACHED_VECTOR_SPACES) {
    let evictKey: string | undefined;
    for (const k of cache.keys()) {
      if (k !== LOCAL_VECTOR_SPACE_ID) {
        evictKey = k;
        break;
      }
    }
    if (evictKey === undefined) {
      evictKey = cache.keys().next().value;
    }
    if (evictKey === undefined) break;
    cache.delete(evictKey);
  }
}

const loadedMatricesBySpace = new Map<string, PackedVectorMatrix[]>();
const scriptureBookChapIndexCache = new WeakMap<PackedVectorMatrix, Map<string, number[]>>();

function getCompatibleModelIds(activeModel: string): string[] {
  if (isVoyage4SharedSpace(activeModel)) {
    return [...VOYAGE4_SHARED_SPACE_MODELS];
  }
  return [activeModel];
}

function packSqlPassageRows(
  library: 'scripture' | 'witness' | 'personal',
  rows: Array<{
    passage_id: number;
    book_id: string;
    dim: number;
    scale: number;
    vector_int8: Uint8Array;
    text: string;
    chapter: number | null;
    verse_start: number | null;
    verse_end?: number | null;
    translation: string | null;
    division: string | null;
    title: string | null;
    author: string | null;
  }>
): PackedVectorMatrix | null {
  if (rows.length === 0) return null;
  const dim = rows[0].dim;
  const compatible = rows.filter((r) => r.dim === dim && r.vector_int8 != null);
  if (compatible.length === 0) return null;

  const count = compatible.length;
  const scales = new Float32Array(count);
  const vectors = new Int8Array(count * dim);
  const meta: PackedVectorMatrix['meta'] = [];

  for (let i = 0; i < count; i++) {
    const r = compatible[i];
    scales[i] = r.scale;
    const raw =
      r.vector_int8 instanceof Uint8Array
        ? r.vector_int8
        : new Uint8Array(r.vector_int8 as unknown as ArrayBuffer);
    const signed = new Int8Array(
      raw.buffer,
      raw.byteOffset,
      Math.min(dim, raw.byteLength)
    );
    vectors.set(signed, i * dim);

    const source =
      library === 'personal'
        ? [r.title ?? r.book_id, r.author, r.division].filter(Boolean).join(' · ')
        : formatPassageSource(r);

    meta.push({
      passageId: r.passage_id,
      bookId: r.book_id,
      workId: library === 'scripture' ? 'web' : r.book_id,
      source,
      text: r.text,
      translation: library === 'scripture' ? r.translation : null,
      chapter: r.chapter ?? null,
      verseStart: r.verse_start ?? null,
      verseEnd: r.verse_end ?? r.verse_start ?? null,
      title: r.title ?? null,
      author: r.author ?? null,
    });
  }

  return { library, dim, count, scales, vectors, meta };
}

/**
 * Load all installed vector matrices for the requested (or active) embedding vector space:
 *   - Voyage-4 shared space (`voyage-4-nano`, `voyage-4-lite`, `voyage-4`, `voyage-4-large`):
 *       shipped 512d `.rvec` packs (Bible + Church works) + SQLite `passage_vectors`
 *   - Any custom OpenRouter model (e.g. `google/gemini-embedding-2`, `qwen/qwen3-embedding-8b`):
 *       all re-embedded Bible, Church, and Personal Library rows from `passage_vectors`
 */
export async function loadLibraryVectors(
  overrideModelId?: string
): Promise<PackedVectorMatrix[]> {
  const targetModel = overrideModelId ?? getActiveEmbeddingModelId('search');
  const spaceId = getVectorSpaceId(targetModel);
  const cached = touchVectorSpaceCache(loadedMatricesBySpace, spaceId);
  if (cached !== undefined) return cached;

  const db = getDatabase();
  if (!db) {
    return [];
  }

  const useVoyage4 = isVoyage4SharedSpace(targetModel);
  const matrices: PackedVectorMatrix[] = [];

  try {
    if (useVoyage4) {
      const manifest = useOfflineEngineStore.getState().corpusManifest;

      // 1. Load core Bible `.rvec` pack (if downloaded)
      for (const pack of manifest.packs) {
        if (pack.kind !== 'bible') continue;
        const { vectorsPath } = getPackLocalPaths(pack.id);
        const info = await FileSystem.getInfoAsync(vectorsPath);
        if (!info.exists) continue;
        try {
          const b64 = await FileSystem.readAsStringAsync(vectorsPath, {
            encoding: FileSystem.EncodingType.Base64,
          });
          const rvec = parseRvec(base64ToBytes(b64));
          const rows = await db.getAllAsync<{
            id: number;
            book_id: string;
            chapter: number | null;
            verse_start: number | null;
            verse_end: number | null;
            text: string;
            translation: string | null;
            title: string | null;
            author: string | null;
          }>(
            `SELECT p.id, p.book_id, p.chapter, p.verse_start, p.verse_end, p.text, p.translation,
                    b.title, b.author
             FROM passages p
             LEFT JOIN books b ON b.id = p.book_id
             WHERE p.translation = 'WEB'
             ORDER BY p.id
             LIMIT ?;`,
            [rvec.count]
          );
          const usable = Math.min(rvec.count, rows.length);
          if (usable > 0) {
            matrices.push({
              library: 'scripture',
              dim: rvec.dim,
              count: usable,
              scales: rvec.scales.subarray(0, usable),
              vectors: rvec.vectors.subarray(0, usable * rvec.dim),
              meta: rows.slice(0, usable).map((r) => ({
                passageId: r.id,
                bookId: r.book_id,
                workId: 'web',
                source: formatPassageSource(r),
                text: r.text,
                translation: r.translation,
                chapter: r.chapter ?? null,
                verseStart: r.verse_start ?? null,
                verseEnd: r.verse_end ?? r.verse_start ?? null,
                title: r.title ?? null,
                author: r.author ?? null,
              })),
            });
          }
          await yieldToUi();
        } catch {
          // Skip corrupt/incomplete pack gracefully
        }
      }

      // 2. Load individually installed Church Library works (`offline_engine/works/<slug>.vectors.rvec`)
      for (const work of manifest.works ?? []) {
        const { vectorsPath } = getWorkLocalPaths(work.slug);
        const info = await FileSystem.getInfoAsync(vectorsPath);
        if (!info.exists) continue;
        try {
          const b64 = await FileSystem.readAsStringAsync(vectorsPath, {
            encoding: FileSystem.EncodingType.Base64,
          });
          const rvec = parseRvec(base64ToBytes(b64));
          const rows = await db.getAllAsync<{
            id: number;
            book_id: string;
            chapter: number | null;
            verse_start: number | null;
            verse_end: number | null;
            text: string;
            translation: string | null;
            title: string | null;
            author: string | null;
          }>(
            `SELECT p.id, p.book_id, p.chapter, p.verse_start, p.verse_end, p.text, p.translation,
                    b.title, b.author
             FROM passages p
             JOIN books b ON b.id = p.book_id
             WHERE p.book_id = ?
             ORDER BY p.id
             LIMIT ?;`,
            [work.id, rvec.count]
          );
          const usable = Math.min(rvec.count, rows.length);
          if (usable > 0) {
            matrices.push({
              library: 'witness',
              dim: rvec.dim,
              count: usable,
              scales: rvec.scales.subarray(0, usable),
              vectors: rvec.vectors.subarray(0, usable * rvec.dim),
              meta: rows.slice(0, usable).map((r) => ({
                passageId: r.id,
                bookId: r.book_id,
                workId: r.book_id,
                source: formatPassageSource(r),
                text: r.text,
                translation: null,
                chapter: r.chapter ?? null,
                verseStart: r.verse_start ?? null,
                verseEnd: r.verse_end ?? r.verse_start ?? null,
                title: r.title ?? work.title ?? null,
                author: r.author ?? work.author ?? null,
              })),
            });
          }
          await yieldToUi();
        } catch {
          // Skip corrupt work file gracefully
        }
      }

      // 3. Load embedded Personal Library works (`include_in_resonance = 1`) in Voyage-4 512d space
      const compatIds = getCompatibleModelIds(targetModel);
      const placeholders = compatIds.map(() => '?').join(',');
      const personalRows = await db.getAllAsync<{
        passage_id: number;
        book_id: string;
        dim: number;
        scale: number;
        vector_int8: Uint8Array;
        text: string;
        chapter: number | null;
        verse_start: number | null;
        verse_end: number | null;
        translation: string | null;
        division: string | null;
        title: string | null;
        author: string | null;
      }>(
        `SELECT pv.passage_id, pv.book_id, pv.dim, pv.scale, pv.vector_int8,
                p.text, p.chapter, p.verse_start, p.verse_end, p.translation, p.division,
                b.title, b.author
         FROM passage_vectors pv
         JOIN passages p ON p.id = pv.passage_id
         JOIN books b ON b.id = pv.book_id
         JOIN personal_books pb ON pb.book_id = pv.book_id
         WHERE pb.include_in_resonance = 1
           AND pv.dim = ?
           AND pv.model_id IN (${placeholders})
         GROUP BY pv.passage_id
         ORDER BY pv.passage_id;`,
        [EMBEDDING_DIM, ...compatIds]
      );
      const personalMat = packSqlPassageRows('personal', personalRows);
      if (personalMat) matrices.push(personalMat);
    } else {
      // Custom OpenRouter model space — load re-embedded Bible, Church, and Personal vectors from SQLite
      const allCustomRows = await db.getAllAsync<{
        passage_id: number;
        book_id: string;
        dim: number;
        scale: number;
        vector_int8: Uint8Array;
        text: string;
        chapter: number | null;
        verse_start: number | null;
        verse_end: number | null;
        translation: string | null;
        division: string | null;
        title: string | null;
        author: string | null;
        is_personal: number;
        include_in_resonance: number | null;
      }>(
        `SELECT pv.passage_id, pv.book_id, pv.dim, pv.scale, pv.vector_int8,
                p.text, p.chapter, p.verse_start, p.verse_end, p.translation, p.division,
                b.title, b.author,
                CASE WHEN pb.book_id IS NOT NULL THEN 1 ELSE 0 END AS is_personal,
                pb.include_in_resonance
         FROM passage_vectors pv
         JOIN passages p ON p.id = pv.passage_id
         LEFT JOIN books b ON b.id = pv.book_id
         LEFT JOIN personal_books pb ON pb.book_id = pv.book_id
         WHERE pv.model_id = ?
         ORDER BY pv.passage_id;`,
        [targetModel]
      );

      const scriptureRows = allCustomRows.filter((r) => r.translation === 'WEB');
      const witnessRows = allCustomRows.filter(
        (r) => r.translation == null && r.is_personal === 0
      );
      const personalRows = allCustomRows.filter(
        (r) => r.is_personal === 1 && (r.include_in_resonance ?? 1) === 1
      );

      const sMat = packSqlPassageRows('scripture', scriptureRows);
      const wMat = packSqlPassageRows('witness', witnessRows);
      const pMat = packSqlPassageRows('personal', personalRows);
      if (sMat) matrices.push(sMat);
      if (wMat) matrices.push(wMat);
      if (pMat) matrices.push(pMat);
    }
  } catch {
    // Leave whatever loaded cleanly
  }

  setBoundedVectorSpaceCache(loadedMatricesBySpace, spaceId, matrices);
  return matrices;
}

/**
 * Load library matrices for `targetModelId`, automatically falling back to
 * pre-embedded local Voyage-4 `.rvec` packs whenever a non-Voyage cloud space
 * (like `google/gemini-embedding-2`) hasn't been re-embedded yet.
 */
async function loadEffectiveLibraryMatrices(
  targetModelId?: string
): Promise<{
  matrices: PackedVectorMatrix[];
  modelId: string;
  fellBackToLocalLibrary: boolean;
}> {
  const modelId = targetModelId ?? getActiveEmbeddingModelId('search');
  const primary = await loadLibraryVectors(modelId);
  if (primary.length > 0 || isVoyage4SharedSpace(modelId)) {
    return { matrices: primary, modelId, fellBackToLocalLibrary: false };
  }
  const localMatrices = await loadLibraryVectors(DEFAULT_LOCAL_EMBEDDING_MODEL);
  if (localMatrices.length > 0) {
    return {
      matrices: localMatrices,
      modelId: DEFAULT_LOCAL_EMBEDDING_MODEL,
      fellBackToLocalLibrary: true,
    };
  }
  return { matrices: primary, modelId, fellBackToLocalLibrary: false };
}

// ── In-memory dynamic-dim int8 Highlight & Margin Note vector store ─────────

interface PackedHighlightMatrix {
  dim: number;
  count: number;
  scales: Float32Array;
  vectors: Int8Array;
  meta: Array<{
    highlightId: string;
    kind: 'highlight' | 'note';
    verseRef: string;
    bookId: string | null;
    selectedText: string;
    noteText: string | null;
    sourceLabel: string;
    color: string;
  }>;
}

const loadedHighlightsBySpace = new Map<string, PackedHighlightMatrix>();
let loadedHighlightedRefSet: Set<string> | null = null;

function normAnchor(ref: string): string {
  return ref.toLowerCase().replace(/[^a-z0-9#]/g, '');
}

export async function loadHighlightVectors(
  overrideModelId?: string
): Promise<{
  matrix: PackedHighlightMatrix;
  highlightedRefs: Set<string>;
}> {
  const targetModel = overrideModelId ?? getActiveEmbeddingModelId('search');
  const spaceId = getVectorSpaceId(targetModel);
  const cachedMat = touchVectorSpaceCache(loadedHighlightsBySpace, spaceId);
  if (cachedMat !== undefined && loadedHighlightedRefSet !== null) {
    return { matrix: cachedMat, highlightedRefs: loadedHighlightedRefSet };
  }

  const empty: PackedHighlightMatrix = {
    dim: EMBEDDING_DIM,
    count: 0,
    scales: new Float32Array(0),
    vectors: new Int8Array(0),
    meta: [],
  };
  const refSet = loadedHighlightedRefSet ?? new Set<string>();

  const db = getDatabase();
  if (!db) {
    return { matrix: empty, highlightedRefs: refSet };
  }

  try {
    if (loadedHighlightedRefSet === null) {
      const allRefs = await db.getAllAsync<{ verse_ref: string }>(
        `SELECT DISTINCT verse_ref FROM highlights LIMIT 5000;`
      );
      for (const r of allRefs) {
        if (r.verse_ref) refSet.add(normAnchor(r.verse_ref));
      }
      loadedHighlightedRefSet = refSet;
    }

    const compatIds = getCompatibleModelIds(targetModel);
    const placeholders = compatIds.map(() => '?').join(',');

    const vecRows = await db.getAllAsync<{
      highlight_id: string;
      kind: 'highlight' | 'note';
      dim: number;
      scale: number;
      vector_int8: Uint8Array;
      source_label: string | null;
      verse_ref: string;
      book_id: string | null;
      selected_text: string | null;
      note_text: string | null;
      color: string;
    }>(
      `SELECT hv.highlight_id, hv.kind, hv.dim, hv.scale, hv.vector_int8, hv.source_label,
              h.verse_ref, h.book_id, h.selected_text, h.note_text, h.color
       FROM highlight_vectors hv
       JOIN highlights h ON h.id = hv.highlight_id
       WHERE hv.model_id IN (${placeholders})
       ORDER BY hv.updated_at DESC
       LIMIT 2000;`,
      compatIds
    );

    if (vecRows.length > 0) {
      const dim = vecRows[0].dim;
      const compatible = vecRows.filter((r) => r.dim === dim);
      const count = compatible.length;
      const scales = new Float32Array(count);
      const vectors = new Int8Array(count * dim);
      const meta: PackedHighlightMatrix['meta'] = [];

      for (let i = 0; i < count; i++) {
        const r = compatible[i];
        scales[i] = r.scale;
        const raw =
          r.vector_int8 instanceof Uint8Array
            ? r.vector_int8
            : new Uint8Array(r.vector_int8 as unknown as ArrayBuffer);
        const signed = new Int8Array(
          raw.buffer,
          raw.byteOffset,
          Math.min(dim, raw.byteLength)
        );
        vectors.set(signed, i * dim);
        meta.push({
          highlightId: r.highlight_id,
          kind: r.kind === 'note' ? 'note' : 'highlight',
          verseRef: r.verse_ref,
          bookId: r.book_id,
          selectedText: r.selected_text ?? r.verse_ref,
          noteText: r.note_text,
          sourceLabel: r.source_label ?? r.verse_ref,
          color: r.color,
        });
      }

      const mat: PackedHighlightMatrix = { dim, count, scales, vectors, meta };
      setBoundedVectorSpaceCache(loadedHighlightsBySpace, spaceId, mat);
      return { matrix: mat, highlightedRefs: refSet };
    }
  } catch {
    // Table may not exist pre-v4; return empty gracefully
  }

  setBoundedVectorSpaceCache(loadedHighlightsBySpace, spaceId, empty);
  return { matrix: empty, highlightedRefs: refSet };
}

function formatPassageSource(r: {
  book_id: string;
  chapter: number | null;
  verse_start: number | null;
  translation: string | null;
  title: string | null;
  author: string | null;
}): string {
  if (r.translation != null) {
    const bookName = r.book_id.replace(/^[A-Z]+_/, '').replace(/_/g, ' ');
    const ref =
      r.verse_start != null
        ? `${bookName} ${r.chapter ?? ''}:${r.verse_start}`
        : `${bookName} ${r.chapter ?? ''}`;
    return r.translation ? `${ref} (${r.translation})` : ref;
  }
  if (r.title && r.author) return `${r.author} · ${r.title}`;
  return r.title ?? r.book_id;
}

/** Invalidate the in-memory vector store (e.g. after importing, re-embedding, or switching models). */
export function clearLibraryVectors(): void {
  loadedMatricesBySpace.clear();
}

/** Invalidate the in-memory highlight & margin-note vector store. */
export function clearHighlightVectors(): void {
  loadedHighlightsBySpace.clear();
  loadedHighlightedRefSet = null;
}

// ── Find resonant passages (Stratified Fetch + Qwen3-Reranker + Z-Fusion + Highlight Affinity) ──

const MIN_SIMILARITY = 0.15;
const STRATIFIED_SCRIPTURE_K = 20;
const STRATIFIED_WITNESS_K = 30;
const MAX_PER_CATEGORY = 3;
const MIN_TEXT_LENGTH = 12;

const HIGHLIGHT_AFFINITY_THRESHOLD = 0.24;
const HIGHLIGHT_AFFINITY_BOOST = 0.065;
const NOTE_ECHO_THRESHOLD = 0.34;
const HIGHLIGHT_ECHO_THRESHOLD = 0.40;
const READING_RECENCY_MAX_BOOST = 0.032;

interface RawHit {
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

async function loadRecentBookBoostMap(): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  const db = getDatabase();
  if (!db) return map;
  const nowMs = Date.now();
  const cutoff = nowMs - 7 * 86_400_000;
  try {
    const rows = await db.getAllAsync<{ book_id: string; updated_at: number }>(
      `SELECT book_id, updated_at FROM reading_progress WHERE updated_at >= ? LIMIT 25;`,
      [cutoff]
    );
    for (const r of rows) {
      const ageDays = Math.max(0, (nowMs - r.updated_at) / 86_400_000);
      const boost = READING_RECENCY_MAX_BOOST * Math.exp(-ageDays / 4);
      if (boost > 0.004) {
        map.set(r.book_id.toLowerCase(), boost);
      }
    }
  } catch {
    // Pre-v4 fallback: ignore
  }
  return map;
}

function searchHighlightMatrix(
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

  for (let i = 0; i < matrix.count; i++) {
    const m = matrix.meta[i];
    if (excludeHighlightId && m.highlightId === excludeHighlightId) continue;
    const offset = i * matrix.dim;
    const scale = matrix.scales[i];
    const fullSim = dotProductFloat32Int8(
      queryVec,
      matrix.vectors,
      offset,
      scale,
      matrix.dim
    );
    let sim = fullSim;
    if (extraQueryVecs.length > 0) {
      let maxExtra = fullSim;
      for (let e = 0; e < extraQueryVecs.length; e++) {
        const ev = extraQueryVecs[e];
        if (ev.length !== matrix.dim) continue;
        const s = dotProductFloat32Int8(ev, matrix.vectors, offset, scale, matrix.dim);
        if (s > maxExtra) maxExtra = s;
      }
      sim = 0.65 * fullSim + 0.35 * maxExtra;
    }
    const threshold = m.kind === 'note' ? NOTE_ECHO_THRESHOLD : HIGHLIGHT_ECHO_THRESHOLD;
    if (sim < threshold) continue;
    // Notes reflect the user's own interpretation, so give a slight edge over raw highlight text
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

function mergeUnionPools(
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

function buildCardsFromLibrarianSelection(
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
    // counts per Bible book at perWorkCap, with no whole-Bible ceiling
    // (all Scripture shares workId 'web', which used to cap the whole
    // Bible at perWorkCap, on top of a ≤1-per-book cap). Non-Scripture
    // counts per workId, unchanged. Same rule the fuse applies.
    const workKey = diversityWorkKey(
      hit.library,
      hit.workId,
      hit.library === 'scripture' ? extractBibleBookKey(hit.source) : null
    );
    const wCount = workCounts.get(workKey) ?? 0;
    if (wCount >= OFFLINE_ENGINE_MANIFEST.perWorkCap) continue;

    workCounts.set(workKey, wCount + 1);

    // Calibrated display score preserving rank order without fabricating precision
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

// ── Direct Canonical Recall — Deterministic Local SQLite / Matrix Resolvers ─

function getInstalledCanonicalWorks(
  matrices: PackedVectorMatrix[]
): InstalledCanonicalWork[] {
  const byWork = new Map<string, InstalledCanonicalWork>();
  for (const mat of matrices) {
    if (mat.library !== 'witness' || mat.count === 0) continue;
    for (let i = 0; i < mat.count; i++) {
      const m = mat.meta[i];
      if (!m.workId || byWork.has(m.workId)) continue;
      byWork.set(m.workId, {
        workId: m.workId,
        author: m.author ?? '',
        title: m.title ?? m.workId,
      });
    }
  }
  return Array.from(byWork.values());
}

async function resolveCanonicalBibleRefs(
  refs: string[],
  matrices: PackedVectorMatrix[],
  queryVec: Float32Array | null,
  options?: {
    maxCards?: number;
    excludePassageId?: number | null;
    excludeBookId?: string | null;
    highlightedRefs?: Set<string>;
    recentBooks?: Map<string, number>;
  }
): Promise<ResonanceCard[]> {
  if (refs.length === 0) return [];
  const maxCards = options?.maxCards ?? 3;
  const scriptureMats = matrices.filter((m) => m.library === 'scripture' && m.count > 0);
  const cards: ResonanceCard[] = [];
  const seenBooks = new Set<string>();
  const seenPassageIds = new Set<number>();

  // Pre-group in-memory Scripture matrix rows by `canonicalBook::chapter` (cached per matrix)
  const byBookChap = new Map<
    string,
    Array<{ mat: PackedVectorMatrix; idx: number }>
  >();
  let scannedIdx = 0;
  for (const mat of scriptureMats) {
    let matIndex = scriptureBookChapIndexCache.get(mat);
    if (!matIndex) {
      matIndex = new Map<string, number[]>();
      for (let i = 0; i < mat.count; i++) {
        if ((++scannedIdx & 4095) === 0) {
          await yieldToUi();
        }
        const m = mat.meta[i];
        if (m.chapter == null) continue;
        const canon = resolveBibleBookName(m.bookId) ?? resolveBibleBookName(extractBibleBookKey(m.source));
        if (!canon) continue;
        const key = `${canon}::${m.chapter}`;
        let rowList = matIndex.get(key);
        if (!rowList) {
          rowList = [];
          matIndex.set(key, rowList);
        }
        rowList.push(i);
      }
      scriptureBookChapIndexCache.set(mat, matIndex);
    }
    for (const [key, rowIndices] of matIndex.entries()) {
      let list = byBookChap.get(key);
      if (!list) {
        list = [];
        byBookChap.set(key, list);
      }
      for (const idx of rowIndices) {
        list.push({ mat, idx });
      }
    }
  }

  for (let rank = 0; rank < refs.length; rank++) {
    if (cards.length >= maxCards) break;
    const parsed = parseScriptureReference(refs[rank]);
    if (!parsed) continue;

    const bookKey = parsed.bookName.toLowerCase();
    if (seenBooks.has(bookKey)) continue;

    const key = `${parsed.bookName}::${parsed.chapter}`;
    const cands = byBookChap.get(key);

    let bestCard: ResonanceCard | null = null;

    if (cands && cands.length > 0) {
      let maxChapterVerse = 0;
      for (const { mat, idx } of cands) {
        const m = mat.meta[idx];
        const ve = m.verseEnd ?? m.verseStart ?? 0;
        if (ve > maxChapterVerse) maxChapterVerse = ve;
      }
      // Drop hallucinated verse numbers beyond the chapter's real end
      if (parsed.verseStart !== null && maxChapterVerse > 0 && parsed.verseStart > maxChapterVerse) {
        continue;
      }

      let bestOverlap = -1;
      let bestSim = -999;
      let bestPick: { mat: PackedVectorMatrix; idx: number } | null = null;

      for (const item of cands) {
        const m = item.mat.meta[item.idx];
        if (options?.excludePassageId != null && m.passageId === options.excludePassageId) {
          continue;
        }
        if (seenPassageIds.has(m.passageId)) continue;

        let overlap = 0;
        if (parsed.verseStart !== null) {
          const reqStart = parsed.verseStart;
          const reqEnd = parsed.verseEnd ?? parsed.verseStart;
          const cStart = m.verseStart ?? 1;
          const cEnd = m.verseEnd ?? cStart;
          overlap = Math.max(0, Math.min(reqEnd, cEnd) - Math.max(reqStart, cStart) + 1);
        }

        let sim = 0;
        if (queryVec && queryVec.length === item.mat.dim) {
          sim = dotProductFloat32Int8(
            queryVec,
            item.mat.vectors,
            item.idx * item.mat.dim,
            item.mat.scales[item.idx],
            item.mat.dim
          );
        }

        if (overlap > bestOverlap || (overlap === bestOverlap && sim > bestSim)) {
          bestOverlap = overlap;
          bestSim = sim;
          bestPick = item;
        }
      }

      if (bestPick) {
        const m = bestPick.mat.meta[bestPick.idx];
        let provenance: string | null = null;
        if (options?.highlightedRefs && options.highlightedRefs.size > 0) {
          const sourceBase = m.source.replace(/\s*\([A-Z]+\)\s*$/, '');
          if (
            options.highlightedRefs.has(normAnchor(String(m.passageId))) ||
            options.highlightedRefs.has(normAnchor(sourceBase))
          ) {
            provenance = 'A passage you highlighted';
          }
        }
        if (!provenance && options?.recentBooks && options.recentBooks.size > 0) {
          const recBoost =
            options.recentBooks.get(m.bookId.toLowerCase()) ??
            options.recentBooks.get(bookKey) ??
            0;
          if (recBoost > 0) provenance = 'From your recent reading';
        }
        const rankScore = Math.min(0.96, Math.max(bestSim, 0.90 - rank * 0.05));
        bestCard = {
          passageId: m.passageId,
          bookId: m.bookId,
          text: m.text,
          source: m.source,
          translation: m.translation,
          similarity: rankScore,
          kind: 'scripture',
          provenance,
        };
      }
    } else {
      // Fallback: deterministic SQLite lookup even when `.rvec` Bible vectors aren't loaded yet
      const db = getDatabase();
      if (db) {
        try {
          const slug = parsed.bookName.replace(/\s+/g, '_');
          const rows = await db.getAllAsync<{
            id: number;
            book_id: string;
            chapter: number | null;
            verse_start: number | null;
            verse_end: number | null;
            text: string;
            translation: string | null;
          }>(
            `SELECT id, book_id, chapter, verse_start, verse_end, text, translation
             FROM passages
             WHERE translation = 'WEB'
               AND chapter = ?
               AND (book_id = ? OR book_id = ? OR book_id = ?)
             ORDER BY verse_start ASC;`,
            [parsed.chapter, `WEB_${slug}`, `web_${slug}`, parsed.bookName]
          );
          if (rows.length > 0) {
            const maxV = rows.reduce((acc, r) => Math.max(acc, r.verse_end ?? r.verse_start ?? 0), 0);
            if (parsed.verseStart !== null && maxV > 0 && parsed.verseStart > maxV) {
              continue;
            }
            let chosen = rows[0];
            if (parsed.verseStart !== null) {
              const reqStart = parsed.verseStart;
              const reqEnd = parsed.verseEnd ?? parsed.verseStart;
              let bestOv = -1;
              for (const r of rows) {
                if (options?.excludePassageId != null && r.id === options.excludePassageId) continue;
                const cStart = r.verse_start ?? 1;
                const cEnd = r.verse_end ?? cStart;
                const ov = Math.max(0, Math.min(reqEnd, cEnd) - Math.max(reqStart, cStart) + 1);
                if (ov > bestOv) {
                  bestOv = ov;
                  chosen = r;
                }
              }
            }
            if (
              chosen &&
              (options?.excludePassageId == null || chosen.id !== options.excludePassageId) &&
              !seenPassageIds.has(chosen.id)
            ) {
              bestCard = {
                passageId: chosen.id,
                bookId: chosen.book_id,
                text: chosen.text,
                source: formatPassageSource({
                  book_id: chosen.book_id,
                  chapter: chosen.chapter,
                  verse_start: chosen.verse_start,
                  translation: chosen.translation,
                  title: null,
                  author: null,
                }),
                translation: chosen.translation,
                similarity: Math.min(0.95, 0.89 - rank * 0.05),
                kind: 'scripture',
                provenance: null,
              };
            }
          }
        } catch {
          // Non-fatal SQLite fallback error
        }
      }
    }

    if (bestCard) {
      seenBooks.add(bookKey);
      seenPassageIds.add(bestCard.passageId);
      cards.push(bestCard);
    }
  }

  return cards;
}

async function resolveCanonicalWitnessTargets(
  targets: CanonicalWitnessTarget[],
  matrices: PackedVectorMatrix[],
  fallbackQueryVec: Float32Array | null,
  options?: {
    maxCards?: number;
    excludePassageId?: number | null;
    highlightedRefs?: Set<string>;
    recentBooks?: Map<string, number>;
    signal?: AbortSignal;
  }
): Promise<ResonanceCard[]> {
  if (options?.signal?.aborted || targets.length === 0) return [];
  const maxCards = options?.maxCards ?? 3;
  const witnessMats = matrices.filter((m) => m.library === 'witness' && m.count > 0);
  if (witnessMats.length === 0) return [];

  // Single batch-embed for all targeted theme queries, matching the active witness matrix space
  const targetDim = witnessMats[0].dim;
  const themeQueries = targets.map((t) => t.themeQuery);
  let targetVecs: Array<Float32Array | null> = [];
  try {
    const res = await embedQueriesBatchWithSpace(themeQueries, 'journal');
    if (res.vectors[0] && res.vectors[0].length === targetDim) {
      targetVecs = res.vectors;
    } else if (targetDim === EMBEDDING_DIM && isLocalEmbedderAvailable()) {
      targetVecs = await embedQueriesBatchLocalOnly(themeQueries);
    } else {
      targetVecs = targets.map(() => fallbackQueryVec);
    }
  } catch {
    targetVecs = targets.map(() => fallbackQueryVec);
  }

  const cards: ResonanceCard[] = [];
  const seenPassageIds = new Set<number>();
  let scannedCount = 0;

  for (let i = 0; i < targets.length; i++) {
    if (options?.signal?.aborted) return [];
    if (cards.length >= maxCards) break;
    const t = targets[i];
    const qv = targetVecs[i] ?? fallbackQueryVec;
    if (!qv) continue;

    let bestSim = -999;
    let bestMeta: PackedVectorMatrix['meta'][number] | null = null;

    for (const mat of witnessMats) {
      if (mat.dim !== qv.length) continue;
      for (let row = 0; row < mat.count; row++) {
        if ((++scannedCount & 2047) === 0) {
          if (options?.signal?.aborted) return [];
          await yieldToUi();
          if (options?.signal?.aborted) return [];
        }
        const m = mat.meta[row];
        if (m.workId !== t.workId) continue;
        if (options?.excludePassageId != null && m.passageId === options.excludePassageId) {
          continue;
        }
        if (seenPassageIds.has(m.passageId)) continue;

        const sim = dotProductFloat32Int8(qv, mat.vectors, row * mat.dim, mat.scales[row], mat.dim);
        if (sim > bestSim) {
          bestSim = sim;
          bestMeta = m;
        }
      }
    }

    if (bestMeta && bestSim >= MIN_SIMILARITY) {
      seenPassageIds.add(bestMeta.passageId);
      let provenance: string | null = null;
      if (options?.highlightedRefs && options.highlightedRefs.size > 0) {
        if (
          options.highlightedRefs.has(normAnchor(String(bestMeta.passageId))) ||
          options.highlightedRefs.has(normAnchor(bestMeta.source))
        ) {
          provenance = 'A passage you highlighted';
        }
      }
      if (!provenance && options?.recentBooks && options.recentBooks.size > 0) {
        const recBoost = options.recentBooks.get(bestMeta.bookId.toLowerCase()) ?? 0;
        if (recBoost > 0) provenance = 'From your recent reading';
      }

      cards.push({
        passageId: bestMeta.passageId,
        bookId: bestMeta.bookId,
        text: bestMeta.text,
        source: bestMeta.source,
        translation: null,
        similarity: Math.min(0.95, Math.max(bestSim, 0.86 - i * 0.05)),
        kind: 'voice',
        provenance,
      });
    }
  }

  return cards;
}

async function resolveDualSpaceBatch(
  batchInputs: string[],
  scope: 'journal' | 'general' = 'journal'
): Promise<{
  primaryVectors: Array<Float32Array | null>;
  primaryModelId: string;
  usedLocalFallback: boolean;
  libraryMatrices: PackedVectorMatrix[];
  libraryModelId: string;
  libraryVectors: Array<Float32Array | null>;
  fellBackToLocalLibrary: boolean;
}> {
  const embedRes = await embedQueriesBatchWithSpace(batchInputs, scope);
  const libRes = await loadEffectiveLibraryMatrices(embedRes.modelId);

  let libraryVectors = embedRes.vectors;
  if (libRes.fellBackToLocalLibrary && !embedRes.usedLocalFallback) {
    // Cloud query succeeded (e.g. Gemini 2 1024d), but Bible/Church packs are not
    // re-embedded into Gemini 2 yet — embed locally so pre-embedded Voyage-4 .rvec
    // packs work seamlessly out of the box.
    const localVecs = isLocalEmbedderAvailable()
      ? await embedQueriesBatchLocalOnly(batchInputs)
      : batchInputs.map(() => null);
    if (localVecs[0]) {
      libraryVectors = localVecs;
    }
  }

  return {
    primaryVectors: embedRes.vectors,
    primaryModelId: embedRes.modelId,
    usedLocalFallback: embedRes.usedLocalFallback,
    libraryMatrices: libRes.matrices,
    libraryModelId: libRes.modelId,
    libraryVectors,
    fellBackToLocalLibrary: libRes.fellBackToLocalLibrary,
  };
}

// ── Online Echo Architecture v2 Helpers (Hub Cooldown + Multimodal Context) ─

export interface FindResonanceOptions {
  segmentId?: string;
  segmentType?: JournalSegmentKind;
  attachments?: MultimodalAttachment[];
  signal?: AbortSignal;
}

interface DismissedEchoPenalties {
  passageIds: Set<string>;
  sources: Set<string>;
  bookCounts: Map<string, number>;
}

let dismissedPenaltiesCache: DismissedEchoPenalties | null = null;

/** Clears cached echo dismissal penalties after user feedback writes. */
export function invalidateDismissedEchoPenalties(): void {
  dismissedPenaltiesCache = null;
}

async function loadDismissedEchoPenalties(): Promise<DismissedEchoPenalties> {
  if (dismissedPenaltiesCache) return dismissedPenaltiesCache;
  const penalties: DismissedEchoPenalties = {
    passageIds: new Set(),
    sources: new Set(),
    bookCounts: new Map(),
  };
  const db = getDatabase();
  if (!db) return penalties;
  try {
    const rows = await db.getAllAsync<{
      source_id: string | null;
      payload: string | null;
    }>(
      `SELECT source_id, payload
       FROM resonance_events
       WHERE event_type IN ('patterns.echo.dismissed', 'patterns.echo.not_useful', 'patterns.echo.show_less')
       ORDER BY created_at DESC
       LIMIT 300;`
    );
    const bumpBook = (raw: string | null | undefined) => {
      if (!raw) return;
      const key = raw.trim().toLowerCase();
      if (!key) return;
      penalties.bookCounts.set(key, (penalties.bookCounts.get(key) ?? 0) + 1);
    };
    for (const row of rows) {
      const sid = row.source_id?.trim() ?? '';
      if (sid) {
        penalties.sources.add(sid.toLowerCase());
        const colonIdx = sid.indexOf(':');
        if (colonIdx > 0) {
          const tail = sid.slice(colonIdx + 1).trim();
          if (/^\d+$/.test(tail)) penalties.passageIds.add(tail);
        } else if (/^\d+$/.test(sid)) {
          penalties.passageIds.add(sid);
        }
      }
      if (!row.payload) continue;
      try {
        const parsed = JSON.parse(row.payload) as Record<string, unknown>;
        if (typeof parsed.passageId === 'number' || typeof parsed.passageId === 'string') {
          const pid = String(parsed.passageId).trim();
          if (pid && pid !== '0') penalties.passageIds.add(pid);
        }
        const refStr =
          typeof parsed.ref === 'string'
            ? parsed.ref
            : typeof parsed.source === 'string'
              ? parsed.source
              : null;
        if (refStr) {
          const cleaned = refStr.replace(/\s*\([A-Z]+\)\s*$/, '').trim();
          if (cleaned) {
            penalties.sources.add(cleaned.toLowerCase());
            penalties.sources.add(normAnchor(cleaned));
            bumpBook(extractBibleBookKey(cleaned));
          }
        }
        if (typeof parsed.bookId === 'string' && parsed.bookId.trim()) {
          bumpBook(parsed.bookId);
        }
        if (typeof parsed.bookName === 'string' && parsed.bookName.trim()) {
          bumpBook(parsed.bookName);
        }
      } catch {
        // Ignore malformed payload JSON
      }
    }
  } catch {
    // Non-fatal: table may be empty or pre-init
  }
  dismissedPenaltiesCache = penalties;
  return penalties;
}

function isCandidateDismissed(
  penalties: DismissedEchoPenalties | undefined,
  passageId: number,
  sourceLabel: string
): boolean {
  if (!penalties) return false;
  if (passageId > 0 && penalties.passageIds.has(String(passageId))) return true;
  const sourceBase = sourceLabel.replace(/\s*\([A-Z]+\)\s*$/, '').trim();
  if (penalties.sources.has(sourceLabel.trim().toLowerCase())) return true;
  if (penalties.sources.has(sourceBase.toLowerCase())) return true;
  if (penalties.sources.has(normAnchor(sourceBase))) return true;
  return false;
}

function getDismissedBookPenalty(
  penalties: DismissedEchoPenalties | undefined,
  bookId: string,
  sourceLabel: string
): number {
  if (!penalties || penalties.bookCounts.size === 0) return 0;
  const bookKey = bookId.toLowerCase();
  const bibleKey = extractBibleBookKey(sourceLabel)?.toLowerCase() ?? '';
  const canonicalBook = bookId.replace(/^[A-Za-z]+_/, '').replace(/_/g, ' ').toLowerCase();
  const count =
    penalties.bookCounts.get(bookKey) ??
    (bibleKey ? penalties.bookCounts.get(bibleKey) : undefined) ??
    penalties.bookCounts.get(canonicalBook) ??
    0;
  return count > 0 ? Math.min(0.12, count * 0.04) : 0;
}

function annotateEchoResultWhy(
  queryText: string,
  res: ResonanceResult | null
): ResonanceResult | null {
  if (!res) return null;
  const annotate = (card: ResonanceCard): ResonanceCard => {
    if (card.why) return card;
    const exp = extractEchoWhyExplanation(queryText, card.text, card.provenance);
    return {
      ...card,
      why: exp.summary || null,
      sharedTerms: exp.sharedTerms.length > 0 ? exp.sharedTerms : undefined,
    };
  };
  return {
    scripture: res.scripture.map(annotate),
    voices: res.voices.map(annotate),
    pastEntries: res.pastEntries.map(annotate),
    highlights: res.highlights?.map(annotate),
  };
}

interface EnrichedEchoCandidate extends EchoCandidate {
  passageId: number;
  bookId: string;
  sourceLabel: string;
  translation: string | null;
  provenance: string | null;
}

/**
 * Loads recent shown passage counts from SQLite `resonance_history` to back the
 * Hard Cap <= 3x local hub cooldown (`mergeAndApplyHubCooldown`).
 */
async function loadRecentShownPassageCounts(windowDays = 30): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  const db = getDatabase();
  if (!db) return counts;
  const cutoff = Date.now() - windowDays * 86_400_000;
  try {
    const rows = await db.getAllAsync<{ passage_id: number; cnt: number }>(
      `SELECT passage_id, COUNT(*) AS cnt
       FROM resonance_history
       WHERE surfaced_at >= ?
         AND passage_id IS NOT NULL
       GROUP BY passage_id;`,
      [cutoff]
    );
    for (const r of rows) {
      if (r.passage_id > 0 && r.cnt > 0) {
        counts.set(String(r.passage_id), r.cnt);
      }
    }
  } catch {
    // Non-fatal: table may be empty or pre-init
  }
  return counts;
}

/** Records surfaced Scripture & Voice passages in SQLite `resonance_history` for hub cooldown. */
async function recordShownPassages(
  segmentId: string | null,
  cards: ResonanceCard[]
): Promise<void> {
  const db = getDatabase();
  if (!db || cards.length === 0) return;
  const now = Date.now();
  try {
    for (const card of cards) {
      if (!card.passageId || card.passageId <= 0) continue;
      const id = `rh_${now.toString(36)}_${card.passageId}_${Math.random().toString(36).slice(2, 6)}`;
      await db.runAsync(
        `INSERT INTO resonance_history (id, segment_id, passage_id, surfaced_at)
         VALUES (?, ?, ?, ?);`,
        [id, segmentId, card.passageId, now]
      );
    }
  } catch {
    // Non-fatal history write
  }
}

function inferAudioFormat(
  uri: string | null | undefined,
  mimeType: string | null | undefined
): 'wav' | 'mp3' | 'm4a' | 'ogg' {
  const lower = `${mimeType ?? ''} ${uri ?? ''}`.toLowerCase();
  if (lower.includes('wav')) return 'wav';
  if (lower.includes('mp3') || lower.includes('mpeg')) return 'mp3';
  if (lower.includes('ogg') || lower.includes('opus')) return 'ogg';
  return 'm4a';
}

async function loadSegmentMultimodalContext(segmentId: string): Promise<{
  segmentType: JournalSegmentKind;
  captionOrTranscript: string;
  attachments: MultimodalAttachment[];
}> {
  const db = getDatabase();
  if (!db) {
    return { segmentType: 'text', captionOrTranscript: '', attachments: [] };
  }

  try {
    const seg = await db.getFirstAsync<{
      segment_type: string;
      text: string | null;
    }>(`SELECT segment_type, text FROM journal_segments WHERE id = ?;`, [segmentId]);

    const rawType = seg?.segment_type ?? 'text';
    const segmentType: JournalSegmentKind =
      rawType === 'photo' || rawType === 'video' || rawType === 'voice' ? rawType : 'text';

    if (segmentType === 'text') {
      return {
        segmentType: 'text',
        captionOrTranscript: seg?.text?.trim() ?? '',
        attachments: [],
      };
    }

    const media = await db.getFirstAsync<{
      kind: string;
      local_uri: string | null;
      thumb_uri: string | null;
      mime_type: string | null;
      caption: string | null;
      transcript: string | null;
      ai_summary: string | null;
      ocr_text: string | null;
    }>(
      `SELECT kind, local_uri, thumb_uri, mime_type, caption, transcript, ai_summary, ocr_text
       FROM diary_media
       WHERE segment_id = ?
       LIMIT 1;`,
      [segmentId]
    );

    const captionOrTranscript = [
      media?.caption?.trim(),
      media?.transcript?.trim(),
      media?.ai_summary?.trim(),
      media?.ocr_text?.trim(),
      seg?.text?.trim(),
    ]
      .filter((s): s is string => Boolean(s && s.length > 0))
      .join('\n');

    const MAX_DECISION2_IMAGE_BYTES = 5 * 1024 * 1024;
    const MAX_DECISION2_AUDIO_BYTES = 8 * 1024 * 1024;

    const readBase64WithinLimit = async (
      uri: string,
      maxBytes: number,
      label: string
    ): Promise<string | null> => {
      const info = await FileSystem.getInfoAsync(uri);
      if (!info.exists) return null;
      const size = 'size' in info && typeof info.size === 'number' ? info.size : null;
      if (size != null && size > maxBytes) {
        console.warn(
          `[resonanceService] Skipping oversized ${label} attachment for Decision 2 (${size} bytes > ${maxBytes} limit)`
        );
        return null;
      }
      return FileSystem.readAsStringAsync(uri, {
        encoding: FileSystem.EncodingType.Base64,
      });
    };

    const attachments: MultimodalAttachment[] = [];
    if (media) {
      if (segmentType === 'photo' && media.local_uri) {
        const b64 = await readBase64WithinLimit(
          media.local_uri,
          MAX_DECISION2_IMAGE_BYTES,
          'photo'
        );
        if (b64) {
          const mime = media.mime_type?.trim() || 'image/jpeg';
          attachments.push({ kind: 'image', dataUrl: `data:${mime};base64,${b64}` });
        }
      } else if (segmentType === 'video' && media.thumb_uri) {
        const b64 = await readBase64WithinLimit(
          media.thumb_uri,
          MAX_DECISION2_IMAGE_BYTES,
          'video thumbnail'
        );
        if (b64) {
          attachments.push({ kind: 'image', dataUrl: `data:image/jpeg;base64,${b64}` });
        }
      } else if (segmentType === 'voice' && media.local_uri) {
        const b64 = await readBase64WithinLimit(
          media.local_uri,
          MAX_DECISION2_AUDIO_BYTES,
          'voice audio'
        );
        if (b64) {
          attachments.push({
            kind: 'audio',
            base64Data: b64,
            format: inferAudioFormat(media.local_uri, media.mime_type),
          });
        }
      }
    }

    return { segmentType, captionOrTranscript, attachments };
  } catch {
    return { segmentType: 'text', captionOrTranscript: '', attachments: [] };
  }
}

async function scoreLocalMatricesToCandidates(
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

  const scriptureCands: EnrichedEchoCandidate[] = [];
  const witnessCands: EnrichedEchoCandidate[] = [];
  let scannedCount = 0;

  for (const mat of matrices) {
    if (mat.dim !== queryVec.length) continue;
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
      const m = mat.meta[i];
      if (isCandidateDismissed(options.dismissed, m.passageId, m.source)) continue;
      const offset = i * mat.dim;
      const scale = mat.scales[i];
      const fullSim = dotProductFloat32Int8(queryVec, mat.vectors, offset, scale, mat.dim);
      let sim = fullSim;
      if (subFacetVecs.length > 0) {
        let maxSub = fullSim;
        for (let f = 0; f < subFacetVecs.length; f++) {
          const s = dotProductFloat32Int8(subFacetVecs[f], mat.vectors, offset, scale, mat.dim);
          if (s > maxSub) maxSub = s;
        }
        sim = 0.65 * fullSim + 0.35 * maxSub;
      }
      if (sim < MIN_SIMILARITY) continue;

      let provenance: string | null = null;
      let boost = 0;

      if (sim >= HIGHLIGHT_AFFINITY_THRESHOLD && highlightedRefs.size > 0) {
        const sourceBase = m.source.replace(/\s*\([A-Z]+\)\s*$/, '');
        if (
          highlightedRefs.has(normAnchor(String(m.passageId))) ||
          highlightedRefs.has(normAnchor(sourceBase))
        ) {
          boost += HIGHLIGHT_AFFINITY_BOOST;
          provenance = 'A passage you highlighted';
        }
      }
      if (recentBooks.size > 0) {
        const bookKey = m.bookId.toLowerCase();
        const canonicalBook = m.bookId.replace(/^[A-Za-z]+_/, '').replace(/_/g, ' ').toLowerCase();
        const recBoost = recentBooks.get(bookKey) ?? recentBooks.get(canonicalBook) ?? 0;
        if (recBoost > 0 && sim >= 0.22) {
          boost += recBoost;
          if (!provenance) provenance = 'From your recent reading';
        }
      }
      if (!provenance && mat.library === 'personal') {
        provenance = 'From your personal library';
      }

      const penalty = getDismissedBookPenalty(options.dismissed, m.bookId, m.source);

      const cand: EnrichedEchoCandidate = {
        id: String(m.passageId),
        source: mat.library === 'scripture' ? 'bible' : mat.library,
        workId: m.workId,
        ref: mat.library === 'scripture' ? m.source.replace(/\s*\([A-Z]+\)\s*$/, '') : null,
        bibleBook: mat.library === 'scripture' ? extractBibleBookKey(m.source) : null,
        text: m.text,
        localScore: sim + boost - penalty,
        passageId: m.passageId,
        bookId: m.bookId,
        sourceLabel: m.source,
        translation: m.translation,
        provenance,
      };

      if (mat.library === 'scripture') {
        scriptureCands.push(cand);
      } else {
        witnessCands.push(cand);
      }
    }
  }

  scriptureCands.sort((a, b) => b.localScore - a.localScore);
  witnessCands.sort((a, b) => b.localScore - a.localScore);

  return {
    topScripture: scriptureCands.slice(0, options.maxScripture),
    topWitness: witnessCands.slice(0, options.maxWitness),
  };
}

function enrichedCandidatesToCards(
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

export async function findResonance(
  journalText: string,
  options?: FindResonanceOptions | string
): Promise<ResonanceResult | null> {
  const opts: FindResonanceOptions =
    typeof options === 'string' ? { segmentId: options } : (options ?? {});
  const segmentId = opts.segmentId ?? null;
  const signal = opts.signal;
  if (signal?.aborted) return null;

  let segmentType: JournalSegmentKind = opts.segmentType ?? 'text';
  let attachments: MultimodalAttachment[] = opts.attachments ?? [];
  let effectiveText = journalText.trim();

  if (segmentId && (!opts.segmentType || attachments.length === 0)) {
    const ctx = await loadSegmentMultimodalContext(segmentId);
    if (!opts.segmentType) segmentType = ctx.segmentType;
    if (attachments.length === 0 && ctx.attachments.length > 0) {
      attachments = ctx.attachments;
    }
    if (!effectiveText && ctx.captionOrTranscript) {
      effectiveText = ctx.captionOrTranscript;
    }
  }

  const trimmed = effectiveText.trim();
  if (signal?.aborted) return null;
  if (trimmed.length < MIN_TEXT_LENGTH && attachments.length === 0) return null;

  const isOffline = useNetworkStore.getState().isOffline;
  const route = selectOnlineEchoRoute(segmentType);
  const canonicalRecallEnabled =
    !isOffline && isOpenRouterEnabledForFeature('canonicalRecall', 'journal');
  const multimodalOnlineEnabled =
    !isOffline &&
    route === 'decision2-multimodal' &&
    (canonicalRecallEnabled ||
      isOpenRouterEnabledForFeature(
        segmentType === 'voice' ? 'voice' : 'photosAndVideos',
        'journal'
      ));
  const embeddingReady = await ensureEmbeddingReady('journal');
  if (signal?.aborted) return null;
  if (!embeddingReady && !canonicalRecallEnabled && !multimodalOnlineEnabled) return null;

  const dismissedPenalties = await loadDismissedEchoPenalties();
  const localFacets = trimmed.length > 0 ? splitJournalQueryFacets(trimmed, 4) : [];

  // ── Online Echo Architecture v2: Route by Segment Type ───────────────────
  // 1. Text (`text`) -> DeepSeek Flash Parallel 2-Track (Arm F3) + Hard Cap <= 3x Hub Cooldown + Silence Flag
  // 2. Multimodal (`photo` | `video` | `voice`) -> Gemini Decision 2 (Top-30, rubric-once, top_score < 1.5 silence gate)
  // 3. Offline / Timeout / No Credits -> Automatic fallback to local Voyage-4-Nano 512d + reranker below.
  if (route === 'deepseek-f3' && canonicalRecallEnabled && trimmed.length >= MIN_TEXT_LENGTH) {
    try {
      const [localMatrices, localVecs, recentBooks, recentShownCounts, hlBundle] =
        await Promise.all([
          loadLibraryVectors(DEFAULT_LOCAL_EMBEDDING_MODEL),
          embeddingReady && localFacets.length > 0
            ? (isLocalEmbedderAvailable()
                ? embedQueriesBatchLocalOnly(localFacets)
                : resolveDualSpaceBatch(localFacets, 'journal').then((b) => b.libraryVectors)
              ).catch(() => [] as Array<Float32Array | null>)
            : Promise.resolve([] as Array<Float32Array | null>),
          loadRecentBookBoostMap(),
          loadRecentShownPassageCounts(),
          loadHighlightVectors(DEFAULT_LOCAL_EMBEDDING_MODEL),
        ]);
      if (signal?.aborted) return null;

      const libQueryVec = localVecs[0] ?? null;
      const libSubFacetVecs = localVecs
        .slice(1)
        .filter((v): v is Float32Array => v !== null && libQueryVec !== null && v.length === libQueryVec.length);

      const { topWitness } = await scoreLocalMatricesToCandidates(
        localMatrices,
        libQueryVec,
        libSubFacetVecs,
        hlBundle.highlightedRefs,
        recentBooks,
        { maxScripture: 0, maxWitness: 30, dismissed: dismissedPenalties, signal }
      );
      if (signal?.aborted) return null;

      const installedWorkIds = getInstalledCanonicalWorks(localMatrices).map((w) => w.workId);

      // Run DeepSeek F3 Track A (canonical Bible) + Track B (Top-30 witnesses) in parallel
      // alongside past-journal echoes.
      const [f3Res, pastEntries] = await Promise.all([
        runDeepSeekF3Parallel(trimmed, topWitness, installedWorkIds, { signal }),
        libQueryVec
          ? findResonantPastEntries(
              libQueryVec,
              segmentId,
              libSubFacetVecs,
              DEFAULT_LOCAL_EMBEDDING_MODEL,
              signal
            )
          : Promise.resolve([]),
      ]);
      if (signal?.aborted) return null;

      const highlightEchoes = libQueryVec
        ? searchHighlightMatrix(libQueryVec, hlBundle.matrix, null, 2, libSubFacetVecs)
        : [];

      // Honor the JSON `silent` flag (mundane logistics / no spiritual resonance)
      const trackASilent = f3Res.trackA.validJson && f3Res.trackA.silent;
      const trackBSilent =
        topWitness.length === 0 || (f3Res.trackB.validJson && f3Res.trackB.silent);
      if (trackASilent && trackBSilent) {
        return annotateEchoResultWhy(trimmed, {
          scripture: [],
          voices: [],
          pastEntries,
          highlights: highlightEchoes,
        });
      }

      if (f3Res.trackA.validJson || f3Res.trackB.validJson) {
        // Resolve Track A canonical Bible refs deterministically in local SQLite / matrices
        const resolvedBibleCards =
          !trackASilent && f3Res.trackA.bibleRefs.length > 0
            ? await resolveCanonicalBibleRefs(f3Res.trackA.bibleRefs, localMatrices, libQueryVec, {
                maxCards: 5,
                highlightedRefs: hlBundle.highlightedRefs,
                recentBooks,
              })
            : [];

        const canonBibleCandidates: EnrichedEchoCandidate[] = resolvedBibleCards
          .filter((card) => !isCandidateDismissed(dismissedPenalties, card.passageId, card.source))
          .map((card) => ({
            id: String(card.passageId),
            source: 'bible',
            workId: 'web',
            ref: card.source.replace(/\s*\([A-Z]+\)\s*$/, ''),
            bibleBook: extractBibleBookKey(card.source),
            text: card.text,
            localScore: card.similarity,
            passageId: card.passageId,
            bookId: card.bookId,
            sourceLabel: card.source,
            translation: card.translation,
            provenance: card.provenance ?? null,
          }));

        const witnessOrdered: EnrichedEchoCandidate[] =
          !trackBSilent && f3Res.trackB.ordered.length > 0 ? f3Res.trackB.ordered : [];

        if (canonBibleCandidates.length === 0 && witnessOrdered.length === 0) {
          return annotateEchoResultWhy(trimmed, {
            scripture: [],
            voices: [],
            pastEntries,
            highlights: highlightEchoes,
          });
        }

        const merged = mergeAndApplyHubCooldown(
          canonBibleCandidates,
          witnessOrdered,
          recentShownCounts,
          { maxPicks: 5, hubCap: DEFAULT_HUB_COOLDOWN_CAP, perGroupCap: 2 }
        );

        const { scripture, voices } = enrichedCandidatesToCards(merged, MAX_PER_CATEGORY);
        void recordShownPassages(segmentId, [...scripture, ...voices]);
        return annotateEchoResultWhy(trimmed, {
          scripture,
          voices,
          pastEntries,
          highlights: highlightEchoes,
        });
      }
    } catch (err) {
      if (signal?.aborted) return null;
      console.warn('[resonanceService] DeepSeek F3 fallback to local Voyage-4-Nano pipeline:', err);
    }
  } else if (route === 'decision2-multimodal' && multimodalOnlineEnabled) {
    try {
      const [localMatrices, localVecs, recentBooks, recentShownCounts, hlBundle] =
        await Promise.all([
          loadLibraryVectors(DEFAULT_LOCAL_EMBEDDING_MODEL),
          embeddingReady && localFacets.length > 0
            ? (isLocalEmbedderAvailable()
                ? embedQueriesBatchLocalOnly(localFacets)
                : resolveDualSpaceBatch(localFacets, 'journal').then((b) => b.libraryVectors)
              ).catch(() => [] as Array<Float32Array | null>)
            : Promise.resolve([] as Array<Float32Array | null>),
          loadRecentBookBoostMap(),
          loadRecentShownPassageCounts(),
          loadHighlightVectors(DEFAULT_LOCAL_EMBEDDING_MODEL),
        ]);
      if (signal?.aborted) return null;

      const libQueryVec = localVecs[0] ?? null;
      const libSubFacetVecs = localVecs
        .slice(1)
        .filter((v): v is Float32Array => v !== null && libQueryVec !== null && v.length === libQueryVec.length);

      const { topScripture, topWitness } = await scoreLocalMatricesToCandidates(
        localMatrices,
        libQueryVec,
        libSubFacetVecs,
        hlBundle.highlightedRefs,
        recentBooks,
        { maxScripture: 15, maxWitness: 15, dismissed: dismissedPenalties, signal }
      );
      if (signal?.aborted) return null;

      const top30Candidates: EnrichedEchoCandidate[] = [...topScripture, ...topWitness].slice(0, 30);

      if (top30Candidates.length > 0) {
        const entryInput: MultimodalEntryInput = {
          captionOrTranscript: trimmed || undefined,
          attachments,
        };
        const decisionPayload = buildDecision2MultimodalRequest(entryInput, top30Candidates);
        const apiKey = useOpenRouterStore.getState().apiKey;

        const [decisionJson, pastEntries] = await Promise.all([
          callOpenRouterDecisions(apiKey, decisionPayload, { signal }),
          libQueryVec
            ? findResonantPastEntries(
                libQueryVec,
                segmentId,
                libSubFacetVecs,
                DEFAULT_LOCAL_EMBEDDING_MODEL,
                signal
              )
            : Promise.resolve([]),
        ]);
        if (signal?.aborted) return null;

        const highlightEchoes = libQueryVec
          ? searchHighlightMatrix(libQueryVec, hlBundle.matrix, null, 2, libSubFacetVecs)
          : [];

        const parsed = parseDecision2Response(decisionJson, top30Candidates, {
          silenceScoreThreshold: DECISION_2_SILENCE_THRESHOLD,
        });

        // Silence gate: stay silent when topScore < 1.5
        if (parsed.silent) {
          return annotateEchoResultWhy(trimmed, {
            scripture: [],
            voices: [],
            pastEntries,
            highlights: highlightEchoes,
          });
        }

        const scoreById = new Map<string, number>();
        const rankedBible: EnrichedEchoCandidate[] = [];
        const rankedWitness: EnrichedEchoCandidate[] = [];
        for (const item of parsed.ranked) {
          // Normalize Decision 2 score (0-3) to [0, 0.96] display similarity
          scoreById.set(item.candidate.id, Math.min(0.96, Math.max(0.1, item.decisionScore / 3)));
          if (item.candidate.source === 'bible') {
            rankedBible.push(item.candidate);
          } else {
            rankedWitness.push(item.candidate);
          }
        }

        const merged = mergeAndApplyHubCooldown(
          rankedBible,
          rankedWitness,
          recentShownCounts,
          { maxPicks: 5, hubCap: DEFAULT_HUB_COOLDOWN_CAP, perGroupCap: 2 }
        );

        const { scripture, voices } = enrichedCandidatesToCards(
          merged,
          MAX_PER_CATEGORY,
          scoreById
        );
        void recordShownPassages(segmentId, [...scripture, ...voices]);
        return annotateEchoResultWhy(trimmed, {
          scripture,
          voices,
          pastEntries,
          highlights: highlightEchoes,
        });
      }
    } catch (err) {
      if (signal?.aborted) return null;
      console.warn('[resonanceService] Decision 2 multimodal fallback to local pipeline:', err);
    }
  }

  if (signal?.aborted) return null;
  if (!embeddingReady || trimmed.length < MIN_TEXT_LENGTH) return null;

  // Stage 0 (Fallback / Offline): Prepare local multi-facet queries + optional hidden Cloud Essence lenses
  const essenceEnabled = !isOffline && isOpenRouterEnabledForFeature('essenceSearch', 'journal');
  let essenceText: string | null = null;
  let hydeText: string | null = null;

  if (essenceEnabled) {
    try {
      const distilled = await distillQueryEssenceViaOpenRouter(trimmed, { signal });
      if (signal?.aborted) return null;
      if (distilled) {
        const combinedEss = [distilled.essence, distilled.themes ? `Themes: ${distilled.themes}` : '']
          .filter(Boolean)
          .join(' ')
          .trim();
        if (combinedEss.length >= MIN_TEXT_LENGTH) essenceText = combinedEss;
        if (distilled.hypotheticalEcho.length >= MIN_TEXT_LENGTH) {
          hydeText = distilled.hypotheticalEcho;
        }
      }
    } catch (err) {
      if (signal?.aborted) return null;
      console.warn('[resonanceService] Essence distillation fallback to multi-facet:', err);
    }
  }

  // Batch-embed all active query views with automatic dual-space offline fallback
  const batchInputs: string[] = [...localFacets];
  const essenceIdx = essenceText ? batchInputs.push(essenceText) - 1 : -1;
  const hydeIdx = hydeText ? batchInputs.push(hydeText) - 1 : -1;

  const dual = await resolveDualSpaceBatch(batchInputs, 'journal');
  if (signal?.aborted) return null;
  const matrices = dual.libraryMatrices;
  const libQueryVec = dual.libraryVectors[0];
  const personalQueryVec = dual.primaryVectors[0];
  if (!libQueryVec && !personalQueryVec) return null;

  const queryVec = libQueryVec ?? personalQueryVec!;
  const subFacetVecs: Float32Array[] = [];
  for (let i = 1; i < localFacets.length; i++) {
    const v = dual.libraryVectors[i];
    if (v && v.length === queryVec.length) subFacetVecs.push(v);
  }
  const essenceVec =
    essenceIdx >= 0 && dual.libraryVectors[essenceIdx]?.length === queryVec.length
      ? dual.libraryVectors[essenceIdx]
      : null;
  const hydeVec =
    hydeIdx >= 0 && dual.libraryVectors[hydeIdx]?.length === queryVec.length
      ? dual.libraryVectors[hydeIdx]
      : null;
  const hasEssenceLenses = essenceVec !== null || hydeVec !== null;

  const personalModelId = personalQueryVec ? dual.primaryModelId : dual.libraryModelId;
  const personalQ = personalQueryVec ?? queryVec;
  const personalSubFacets: Float32Array[] = [];
  const personalSrcVecs = personalQueryVec ? dual.primaryVectors : dual.libraryVectors;
  for (let i = 1; i < localFacets.length; i++) {
    const v = personalSrcVecs[i];
    if (v && v.length === personalQ.length) personalSubFacets.push(v);
  }
  if (essenceIdx >= 0 && personalSrcVecs[essenceIdx]?.length === personalQ.length) {
    personalSubFacets.push(personalSrcVecs[essenceIdx]!);
  }

  const [{ matrix: hlMatrix, highlightedRefs }, recentBooks] = await Promise.all([
    loadHighlightVectors(personalModelId),
    loadRecentBookBoostMap(),
  ]);

  const scriptureHits: RawHit[] = [];
  const nonScriptureHits: RawHit[] = [];
  const scriptureEssenceHits: RawHit[] = [];
  const nonScriptureEssenceHits: RawHit[] = [];

  const scriptureCap = hasEssenceLenses ? 14 : STRATIFIED_SCRIPTURE_K;
  const nonScriptureCap = hasEssenceLenses ? 18 : STRATIFIED_WITNESS_K;
  const pushTopK = (buf: RawHit[], hit: RawHit, cap: number) => {
    if (cap <= 0) return;
    if (buf.length >= cap && hit.denseScore <= buf[buf.length - 1].denseScore) return;
    let lo = 0;
    let hi = buf.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (buf[mid].denseScore >= hit.denseScore) lo = mid + 1;
      else hi = mid;
    }
    buf.splice(lo, 0, hit);
    if (buf.length > cap) buf.pop();
  };

  // Precompute normalized book-ID & highlight lookup caches once per scoring run.
  const canonicalBookCache = new Map<string, string>();
  const recentBoostCache = new Map<string, number>();
  const getRecencyBoost = (bookId: string): number => {
    if (recentBooks.size === 0) return 0;
    let cached = recentBoostCache.get(bookId);
    if (cached !== undefined) return cached;
    const bookKey = bookId.toLowerCase();
    let canonical = canonicalBookCache.get(bookId);
    if (canonical === undefined) {
      canonical = bookId.replace(/^[A-Za-z]+_/, '').replace(/_/g, ' ').toLowerCase();
      canonicalBookCache.set(bookId, canonical);
    }
    cached = recentBooks.get(bookKey) ?? recentBooks.get(canonical) ?? 0;
    recentBoostCache.set(bookId, cached);
    return cached;
  };

  // Stage 1: Stratified Per-Library Fetch with Local Multi-Facet Scoring
  // (`0.65 * fullSim + 0.35 * maxSentenceSim`, proven +37.5% AnyEcho@5 & 50% less hubness)
  // + optional Union Essence/HyDE Lens Pool (preserves exact Bible recall AND metaphor hits)
  let scannedCount = 0;
  for (const mat of matrices) {
    const dim = mat.dim;
    if (dim !== queryVec.length) continue;
    for (let i = 0; i < mat.count; i++) {
      if ((++scannedCount & 2047) === 0) {
        if (signal?.aborted) return null;
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        if (signal?.aborted) return null;
      }
      const m = mat.meta[i];
      if (isCandidateDismissed(dismissedPenalties, m.passageId, m.source)) continue;
      const offset = i * dim;
      const scale = mat.scales[i];
      const fullSim = dotProductFloat32Int8(queryVec, mat.vectors, offset, scale, dim);

      let multiFacetSim = fullSim;
      if (subFacetVecs.length > 0) {
        let maxSub = fullSim;
        for (let f = 0; f < subFacetVecs.length; f++) {
          const s = dotProductFloat32Int8(subFacetVecs[f], mat.vectors, offset, scale, dim);
          if (s > maxSub) maxSub = s;
        }
        multiFacetSim = 0.65 * fullSim + 0.35 * maxSub;
      }

      let essenceSim = -1;
      if (hasEssenceLenses) {
        if (essenceVec && hydeVec) {
          const eSim = dotProductFloat32Int8(essenceVec, mat.vectors, offset, scale, dim);
          const hSim = dotProductFloat32Int8(hydeVec, mat.vectors, offset, scale, dim);
          essenceSim = 0.45 * eSim + 0.55 * hSim;
        } else if (essenceVec) {
          essenceSim = dotProductFloat32Int8(essenceVec, mat.vectors, offset, scale, dim);
        } else if (hydeVec) {
          essenceSim = dotProductFloat32Int8(hydeVec, mat.vectors, offset, scale, dim);
        }
      }

      if (multiFacetSim < MIN_SIMILARITY && essenceSim < MIN_SIMILARITY) continue;

      let affinityBoost = 0;
      let provenance: string | null = null;
      const anchorSim = Math.max(multiFacetSim, essenceSim);

      // Gated highlight affinity (only boosts genuinely relevant passages!)
      if (anchorSim >= HIGHLIGHT_AFFINITY_THRESHOLD && highlightedRefs.size > 0) {
        const sourceBase = m.source.replace(/\s*\([A-Z]+\)\s*$/, '');
        if (
          highlightedRefs.has(normAnchor(String(m.passageId))) ||
          highlightedRefs.has(normAnchor(sourceBase))
        ) {
          affinityBoost += HIGHLIGHT_AFFINITY_BOOST;
          provenance = 'A passage you highlighted';
        }
      }

      // Soft decaying recency boost for books currently being read
      const recBoost = getRecencyBoost(m.bookId);
      if (recBoost > 0 && anchorSim >= 0.22) {
        affinityBoost += recBoost;
        if (!provenance) provenance = 'From your recent reading';
      }

      const dismissedPenalty = getDismissedBookPenalty(dismissedPenalties, m.bookId, m.source);

      if (multiFacetSim >= MIN_SIMILARITY) {
        const score = multiFacetSim + affinityBoost - dismissedPenalty;
        const targetBuf = mat.library === 'scripture' ? scriptureHits : nonScriptureHits;
        const targetCap = mat.library === 'scripture' ? scriptureCap : nonScriptureCap;
        if (targetBuf.length < targetCap || score > targetBuf[targetBuf.length - 1].denseScore) {
          pushTopK(
            targetBuf,
            {
              library: mat.library,
              passageId: m.passageId,
              bookId: m.bookId,
              workId: m.workId,
              source: m.source,
              text: m.text,
              translation: m.translation,
              denseScore: score,
              provenance,
            },
            targetCap
          );
        }
      }

      if (hasEssenceLenses && essenceSim >= MIN_SIMILARITY) {
        const eScore = Math.max(multiFacetSim, essenceSim) + affinityBoost - dismissedPenalty;
        const eBuf = mat.library === 'scripture' ? scriptureEssenceHits : nonScriptureEssenceHits;
        const eCap = mat.library === 'scripture' ? 14 : 18;
        if (eBuf.length < eCap || eScore > eBuf[eBuf.length - 1].denseScore) {
          pushTopK(
            eBuf,
            {
              library: mat.library,
              passageId: m.passageId,
              bookId: m.bookId,
              workId: m.workId,
              source: m.source,
              text: m.text,
              translation: m.translation,
              denseScore: eScore,
              provenance,
            },
            eCap
          );
        }
      }
    }
  }

  // Union stratified candidate pool: preserves exact Scripture precision AND adds metaphorical hits
  const topScripturePool = hasEssenceLenses
    ? mergeUnionPools(scriptureHits, scriptureEssenceHits, 14, 14)
    : scriptureHits;
  const topNonScripturePool = hasEssenceLenses
    ? mergeUnionPools(nonScriptureHits, nonScriptureEssenceHits, 18, 18)
    : nonScriptureHits;

  const pool: RawHit[] = [...topScripturePool, ...topNonScripturePool];
  const hitById = new Map<string, RawHit>();
  for (const hit of pool) {
    hitById.set(`${hit.library}:${hit.passageId}`, hit);
  }

  // Stage 4 runs in parallel or after selection — past journal & highlight echoes
  const pastEntriesPromise = (async () => {
    const primary = await findResonantPastEntries(
      personalQ,
      null,
      personalSubFacets,
      personalModelId,
      signal
    );
    if (
      signal?.aborted ||
      primary.length > 0 ||
      isVoyage4SharedSpace(personalModelId) ||
      !isLocalEmbedderAvailable()
    ) {
      return signal?.aborted ? [] : primary;
    }
    const localVecs =
      dual.fellBackToLocalLibrary && dual.libraryVectors[0]
        ? dual.libraryVectors
        : await embedQueriesBatchLocalOnly(localFacets);
    const localQ = localVecs[0] ?? null;
    if (!localQ || signal?.aborted) return signal?.aborted ? [] : primary;
    const localSubs = localVecs
      .slice(1)
      .filter((v): v is Float32Array => v !== null && v.length === localQ.length);
    return findResonantPastEntries(localQ, null, localSubs, DEFAULT_LOCAL_EMBEDDING_MODEL, signal);
  })();

  let highlightEchoes = searchHighlightMatrix(personalQ, hlMatrix, null, 2, personalSubFacets);
  if (
    highlightEchoes.length === 0 &&
    hlMatrix.count === 0 &&
    !isVoyage4SharedSpace(personalModelId) &&
    dual.fellBackToLocalLibrary &&
    dual.libraryVectors[0]
  ) {
    const localHl = await loadHighlightVectors(DEFAULT_LOCAL_EMBEDDING_MODEL);
    highlightEchoes = searchHighlightMatrix(
      dual.libraryVectors[0],
      localHl.matrix,
      null,
      2,
      subFacetVecs
    );
  }

  // Stage 2A (Optional BYOK): ID-Only Librarian Selection (returns IDs only, zero prose)
  if (
    pool.length > 0 &&
    !isOffline &&
    !signal?.aborted &&
    isOpenRouterEnabledForFeature('librarianSelection', 'journal')
  ) {
    try {
      const librarianSlice = [
        ...topScripturePool.slice(0, 18),
        ...topNonScripturePool.slice(0, 22),
      ];
      const selectedIds = await selectEchoesViaOpenRouterLibrarian(
        trimmed,
        librarianSlice.map((h) => ({
          id: `${h.library}:${h.passageId}`,
          library: h.library,
          source: h.source,
          text: h.text,
        })),
        { maxSelect: 6, contextKind: 'journal', signal }
      );
      if (signal?.aborted) return null;

      if (selectedIds !== null) {
        const pastEntries = await pastEntriesPromise;
        if (selectedIds.length === 0) {
          return annotateEchoResultWhy(trimmed, {
            scripture: [],
            voices: [],
            pastEntries,
            highlights: highlightEchoes,
          });
        }
        const { scripture, voices } = buildCardsFromLibrarianSelection(
          selectedIds,
          hitById,
          MAX_PER_CATEGORY
        );
        return annotateEchoResultWhy(trimmed, {
          scripture,
          voices,
          pastEntries,
          highlights: highlightEchoes,
        });
      }
    } catch (err) {
      if (signal?.aborted) return null;
      console.warn('[resonanceService] ID-Only Librarian fallback to reranker:', err);
    }
  }

  if (signal?.aborted) return null;

  // Stage 2B: Neural reranking — OpenRouter cloud (Qwen3-Reranker-8B) OR local Qwen3-0.6B
  const localRerankerInstalled = useOfflineEngineStore.getState().groups.reranker.ready;
  const poolInputs = pool.map((hit) => ({
    id: `${hit.library}:${hit.passageId}`,
    text: hit.text,
    source: hit.source,
  }));

  const rerankScores = await rerankCandidatePool(
    trimmed,
    poolInputs,
    localRerankerInstalled,
    { signal }
  );
  if (signal?.aborted) return null;

  let usedCloudReranker = false;
  const candidates: FusionCandidate[] = pool.map((hit) => {
    const id = `${hit.library}:${hit.passageId}`;
    const scored = rerankScores.get(id);
    if (scored?.source === 'cloud') usedCloudReranker = true;
    return {
      id,
      workId: hit.workId,
      library: hit.library,
      bibleBook: hit.library === 'scripture' ? extractBibleBookKey(hit.source) : null,
      denseScore: hit.denseScore,
      rerankProb: scored?.prob ?? null,
      rerankLogit: scored?.logit ?? null,
    };
  });

  // Stage 3: Fixed Per-Library Z-Score Fusion (global zRerank; per-work cap
  // applies per Bible book for Scripture — Addendum A)
  const fused = perLibraryZScoreFuse(candidates, {
    alpha: usedCloudReranker ? 0.40 : OFFLINE_ENGINE_MANIFEST.fusionAlpha,
    silenceThreshold: OFFLINE_ENGINE_MANIFEST.silenceThreshold,
    perWorkCap: OFFLINE_ENGINE_MANIFEST.perWorkCap,
    topK: 6,
  });

  const pastEntries = await pastEntriesPromise;

  if (fused.silent) {
    return annotateEchoResultWhy(trimmed, {
      scripture: [],
      voices: [],
      pastEntries,
      highlights: highlightEchoes,
    });
  }

  const scripture: ResonanceCard[] = [];
  const voices: ResonanceCard[] = [];

  for (const item of fused.results) {
    const hit = hitById.get(item.id);
    if (!hit) continue;
    const card: ResonanceCard = {
      passageId: hit.passageId,
      bookId: hit.bookId,
      text: hit.text,
      source: hit.source,
      translation: hit.translation,
      similarity: item.rerankProb ?? hit.denseScore,
      kind: hit.library === 'scripture' ? 'scripture' : 'voice',
      provenance: hit.provenance ?? null,
    };
    if (card.kind === 'scripture' && scripture.length < MAX_PER_CATEGORY) {
      scripture.push(card);
    } else if (card.kind === 'voice' && voices.length < MAX_PER_CATEGORY) {
      voices.push(card);
    }
  }

  return annotateEchoResultWhy(trimmed, {
    scripture,
    voices,
    pastEntries,
    highlights: highlightEchoes,
  });
}

// ── Reader-Side Bidirectional Echoes ("Echoes While Reading") ───────────────

/**
 * Find resonant Scripture, Church Voices, Personal Library passages, Past
 * Journal entries, and Your Other Highlights/Notes for a passage currently
 * being read in ReadingView.
 */
export async function findPassageEchoes(
  passageText: string,
  sourceRef: string,
  options?: { bookId?: string; excludePassageId?: number | null; signal?: AbortSignal }
): Promise<ResonanceResult | null> {
  const signal = options?.signal;
  if (signal?.aborted) return null;
  const cleaned = passageText.trim();
  if (cleaned.length < MIN_TEXT_LENGTH) return null;

  const isOffline = useNetworkStore.getState().isOffline;
  const canonicalRecallEnabled =
    !isOffline && isOpenRouterEnabledForFeature('canonicalRecall', 'journal');
  const embeddingReady = await ensureEmbeddingReady('journal');
  if (signal?.aborted) return null;
  if (!embeddingReady && !canonicalRecallEnabled) return null;

  const dismissedPenalties = await loadDismissedEchoPenalties();
  const facets = splitJournalQueryFacets(cleaned.slice(0, 1400), 4);

  if (canonicalRecallEnabled) {
    try {
      const preLib = await loadEffectiveLibraryMatrices();
      const installedWorks = getInstalledCanonicalWorks(preLib.matrices);
      const [recallRes, dualBatch] = await Promise.all([
        recallCanonicalEchoesViaOpenRouter(cleaned.slice(0, 1400), installedWorks, {
          contextKind: 'passage',
          excludeSource: sourceRef,
          signal,
        }).catch((err) => {
          if (!signal?.aborted) {
            console.warn('[resonanceService] Reader Canonical Recall fallback:', err);
          }
          return null;
        }),
        embeddingReady
          ? resolveDualSpaceBatch(facets, 'journal').catch(() => null)
          : Promise.resolve(null),
      ]);
      if (signal?.aborted) return null;

      const matrices = dualBatch?.libraryMatrices ?? preLib.matrices;
      const libQueryVec = dualBatch?.libraryVectors[0] ?? null;

      const personalModelId = dualBatch?.primaryModelId ?? getActiveEmbeddingModelId('search');
      const personalQueryVec = dualBatch?.primaryVectors[0] ?? null;
      const personalSubFacetVecs: Float32Array[] = [];
      if (dualBatch && personalQueryVec) {
        for (let i = 1; i < dualBatch.primaryVectors.length; i++) {
          const v = dualBatch.primaryVectors[i];
          if (v && v.length === personalQueryVec.length) personalSubFacetVecs.push(v);
        }
      }
      const hlBundle = await loadHighlightVectors(personalModelId);

      if (recallRes && (recallRes.bibleRefs.length > 0 || recallRes.witnessTargets.length > 0)) {
        const [rawScripture, rawVoices, primaryPastEntries] = await Promise.all([
          resolveCanonicalBibleRefs(recallRes.bibleRefs, matrices, libQueryVec, {
            maxCards: 4,
            excludePassageId: options?.excludePassageId ?? null,
            excludeBookId: options?.bookId ?? null,
          }),
          resolveCanonicalWitnessTargets(recallRes.witnessTargets, matrices, libQueryVec, {
            maxCards: 4,
            excludePassageId: options?.excludePassageId ?? null,
            signal,
          }),
          personalQueryVec
            ? findResonantPastEntries(
                personalQueryVec,
                null,
                personalSubFacetVecs,
                personalModelId,
                signal
              )
            : Promise.resolve([]),
        ]);
        if (signal?.aborted) return null;

        const scripture = rawScripture.filter(
          (c) => !isCandidateDismissed(dismissedPenalties, c.passageId, c.source)
        );
        const voices = rawVoices.filter(
          (c) => !isCandidateDismissed(dismissedPenalties, c.passageId, c.source)
        );

        let pastEntries = primaryPastEntries;
        let highlights = personalQueryVec
          ? searchHighlightMatrix(personalQueryVec, hlBundle.matrix, null, 3, personalSubFacetVecs)
          : [];

        if (
          !isVoyage4SharedSpace(personalModelId) &&
          (pastEntries.length === 0 || highlights.length === 0) &&
          isLocalEmbedderAvailable()
        ) {
          const localVecs =
            dualBatch?.fellBackToLocalLibrary && dualBatch.libraryVectors[0]
              ? dualBatch.libraryVectors
              : await embedQueriesBatchLocalOnly(facets);
          const localQ = localVecs[0] ?? null;
          if (localQ && !signal?.aborted) {
            const localSubs = localVecs
              .slice(1)
              .filter((v): v is Float32Array => v !== null && v.length === localQ.length);
            if (pastEntries.length === 0) {
              pastEntries = await findResonantPastEntries(
                localQ,
                null,
                localSubs,
                DEFAULT_LOCAL_EMBEDDING_MODEL,
                signal
              );
            }
            if (highlights.length === 0) {
              const localHl = await loadHighlightVectors(DEFAULT_LOCAL_EMBEDDING_MODEL);
              highlights = searchHighlightMatrix(localQ, localHl.matrix, null, 3, localSubs);
            }
          }
        }

        if (scripture.length > 0 || voices.length > 0) {
          return annotateEchoResultWhy(cleaned, { scripture, voices, pastEntries, highlights });
        }
      }
    } catch (err) {
      if (signal?.aborted) return null;
      console.warn('[resonanceService] Reader Canonical Recall error, falling back:', err);
    }
  }

  if (signal?.aborted || !embeddingReady) return null;

  const dual = await resolveDualSpaceBatch(facets, 'journal');
  if (signal?.aborted) return null;
  const matrices = dual.libraryMatrices;
  const libQueryVec = dual.libraryVectors[0];
  const personalQueryVec = dual.primaryVectors[0];
  if (!libQueryVec && !personalQueryVec) return null;

  const queryVec = libQueryVec ?? personalQueryVec!;
  const subFacetVecs: Float32Array[] = [];
  for (let i = 1; i < dual.libraryVectors.length; i++) {
    const v = dual.libraryVectors[i];
    if (v && v.length === queryVec.length) subFacetVecs.push(v);
  }

  const personalModelId = personalQueryVec ? dual.primaryModelId : dual.libraryModelId;
  const personalQ = personalQueryVec ?? queryVec;
  const personalSubFacets: Float32Array[] = [];
  const personalSrc = personalQueryVec ? dual.primaryVectors : dual.libraryVectors;
  for (let i = 1; i < personalSrc.length; i++) {
    const v = personalSrc[i];
    if (v && v.length === personalQ.length) personalSubFacets.push(v);
  }

  const { matrix: hlMatrix } = await loadHighlightVectors(personalModelId);

  const scriptureHits: RawHit[] = [];
  const voiceHits: RawHit[] = [];
  let scannedCount = 0;

  for (const mat of matrices) {
    if (signal?.aborted) return null;
    const dim = mat.dim;
    if (dim !== queryVec.length) continue;
    for (let i = 0; i < mat.count; i++) {
      if ((++scannedCount & 2047) === 0) {
        if (signal?.aborted) return null;
        await yieldToUi();
        if (signal?.aborted) return null;
      }
      const m = mat.meta[i];
      // Exclude the exact passage we're querying from
      if (options?.excludePassageId != null && m.passageId === options.excludePassageId) {
        continue;
      }
      if (isCandidateDismissed(dismissedPenalties, m.passageId, m.source)) continue;
      const offset = i * dim;
      const scale = mat.scales[i];
      const fullSim = dotProductFloat32Int8(queryVec, mat.vectors, offset, scale, dim);
      let sim = fullSim;
      if (subFacetVecs.length > 0) {
        let maxSub = fullSim;
        for (let f = 0; f < subFacetVecs.length; f++) {
          const s = dotProductFloat32Int8(subFacetVecs[f], mat.vectors, offset, scale, dim);
          if (s > maxSub) maxSub = s;
        }
        sim = 0.65 * fullSim + 0.35 * maxSub;
      }

      if (sim < 0.24) continue;
      // Avoid near-duplicate echoes from the exact same book unless very strong
      const sameBook = options?.bookId && m.bookId === options.bookId;
      if (sameBook && sim > 0.96) continue;

      const penalty = getDismissedBookPenalty(dismissedPenalties, m.bookId, m.source);
      const hit: RawHit = {
        library: mat.library,
        passageId: m.passageId,
        bookId: m.bookId,
        workId: m.workId,
        source: m.source,
        text: m.text,
        translation: m.translation,
        denseScore: (sameBook ? sim - 0.04 : sim) - penalty,
      };
      if (mat.library === 'scripture') scriptureHits.push(hit);
      else voiceHits.push(hit);
    }
  }

  scriptureHits.sort((a, b) => b.denseScore - a.denseScore);
  voiceHits.sort((a, b) => b.denseScore - a.denseScore);

  const pastEntriesPromise = (async () => {
    const primary = await findResonantPastEntries(
      personalQ,
      null,
      personalSubFacets,
      personalModelId,
      signal
    );
    if (
      signal?.aborted ||
      primary.length > 0 ||
      isVoyage4SharedSpace(personalModelId) ||
      !isLocalEmbedderAvailable()
    ) {
      return signal?.aborted ? [] : primary;
    }
    const localVecs =
      dual.fellBackToLocalLibrary && dual.libraryVectors[0]
        ? dual.libraryVectors
        : await embedQueriesBatchLocalOnly(facets);
    const localQ = localVecs[0] ?? null;
    if (!localQ || signal?.aborted) return signal?.aborted ? [] : primary;
    const localSubs = localVecs
      .slice(1)
      .filter((v): v is Float32Array => v !== null && v.length === localQ.length);
    return findResonantPastEntries(localQ, null, localSubs, DEFAULT_LOCAL_EMBEDDING_MODEL, signal);
  })();

  let highlights = searchHighlightMatrix(personalQ, hlMatrix, null, 3, personalSubFacets);
  if (
    highlights.length === 0 &&
    hlMatrix.count === 0 &&
    !isVoyage4SharedSpace(personalModelId) &&
    dual.fellBackToLocalLibrary &&
    dual.libraryVectors[0]
  ) {
    const localHl = await loadHighlightVectors(DEFAULT_LOCAL_EMBEDDING_MODEL);
    highlights = searchHighlightMatrix(
      dual.libraryVectors[0],
      localHl.matrix,
      null,
      3,
      subFacetVecs
    );
  }

  const topS = scriptureHits.slice(0, 15);
  const topV = voiceHits.slice(0, 20);
  const candidatePool = [...topS, ...topV];
  const hitById = new Map<string, RawHit>();
  for (const h of candidatePool) {
    hitById.set(`${h.library}:${h.passageId}`, h);
  }

  // Stage 2A (Optional BYOK): ID-Only Librarian selection for Reader Echoes
  if (
    candidatePool.length > 0 &&
    !isOffline &&
    !signal?.aborted &&
    isOpenRouterEnabledForFeature('librarianSelection', 'journal')
  ) {
    try {
      const selectedIds = await selectEchoesViaOpenRouterLibrarian(
        cleaned.slice(0, 1400),
        candidatePool.map((h) => ({
          id: `${h.library}:${h.passageId}`,
          library: h.library,
          source: h.source,
          text: h.text,
        })),
        { maxSelect: 8, contextKind: 'passage', signal }
      );
      if (signal?.aborted) return null;
      if (selectedIds && selectedIds.length > 0) {
        const { scripture, voices } = buildCardsFromLibrarianSelection(
          selectedIds,
          hitById,
          4
        );
        const pastEntries = await pastEntriesPromise;
        return annotateEchoResultWhy(cleaned, { scripture, voices, pastEntries, highlights });
      }
    } catch (err) {
      if (signal?.aborted) return null;
      console.warn('[resonanceService] Reader Librarian fallback to reranker:', err);
    }
  }

  if (signal?.aborted) return null;

  // Stage 2B (Offline local Qwen3-0.6B OR Cloud Qwen3-8B): neural reranking + fixed fusion
  const localRerankerInstalled = useOfflineEngineStore.getState().groups.reranker.ready;
  if (candidatePool.length > 0) {
    const rerankScores = await rerankCandidatePool(
      cleaned.slice(0, 1000),
      candidatePool.map((h) => ({
        id: `${h.library}:${h.passageId}`,
        text: h.text,
        source: h.source,
      })),
      localRerankerInstalled,
      { signal }
    );
    if (signal?.aborted) return null;

    if (rerankScores.size > 0) {
      let usedCloud = false;
      const fusionInputs: FusionCandidate[] = candidatePool.map((h) => {
        const id = `${h.library}:${h.passageId}`;
        const sc = rerankScores.get(id);
        if (sc?.source === 'cloud') usedCloud = true;
        return {
          id,
          workId: h.workId,
          library: h.library,
          bibleBook: h.library === 'scripture' ? extractBibleBookKey(h.source) : null,
          denseScore: h.denseScore,
          rerankProb: sc?.prob ?? null,
          rerankLogit: sc?.logit ?? null,
        };
      });
      const fused = perLibraryZScoreFuse(fusionInputs, {
        alpha: usedCloud ? 0.40 : OFFLINE_ENGINE_MANIFEST.fusionAlpha,
        silenceThreshold: 0.03,
        perWorkCap: 2,
        topK: 8,
      });
      if (!fused.silent && fused.results.length > 0) {
        const scripture: ResonanceCard[] = [];
        const voices: ResonanceCard[] = [];
        for (const item of fused.results) {
          const h = hitById.get(item.id);
          if (!h) continue;
          const card: ResonanceCard = {
            passageId: h.passageId,
            bookId: h.bookId,
            text: h.text,
            source: h.source,
            translation: h.translation,
            similarity: item.rerankProb ?? h.denseScore,
            kind: h.library === 'scripture' ? 'scripture' : 'voice',
          };
          if (card.kind === 'scripture' && scripture.length < 4) scripture.push(card);
          else if (card.kind === 'voice' && voices.length < 4) voices.push(card);
        }
        const pastEntries = await pastEntriesPromise;
        return annotateEchoResultWhy(cleaned, { scripture, voices, pastEntries, highlights });
      }
    }
  }

  // Fallback: per-Bible-book cap (1) on Scripture and per-work cap (2) on Voices
  const scripture: ResonanceCard[] = [];
  const bibleBookCounts = new Map<string, number>();
  for (const h of scriptureHits) {
    const bKey = extractBibleBookKey(h.source);
    if (bKey) {
      const c = bibleBookCounts.get(bKey) ?? 0;
      if (c >= 1) continue;
      bibleBookCounts.set(bKey, c + 1);
    }
    scripture.push({
      passageId: h.passageId,
      bookId: h.bookId,
      text: h.text,
      source: h.source,
      translation: h.translation,
      similarity: h.denseScore,
      kind: 'scripture',
    });
    if (scripture.length >= 4) break;
  }

  const voices: ResonanceCard[] = [];
  const workCounts = new Map<string, number>();
  for (const h of voiceHits) {
    const count = workCounts.get(h.workId) ?? 0;
    if (count >= 2) continue;
    workCounts.set(h.workId, count + 1);
    voices.push({
      passageId: h.passageId,
      bookId: h.bookId,
      text: h.text,
      source: h.source,
      translation: h.translation,
      similarity: h.denseScore,
      kind: 'voice',
    });
    if (voices.length >= 4) break;
  }

  const pastEntries = await pastEntriesPromise;
  return annotateEchoResultWhy(cleaned, { scripture, voices, pastEntries, highlights });
}

// ── Semantic In-Book Search & Global Semantic Search ────────────────────────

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
  const hits: SemanticPassageMatch[] = [];
  let scannedCount = 0;

  for (const mat of matrices) {
    if (signal?.aborted) return [];
    const dim = mat.dim;
    if (dim !== queryVec.length) continue;
    for (let i = 0; i < mat.count; i++) {
      if ((++scannedCount & 2047) === 0) {
        if (signal?.aborted) return [];
        await yieldToUi();
        if (signal?.aborted) return [];
      }
      const m = mat.meta[i];
      const mBookNorm = m.bookId.toLowerCase();
      const matchesBook =
        mBookNorm === targetNorm ||
        mBookNorm.endsWith(`_${targetNorm.replace(/\s+/g, '_')}`);
      if (!matchesBook) continue;

      const sim = dotProductFloat32Int8(
        queryVec,
        mat.vectors,
        i * dim,
        mat.scales[i],
        dim
      );
      if (sim < 0.22) continue;
      hits.push({
        passageId: m.passageId,
        bookId: m.bookId,
        source: m.source,
        text: m.text,
        translation: m.translation,
        similarity: sim,
        library: mat.library,
      });
    }
  }

  hits.sort((a, b) => b.similarity - a.similarity);
  return hits.slice(0, limit);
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
        const m = hlMatrix.meta[i];
        hits.push({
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
        });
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
        for (let i = 0; i < mat.count; i++) {
          if ((++scannedLib & 2047) === 0) {
            if (signal?.aborted) return [];
            await yieldToUi();
            if (signal?.aborted) return [];
          }
          const sim = dotProductFloat32Int8(
            libQueryVec,
            mat.vectors,
            i * dim,
            mat.scales[i],
            dim
          );
          if (sim < 0.24) continue;
          const m = mat.meta[i];
          hits.push({
            passageId: m.passageId,
            bookId: m.bookId,
            source: m.source,
            text: m.text,
            translation: m.translation,
            similarity: sim,
            library: mat.library,
          });
        }
      }
    }
  }

  hits.sort((a, b) => b.similarity - a.similarity);
  return hits.slice(0, limit);
}

// ── Search past journal & Life Diary entries ────────────────────────────────

function computeSegmentVectorSim(
  queryVec: Float32Array,
  row: {
    dim: number | null;
    scale: number | null;
    vector_int8: Uint8Array | null;
    vector_blob: Uint8Array | null;
  }
): number | null {
  if (row.vector_int8 != null && row.scale != null && row.dim === queryVec.length) {
    const raw =
      row.vector_int8 instanceof Uint8Array
        ? row.vector_int8
        : new Uint8Array(row.vector_int8 as unknown as ArrayBuffer);
    if (raw.byteLength >= queryVec.length) {
      const signed = new Int8Array(raw.buffer, raw.byteOffset, queryVec.length);
      return dotProductFloat32Int8(queryVec, signed, 0, row.scale, queryVec.length);
    }
  }
  if (row.vector_blob != null && row.vector_blob.byteLength > 0) {
    const vec = blobToVector(row.vector_blob);
    if (vec.length === queryVec.length) {
      return cosineSimilarity(queryVec, vec);
    }
  }
  return null;
}

async function findResonantPastEntries(
  queryVec: Float32Array,
  excludeSegmentId?: string | null,
  extraQueryVecs: Float32Array[] = [],
  overrideModelId?: string,
  signal?: AbortSignal
): Promise<ResonanceCard[]> {
  if (signal?.aborted) return [];
  const db = getDatabase();
  if (!db) return [];

  try {
    const targetModel = overrideModelId ?? getActiveEmbeddingModelId('search');
    const compatIds = getCompatibleModelIds(targetModel);
    const placeholders = compatIds.map(() => '?').join(',');

    const rows = await db.getAllAsync<{
      segment_id: string;
      segment_type: string;
      dim: number | null;
      scale: number | null;
      vector_int8: Uint8Array | null;
      vector_blob: Uint8Array | null;
      text: string | null;
      created_at: number;
      media_kind: string | null;
      media_caption: string | null;
      media_transcript: string | null;
      media_summary: string | null;
    }>(
      `SELECT jsv.segment_id, js.segment_type, jsv.dim, jsv.scale, jsv.vector_int8,
              jsv.vector_blob, js.text, js.created_at,
              dm.kind AS media_kind, dm.caption AS media_caption,
              dm.transcript AS media_transcript, dm.ai_summary AS media_summary
       FROM journal_segment_vectors jsv
       JOIN journal_segments js ON js.id = jsv.segment_id
       LEFT JOIN diary_media dm ON dm.segment_id = js.id
       WHERE js.deleted_at IS NULL
         AND js.segment_type IN ('text', 'voice', 'photo', 'video')
         AND jsv.model_id IN (${placeholders})
       ORDER BY js.created_at DESC
       LIMIT 600;`,
      compatIds
    );
    if (signal?.aborted) return [];

    const bestBySeg = new Map<string, ResonanceCard>();
    let rowIdx = 0;
    for (const row of rows) {
      if ((++rowIdx & 255) === 0) {
        if (signal?.aborted) return [];
        await yieldToUi();
        if (signal?.aborted) return [];
      }
      if (excludeSegmentId && row.segment_id === excludeSegmentId) continue;
      const fullSim = computeSegmentVectorSim(queryVec, row);
      if (fullSim == null) continue;
      let sim = fullSim;
      if (extraQueryVecs.length > 0) {
        let maxExtra = fullSim;
        for (let e = 0; e < extraQueryVecs.length; e++) {
          const s = computeSegmentVectorSim(extraQueryVecs[e], row);
          if (s != null && s > maxExtra) maxExtra = s;
        }
        sim = 0.65 * fullSim + 0.35 * maxExtra;
      }
      if (sim < MIN_SIMILARITY) continue;

      const date = new Date(row.created_at);
      const dateLabel = date.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      });
      const kindLabel =
        row.media_kind === 'voice'
          ? 'Voice note'
          : row.media_kind === 'photo'
            ? 'Photo memory'
            : row.media_kind === 'video'
              ? 'Video memory'
              : 'Your journal';
      const displayText =
        row.media_caption?.trim() ||
        row.media_transcript?.trim() ||
        row.media_summary?.trim() ||
        row.text?.trim() ||
        '';
      if (!displayText) continue;

      const prev = bestBySeg.get(row.segment_id);
      if (!prev || sim > prev.similarity) {
        bestBySeg.set(row.segment_id, {
          passageId: 0,
          bookId: `journal:${row.segment_id}`,
          text: displayText,
          source: `${kindLabel} — ${dateLabel}`,
          translation: null,
          similarity: sim,
          kind: 'past_entry',
        });
      }
    }

    return Array.from(bestBySeg.values())
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, MAX_PER_CATEGORY);
  } catch {
    return [];
  }
}

/**
 * Semantic search across all Journal writings and Life Diary memories
 * (voice transcripts, photo captions/summaries/OCR, and videos), with automatic
 * dual-space fallback to local Voyage-4-Nano when offline or pre-reembed.
 */
export async function searchDiarySemantic(
  query: string,
  limit = 25,
  options?: { journalId?: string | null; excludeJournalIds?: string[]; signal?: AbortSignal }
): Promise<Array<{ segmentId: string; similarity: number }>> {
  const signal = options?.signal;
  const cleaned = query.trim();
  if (signal?.aborted || cleaned.length < 2 || !(await ensureEmbeddingReady('journal'))) {
    return [];
  }
  if (signal?.aborted) return [];
  const embedRes = await embedQueryWithSpace(cleaned, 'journal');
  if (signal?.aborted || !embedRes.vector) return [];

  const db = getDatabase();
  if (!db) return [];

  const runQueryInSpace = async (
    qVec: Float32Array,
    modelId: string
  ): Promise<{ rowCount: number; hits: Array<{ segmentId: string; similarity: number }> }> => {
    const compatIds = getCompatibleModelIds(modelId);
    const placeholders = compatIds.map(() => '?').join(',');
    const params: Array<string | number> = [...compatIds];
    let journalFilterSql = '';
    if (options?.journalId) {
      journalFilterSql = ' AND js.journal_id = ?';
      params.push(options.journalId);
    } else if (options?.excludeJournalIds && options.excludeJournalIds.length > 0) {
      const exPlaceholders = options.excludeJournalIds.map(() => '?').join(',');
      journalFilterSql = ` AND js.journal_id NOT IN (${exPlaceholders})`;
      params.push(...options.excludeJournalIds);
    }
    const rows = await db.getAllAsync<{
      segment_id: string;
      dim: number | null;
      scale: number | null;
      vector_int8: Uint8Array | null;
      vector_blob: Uint8Array | null;
    }>(
      `SELECT jsv.segment_id, jsv.dim, jsv.scale, jsv.vector_int8, jsv.vector_blob
       FROM journal_segment_vectors jsv
       JOIN journal_segments js ON js.id = jsv.segment_id
       WHERE js.deleted_at IS NULL
         AND js.segment_type IN ('text', 'voice', 'photo', 'video')
         AND jsv.model_id IN (${placeholders})${journalFilterSql}
       ORDER BY js.created_at DESC
       LIMIT 1000;`,
      params
    );
    if (signal?.aborted) return { rowCount: rows.length, hits: [] };

    const best = new Map<string, number>();
    let rowIdx = 0;
    for (const row of rows) {
      if ((++rowIdx & 255) === 0) {
        if (signal?.aborted) return { rowCount: rows.length, hits: [] };
        await yieldToUi();
        if (signal?.aborted) return { rowCount: rows.length, hits: [] };
      }
      const sim = computeSegmentVectorSim(qVec, row);
      if (sim == null || sim < 0.22) continue;
      const prev = best.get(row.segment_id);
      if (prev == null || sim > prev) {
        best.set(row.segment_id, sim);
      }
    }

    return {
      rowCount: rows.length,
      hits: Array.from(best.entries())
        .map(([segmentId, similarity]) => ({ segmentId, similarity }))
        .sort((a, b) => b.similarity - a.similarity)
        .slice(0, limit),
    };
  };

  try {
    const primary = await runQueryInSpace(embedRes.vector, embedRes.modelId);
    if (
      signal?.aborted ||
      primary.rowCount > 0 ||
      isVoyage4SharedSpace(embedRes.modelId) ||
      !isLocalEmbedderAvailable()
    ) {
      return signal?.aborted ? [] : primary.hits;
    }
    const localVec = await embedTextLocalOnly(cleaned, 'query');
    if (signal?.aborted || !localVec) return signal?.aborted ? [] : primary.hits;
    const fallback = await runQueryInSpace(localVec, DEFAULT_LOCAL_EMBEDDING_MODEL);
    return signal?.aborted ? [] : fallback.hits;
  } catch {
    return [];
  }
}

// ── Store journal / diary memory vector (multi-model int8 + offline mirror) ──

/**
 * Quietly mirror a redundant local 512d Voyage-4-Nano vector row in SQLite
 * whenever a user saves a journal or diary memory under a non-Voyage cloud
 * model (such as `google/gemini-embedding-2`). Keeps offline search & echoes
 * 100% ready whenever the device loses internet access.
 */
async function mirrorSegmentVectorLocally(
  segmentId: string,
  text: string
): Promise<void> {
  const cleaned = text.trim();
  if (cleaned.length < 4 || !isLocalEmbedderAvailable()) return;
  const db = getDatabase();
  if (!db) return;
  try {
    const localVec = await embedTextLocalOnly(cleaned, 'query');
    if (!localVec || localVec.length === 0) return;
    const { quantized, scale } = quantizeVectorInt8(localVec, localVec.length);
    const qBlob = new Uint8Array(
      quantized.buffer,
      quantized.byteOffset,
      quantized.byteLength
    );
    await db.runAsync(
      `INSERT OR REPLACE INTO journal_segment_vectors
         (segment_id, model_id, dim, scale, vector_int8, vector_blob, updated_at)
       VALUES (?, ?, ?, ?, ?, NULL, ?);`,
      [segmentId, DEFAULT_LOCAL_EMBEDDING_MODEL, localVec.length, scale, qBlob, Date.now()]
    );
  } catch {
    // Non-fatal background redundancy
  }
}

export async function storeSegmentVector(
  segmentId: string,
  text: string,
  precomputed?: { modelId: string; vector: Float32Array } | null
): Promise<void> {
  if (!precomputed && text.trim().length < MIN_TEXT_LENGTH) return;

  let vec: Float32Array | null = precomputed?.vector ?? null;
  let modelId = precomputed?.modelId ?? getActiveEmbeddingModelId('journal');

  if (!vec) {
    if (!(await ensureEmbeddingReady('journal'))) return;
    const embedRes = await embedQueryWithSpace(text, 'journal');
    if (!embedRes.vector) return;
    vec = embedRes.vector;
    modelId = embedRes.modelId;
  }

  const db = getDatabase();
  if (!db) return;

  try {
    const { quantized, scale } = quantizeVectorInt8(vec, vec.length);
    const qBlob = new Uint8Array(
      quantized.buffer,
      quantized.byteOffset,
      quantized.byteLength
    );
    await db.runAsync(
      `INSERT OR REPLACE INTO journal_segment_vectors
         (segment_id, model_id, dim, scale, vector_int8, vector_blob, updated_at)
       VALUES (?, ?, ?, ?, ?, NULL, ?);`,
      [segmentId, modelId, vec.length, scale, qBlob, Date.now()]
    );

    // Dual-space offline redundancy: quietly mirror a local Voyage-4-Nano 512d
    // vector in the background whenever the primary vector is a non-Voyage cloud space.
    if (!isVoyage4SharedSpace(modelId) && text.trim().length >= 4 && isLocalEmbedderAvailable()) {
      void mirrorSegmentVectorLocally(segmentId, text);
    }
  } catch {
    // Non-fatal
  }
}


