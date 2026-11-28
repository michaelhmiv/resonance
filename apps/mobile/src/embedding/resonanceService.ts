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
  EMBEDDING_DIM,
  OFFLINE_ENGINE_MANIFEST,
  VOYAGE4_SHARED_SPACE_MODELS,
  base64ToBytes,
  blobToVector,
  cosineSimilarity,
  dotProductFloat32Int8,
  extractBibleBookKey,
  isVoyage4SharedSpace,
  parseRvec,
  perLibraryZScoreFuse,
  quantizeVectorInt8,
  splitJournalQueryFacets,
  type FusionCandidate,
  type ResonanceCard,
  type ResonanceResult,
} from '@resonance/core';
import { getDatabase } from '../db/database';
import {
  embedQueriesBatch,
  embedQuery,
  ensureEmbeddingReady,
} from './embeddingService';
import { rerankCandidatePool } from './rerankerService';
import {
  getPackLocalPaths,
  getWorkLocalPaths,
  useOfflineEngineStore,
} from '../packages/offlineEngineManager';
import {
  getActiveEmbeddingModelId,
  getActiveVectorSpaceId,
  isOpenRouterEnabledForFeature,
} from '../openrouter/openrouterStore';
import {
  distillQueryEssenceViaOpenRouter,
  selectEchoesViaOpenRouterLibrarian,
} from '../openrouter/openrouterClient';

export type { ResonanceCard, ResonanceResult };

// ── Unified in-memory 512d int8 vector store ────────────────────────────────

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
  }>;
}

let loadedMatrices: PackedVectorMatrix[] | null = null;
let loadedVectorSpaceId: string | null = null;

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
    });
  }

  return { library, dim, count, scales, vectors, meta };
}

/**
 * Load all installed vector matrices for the active embedding vector space:
 *   - Voyage-4 shared space (`voyage-4-nano`, `voyage-4-lite`, `voyage-4`, `voyage-4-large`):
 *       shipped 512d `.rvec` packs (Bible + Church works) + SQLite `passage_vectors`
 *   - Any custom OpenRouter model (e.g. `qwen/qwen3-embedding-8b`, `cohere/embed-5-pro`):
 *       all re-embedded Bible, Church, and Personal Library rows from `passage_vectors`
 */
export async function loadLibraryVectors(): Promise<void> {
  const spaceId = getActiveVectorSpaceId();
  if (loadedMatrices !== null && loadedVectorSpaceId === spaceId) return;

  const db = getDatabase();
  if (!db) {
    loadedMatrices = [];
    loadedVectorSpaceId = spaceId;
    return;
  }

  const activeModel = getActiveEmbeddingModelId('search');
  const useVoyage4 = isVoyage4SharedSpace(activeModel);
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
            text: string;
            translation: string | null;
            title: string | null;
            author: string | null;
          }>(
            `SELECT p.id, p.book_id, p.chapter, p.verse_start, p.text, p.translation,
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
              })),
            });
          }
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
            text: string;
            translation: string | null;
            title: string | null;
            author: string | null;
          }>(
            `SELECT p.id, p.book_id, p.chapter, p.verse_start, p.text, p.translation,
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
              })),
            });
          }
        } catch {
          // Skip corrupt work file gracefully
        }
      }

      // 3. Load embedded Personal Library works (`include_in_resonance = 1`) in Voyage-4 512d space
      const compatIds = getCompatibleModelIds(activeModel);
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
        translation: string | null;
        division: string | null;
        title: string | null;
        author: string | null;
      }>(
        `SELECT pv.passage_id, pv.book_id, pv.dim, pv.scale, pv.vector_int8,
                p.text, p.chapter, p.verse_start, p.translation, p.division,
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
        translation: string | null;
        division: string | null;
        title: string | null;
        author: string | null;
        is_personal: number;
        include_in_resonance: number | null;
      }>(
        `SELECT pv.passage_id, pv.book_id, pv.dim, pv.scale, pv.vector_int8,
                p.text, p.chapter, p.verse_start, p.translation, p.division,
                b.title, b.author,
                CASE WHEN pb.book_id IS NOT NULL THEN 1 ELSE 0 END AS is_personal,
                pb.include_in_resonance
         FROM passage_vectors pv
         JOIN passages p ON p.id = pv.passage_id
         LEFT JOIN books b ON b.id = pv.book_id
         LEFT JOIN personal_books pb ON pb.book_id = pv.book_id
         WHERE pv.model_id = ?
         ORDER BY pv.passage_id;`,
        [activeModel]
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

  loadedMatrices = matrices;
  loadedVectorSpaceId = spaceId;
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

let loadedHighlightMatrix: PackedHighlightMatrix | null = null;
let loadedHighlightedRefSet: Set<string> | null = null;
let loadedHighlightSpaceId: string | null = null;

function normAnchor(ref: string): string {
  return ref.toLowerCase().replace(/[^a-z0-9#]/g, '');
}

export async function loadHighlightVectors(): Promise<{
  matrix: PackedHighlightMatrix;
  highlightedRefs: Set<string>;
}> {
  const spaceId = getActiveVectorSpaceId();
  if (
    loadedHighlightMatrix !== null &&
    loadedHighlightedRefSet !== null &&
    loadedHighlightSpaceId === spaceId
  ) {
    return { matrix: loadedHighlightMatrix, highlightedRefs: loadedHighlightedRefSet };
  }

  const empty: PackedHighlightMatrix = {
    dim: EMBEDDING_DIM,
    count: 0,
    scales: new Float32Array(0),
    vectors: new Int8Array(0),
    meta: [],
  };
  const refSet = new Set<string>();

  const db = getDatabase();
  if (!db) {
    loadedHighlightMatrix = empty;
    loadedHighlightedRefSet = refSet;
    loadedHighlightSpaceId = spaceId;
    return { matrix: empty, highlightedRefs: refSet };
  }

  try {
    const allRefs = await db.getAllAsync<{ verse_ref: string }>(
      `SELECT DISTINCT verse_ref FROM highlights LIMIT 5000;`
    );
    for (const r of allRefs) {
      if (r.verse_ref) refSet.add(normAnchor(r.verse_ref));
    }

    const activeModel = getActiveEmbeddingModelId('search');
    const compatIds = getCompatibleModelIds(activeModel);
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

      loadedHighlightMatrix = { dim, count, scales, vectors, meta };
      loadedHighlightedRefSet = refSet;
      loadedHighlightSpaceId = spaceId;
      return { matrix: loadedHighlightMatrix, highlightedRefs: refSet };
    }
  } catch {
    // Table may not exist pre-v4; return empty gracefully
  }

  loadedHighlightMatrix = empty;
  loadedHighlightedRefSet = refSet;
  loadedHighlightSpaceId = spaceId;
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
  loadedMatrices = null;
  loadedVectorSpaceId = null;
}

/** Invalidate the in-memory highlight & margin-note vector store. */
export function clearHighlightVectors(): void {
  loadedHighlightMatrix = null;
  loadedHighlightedRefSet = null;
  loadedHighlightSpaceId = null;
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
  const bibleBookCounts = new Map<string, number>();
  const totalSelected = Math.max(1, selectedIds.length);

  for (let rank = 0; rank < selectedIds.length; rank++) {
    const hit = hitById.get(selectedIds[rank]);
    if (!hit) continue;

    const wCount = workCounts.get(hit.workId) ?? 0;
    if (wCount >= OFFLINE_ENGINE_MANIFEST.perWorkCap) continue;

    if (hit.library === 'scripture') {
      const bKey = extractBibleBookKey(hit.source);
      if (bKey) {
        const bCount = bibleBookCounts.get(bKey) ?? 0;
        if (bCount >= 1) continue;
        bibleBookCounts.set(bKey, bCount + 1);
      }
    }

    workCounts.set(hit.workId, wCount + 1);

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

export async function findResonance(
  journalText: string
): Promise<ResonanceResult | null> {
  const trimmed = journalText.trim();
  if (trimmed.length < MIN_TEXT_LENGTH) return null;
  if (!(await ensureEmbeddingReady('journal'))) return null;

  // Stage 0: Prepare query facets (100% local) + optional hidden Cloud Essence lenses
  const localFacets = splitJournalQueryFacets(trimmed, 4);
  const essenceEnabled = isOpenRouterEnabledForFeature('essenceSearch', 'journal');
  let essenceText: string | null = null;
  let hydeText: string | null = null;

  if (essenceEnabled) {
    try {
      const distilled = await distillQueryEssenceViaOpenRouter(trimmed);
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
      console.warn('[resonanceService] Essence distillation fallback to multi-facet:', err);
    }
  }

  // Batch-embed all active query views (single OpenRouter call when online, sequential ONNX locally)
  const batchInputs: string[] = [...localFacets];
  const essenceIdx = essenceText ? batchInputs.push(essenceText) - 1 : -1;
  const hydeIdx = hydeText ? batchInputs.push(hydeText) - 1 : -1;

  const batchVecs = await embedQueriesBatch(batchInputs, 'journal');
  const queryVec = batchVecs[0];
  if (!queryVec) return null;

  const subFacetVecs: Float32Array[] = [];
  for (let i = 1; i < localFacets.length; i++) {
    const v = batchVecs[i];
    if (v && v.length === queryVec.length) subFacetVecs.push(v);
  }
  const essenceVec =
    essenceIdx >= 0 && batchVecs[essenceIdx]?.length === queryVec.length
      ? batchVecs[essenceIdx]
      : null;
  const hydeVec =
    hydeIdx >= 0 && batchVecs[hydeIdx]?.length === queryVec.length
      ? batchVecs[hydeIdx]
      : null;
  const hasEssenceLenses = essenceVec !== null || hydeVec !== null;

  if (loadedMatrices === null) {
    await loadLibraryVectors();
  }
  const matrices = loadedMatrices ?? [];
  const [{ matrix: hlMatrix, highlightedRefs }, recentBooks] = await Promise.all([
    loadHighlightVectors(),
    loadRecentBookBoostMap(),
  ]);

  const scriptureHits: RawHit[] = [];
  const nonScriptureHits: RawHit[] = [];
  const scriptureEssenceHits: RawHit[] = [];
  const nonScriptureEssenceHits: RawHit[] = [];

  // Stage 1: Stratified Per-Library Fetch with Local Multi-Facet Scoring
  // (`0.65 * fullSim + 0.35 * maxSentenceSim`, proven +37.5% AnyEcho@5 & 50% less hubness)
  // + optional Union Essence/HyDE Lens Pool (preserves exact Bible recall AND metaphor hits)
  for (const mat of matrices) {
    const dim = mat.dim;
    if (dim !== queryVec.length) continue;
    for (let i = 0; i < mat.count; i++) {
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

      const m = mat.meta[i];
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
      if (recentBooks.size > 0) {
        const bookKey = m.bookId.toLowerCase();
        const canonicalBook = m.bookId.replace(/^[A-Za-z]+_/, '').replace(/_/g, ' ').toLowerCase();
        const recBoost = recentBooks.get(bookKey) ?? recentBooks.get(canonicalBook) ?? 0;
        if (recBoost > 0 && anchorSim >= 0.22) {
          affinityBoost += recBoost;
          if (!provenance) provenance = 'From your recent reading';
        }
      }

      if (multiFacetSim >= MIN_SIMILARITY) {
        const hit: RawHit = {
          library: mat.library,
          passageId: m.passageId,
          bookId: m.bookId,
          workId: m.workId,
          source: m.source,
          text: m.text,
          translation: m.translation,
          denseScore: multiFacetSim + affinityBoost,
          provenance,
        };
        if (mat.library === 'scripture') scriptureHits.push(hit);
        else nonScriptureHits.push(hit);
      }

      if (hasEssenceLenses && essenceSim >= MIN_SIMILARITY) {
        const eHit: RawHit = {
          library: mat.library,
          passageId: m.passageId,
          bookId: m.bookId,
          workId: m.workId,
          source: m.source,
          text: m.text,
          translation: m.translation,
          denseScore: Math.max(multiFacetSim, essenceSim) + affinityBoost,
          provenance,
        };
        if (mat.library === 'scripture') scriptureEssenceHits.push(eHit);
        else nonScriptureEssenceHits.push(eHit);
      }
    }
  }

  scriptureHits.sort((a, b) => b.denseScore - a.denseScore);
  nonScriptureHits.sort((a, b) => b.denseScore - a.denseScore);
  if (hasEssenceLenses) {
    scriptureEssenceHits.sort((a, b) => b.denseScore - a.denseScore);
    nonScriptureEssenceHits.sort((a, b) => b.denseScore - a.denseScore);
  }

  // Union stratified candidate pool: preserves exact Scripture precision AND adds metaphorical hits
  const topScripturePool = hasEssenceLenses
    ? mergeUnionPools(scriptureHits, scriptureEssenceHits, 14, 14)
    : scriptureHits.slice(0, STRATIFIED_SCRIPTURE_K);
  const topNonScripturePool = hasEssenceLenses
    ? mergeUnionPools(nonScriptureHits, nonScriptureEssenceHits, 18, 18)
    : nonScriptureHits.slice(0, STRATIFIED_WITNESS_K);

  const pool: RawHit[] = [...topScripturePool, ...topNonScripturePool];
  const hitById = new Map<string, RawHit>();
  for (const hit of pool) {
    hitById.set(`${hit.library}:${hit.passageId}`, hit);
  }

  // Stage 4 runs in parallel or after selection — past journal & highlight echoes
  // Uses both local sentence facets AND optional cloud essence vector so past-self echoes
  // match shared ideas instead of only whole-entry averages.
  const personalQueryExtras: Float32Array[] = [
    ...subFacetVecs,
    ...(essenceVec ? [essenceVec] : []),
  ];
  const pastEntriesPromise = findResonantPastEntries(queryVec, null, personalQueryExtras);
  const highlightEchoes = searchHighlightMatrix(queryVec, hlMatrix, null, 2, personalQueryExtras);

  // Stage 2A (Optional BYOK): ID-Only Librarian Selection (returns IDs only, zero prose)
  if (pool.length > 0 && isOpenRouterEnabledForFeature('librarianSelection', 'journal')) {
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
        { maxSelect: 6, contextKind: 'journal' }
      );

      if (selectedIds !== null) {
        const pastEntries = await pastEntriesPromise;
        if (selectedIds.length === 0) {
          return { scripture: [], voices: [], pastEntries, highlights: highlightEchoes };
        }
        const { scripture, voices } = buildCardsFromLibrarianSelection(
          selectedIds,
          hitById,
          MAX_PER_CATEGORY
        );
        return { scripture, voices, pastEntries, highlights: highlightEchoes };
      }
    } catch (err) {
      console.warn('[resonanceService] ID-Only Librarian fallback to reranker:', err);
    }
  }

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
    localRerankerInstalled
  );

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

  // Stage 3: Fixed Per-Library Z-Score Fusion (global zRerank, per-Bible-book cap = 1)
  const fused = perLibraryZScoreFuse(candidates, {
    alpha: usedCloudReranker ? 0.40 : OFFLINE_ENGINE_MANIFEST.fusionAlpha,
    silenceThreshold: OFFLINE_ENGINE_MANIFEST.silenceThreshold,
    perWorkCap: OFFLINE_ENGINE_MANIFEST.perWorkCap,
    perBibleBookCap: 1,
    topK: 6,
  });

  const pastEntries = await pastEntriesPromise;

  if (fused.silent) {
    return { scripture: [], voices: [], pastEntries, highlights: highlightEchoes };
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

  return { scripture, voices, pastEntries, highlights: highlightEchoes };
}

// ── Reader-Side Bidirectional Echoes ("Echoes While Reading") ───────────────

/**
 * Find resonant Scripture, Church Voices, Personal Library passages, Past
 * Journal entries, and Your Other Highlights/Notes for a passage currently
 * being read in ReadingView.
 */
export async function findPassageEchoes(
  passageText: string,
  _sourceRef: string,
  options?: { bookId?: string; excludePassageId?: number | null }
): Promise<ResonanceResult | null> {
  const cleaned = passageText.trim();
  if (cleaned.length < MIN_TEXT_LENGTH) return null;
  if (!(await ensureEmbeddingReady('journal'))) return null;

  const facets = splitJournalQueryFacets(cleaned.slice(0, 1400), 4);
  const facetVecs = await embedQueriesBatch(facets, 'journal');
  const queryVec = facetVecs[0];
  if (!queryVec) return null;

  const subFacetVecs: Float32Array[] = [];
  for (let i = 1; i < facetVecs.length; i++) {
    const v = facetVecs[i];
    if (v && v.length === queryVec.length) subFacetVecs.push(v);
  }

  if (loadedMatrices === null) {
    await loadLibraryVectors();
  }
  const matrices = loadedMatrices ?? [];
  const { matrix: hlMatrix } = await loadHighlightVectors();

  const scriptureHits: RawHit[] = [];
  const voiceHits: RawHit[] = [];

  for (const mat of matrices) {
    const dim = mat.dim;
    if (dim !== queryVec.length) continue;
    for (let i = 0; i < mat.count; i++) {
      const m = mat.meta[i];
      // Exclude the exact passage we're querying from
      if (options?.excludePassageId != null && m.passageId === options.excludePassageId) {
        continue;
      }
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

      const hit: RawHit = {
        library: mat.library,
        passageId: m.passageId,
        bookId: m.bookId,
        workId: m.workId,
        source: m.source,
        text: m.text,
        translation: m.translation,
        denseScore: sameBook ? sim - 0.04 : sim,
      };
      if (mat.library === 'scripture') scriptureHits.push(hit);
      else voiceHits.push(hit);
    }
  }

  scriptureHits.sort((a, b) => b.denseScore - a.denseScore);
  voiceHits.sort((a, b) => b.denseScore - a.denseScore);

  const pastEntriesPromise = findResonantPastEntries(queryVec, null, subFacetVecs);
  const highlights = searchHighlightMatrix(queryVec, hlMatrix, null, 3, subFacetVecs);

  const topS = scriptureHits.slice(0, 15);
  const topV = voiceHits.slice(0, 20);
  const candidatePool = [...topS, ...topV];
  const hitById = new Map<string, RawHit>();
  for (const h of candidatePool) {
    hitById.set(`${h.library}:${h.passageId}`, h);
  }

  // Stage 2A (Optional BYOK): ID-Only Librarian selection for Reader Echoes
  if (candidatePool.length > 0 && isOpenRouterEnabledForFeature('librarianSelection', 'journal')) {
    try {
      const selectedIds = await selectEchoesViaOpenRouterLibrarian(
        cleaned.slice(0, 1400),
        candidatePool.map((h) => ({
          id: `${h.library}:${h.passageId}`,
          library: h.library,
          source: h.source,
          text: h.text,
        })),
        { maxSelect: 8, contextKind: 'passage' }
      );
      if (selectedIds && selectedIds.length > 0) {
        const { scripture, voices } = buildCardsFromLibrarianSelection(
          selectedIds,
          hitById,
          4
        );
        const pastEntries = await pastEntriesPromise;
        return { scripture, voices, pastEntries, highlights };
      }
    } catch (err) {
      console.warn('[resonanceService] Reader Librarian fallback to reranker:', err);
    }
  }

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
      localRerankerInstalled
    );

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
        perBibleBookCap: 1,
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
        return { scripture, voices, pastEntries, highlights };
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
  return { scripture, voices, pastEntries, highlights };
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
  limit = 30
): Promise<SemanticPassageMatch[]> {
  if (query.trim().length < 2 || !(await ensureEmbeddingReady())) return [];
  const queryVec = await embedQuery(query.trim());
  if (!queryVec) return [];

  if (loadedMatrices === null) {
    await loadLibraryVectors();
  }
  const matrices = loadedMatrices ?? [];
  const targetNorm = bookId.toLowerCase();
  const hits: SemanticPassageMatch[] = [];

  for (const mat of matrices) {
    const dim = mat.dim;
    if (dim !== queryVec.length) continue;
    for (let i = 0; i < mat.count; i++) {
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
  limit = 40
): Promise<SemanticPassageMatch[]> {
  if (query.trim().length < 2 || !(await ensureEmbeddingReady())) return [];
  const queryVec = await embedQuery(query.trim());
  if (!queryVec) return [];

  const hits: SemanticPassageMatch[] = [];

  if (scope === 'highlights' || scope === 'all') {
    const { matrix: hlMatrix } = await loadHighlightVectors();
    if (hlMatrix.dim === queryVec.length) {
      for (let i = 0; i < hlMatrix.count; i++) {
        const sim = dotProductFloat32Int8(
          queryVec,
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

  if (scope !== 'highlights') {
    if (loadedMatrices === null) {
      await loadLibraryVectors();
    }
    const matrices = loadedMatrices ?? [];
    for (const mat of matrices) {
      if (scope === 'scripture' && mat.library !== 'scripture') continue;
      if (scope === 'library' && mat.library === 'scripture') continue;
      const dim = mat.dim;
      if (dim !== queryVec.length) continue;
      for (let i = 0; i < mat.count; i++) {
        const sim = dotProductFloat32Int8(
          queryVec,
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
  extraQueryVecs: Float32Array[] = []
): Promise<ResonanceCard[]> {
  const db = getDatabase();
  if (!db) return [];

  try {
    const activeModel = getActiveEmbeddingModelId('search');
    const compatIds = getCompatibleModelIds(activeModel);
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
       WHERE js.segment_type IN ('text', 'voice', 'photo', 'video')
         AND jsv.model_id IN (${placeholders})
       ORDER BY js.created_at DESC
       LIMIT 600;`,
      compatIds
    );

    const bestBySeg = new Map<string, ResonanceCard>();
    for (const row of rows) {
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
 * (voice transcripts, photo captions/summaries/OCR, and videos).
 */
export async function searchDiarySemantic(
  query: string,
  limit = 25
): Promise<Array<{ segmentId: string; similarity: number }>> {
  if (query.trim().length < 2 || !(await ensureEmbeddingReady('journal'))) {
    return [];
  }
  const queryVec = await embedQuery(query.trim(), 'journal');
  if (!queryVec) return [];

  const db = getDatabase();
  if (!db) return [];

  try {
    const activeModel = getActiveEmbeddingModelId('search');
    const compatIds = getCompatibleModelIds(activeModel);
    const placeholders = compatIds.map(() => '?').join(',');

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
       WHERE js.segment_type IN ('text', 'voice', 'photo', 'video')
         AND jsv.model_id IN (${placeholders})
       ORDER BY js.created_at DESC
       LIMIT 1000;`,
      compatIds
    );

    const best = new Map<string, number>();
    for (const row of rows) {
      const sim = computeSegmentVectorSim(queryVec, row);
      if (sim == null || sim < 0.22) continue;
      const prev = best.get(row.segment_id);
      if (prev == null || sim > prev) {
        best.set(row.segment_id, sim);
      }
    }

    return Array.from(best.entries())
      .map(([segmentId, similarity]) => ({ segmentId, similarity }))
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, limit);
  } catch {
    return [];
  }
}

// ── Store journal / diary memory vector (multi-model int8) ──────────────────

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
    vec = await embedQuery(text, 'journal');
    if (!vec) return;
    modelId = getActiveEmbeddingModelId('journal');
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
  } catch {
    // Non-fatal
  }
}


