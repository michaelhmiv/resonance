/**
 * Highlight & Margin Note Embedding Service (Mobile, 100% on-device).
 *
 * Closes the loop between reading annotations and Resonance's semantic vector
 * space:
 *   1. Upserts durable `resonance_nodes` & `resonance_events` (`highlight` / `note`)
 *   2. Embeds contextualized highlight phrases & user margin notes via
 *      Voyage-4-Nano INT8 (512d)
 *   3. Quantizes to int8 and persists in `highlight_vectors`
 *   4. Refreshes the in-memory highlight vector matrix in `resonanceService.ts`
 *   5. Lazily backfills any unembedded highlights once the offline engine is ready
 */

import {
  DEFAULT_LOCAL_EMBEDDING_MODEL,
  VOYAGE4_SHARED_SPACE_MODELS,
  buildHighlightEmbedText,
  buildNoteEmbedText,
  isVoyage4SharedSpace,
  quantizeVectorInt8,
  type Highlight,
} from '@resonance/core';
import { getDatabase } from '../db/database';
import {
  deleteHighlightVectorKind,
  getAllFullHighlights,
  saveHighlightVectorInt8,
} from '../db/queries/readingQueries';
import {
  appendOfflineEvent,
  markOfflineNodeDeleted,
  upsertOfflineSourceNode,
} from './offlineAdaptiveStore';
import {
  embedPassageWithModel,
  embedTextLocalOnly,
  ensureEmbeddingReady,
  isEmbeddingReady,
  isLocalEmbedderAvailable,
} from './embeddingService';
import { getQuietWindowRemainingMs } from '../utils/foregroundScheduler';
import { clearHighlightVectors } from './resonanceService';

let backfillRunning = false;
let activeBackfillRunId = 0;

/** Cancel any in-flight highlight vector backfill (e.g., when app backgrounds). */
export function cancelHighlightBackfill(): void {
  activeBackfillRunId += 1;
}

export interface EmbedHighlightContext {
  contextText?: string | null;
  sourceLabel?: string | null;
}

/**
 * Quietly mirror a highlight or margin note into the local 512d Voyage-4-Nano
 * space when the primary vector was stored in a non-Voyage cloud space (e.g.
 * `google/gemini-embedding-2`). Keeps offline search & echoes 100% redundant.
 */
async function mirrorHighlightVectorLocally(params: {
  highlightId: string;
  kind: 'highlight' | 'note';
  prompt: string;
  sourceLabel: string;
}): Promise<void> {
  if (!isLocalEmbedderAvailable()) return;
  try {
    const localVec = await embedTextLocalOnly(params.prompt, 'document');
    if (!localVec || localVec.length === 0) return;
    const { quantized, scale } = quantizeVectorInt8(localVec, localVec.length);
    await saveHighlightVectorInt8({
      highlightId: params.highlightId,
      kind: params.kind,
      modelId: DEFAULT_LOCAL_EMBEDDING_MODEL,
      dim: localVec.length,
      scale,
      quantized,
      sourceLabel: params.sourceLabel,
    });
    clearHighlightVectors();
  } catch {
    // Non-fatal background redundancy
  }
}

/**
 * Index a newly created or updated highlight (and optional margin note) into
 * both the adaptive node/event log and `highlight_vectors` (active cloud model
 * + automatic local Voyage-4-Nano offline redundancy).
 * Runs asynchronously without blocking the reader UI.
 */
export async function syncHighlightToResonance(
  highlight: Highlight,
  eventKind: 'created' | 'updated',
  extra?: EmbedHighlightContext
): Promise<void> {
  const sourceLabel = extra?.sourceLabel?.trim() || highlight.verse_ref;
  const selectedText = (highlight.selected_text ?? '').trim();
  const noteText = (highlight.note_text ?? '').trim();

  // 1. Always record durable adaptive nodes & events (even before models download)
  try {
    const hlBody = buildHighlightEmbedText({
      sourceLabel,
      verseRef: highlight.verse_ref,
      selectedText: selectedText || highlight.verse_ref,
      contextText: extra?.contextText,
      tags: highlight.tags,
    });
    const hlNode = await upsertOfflineSourceNode({
      nodeType: 'highlight',
      sourceTable: 'highlights',
      sourceId: highlight.id,
      title: sourceLabel,
      bodyText: hlBody,
      metadata: {
        verse_ref: highlight.verse_ref,
        book_id: highlight.book_id ?? null,
        chapter_id: highlight.chapter_id ?? null,
        color: highlight.color,
        tags: highlight.tags ?? [],
      },
    });
    await appendOfflineEvent({
      eventType: eventKind === 'created' ? 'highlight.created' : 'highlight.updated',
      sourceNodeId: hlNode?.id ?? null,
      sourceType: 'highlight',
      sourceId: highlight.id,
      payload: {
        verseRef: highlight.verse_ref,
        bookId: highlight.book_id ?? null,
        hasNote: noteText.length > 0,
        tags: highlight.tags ?? [],
      },
    });

    if (noteText.length >= 3) {
      const noteBody = buildNoteEmbedText({
        sourceLabel,
        verseRef: highlight.verse_ref,
        selectedText,
        noteText,
        tags: highlight.tags,
      });
      const noteNode = await upsertOfflineSourceNode({
        nodeType: 'note',
        sourceTable: 'highlights',
        sourceId: `${highlight.id}:note`,
        title: `Note on ${sourceLabel}`,
        bodyText: noteBody,
        metadata: {
          highlight_id: highlight.id,
          verse_ref: highlight.verse_ref,
          book_id: highlight.book_id ?? null,
        },
      });
      await appendOfflineEvent({
        eventType: 'note.updated',
        sourceNodeId: noteNode?.id ?? null,
        sourceType: 'note',
        sourceId: `${highlight.id}:note`,
        payload: { highlightId: highlight.id, verseRef: highlight.verse_ref },
      });
    } else {
      await markOfflineNodeDeleted('note', `${highlight.id}:note`).catch(() => {});
      await deleteHighlightVectorKind(highlight.id, 'note');
    }
  } catch {
    // Non-fatal: never interrupt the reader UX
  }

  // 2. Embed immediately via OpenRouter (if active) or on-device Voyage-4-Nano
  if (!(await ensureEmbeddingReady('journal'))) return;

  try {
    let changed = false;

    if (selectedText.length >= 4) {
      const hlPrompt = buildHighlightEmbedText({
        sourceLabel,
        verseRef: highlight.verse_ref,
        selectedText,
        contextText: extra?.contextText,
        tags: highlight.tags,
      });
      const res = await embedPassageWithModel(hlPrompt, null, 'journal');
      if (res.vector && res.vector.length > 0) {
        const { quantized, scale } = quantizeVectorInt8(res.vector, res.vector.length);
        await saveHighlightVectorInt8({
          highlightId: highlight.id,
          kind: 'highlight',
          modelId: res.modelId,
          dim: res.vector.length,
          scale,
          quantized,
          sourceLabel,
        });
        changed = true;
        if (!isVoyage4SharedSpace(res.modelId) && isLocalEmbedderAvailable()) {
          void mirrorHighlightVectorLocally({
            highlightId: highlight.id,
            kind: 'highlight',
            prompt: hlPrompt,
            sourceLabel,
          });
        }
      }
    }

    if (noteText.length >= 3) {
      const notePrompt = buildNoteEmbedText({
        sourceLabel,
        verseRef: highlight.verse_ref,
        selectedText,
        noteText,
        tags: highlight.tags,
      });
      const noteRes = await embedPassageWithModel(notePrompt, null, 'journal');
      if (noteRes.vector && noteRes.vector.length > 0) {
        const { quantized, scale } = quantizeVectorInt8(noteRes.vector, noteRes.vector.length);
        await saveHighlightVectorInt8({
          highlightId: highlight.id,
          kind: 'note',
          modelId: noteRes.modelId,
          dim: noteRes.vector.length,
          scale,
          quantized,
          sourceLabel,
        });
        changed = true;
        if (!isVoyage4SharedSpace(noteRes.modelId) && isLocalEmbedderAvailable()) {
          void mirrorHighlightVectorLocally({
            highlightId: highlight.id,
            kind: 'note',
            prompt: notePrompt,
            sourceLabel,
          });
        }
      }
    }

    if (changed) {
      clearHighlightVectors();
    }
  } catch {
    // Non-fatal; backfill will retry when model is idle
  }
}

/** Remove highlight & note nodes + vectors from Resonance when deleted. */
export async function removeHighlightFromResonance(highlightId: string): Promise<void> {
  try {
    await deleteHighlightVectorKind(highlightId);
    const hlNode = await markOfflineNodeDeleted('highlight', highlightId).catch(() => null);
    await markOfflineNodeDeleted('note', `${highlightId}:note`).catch(() => null);
    await appendOfflineEvent({
      eventType: 'highlight.deleted',
      sourceNodeId: hlNode?.id ?? null,
      sourceType: 'highlight',
      sourceId: highlightId,
      payload: {},
    });
    clearHighlightVectors();
  } catch {
    // non-fatal
  }
}

/**
 * Lazily embed any highlights or margin notes that are missing vectors in the
 * currently active embedding space (including items saved while offline).
 * Safe to call repeatedly.
 */
export async function backfillUnembeddedHighlights(
  limit = 40,
  options?: { signal?: AbortSignal }
): Promise<number> {
  if (backfillRunning || options?.signal?.aborted) return 0;
  const db = getDatabase();
  if (!db) return 0;

  backfillRunning = true;
  const runId = ++activeBackfillRunId;
  const isCancelled = () =>
    activeBackfillRunId !== runId || Boolean(options?.signal?.aborted);
  let embedded = 0;
  try {
    const { getActiveEmbeddingModelId, isOpenRouterEnabledForFeature } = await import(
      '../openrouter/openrouterStore'
    );
    const activeModel = getActiveEmbeddingModelId('journal');
    const compatIds = isVoyage4SharedSpace(activeModel)
      ? [...VOYAGE4_SHARED_SPACE_MODELS]
      : [activeModel];
    const placeholders = compatIds.map(() => '?').join(',');

    const existingRows = await db
      .getAllAsync<{ highlight_id: string }>(
        `SELECT DISTINCT highlight_id FROM highlight_vectors WHERE model_id IN (${placeholders});`,
        compatIds
      )
      .catch(() => [] as Array<{ highlight_id: string }>);
    if (isCancelled()) return 0;
    const indexedIds = new Set(existingRows.map((r) => r.highlight_id));

    const all = await getAllFullHighlights();
    if (isCancelled()) return 0;
    const pending = all.filter(
      (h) =>
        (h.embedded_at == null || !indexedIds.has(h.id)) &&
        ((h.selected_text && h.selected_text.trim().length >= 4) ||
          (h.note_text && h.note_text.trim().length >= 3))
    );
    if (pending.length === 0) return 0;
    if (!(await ensureEmbeddingReady('journal'))) return 0;
    if (isCancelled()) return 0;

    for (const hl of pending.slice(0, limit)) {
      if (isCancelled()) break;
      const quietMs = getQuietWindowRemainingMs();
      if (quietMs > 0) {
        await new Promise<void>((resolve) =>
          setTimeout(resolve, Math.min(quietMs, 1500))
        );
        if (isCancelled()) break;
      } else if (embedded > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, 24));
        if (isCancelled()) break;
      }
      if (!isEmbeddingReady() && !isOpenRouterEnabledForFeature('embeddings', 'journal')) {
        break;
      }
      await syncHighlightToResonance(hl, 'updated');
      embedded++;
    }
  } catch {
    // non-fatal
  } finally {
    backfillRunning = false;
  }
  return embedded;
}
