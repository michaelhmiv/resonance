/**
 * Unified in-memory multi-space int8 vector store for Scripture, Church Voices,
 * Personal Library works, and user Highlights/Margin Notes.
 *
 * Caches each vector space independently (e.g. `google/gemini-embedding-2`
 * 1024d AND `voyage-4:512` local offline fallback) under a strict LRU bound
 * (`MAX_CACHED_VECTOR_SPACES`) with in-flight load deduplication so concurrent
 * queries never double-read `.rvec` packs or SQLite rows.
 */

import * as FileSystem from 'expo-file-system/legacy';
import {
  DEFAULT_LOCAL_EMBEDDING_MODEL,
  EMBEDDING_DIM,
  VOYAGE4_SHARED_SPACE_MODELS,
  base64ToBytes,
  getVectorSpaceId,
  isVoyage4SharedSpace,
  parseRvec,
} from '@resonance/core';
import { getDatabase } from '../db/database';
import {
  embedQueriesBatchLocalOnly,
  embedQueriesBatchWithSpace,
  isLocalEmbedderAvailable,
} from './embeddingService';
import {
  getPackLocalPaths,
  getWorkLocalPaths,
  useOfflineEngineStore,
} from '../packages/offlineEngineManager';
import { getActiveEmbeddingModelId } from '../openrouter/openrouterStore';

export interface PackedVectorMeta {
  passageId: number;
  bookId: string;
  workId: string;
  source: string;
  sourceBase: string;
  bookIdLower: string;
  canonicalBook?: string;
  bibleBook?: string | null;
  text: string;
  translation: string | null;
  chapter: number | null;
  verseStart: number | null;
  verseEnd: number | null;
  title: string | null;
  author: string | null;
}

export interface PackedVectorMatrix {
  library: 'scripture' | 'witness' | 'personal';
  dim: number;
  count: number;
  scales: Float32Array;
  vectors: Int8Array;
  meta: PackedVectorMeta[];
}

export interface PackedHighlightMatrix {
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

export const MAX_CACHED_VECTOR_SPACES = 2;
export const LOCAL_VECTOR_SPACE_ID = getVectorSpaceId(DEFAULT_LOCAL_EMBEDDING_MODEL);
export const READING_RECENCY_MAX_BOOST = 0.032;

const SOURCE_TRANSLATION_SUFFIX_RE = /\s*\([A-Z]+\)\s*$/;
const BOOK_PREFIX_RE = /^[A-Za-z]+_/;
const UNDERSCORE_RE = /_/g;
const NORM_ANCHOR_RE = /[^a-z0-9#]/g;

export function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export function stripSourceTranslation(source: string): string {
  return source.replace(SOURCE_TRANSLATION_SUFFIX_RE, '').trim();
}

export function toCanonicalBookKey(bookId: string): string {
  return bookId.replace(BOOK_PREFIX_RE, '').replace(UNDERSCORE_RE, ' ').toLowerCase();
}

export function normAnchor(ref: string): string {
  return ref.toLowerCase().replace(NORM_ANCHOR_RE, '');
}

export function touchVectorSpaceCache<T>(cache: Map<string, T>, key: string): T | undefined {
  const val = cache.get(key);
  if (val !== undefined) {
    cache.delete(key);
    cache.set(key, val);
  }
  return val;
}

export function setBoundedVectorSpaceCache<T>(
  cache: Map<string, T>,
  key: string,
  value: T
): void {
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

export const loadedMatricesBySpace = new Map<string, PackedVectorMatrix[]>();
export const scriptureBookChapIndexCache = new WeakMap<
  PackedVectorMatrix,
  Map<string, number[]>
>();
const inflightLibraryLoads = new Map<string, Promise<PackedVectorMatrix[]>>();

const loadedHighlightsBySpace = new Map<string, PackedHighlightMatrix>();
let loadedHighlightedRefSet: Set<string> | null = null;
const inflightHighlightLoads = new Map<
  string,
  Promise<{ matrix: PackedHighlightMatrix; highlightedRefs: Set<string> }>
>();

export function getCompatibleModelIds(activeModel: string): string[] {
  if (isVoyage4SharedSpace(activeModel)) {
    return [...VOYAGE4_SHARED_SPACE_MODELS];
  }
  return [activeModel];
}

export function formatPassageSource(r: {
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
  let count = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.dim === dim && r.vector_int8 != null) count++;
  }
  if (count === 0) return null;

  const scales = new Float32Array(count);
  const vectors = new Int8Array(count * dim);
  const meta = new Array<PackedVectorMeta>(count);

  let outIdx = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.dim !== dim || r.vector_int8 == null) continue;
    scales[outIdx] = r.scale;
    const raw =
      r.vector_int8 instanceof Uint8Array
        ? r.vector_int8
        : new Uint8Array(r.vector_int8 as unknown as ArrayBuffer);
    const signed = new Int8Array(
      raw.buffer,
      raw.byteOffset,
      Math.min(dim, raw.byteLength)
    );
    vectors.set(signed, outIdx * dim);

    const source =
      library === 'personal'
        ? [r.title ?? r.book_id, r.author, r.division].filter(Boolean).join(' · ')
        : formatPassageSource(r);
    const bookIdLower = r.book_id.toLowerCase();

    meta[outIdx] = {
      passageId: r.passage_id,
      bookId: r.book_id,
      workId: library === 'scripture' ? 'web' : r.book_id,
      source,
      sourceBase: stripSourceTranslation(source),
      bookIdLower,
      canonicalBook: toCanonicalBookKey(r.book_id),
      text: r.text,
      translation: library === 'scripture' ? r.translation : null,
      chapter: r.chapter ?? null,
      verseStart: r.verse_start ?? null,
      verseEnd: r.verse_end ?? r.verse_start ?? null,
      title: r.title ?? null,
      author: r.author ?? null,
    };
    outIdx++;
  }

  return { library, dim, count, scales, vectors, meta };
}

function buildMetaFromRvecRows(
  library: 'scripture' | 'witness',
  rows: Array<{
    id: number;
    book_id: string;
    chapter: number | null;
    verse_start: number | null;
    verse_end: number | null;
    text: string;
    translation: string | null;
    title: string | null;
    author: string | null;
  }>,
  usable: number,
  fallbackTitle?: string | null,
  fallbackAuthor?: string | null
): PackedVectorMeta[] {
  const meta = new Array<PackedVectorMeta>(usable);
  for (let i = 0; i < usable; i++) {
    const r = rows[i];
    const source = formatPassageSource(r);
    meta[i] = {
      passageId: r.id,
      bookId: r.book_id,
      workId: library === 'scripture' ? 'web' : r.book_id,
      source,
      sourceBase: stripSourceTranslation(source),
      bookIdLower: r.book_id.toLowerCase(),
      canonicalBook: toCanonicalBookKey(r.book_id),
      text: r.text,
      translation: library === 'scripture' ? r.translation : null,
      chapter: r.chapter ?? null,
      verseStart: r.verse_start ?? null,
      verseEnd: r.verse_end ?? r.verse_start ?? null,
      title: r.title ?? fallbackTitle ?? null,
      author: r.author ?? fallbackAuthor ?? null,
    };
  }
  return meta;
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

  const inflight = inflightLibraryLoads.get(spaceId);
  if (inflight) return inflight;

  const loadPromise = (async (): Promise<PackedVectorMatrix[]> => {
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
                meta: buildMetaFromRvecRows('scripture', rows, usable),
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
                meta: buildMetaFromRvecRows(
                  'witness',
                  rows,
                  usable,
                  work.title ?? null,
                  work.author ?? null
                ),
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

        const scriptureRows: typeof allCustomRows = [];
        const witnessRows: typeof allCustomRows = [];
        const personalRows: typeof allCustomRows = [];
        for (let i = 0; i < allCustomRows.length; i++) {
          const r = allCustomRows[i];
          if (r.translation === 'WEB') {
            scriptureRows.push(r);
          } else if (r.translation == null && r.is_personal === 0) {
            witnessRows.push(r);
          } else if (r.is_personal === 1 && (r.include_in_resonance ?? 1) === 1) {
            personalRows.push(r);
          }
        }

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
  })();

  inflightLibraryLoads.set(spaceId, loadPromise);
  try {
    return await loadPromise;
  } finally {
    if (inflightLibraryLoads.get(spaceId) === loadPromise) {
      inflightLibraryLoads.delete(spaceId);
    }
  }
}

/**
 * Load library matrices for `targetModelId`, automatically falling back to
 * pre-embedded local Voyage-4 `.rvec` packs whenever a non-Voyage cloud space
 * (like `google/gemini-embedding-2`) hasn't been re-embedded yet.
 */
export async function loadEffectiveLibraryMatrices(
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

  const inflight = inflightHighlightLoads.get(spaceId);
  if (inflight) return inflight;

  const loadPromise = (async (): Promise<{
    matrix: PackedHighlightMatrix;
    highlightedRefs: Set<string>;
  }> => {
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
        let count = 0;
        for (let i = 0; i < vecRows.length; i++) {
          if (vecRows[i].dim === dim) count++;
        }
        const scales = new Float32Array(count);
        const vectors = new Int8Array(count * dim);
        const meta = new Array<PackedHighlightMatrix['meta'][number]>(count);

        let outIdx = 0;
        for (let i = 0; i < vecRows.length; i++) {
          const r = vecRows[i];
          if (r.dim !== dim) continue;
          scales[outIdx] = r.scale;
          const raw =
            r.vector_int8 instanceof Uint8Array
              ? r.vector_int8
              : new Uint8Array(r.vector_int8 as unknown as ArrayBuffer);
          const signed = new Int8Array(
            raw.buffer,
            raw.byteOffset,
            Math.min(dim, raw.byteLength)
          );
          vectors.set(signed, outIdx * dim);
          meta[outIdx] = {
            highlightId: r.highlight_id,
            kind: r.kind === 'note' ? 'note' : 'highlight',
            verseRef: r.verse_ref,
            bookId: r.book_id,
            selectedText: r.selected_text ?? r.verse_ref,
            noteText: r.note_text,
            sourceLabel: r.source_label ?? r.verse_ref,
            color: r.color,
          };
          outIdx++;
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
  })();

  inflightHighlightLoads.set(spaceId, loadPromise);
  try {
    return await loadPromise;
  } finally {
    if (inflightHighlightLoads.get(spaceId) === loadPromise) {
      inflightHighlightLoads.delete(spaceId);
    }
  }
}

export async function loadRecentBookBoostMap(): Promise<Map<string, number>> {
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

export async function resolveDualSpaceBatch(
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

/** Invalidate the in-memory vector store (e.g. after importing, re-embedding, or switching models). */
export function clearLibraryVectors(): void {
  loadedMatricesBySpace.clear();
  inflightLibraryLoads.clear();
}

/** Invalidate the in-memory highlight & margin-note vector store. */
export function clearHighlightVectors(): void {
  loadedHighlightsBySpace.clear();
  inflightHighlightLoads.clear();
  loadedHighlightedRefSet = null;
}
