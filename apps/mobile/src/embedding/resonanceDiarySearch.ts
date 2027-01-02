/**
 * Past journal entry & Life Diary semantic search and local dual-space
 * embedding persistence.
 */

import {
  DEFAULT_LOCAL_EMBEDDING_MODEL,
  blobToVector,
  cosineSimilarity,
  dotProductFloat32Int8,
  isVoyage4SharedSpace,
  quantizeVectorInt8,
  type ResonanceCard,
} from '@resonance/core';
import { getDatabase } from '../db/database';
import {
  embedQueriesBatchLocalOnly,
  embedQueryWithSpace,
  embedTextLocalOnly,
  ensureEmbeddingReady,
  isLocalEmbedderAvailable,
} from './embeddingService';
import { getActiveEmbeddingModelId } from '../openrouter/openrouterStore';
import { getCompatibleModelIds, yieldToUi } from './resonanceVectorStore';

const MIN_PAST_ENTRY_SIMILARITY = 0.15;
const MAX_PAST_ENTRIES = 3;
const MIN_STORE_TEXT_LENGTH = 12;

interface SegmentVectorRow {
  dim: number | null;
  scale: number | null;
  vector_int8: Uint8Array | null;
  vector_blob: Uint8Array | null;
}

function decodeSegmentVectorHandle(
  queryLen: number,
  row: SegmentVectorRow
):
  | { kind: 'int8'; signed: Int8Array; scale: number }
  | { kind: 'float'; vec: Float32Array }
  | null {
  if (row.vector_int8 != null && row.scale != null && row.dim === queryLen) {
    const raw =
      row.vector_int8 instanceof Uint8Array
        ? row.vector_int8
        : new Uint8Array(row.vector_int8 as unknown as ArrayBuffer);
    if (raw.byteLength >= queryLen) {
      const signed = new Int8Array(raw.buffer, raw.byteOffset, queryLen);
      return { kind: 'int8', signed, scale: row.scale };
    }
  }
  if (row.vector_blob != null && row.vector_blob.byteLength > 0) {
    const vec = blobToVector(row.vector_blob);
    if (vec.length === queryLen) {
      return { kind: 'float', vec };
    }
  }
  return null;
}

function scoreWithHandle(
  qVec: Float32Array,
  handle: { kind: 'int8'; signed: Int8Array; scale: number } | { kind: 'float'; vec: Float32Array }
): number {
  if (handle.kind === 'int8') {
    return dotProductFloat32Int8(qVec, handle.signed, 0, handle.scale, qVec.length);
  }
  return cosineSimilarity(qVec, handle.vec);
}

export async function findResonantPastEntries(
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

    const hasExtras = extraQueryVecs.length > 0;
    const bestBySeg = new Map<
      string,
      { sim: number; row: (typeof rows)[number] }
    >();
    let rowIdx = 0;
    for (const row of rows) {
      if ((++rowIdx & 255) === 0) {
        if (signal?.aborted) return [];
        await yieldToUi();
        if (signal?.aborted) return [];
      }
      if (excludeSegmentId && row.segment_id === excludeSegmentId) continue;

      const handle = decodeSegmentVectorHandle(queryVec.length, row);
      if (!handle) continue;

      const fullSim = scoreWithHandle(queryVec, handle);
      let sim = fullSim;
      if (hasExtras) {
        let maxExtra = fullSim;
        for (let e = 0; e < extraQueryVecs.length; e++) {
          const ev = extraQueryVecs[e];
          if (ev.length !== queryVec.length) continue;
          const s = scoreWithHandle(ev, handle);
          if (s > maxExtra) maxExtra = s;
        }
        sim = 0.65 * fullSim + 0.35 * maxExtra;
      }
      if (sim < MIN_PAST_ENTRY_SIMILARITY) continue;

      const prev = bestBySeg.get(row.segment_id);
      if (!prev || sim > prev.sim) {
        bestBySeg.set(row.segment_id, { sim, row });
      }
    }

    // Format date strings and display text only for the winning top-K entries
    const winners = Array.from(bestBySeg.values()).sort((a, b) => b.sim - a.sim);
    const cards: ResonanceCard[] = [];
    for (let i = 0; i < winners.length && cards.length < MAX_PAST_ENTRIES; i++) {
      const { sim, row } = winners[i];
      const displayText =
        row.media_caption?.trim() ||
        row.media_transcript?.trim() ||
        row.media_summary?.trim() ||
        row.text?.trim() ||
        '';
      if (!displayText) continue;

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

      cards.push({
        passageId: 0,
        bookId: `journal:${row.segment_id}`,
        text: displayText,
        source: `${kindLabel} — ${dateLabel}`,
        translation: null,
        similarity: sim,
        kind: 'past_entry',
      });
    }

    return cards;
  } catch {
    return [];
  }
}

export async function findPastEntriesWithLocalFallback(
  personalQ: Float32Array,
  personalSubFacets: Float32Array[],
  personalModelId: string,
  facets: string[],
  fellBackToLocalLibrary: boolean,
  libraryVectors: Array<Float32Array | null>,
  signal?: AbortSignal
): Promise<ResonanceCard[]> {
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
    fellBackToLocalLibrary && libraryVectors[0]
      ? libraryVectors
      : await embedQueriesBatchLocalOnly(facets);
  const localQ = localVecs[0] ?? null;
  if (!localQ || signal?.aborted) return signal?.aborted ? [] : primary;
  const localSubs = localVecs
    .slice(1)
    .filter((v): v is Float32Array => v !== null && v.length === localQ.length);
  return findResonantPastEntries(localQ, null, localSubs, DEFAULT_LOCAL_EMBEDDING_MODEL, signal);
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
      const handle = decodeSegmentVectorHandle(qVec.length, row);
      if (!handle) continue;
      const sim = scoreWithHandle(qVec, handle);
      if (sim < 0.22) continue;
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
  if (!precomputed && text.trim().length < MIN_STORE_TEXT_LENGTH) return;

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
