/**
 * Non-Destructive Re-Embed Library Engine & Multi-Model Vector Storage Manager.
 *
 * When a user switches to a non-Voyage-4 OpenRouter embedding model (e.g.
 * `qwen/qwen3-embedding-8b`, `cohere/embed-5-pro`, `perplexity/pplx-embed-v2-context-9b`,
 * `google/gemini-embedding-2-preview`, `openai/text-embedding-3-large`), this
 * service:
 *   1. Inspects all locally stored text in SQLite (Bible, downloaded Church
 *      Library works, Personal Library, Journal & Diary Media, Highlights)
 *   2. Computes exact remaining chunk counts, estimated tokens, and USD cost
 *      before spending a cent
 *   3. Runs batched (64 chunks/call), resumable embedding into `(id, model_id)`
 *      rows — leaving default `.rvec` files and other models' vectors untouched
 *   4. Pauses cleanly on HTTP 402 (credits exhausted) or user Pause, resuming
 *      only unembedded items next time
 */

import { create } from 'zustand';
import * as FileSystem from 'expo-file-system/legacy';
import {
  buildHighlightEmbedText,
  buildNoteEmbedText,
  estimateTokenCostUsd,
  isVoyage4SharedSpace,
  modelSupportsContextualEmbeddings,
  modelSupportsMultimodalEmbeddings,
  quantizeVectorInt8,
} from '@resonance/core';
import { getDatabase } from '../db/database';
import {
  OpenRouterApiError,
  embedMultimodalViaOpenRouter,
  embedTextsViaOpenRouter,
  getKnownModelPricing,
} from './openrouterClient';
import { createWorkingPhotoDataUri } from '../diary/diaryMediaService';
import { clearHighlightVectors, clearLibraryVectors } from '../embedding/resonanceService';
import {
  acquireBackgroundTask,
  releaseBackgroundTask,
  updateBackgroundTask,
} from '../utils/backgroundKeepAlive';
import { formatShortModelName } from './indexStatusService';

export type ReembedScopeKey =
  | 'bible'
  | 'church'
  | 'personal'
  | 'journal'
  | 'highlights';

export interface ReembedScopeEstimate {
  scope: ReembedScopeKey;
  label: string;
  totalItems: number;
  alreadyEmbedded: number;
  remainingItems: number;
  estimatedTokens: number;
  estimatedCostUsd: number;
}

export interface ReembedPlanEstimate {
  modelId: string;
  isVoyage4ZeroReembed: boolean;
  pricePerMillion: number;
  scopes: ReembedScopeEstimate[];
  totalRemainingItems: number;
  totalEstimatedTokens: number;
  totalEstimatedCostUsd: number;
}

export interface StoredVectorModelStats {
  modelId: string;
  passageVectors: number;
  journalVectors: number;
  highlightVectors: number;
  estimatedBytes: number;
}

interface ReembedStoreState {
  running: boolean;
  paused: boolean;
  targetModelId: string | null;
  currentScopeLabel: string | null;
  completed: number;
  total: number;
  error: string | null;
  startReembed: (
    modelId: string,
    selectedScopes: ReembedScopeKey[]
  ) => Promise<void>;
  resumePendingReembed: () => Promise<void>;
  pauseReembed: () => void;
  clearError: () => void;
}

const BATCH_SIZE = 64;
const CHARS_PER_TOKEN = 4;
const KEY_PENDING_REEMBED = 'openrouter_reembed_pending_job_v1';

let pauseRequested = false;

async function savePendingReembedJob(
  job: { modelId: string; scopes: ReembedScopeKey[] } | null
): Promise<void> {
  const db = getDatabase();
  if (!db) return;
  try {
    if (!job) {
      await db.runAsync(`DELETE FROM app_settings WHERE key = ?;`, [KEY_PENDING_REEMBED]);
    } else {
      await db.runAsync(
        `INSERT INTO app_settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value;`,
        [KEY_PENDING_REEMBED, JSON.stringify(job)]
      );
    }
  } catch {
    // ignore
  }
}

async function readPendingReembedJob(): Promise<{
  modelId: string;
  scopes: ReembedScopeKey[];
} | null> {
  const db = getDatabase();
  if (!db) return null;
  try {
    const row = await db.getFirstAsync<{ value: string }>(
      `SELECT value FROM app_settings WHERE key = ?;`,
      [KEY_PENDING_REEMBED]
    );
    if (!row?.value) return null;
    const parsed = JSON.parse(row.value) as {
      modelId?: string;
      scopes?: ReembedScopeKey[];
    };
    if (
      typeof parsed.modelId === 'string' &&
      parsed.modelId.length > 0 &&
      Array.isArray(parsed.scopes) &&
      parsed.scopes.length > 0
    ) {
      return { modelId: parsed.modelId, scopes: parsed.scopes };
    }
    return null;
  } catch {
    return null;
  }
}

async function runWithTransientRetry<T>(fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (pauseRequested) {
      throw new Error('Paused');
    }
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (
        err instanceof OpenRouterApiError &&
        (err.code === 'insufficient_credits' ||
          err.status === 401 ||
          err.status === 402 ||
          err.status === 400)
      ) {
        throw err;
      }
      if (pauseRequested || attempt + 1 >= maxAttempts) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 1500 * Math.pow(2, attempt)));
    }
  }
  throw lastErr;
}

/**
 * Clean up any pre-fix corrupted rows where a >512d OpenRouter vector was
 * truncated to 512 bytes while storing `dim = 1024+`. Safe & idempotent.
 */
export async function purgeTruncatedVectors(modelId?: string): Promise<number> {
  const db = getDatabase();
  if (!db) return 0;
  let purged = 0;
  const whereClause = modelId
    ? `WHERE model_id = ? AND vector_int8 IS NOT NULL AND dim > 0 AND LENGTH(vector_int8) < dim`
    : `WHERE vector_int8 IS NOT NULL AND dim > 0 AND LENGTH(vector_int8) < dim`;
  const params = modelId ? [modelId] : [];
  for (const table of ['passage_vectors', 'journal_segment_vectors', 'highlight_vectors'] as const) {
    try {
      const res = await db.runAsync(`DELETE FROM ${table} ${whereClause};`, params);
      purged += res.changes ?? 0;
    } catch {
      // Table may not exist pre-v5
    }
  }
  if (purged > 0) {
    clearLibraryVectors();
    clearHighlightVectors();
  }
  return purged;
}

export async function estimateReembedPlan(
  modelId: string
): Promise<ReembedPlanEstimate> {
  const pricing = getKnownModelPricing(modelId);
  const isVoyage4 = isVoyage4SharedSpace(modelId);
  const db = getDatabase();
  if (!db) {
    return {
      modelId,
      isVoyage4ZeroReembed: isVoyage4,
      pricePerMillion: pricing.prompt,
      scopes: [],
      totalRemainingItems: 0,
      totalEstimatedTokens: 0,
      totalEstimatedCostUsd: 0,
    };
  }

  // Self-heal any truncated >512d vectors before computing remaining counts
  await purgeTruncatedVectors(modelId);

  const scopes: ReembedScopeEstimate[] = [];

  // 1. Bible (WEB passages)
  const bibleStats = await db
    .getFirstAsync<{ total: number; chars: number | null; done: number }>(
      `SELECT
         COUNT(*) AS total,
         SUM(LENGTH(p.text)) AS chars,
         SUM(CASE WHEN pv.passage_id IS NOT NULL THEN 1 ELSE 0 END) AS done
       FROM passages p
       LEFT JOIN passage_vectors pv
         ON pv.passage_id = p.id AND pv.model_id = ?
       WHERE p.translation = 'WEB';`,
      [modelId]
    )
    .catch(() => null);
  const bibleTotal = bibleStats?.total ?? 0;
  const bibleDone = bibleStats?.done ?? 0;
  const bibleRem = Math.max(0, bibleTotal - bibleDone);
  const bibleAvgChars = bibleTotal > 0 ? (bibleStats?.chars ?? bibleTotal * 120) / bibleTotal : 120;
  const bibleTokens = Math.round((bibleRem * bibleAvgChars) / CHARS_PER_TOKEN);
  scopes.push({
    scope: 'bible',
    label: 'Scripture (WEB Bible)',
    totalItems: bibleTotal,
    alreadyEmbedded: bibleDone,
    remainingItems: bibleRem,
    estimatedTokens: bibleTokens,
    estimatedCostUsd: estimateTokenCostUsd(bibleTokens, pricing.prompt),
  });

  // 2. Downloaded Church Library works (non-Bible, non-Personal)
  const churchStats = await db
    .getFirstAsync<{ total: number; chars: number | null; done: number }>(
      `SELECT
         COUNT(*) AS total,
         SUM(LENGTH(p.text)) AS chars,
         SUM(CASE WHEN pv.passage_id IS NOT NULL THEN 1 ELSE 0 END) AS done
       FROM passages p
       LEFT JOIN personal_books pb ON pb.book_id = p.book_id
       LEFT JOIN passage_vectors pv
         ON pv.passage_id = p.id AND pv.model_id = ?
       WHERE p.translation IS NULL AND pb.book_id IS NULL;`,
      [modelId]
    )
    .catch(() => null);
  const churchTotal = churchStats?.total ?? 0;
  const churchDone = churchStats?.done ?? 0;
  const churchRem = Math.max(0, churchTotal - churchDone);
  const churchAvgChars = churchTotal > 0 ? (churchStats?.chars ?? churchTotal * 350) / churchTotal : 350;
  const churchTokens = Math.round((churchRem * churchAvgChars) / CHARS_PER_TOKEN);
  scopes.push({
    scope: 'church',
    label: 'Downloaded Church Library',
    totalItems: churchTotal,
    alreadyEmbedded: churchDone,
    remainingItems: churchRem,
    estimatedTokens: churchTokens,
    estimatedCostUsd: estimateTokenCostUsd(churchTokens, pricing.prompt),
  });

  // 3. Personal Library books
  const personalStats = await db
    .getFirstAsync<{ total: number; chars: number | null; done: number }>(
      `SELECT
         COUNT(*) AS total,
         SUM(LENGTH(p.text)) AS chars,
         SUM(CASE WHEN pv.passage_id IS NOT NULL THEN 1 ELSE 0 END) AS done
       FROM passages p
       JOIN personal_books pb ON pb.book_id = p.book_id
       LEFT JOIN passage_vectors pv
         ON pv.passage_id = p.id AND pv.model_id = ?
       WHERE pb.ocr_required = 0;`,
      [modelId]
    )
    .catch(() => null);
  const persTotal = personalStats?.total ?? 0;
  const persDone = personalStats?.done ?? 0;
  const persRem = Math.max(0, persTotal - persDone);
  const persAvgChars = persTotal > 0 ? (personalStats?.chars ?? persTotal * 400) / persTotal : 400;
  const persTokens = Math.round((persRem * persAvgChars) / CHARS_PER_TOKEN);
  scopes.push({
    scope: 'personal',
    label: 'Personal Library',
    totalItems: persTotal,
    alreadyEmbedded: persDone,
    remainingItems: persRem,
    estimatedTokens: persTokens,
    estimatedCostUsd: estimateTokenCostUsd(persTokens, pricing.prompt),
  });

  // 4. Journal & Life Diary segments (includes raw photos for multimodal models)
  const supportsMultimodal = modelSupportsMultimodalEmbeddings(modelId);
  const journalStats = await db
    .getFirstAsync<{ total: number; chars: number | null; done: number }>(
      supportsMultimodal
        ? `SELECT
             COUNT(DISTINCT js.id) AS total,
             SUM(LENGTH(COALESCE(js.text, ''))) AS chars,
             COUNT(DISTINCT CASE WHEN jsv.segment_id IS NOT NULL THEN js.id END) AS done
           FROM journal_segments js
           LEFT JOIN diary_media dm ON dm.segment_id = js.id AND dm.kind = 'photo'
           LEFT JOIN journal_segment_vectors jsv
             ON jsv.segment_id = js.id AND jsv.model_id = ?
           WHERE js.segment_type IN ('text', 'voice', 'photo', 'video')
             AND (LENGTH(TRIM(COALESCE(js.text, ''))) >= 12 OR dm.id IS NOT NULL);`
        : `SELECT
             COUNT(*) AS total,
             SUM(LENGTH(COALESCE(js.text, ''))) AS chars,
             SUM(CASE WHEN jsv.segment_id IS NOT NULL THEN 1 ELSE 0 END) AS done
           FROM journal_segments js
           LEFT JOIN journal_segment_vectors jsv
             ON jsv.segment_id = js.id AND jsv.model_id = ?
           WHERE js.segment_type IN ('text', 'voice', 'photo', 'video')
             AND LENGTH(TRIM(COALESCE(js.text, ''))) >= 12;`,
      [modelId]
    )
    .catch(() => null);
  const jTotal = journalStats?.total ?? 0;
  const jDone = journalStats?.done ?? 0;
  const jRem = Math.max(0, jTotal - jDone);
  const jAvgChars = jTotal > 0 ? (journalStats?.chars ?? jTotal * 220) / jTotal : 220;
  const jTokens = Math.round((jRem * jAvgChars) / CHARS_PER_TOKEN);
  scopes.push({
    scope: 'journal',
    label: supportsMultimodal
      ? 'Journal, Photos & Diary Memories'
      : 'Journal & Diary Memories',
    totalItems: jTotal,
    alreadyEmbedded: jDone,
    remainingItems: jRem,
    estimatedTokens: jTokens,
    estimatedCostUsd: estimateTokenCostUsd(jTokens, pricing.prompt),
  });

  // 5. Highlights & margin notes
  const hlStats = await db
    .getFirstAsync<{ total: number; done: number }>(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN hv.highlight_id IS NOT NULL THEN 1 ELSE 0 END) AS done
       FROM highlights h
       LEFT JOIN highlight_vectors hv
         ON hv.highlight_id = h.id AND hv.kind = 'highlight' AND hv.model_id = ?
       WHERE LENGTH(TRIM(COALESCE(h.selected_text, ''))) >= 4;`,
      [modelId]
    )
    .catch(() => null);
  const hlTotal = hlStats?.total ?? 0;
  const hlDone = hlStats?.done ?? 0;
  const hlRem = Math.max(0, hlTotal - hlDone);
  const hlTokens = hlRem * 60;
  scopes.push({
    scope: 'highlights',
    label: 'Highlights & Notes',
    totalItems: hlTotal,
    alreadyEmbedded: hlDone,
    remainingItems: hlRem,
    estimatedTokens: hlTokens,
    estimatedCostUsd: estimateTokenCostUsd(hlTokens, pricing.prompt),
  });

  const totalRemainingItems = scopes.reduce((s, x) => s + x.remainingItems, 0);
  const totalEstimatedTokens = scopes.reduce((s, x) => s + x.estimatedTokens, 0);
  const totalEstimatedCostUsd = estimateTokenCostUsd(
    totalEstimatedTokens,
    pricing.prompt
  );

  return {
    modelId,
    isVoyage4ZeroReembed: isVoyage4,
    pricePerMillion: pricing.prompt,
    scopes,
    totalRemainingItems,
    totalEstimatedTokens,
    totalEstimatedCostUsd,
  };
}

/**
 * Re-embed a single book (e.g. a newly downloaded Church Library work or
 * newly imported Personal Library book) into a specific OpenRouter model.
 */
export async function embedBookPassagesWithOpenRouter(
  bookId: string,
  modelId: string,
  onProgress?: (done: number, total: number) => void
): Promise<number> {
  const db = getDatabase();
  if (!db) return 0;

  const rows = await db.getAllAsync<{
    id: number;
    text: string;
    division: string | null;
    title: string | null;
    author: string | null;
  }>(
    `SELECT p.id, p.text, p.division, b.title, b.author
     FROM passages p
     LEFT JOIN books b ON b.id = p.book_id
     LEFT JOIN passage_vectors pv
       ON pv.passage_id = p.id AND pv.model_id = ?
     WHERE p.book_id = ? AND pv.passage_id IS NULL
     ORDER BY p.id;`,
    [modelId, bookId]
  );

  if (rows.length === 0) return 0;

  const contextual = modelSupportsContextualEmbeddings(modelId);
  let embedded = 0;

  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const batch = rows.slice(i, i + BATCH_SIZE);
    const texts = batch.map((r) => {
      const ctx = [r.title, r.author, r.division].filter(Boolean).join(' · ');
      return ctx ? `[${ctx}]\n${r.text}` : r.text;
    });
    const vecs = await embedTextsViaOpenRouter(texts, {
      modelId,
      inputType: 'document',
      contextualDocumentChunks: contextual,
    });
    const ts = Date.now();
    for (let j = 0; j < Math.min(batch.length, vecs.length); j++) {
      const vec = vecs[j];
      if (!vec || vec.length === 0) continue;
      const { quantized, scale } = quantizeVectorInt8(vec, vec.length);
      const blob = new Uint8Array(
        quantized.buffer,
        quantized.byteOffset,
        quantized.byteLength
      );
      await db.runAsync(
        `INSERT OR REPLACE INTO passage_vectors
           (passage_id, book_id, model_id, dim, scale, vector_int8, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?);`,
        [batch[j].id, bookId, modelId, vec.length, scale, blob, ts]
      );
      embedded++;
    }
    onProgress?.(embedded, rows.length);
  }

  if (embedded > 0) {
    clearLibraryVectors();
  }
  return embedded;
}

export const useReembedStore = create<ReembedStoreState>((set, get) => ({
  running: false,
  paused: false,
  targetModelId: null,
  currentScopeLabel: null,
  completed: 0,
  total: 0,
  error: null,

  pauseReembed() {
    pauseRequested = true;
    void savePendingReembedJob(null);
    set({ paused: true });
  },

  clearError() {
    set({ error: null });
  },

  async resumePendingReembed() {
    if (get().running) return;
    const pending = await readPendingReembedJob();
    if (!pending) return;
    await get().startReembed(pending.modelId, pending.scopes);
  },

  async startReembed(modelId: string, selectedScopes: ReembedScopeKey[]) {
    if (get().running) return;
    const db = getDatabase();
    if (!db) return;

    pauseRequested = false;
    const plan = await estimateReembedPlan(modelId);
    const chosen = plan.scopes.filter(
      (s) => selectedScopes.includes(s.scope) && s.remainingItems > 0
    );
    const grandTotal = chosen.reduce((sum, s) => sum + s.remainingItems, 0);

    if (grandTotal === 0) {
      await savePendingReembedJob(null);
      set({
        running: false,
        paused: false,
        targetModelId: modelId,
        currentScopeLabel: null,
        completed: 0,
        total: 0,
        error: null,
      });
      return;
    }

    const shortModel = formatShortModelName(modelId);
    await savePendingReembedJob({ modelId, scopes: selectedScopes });
    await acquireBackgroundTask('library_reembed', {
      title: `Re-embedding · ${chosen[0]?.label ?? 'Library'}`,
      text: `0 / ${grandTotal} items (0%) · ${shortModel}`,
      progress: 0,
      max: grandTotal,
    });

    set({
      running: true,
      paused: false,
      targetModelId: modelId,
      currentScopeLabel: chosen[0]?.label ?? null,
      completed: 0,
      total: grandTotal,
      error: null,
    });

    let completed = 0;
    const pushProgress = (scopeLabel: string) => {
      const done = Math.min(completed, grandTotal);
      const pct = Math.min(100, Math.round((done / Math.max(1, grandTotal)) * 100));
      set({ completed: done, currentScopeLabel: scopeLabel });
      updateBackgroundTask('library_reembed', {
        title: `Re-embedding · ${scopeLabel}`,
        text: `${done} / ${grandTotal} items (${pct}%) · ${shortModel}`,
        progress: done,
        max: grandTotal,
      });
    };

    try {
      const contextual = modelSupportsContextualEmbeddings(modelId);

      // Helper for passage-backed scopes (bible, church, personal)
      const runPassageScope = async (
        label: string,
        whereSql: string
      ): Promise<void> => {
        pushProgress(label);
        while (!pauseRequested) {
          const rows = await db.getAllAsync<{
            id: number;
            book_id: string;
            text: string;
            division: string | null;
            title: string | null;
            author: string | null;
          }>(
            `SELECT p.id, p.book_id, p.text, p.division, b.title, b.author
             FROM passages p
             LEFT JOIN books b ON b.id = p.book_id
             LEFT JOIN personal_books pb ON pb.book_id = p.book_id
             LEFT JOIN passage_vectors pv
               ON pv.passage_id = p.id AND pv.model_id = ?
             WHERE ${whereSql} AND pv.passage_id IS NULL
             ORDER BY p.book_id, p.id
             LIMIT ?;`,
            [modelId, BATCH_SIZE]
          );
          if (rows.length === 0) break;

          const texts = rows.map((r) => {
            const ctx = [r.title, r.author, r.division].filter(Boolean).join(' · ');
            return ctx ? `[${ctx}]\n${r.text}` : r.text;
          });
          const vecs = await runWithTransientRetry(() =>
            embedTextsViaOpenRouter(texts, {
              modelId,
              inputType: 'document',
              contextualDocumentChunks: contextual,
            })
          );
          const ts = Date.now();
          for (let j = 0; j < Math.min(rows.length, vecs.length); j++) {
            const vec = vecs[j];
            if (!vec || vec.length === 0) continue;
            const { quantized, scale } = quantizeVectorInt8(vec, vec.length);
            const blob = new Uint8Array(
              quantized.buffer,
              quantized.byteOffset,
              quantized.byteLength
            );
            await db.runAsync(
              `INSERT OR REPLACE INTO passage_vectors
                 (passage_id, book_id, model_id, dim, scale, vector_int8, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?);`,
              [rows[j].id, rows[j].book_id, modelId, vec.length, scale, blob, ts]
            );
            completed++;
          }
          pushProgress(label);
        }
      };

      if (selectedScopes.includes('bible') && !pauseRequested) {
        await runPassageScope('Scripture (WEB Bible)', `p.translation = 'WEB'`);
      }

      if (selectedScopes.includes('church') && !pauseRequested) {
        await runPassageScope(
          'Downloaded Church Library',
          `p.translation IS NULL AND pb.book_id IS NULL`
        );
      }

      if (selectedScopes.includes('personal') && !pauseRequested) {
        await runPassageScope(
          'Personal Library',
          `pb.book_id IS NOT NULL AND pb.ocr_required = 0`
        );
      }

      if (selectedScopes.includes('journal') && !pauseRequested) {
        const multimodal = modelSupportsMultimodalEmbeddings(modelId);
        const journalLabel = multimodal
          ? 'Journal, Photos & Diary Memories'
          : 'Journal & Diary Memories';
        pushProgress(journalLabel);
        const skippedSegmentIds = new Set<string>();

        while (!pauseRequested) {
          const rows = await db.getAllAsync<{
            id: string;
            text: string | null;
            photo_uri: string | null;
            thumb_uri: string | null;
          }>(
            multimodal
              ? `SELECT js.id, js.text, dm.local_uri AS photo_uri, dm.thumb_uri AS thumb_uri
                 FROM journal_segments js
                 LEFT JOIN diary_media dm ON dm.segment_id = js.id AND dm.kind = 'photo'
                 LEFT JOIN journal_segment_vectors jsv
                   ON jsv.segment_id = js.id AND jsv.model_id = ?
                 WHERE js.segment_type IN ('text', 'voice', 'photo', 'video')
                   AND (LENGTH(TRIM(COALESCE(js.text, ''))) >= 12 OR dm.id IS NOT NULL)
                   AND jsv.segment_id IS NULL
                 GROUP BY js.id
                 ORDER BY js.created_at DESC
                 LIMIT ?;`
              : `SELECT js.id, js.text, NULL AS photo_uri, NULL AS thumb_uri
                 FROM journal_segments js
                 LEFT JOIN journal_segment_vectors jsv
                   ON jsv.segment_id = js.id AND jsv.model_id = ?
                 WHERE js.segment_type IN ('text', 'voice', 'photo', 'video')
                   AND LENGTH(TRIM(COALESCE(js.text, ''))) >= 12
                   AND jsv.segment_id IS NULL
                 ORDER BY js.created_at DESC
                 LIMIT ?;`,
            [modelId, BATCH_SIZE]
          );

          const batchRows = rows.filter((r) => !skippedSegmentIds.has(r.id));
          if (batchRows.length === 0) break;

          const textFallbackRows: Array<{ id: string; text: string }> = [];
          let batchSaved = 0;

          const persistJournalVec = async (segId: string, vec: Float32Array) => {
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
              [segId, modelId, vec.length, scale, qBlob, Date.now()]
            );
            completed++;
            batchSaved++;
          };

          for (const row of batchRows) {
            if (pauseRequested) break;
            const trimmedText = (row.text ?? '').trim();
            const candidateUri = multimodal ? row.photo_uri || row.thumb_uri : null;

            if (multimodal && candidateUri) {
              let embeddedPhoto = false;
              try {
                const info = await FileSystem.getInfoAsync(candidateUri);
                if (info.exists) {
                  const imageDataUri = await createWorkingPhotoDataUri(candidateUri, 1024);
                  const vec = await runWithTransientRetry(() =>
                    embedMultimodalViaOpenRouter({
                      imageDataUri,
                      text: trimmedText || null,
                      modelId,
                    })
                  );
                  if (vec && vec.length > 0) {
                    await persistJournalVec(row.id, vec);
                    embeddedPhoto = true;
                  }
                }
              } catch (err) {
                if (err instanceof OpenRouterApiError && (err.status === 401 || err.status === 402)) {
                  throw err;
                }
                // Fall back to text embedding below if local photo is unreadable
              }
              if (embeddedPhoto) {
                pushProgress(journalLabel);
                continue;
              }
            }

            if (trimmedText.length >= 4) {
              textFallbackRows.push({ id: row.id, text: trimmedText });
            } else {
              // Unreadable photo with no searchable text — skip so loop advances cleanly
              skippedSegmentIds.add(row.id);
            }
          }

          if (textFallbackRows.length > 0 && !pauseRequested) {
            const vecs = await runWithTransientRetry(() =>
              embedTextsViaOpenRouter(
                textFallbackRows.map((r) => r.text),
                { modelId, inputType: 'query' }
              )
            );
            for (let j = 0; j < Math.min(textFallbackRows.length, vecs.length); j++) {
              const vec = vecs[j];
              if (!vec || vec.length === 0) {
                skippedSegmentIds.add(textFallbackRows[j].id);
                continue;
              }
              await persistJournalVec(textFallbackRows[j].id, vec);
            }
          }

          pushProgress(journalLabel);
          if (batchSaved === 0 && skippedSegmentIds.size >= rows.length) break;
        }
      }

      if (selectedScopes.includes('highlights') && !pauseRequested) {
        const hlLabel = 'Highlights & Notes';
        pushProgress(hlLabel);
        while (!pauseRequested) {
          const rows = await db.getAllAsync<{
            id: string;
            verse_ref: string;
            selected_text: string | null;
            note_text: string | null;
            tags_json: string | null;
          }>(
            `SELECT h.id, h.verse_ref, h.selected_text, h.note_text, h.tags_json
             FROM highlights h
             LEFT JOIN highlight_vectors hv
               ON hv.highlight_id = h.id AND hv.kind = 'highlight' AND hv.model_id = ?
             WHERE LENGTH(TRIM(COALESCE(h.selected_text, ''))) >= 4
               AND hv.highlight_id IS NULL
             LIMIT ?;`,
            [modelId, BATCH_SIZE]
          );
          if (rows.length === 0) break;

          const prompts = rows.map((r) => {
            let tags: string[] = [];
            try {
              tags = r.tags_json ? (JSON.parse(r.tags_json) as string[]) : [];
            } catch {
              tags = [];
            }
            return buildHighlightEmbedText({
              sourceLabel: r.verse_ref,
              verseRef: r.verse_ref,
              selectedText: r.selected_text ?? r.verse_ref,
              tags,
            });
          });
          const vecs = await runWithTransientRetry(() =>
            embedTextsViaOpenRouter(prompts, {
              modelId,
              inputType: 'document',
            })
          );
          const ts = Date.now();
          for (let j = 0; j < Math.min(rows.length, vecs.length); j++) {
            const vec = vecs[j];
            if (!vec || vec.length === 0) continue;
            const { quantized, scale } = quantizeVectorInt8(vec, vec.length);
            const blob = new Uint8Array(
              quantized.buffer,
              quantized.byteOffset,
              quantized.byteLength
            );
            const vecId = `${rows[j].id}:highlight:${modelId}`;
            await db.runAsync(
              `INSERT OR REPLACE INTO highlight_vectors
                 (id, highlight_id, kind, model_id, dim, scale, vector_int8, source_label, updated_at)
               VALUES (?, ?, 'highlight', ?, ?, ?, ?, ?, ?);`,
              [vecId, rows[j].id, modelId, vec.length, scale, blob, rows[j].verse_ref, ts]
            );
            // Also embed note if present
            if (rows[j].note_text && rows[j].note_text!.trim().length >= 3) {
              const notePrompt = buildNoteEmbedText({
                sourceLabel: rows[j].verse_ref,
                verseRef: rows[j].verse_ref,
                selectedText: rows[j].selected_text ?? '',
                noteText: rows[j].note_text!,
              });
              const [noteVec] = await runWithTransientRetry(() =>
                embedTextsViaOpenRouter([notePrompt], {
                  modelId,
                  inputType: 'document',
                })
              );
              if (noteVec && noteVec.length > 0) {
                const nq = quantizeVectorInt8(noteVec, noteVec.length);
                const nBlob = new Uint8Array(
                  nq.quantized.buffer,
                  nq.quantized.byteOffset,
                  nq.quantized.byteLength
                );
                await db.runAsync(
                  `INSERT OR REPLACE INTO highlight_vectors
                     (id, highlight_id, kind, model_id, dim, scale, vector_int8, source_label, updated_at)
                   VALUES (?, ?, 'note', ?, ?, ?, ?, ?, ?);`,
                  [
                    `${rows[j].id}:note:${modelId}`,
                    rows[j].id,
                    modelId,
                    noteVec.length,
                    nq.scale,
                    nBlob,
                    rows[j].verse_ref,
                    ts,
                  ]
                );
              }
            }
            completed++;
          }
          pushProgress(hlLabel);
        }
      }

      clearLibraryVectors();
      clearHighlightVectors();
      await savePendingReembedJob(null);

      set({
        running: false,
        paused: pauseRequested,
        currentScopeLabel: null,
        completed: Math.min(completed, grandTotal),
      });
    } catch (err) {
      clearLibraryVectors();
      clearHighlightVectors();
      const isFatalAuthOrCredits =
        err instanceof OpenRouterApiError &&
        (err.code === 'insufficient_credits' || err.status === 401 || err.status === 402);
      if (pauseRequested || isFatalAuthOrCredits) {
        await savePendingReembedJob(null);
      }
      const msg =
        err instanceof OpenRouterApiError && err.code === 'insufficient_credits'
          ? 'Paused — OpenRouter credits exhausted. Top up credits and resume.'
          : err instanceof Error
            ? err.message
            : 'Re-embedding failed.';
      set({
        running: false,
        paused: true,
        error: pauseRequested ? null : msg,
      });
    } finally {
      void releaseBackgroundTask('library_reembed');
    }
  },
}));

// ── Multi-Model Vector Storage Manager ──────────────────────────────────────

export async function listStoredVectorModels(): Promise<StoredVectorModelStats[]> {
  const db = getDatabase();
  if (!db) return [];

  const map = new Map<string, StoredVectorModelStats>();
  const ensure = (id: string): StoredVectorModelStats => {
    let entry = map.get(id);
    if (!entry) {
      entry = {
        modelId: id,
        passageVectors: 0,
        journalVectors: 0,
        highlightVectors: 0,
        estimatedBytes: 0,
      };
      map.set(id, entry);
    }
    return entry;
  };

  try {
    const pvRows = await db.getAllAsync<{
      model_id: string;
      cnt: number;
      bytes: number | null;
    }>(
      `SELECT model_id, COUNT(*) AS cnt, SUM(LENGTH(vector_int8)) AS bytes
       FROM passage_vectors GROUP BY model_id;`
    );
    for (const r of pvRows) {
      const e = ensure(r.model_id);
      e.passageVectors = r.cnt;
      e.estimatedBytes += r.bytes ?? 0;
    }

    const jvRows = await db.getAllAsync<{
      model_id: string;
      cnt: number;
      bytes: number | null;
    }>(
      `SELECT model_id, COUNT(*) AS cnt,
              SUM(COALESCE(LENGTH(vector_int8), LENGTH(vector_blob), 0)) AS bytes
       FROM journal_segment_vectors GROUP BY model_id;`
    );
    for (const r of jvRows) {
      const e = ensure(r.model_id);
      e.journalVectors = r.cnt;
      e.estimatedBytes += r.bytes ?? 0;
    }

    const hvRows = await db.getAllAsync<{
      model_id: string;
      cnt: number;
      bytes: number | null;
    }>(
      `SELECT model_id, COUNT(*) AS cnt, SUM(LENGTH(vector_int8)) AS bytes
       FROM highlight_vectors GROUP BY model_id;`
    );
    for (const r of hvRows) {
      const e = ensure(r.model_id);
      e.highlightVectors = r.cnt;
      e.estimatedBytes += r.bytes ?? 0;
    }
  } catch {
    // ignore pre-migration
  }

  return Array.from(map.values()).sort(
    (a, b) => b.estimatedBytes - a.estimatedBytes
  );
}

export async function deleteVectorsForModel(modelId: string): Promise<void> {
  const db = getDatabase();
  if (!db) return;
  await db.runAsync(`DELETE FROM passage_vectors WHERE model_id = ?;`, [modelId]);
  await db.runAsync(`DELETE FROM journal_segment_vectors WHERE model_id = ?;`, [modelId]);
  await db.runAsync(`DELETE FROM highlight_vectors WHERE model_id = ?;`, [modelId]);
  clearLibraryVectors();
  clearHighlightVectors();
}
