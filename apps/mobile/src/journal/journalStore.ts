/**
 * Journal document store — the living document state across multiple journals.
 *
 * Single source of truth for the `journals` list, `activeJournalId`, and the
 * ordered segment list across all journals. Loads from SQLite on mount, and
 * persists edits through a debounced auto-save (~600ms after the last keystroke)
 * so writing always feels local and immediate while the database stays
 * consistent.
 *
 * `position_index` is kept contiguous `0..n-1` per `journal_id`, so structural
 * edits inside one journal only dirty rows belonging to that journal.
 */

import { create } from 'zustand';
import {
  createSegment,
  getJournalLayoutMode,
  getSegmentJournalId,
  getSegmentPageId,
  insertChronologically,
  isCountableEntrySegment,
  planJournalLayoutConversion,
  reindexPositionsByJournal,
} from '@resonance/core/segmentModel';
import { extractHashtags } from '@resonance/core/editor-helpers';
import {
  MAIN_JOURNAL_ID,
  type Journal,
  type JournalLayoutMode,
  type JournalPage,
  type JournalSection,
} from '@resonance/core/types';

import type { DatabaseConnection } from '../db/database';
import {
  convertJournalLayoutModeRow,
  createMainJournalRecord,
  deleteJournalMovingEntriesToMain,
  deleteJournalPageRow,
  deleteSectionMovingPagesToUnfiled,
  generateJournalId,
  generatePageId,
  generateSectionId,
  getAllJournalPages,
  getAllJournalSections,
  getAllJournals,
  getLastActiveJournalId,
  getLastActivePageId,
  renameJournalRow,
  renameJournalSectionRow,
  restoreTrashedPage,
  restoreTrashedSegments,
  setJournalArchivedRow,
  setLastActiveJournalId,
  setLastActivePageId,
  setPagePinned,
  setSegmentStarred,
  softDeletePageRow,
  softDeleteSegmentRows,
  updateJournalAppearanceRow,
  updateJournalPageRow,
  updateJournalSortOrders,
  upsertJournal,
  upsertJournalPage,
  upsertJournalSection,
} from '../db/queries/journalQueries';
import { recordTombstone } from '../db/queries/tombstoneQueries';
import { notifyDurableDataChanged } from '../backup/backupDirtyNotifier';
import type { SegmentRow } from './segmentModel';
import {
  type JournalSegment,
  isTextSegment,
  rowToSegment,
} from './segmentModel';

/** Debounce window after the last edit before flushing to SQLite. */
const SAVE_DEBOUNCE_MS = 600;

export interface MoveUndoSnapshot {
  movedIds: string[];
  targetJournalId: string;
  previousSegments: JournalSegment[];
  /** Present when moving into a binder journal auto-created a page, or moving a page out. */
  createdPageId?: string | null;
  previousPages?: JournalPage[];
}

export interface MoveSegmentsOptions {
  /** Optional target section when moving into a Quiet Binder journal (`null` = Unfiled). */
  targetSectionId?: string | null;
  /** Optional title for the auto-created page when moving into a Quiet Binder journal. */
  targetPageTitle?: string;
}

export interface JournalStoreState {
  /** All journals (Main Journal + user-created active & archived journals). */
  journals: Journal[];
  /** Quiet Binder sections across all binder journals. */
  sections: JournalSection[];
  /** Quiet Binder pages across all binder journals. */
  pages: JournalPage[];
  /** Currently viewed journal ID (defaults to `'main'`). */
  activeJournalId: string;
  /** Currently open Quiet Binder page ID (`null` = binder index or stream journal). */
  activePageId: string | null;
  /** Ordered segments across all journals (per-journal contiguous position_index). */
  segments: JournalSegment[];
  /** Incremental per-journal segment slices (untouched journals keep referential identity). */
  segmentsByJournalId: Record<string, JournalSegment[]>;
  /** Incremental per-journal hashtag index slices. */
  tagsByJournalId: Record<string, string[]>;
  /** Incremental per-journal sorted unique parent_date slices. */
  datesByJournalId: Record<string, string[]>;
  /** True while the initial load from SQLite is in flight. */
  loading: boolean;
  /** True after the first successful SQLite load completes. */
  hasLoadedOnce: boolean;
  /** Monotonic counter bumped on every segment array mutation. */
  segmentsRevision: number;
  /** Resolved startup behavior from app_settings on cold load. */
  startupBehavior: 'resume_last' | 'always_today';
  /** True while a debounced flush is writing to SQLite. */
  saving: boolean;
  /** Ms timestamp of the last successful flush (null until first save). */
  lastSavedAt: number | null;

  /** Load journals, sections, pages, segments, and last active journal from SQLite. */
  load: (
    db: DatabaseConnection,
    options?: { flushBeforeLoad?: boolean; forceReplace?: boolean }
  ) => Promise<void>;
  /** Discard pending SQLite write queues (used strictly before full backup restore). */
  clearPendingQueues: () => void;
  /** Switch the active journal (pruning any untouched empty stub in the previous journal). */
  setActiveJournal: (journalId: string) => void;
  /** Open a Quiet Binder page (or pass `null` to return to the binder index, pruning untouched empty stubs). */
  setActivePage: (pageId: string | null) => void;
  /** Create a new user journal (`'binder'` Quiet Binder by default, or `'stream'` for Daily Stream). */
  createJournal: (
    name: string,
    layoutMode?: JournalLayoutMode,
    appearance?: { accent_color?: string | null; icon?: string | null }
  ) => Promise<Journal>;
  /** Convert an existing non-main journal between Daily Stream and Quiet Binder without losing writing. */
  setJournalLayoutMode: (
    journalId: string,
    targetMode: JournalLayoutMode
  ) => Promise<void>;
  /** Rename a non-main journal. */
  renameJournal: (journalId: string, name: string) => Promise<void>;
  /** Archive a non-main journal (sets archived_at = Date.now()). */
  archiveJournal: (journalId: string) => Promise<void>;
  /** Unarchive a non-main journal (sets archived_at = null). */
  unarchiveJournal: (journalId: string) => Promise<void>;
  /**
   * Delete a non-main journal without destroying writing:
   * atomically moves all its entries chronologically into Main and records a
   * `'journal'` tombstone.
   */
  deleteJournal: (journalId: string) => Promise<void>;

  /** Create a Quiet Binder section inside `journalId` (optionally nested under `parentSectionId`). */
  createSection: (
    journalId: string,
    name: string,
    parentSectionId?: string | null
  ) => Promise<JournalSection>;
  /** Rename a Quiet Binder section. */
  renameSection: (sectionId: string, name: string) => Promise<void>;
  /** Delete a Quiet Binder section, moving all its pages safely to Unfiled. */
  deleteSection: (sectionId: string) => Promise<void>;

  /** Update a journal's custom accent color & Feather icon. */
  updateJournalAppearance: (
    journalId: string,
    patch: { accent_color?: string | null; icon?: string | null }
  ) => Promise<void>;
  /** Persist custom switcher ordering for non-main journals. */
  reorderJournals: (orderedIds: string[]) => Promise<void>;

  /** Toggle star on a journal segment. */
  toggleSegmentStar: (segmentId: string) => Promise<boolean>;
  /** Toggle pin on a Quiet Binder page. */
  togglePagePin: (pageId: string) => Promise<boolean>;
  /** Soft-delete segments to the 30-day Trash bin (returns undo snapshot). */
  softDeleteSegments: (segmentIds: string[]) => Promise<JournalSegment[]>;
  /** Restore soft-deleted segments from Trash. */
  restoreSegments: (snapshot: JournalSegment[]) => Promise<void>;
  /** Soft-delete a Binder page (and its segments) to the 30-day Trash bin. */
  softDeletePage: (pageId: string) => Promise<{ page: JournalPage; segments: JournalSegment[] } | null>;
  /** Restore a soft-deleted Binder page (and its segments) from Trash. */
  restorePage: (snapshot: { page: JournalPage; segments: JournalSegment[] }) => Promise<void>;
  /** Shift selected segments onto a different calendar date (`YYYY-MM-DD`). */
  moveSegmentsToDate: (segmentIds: string[], targetDate: string) => void;
  /** Reorder a segment one step up or down within its same day/page sibling group. */
  moveSegmentWithinGroup: (segmentId: string, direction: 'up' | 'down') => boolean;
  /** Clone a single segment immediately after itself. */
  duplicateSegment: (segmentId: string) => JournalSegment | null;
  /** Clone a Quiet Binder page and all of its segments. */
  duplicatePage: (pageId: string) => Promise<JournalPage | null>;
  /** Split a text segment into two adjacent timestamped text segments. */
  splitSegmentAtText: (segmentId: string, beforeText: string, afterText: string) => JournalSegment | null;
  /** Merge selected same-day/same-page text segments with blank lines. */
  mergeTextSegments: (segmentIds: string[]) => Promise<{ targetId: string; previousTargetText: string; removed: JournalSegment[] } | null>;
  /** Undo a mergeTextSegments operation, restoring the target's prior text and soft-deleted siblings. */
  restoreMergedSegments: (targetId: string, previousTargetText: string, removed: JournalSegment[]) => Promise<void>;
  /** Insert a new text segment immediately after `afterSegmentId`. */
  insertTextSegmentAfter: (afterSegmentId: string, text: string) => JournalSegment | null;

  /** Create a Quiet Binder page inside `journalId` (optionally inside `sectionId`). */
  createPage: (
    journalId: string,
    opts?: { title?: string; sectionId?: string | null }
  ) => Promise<JournalPage>;
  /** Rename a Quiet Binder page. */
  renamePage: (pageId: string, title: string) => Promise<void>;
  /** Move a Quiet Binder page into another section (or `null` for Unfiled). */
  movePageToSection: (pageId: string, sectionId: string | null) => Promise<void>;
  /** Delete a Quiet Binder page and its segments (with sync tombstones). */
  deletePage: (pageId: string) => Promise<void>;
  /** Move a Quiet Binder page (and its writing) to another journal (stream or binder). */
  movePageToJournal: (
    pageId: string,
    targetJournalId: string,
    targetSectionId?: string | null
  ) => Promise<MoveUndoSnapshot | null>;

  /**
   * Move one or more segments into `targetJournalId` in chronological order,
   * preserving `parent_date` and `created_at`. If `targetJournalId` is a Quiet
   * Binder journal, auto-creates a titled page for the moved entries.
   */
  moveSegments: (
    segmentIds: string[],
    targetJournalId: string,
    opts?: MoveSegmentsOptions
  ) => MoveUndoSnapshot | null;
  /** Restore a prior move operation from its undo snapshot. */
  restoreMoveUndo: (snapshot: MoveUndoSnapshot) => void;

  /** Insert one segment at `atIndex` (default: end). */
  insertSegment: (seg: JournalSegment, atIndex?: number) => void;
  /** Insert a run of segments (e.g. paste-split) starting at `atIndex`. */
  insertSegments: (segs: JournalSegment[], atIndex: number) => void;
  /** Replace the segment at `id`'s text (the normal keystroke path). */
  updateSegmentText: (id: string, text: string) => void;
  /** Delete a segment by id. */
  deleteSegment: (id: string) => void;
  /** Replace the run beginning at `startIndex` with `newSegs`. */
  replaceRange: (startIndex: number, newSegs: JournalSegment[]) => void;
  /** Re-stamp ordering so per-journal positions are contiguous. */
  reorderSegments: () => void;
  /** Flush any pending writes to SQLite now. */
  flush: () => Promise<void>;
  /** Test helper: replace the whole list without touching SQLite. */
  _replaceSegments: (segs: JournalSegment[]) => void;
}

// ── Module-level save plumbing ──────────────────────────────────────────────────

let dbRef: DatabaseConnection | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
const pendingUpserts = new Map<string, JournalSegment>();
const pendingDeletes = new Set<string>();
const pendingPageTouches = new Map<string, number>();
const editRevisions = new Map<string, number>();
const committedRevisions = new Map<string, number>();
let nextRevision = 1;
let activeFlushPromise: Promise<void> | null = null;
const flushListeners = new Set<() => void>();
const draftDrainers = new Set<() => void>();

/**
 * Register a synchronous editor draft drainer (e.g. `JournalScreen.flushAllDrafts`
 * or dirty media caption inputs). Invoked at the start of every `flushPending()`
 * call so `App.tsx`'s AppState listener and `load()` always drain keystrokes
 * still sitting inside debounce timers before committing or reading SQLite.
 */
export function registerDraftDrainer(drainer: () => void): () => void {
  draftDrainers.add(drainer);
  return () => {
    draftDrainers.delete(drainer);
  };
}

function drainRegisteredDrafts(): void {
  for (const fn of draftDrainers) {
    try {
      fn();
    } catch {
      // non-fatal
    }
  }
}

export function clearPendingWriteQueues(): void {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  pendingUpserts.clear();
  pendingDeletes.clear();
  pendingPageTouches.clear();
  editRevisions.clear();
  committedRevisions.clear();
}

export function getSegmentEditRevision(id: string): number {
  return editRevisions.get(id) ?? 0;
}

/**
 * Subscribe to successful journal SQLite flushes (used by BackupCoordinator
 * to schedule debounced auto-backup after writes settle; Q17).
 */
export function registerOnJournalFlushed(listener: () => void): () => void {
  flushListeners.add(listener);
  return () => {
    flushListeners.delete(listener);
  };
}

function notifyFlushListeners(): void {
  for (const cb of flushListeners) {
    try {
      cb();
    } catch {
      // non-fatal
    }
  }
  notifyDurableDataChanged('journal');
}

function scheduleSave(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void flushPending();
  }, SAVE_DEBOUNCE_MS);
}

/** Upsert a single segment (and cancel any pending delete for it). */
function markDirty(seg: JournalSegment): void {
  const pid = getSegmentPageId(seg);
  editRevisions.set(seg.id, nextRevision++);
  pendingDeletes.delete(seg.id);
  pendingUpserts.set(seg.id, {
    ...seg,
    journal_id: getSegmentJournalId(seg),
    page_id: pid,
  });
  if (pid) {
    pendingPageTouches.set(pid, Math.max(pendingPageTouches.get(pid) ?? 0, seg.updated_at));
  }
  scheduleSave();
}

/** Queue a segment for deletion (and drop any pending upsert). */
function markDeleted(id: string): void {
  editRevisions.set(id, nextRevision++);
  pendingDeletes.add(id);
  pendingUpserts.delete(id);
  scheduleSave();
}

/**
 * Apply structural dirtiness: queue `deletedIds` for DB removal and
 * `upsertSegs` for DB write.
 */
export function markStructuralDirty(
  _segments: JournalSegment[],
  deletedIds: string[],
  upsertSegs: JournalSegment[]
): void {
  for (const id of deletedIds) {
    markDeleted(id);
  }
  for (const seg of upsertSegs) {
    markDirty(seg);
  }
}

/** Sort segments by journal_id (main first) then position_index ASC. */
function sortAllSegments(segments: JournalSegment[]): JournalSegment[] {
  return [...segments].sort((a, b) => {
    const jA = getSegmentJournalId(a);
    const jB = getSegmentJournalId(b);
    if (jA !== jB) {
      if (jA === MAIN_JOURNAL_ID) return -1;
      if (jB === MAIN_JOURNAL_ID) return 1;
      return jA.localeCompare(jB);
    }
    return a.position_index - b.position_index;
  });
}

/**
 * Race-free serialized drain of all queued upserts, deletes, and Binder page
 * `updated_at` touches into SQLite:
 *  - Concurrent callers (e.g. AppState backgrounding, deleteJournal, backup)
 *    await the in-flight drain instead of returning prematurely.
 *  - Keystrokes arriving while a SQLite transaction is in flight are NEVER
 *    wiped: only the exact snapshotted entries written in that batch are
 *    removed from the queues, and the loop immediately drains any newer edits.
 */
export async function flushPending(): Promise<void> {
  // Always drain active editor drafts (e.g. JournalTextBlock 220ms debounce)
  // before snapshotting queues so backgrounding/refresh commits the latest keys.
  drainRegisteredDrafts();

  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }

  if (activeFlushPromise) {
    await activeFlushPromise;
    if (
      pendingUpserts.size === 0 &&
      pendingDeletes.size === 0 &&
      pendingPageTouches.size === 0
    ) {
      return;
    }
    return flushPending();
  }

  const db = dbRef;
  if (!db) return;
  if (
    pendingUpserts.size === 0 &&
    pendingDeletes.size === 0 &&
    pendingPageTouches.size === 0
  ) {
    return;
  }

  const runDrain = async () => {
    useJournalStore.setState({ saving: true });
    let wroteAny = false;
    const committedPageTouches = new Map<string, number>();
    try {
      while (
        pendingUpserts.size > 0 ||
        pendingDeletes.size > 0 ||
        pendingPageTouches.size > 0
      ) {
        const batchUpserts = new Map(pendingUpserts);
        const batchDeletes = new Set(pendingDeletes);
        const batchPageTouches = new Map(pendingPageTouches);
        const batchRevisions = new Map<string, number>();
        for (const id of batchUpserts.keys()) {
          batchRevisions.set(id, editRevisions.get(id) ?? 0);
        }
        for (const id of batchDeletes) {
          batchRevisions.set(id, editRevisions.get(id) ?? 0);
        }

        await db.withTransactionAsync(async () => {
          for (const seg of batchUpserts.values()) {
            await db.runAsync(
              `INSERT INTO journal_segments
                (id, journal_id, page_id, created_at, updated_at, segment_type, text, position_index, parent_date, starred, deleted_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET
                 journal_id = excluded.journal_id,
                 page_id = excluded.page_id,
                 updated_at = excluded.updated_at,
                 segment_type = excluded.segment_type,
                 text = excluded.text,
                 position_index = excluded.position_index,
                 parent_date = excluded.parent_date,
                 starred = excluded.starred,
                 deleted_at = excluded.deleted_at;`,
              seg.id,
              getSegmentJournalId(seg),
              getSegmentPageId(seg),
              seg.created_at,
              seg.updated_at,
              seg.segment_type,
              seg.text,
              seg.position_index,
              seg.parent_date,
              seg.starred ? 1 : 0,
              seg.deleted_at ?? null
            );
          }
          for (const id of batchDeletes) {
            await db.runAsync(`DELETE FROM journal_segments WHERE id = ?;`, id);
            await recordTombstone('journal_segment', id, db);
          }
          for (const [pageId, updatedAt] of batchPageTouches.entries()) {
            await db.runAsync(
              `UPDATE journal_pages SET updated_at = MAX(updated_at, ?) WHERE id = ?;`,
              updatedAt,
              pageId
            );
          }
        });

        // Remove ONLY the exact committed entries so edits typed mid-transaction survive!
        for (const [id, committedSeg] of batchUpserts.entries()) {
          if (pendingUpserts.get(id) === committedSeg) {
            pendingUpserts.delete(id);
          }
          const rev = batchRevisions.get(id) ?? 0;
          if (rev > (committedRevisions.get(id) ?? 0)) {
            committedRevisions.set(id, rev);
          }
        }
        for (const id of batchDeletes) {
          if (!pendingUpserts.has(id)) {
            pendingDeletes.delete(id);
          }
          const rev = batchRevisions.get(id) ?? 0;
          if (rev > (committedRevisions.get(id) ?? 0)) {
            committedRevisions.set(id, rev);
          }
        }
        for (const [pageId, ts] of batchPageTouches.entries()) {
          const prevCommitted = committedPageTouches.get(pageId) ?? 0;
          if (ts > prevCommitted) committedPageTouches.set(pageId, ts);
          if (pendingPageTouches.get(pageId) === ts) {
            pendingPageTouches.delete(pageId);
          }
        }
        wroteAny = true;
      }

      if (wroteAny) {
        const now = Date.now();
        useJournalStore.setState((state) => {
          if (committedPageTouches.size === 0) {
            return { saving: false, lastSavedAt: now };
          }
          let pagesChanged = false;
          const nextPages = state.pages.map((p) => {
            const ts = committedPageTouches.get(p.id);
            if (ts !== undefined && ts > p.updated_at) {
              pagesChanged = true;
              return { ...p, updated_at: ts };
            }
            return p;
          });
          return pagesChanged
            ? { saving: false, lastSavedAt: now, pages: nextPages }
            : { saving: false, lastSavedAt: now };
        });
        notifyFlushListeners();
      } else {
        useJournalStore.setState({ saving: false });
      }
    } catch (err) {
      useJournalStore.setState({ saving: false });
      // eslint-disable-next-line no-console
      console.error('[journalStore] flush failed:', err);
      throw err;
    } finally {
      activeFlushPromise = null;
    }
  };

  activeFlushPromise = runDrain();
  await activeFlushPromise;
}

/**
 * Apply a structural edit (insert/delete/replace/move), reindex positions
 * per-journal, and mark dirty every row whose identity, journal, or position
 * changed relative to before.
 */
function applyStructure(
  newSegments: JournalSegment[],
  touchedIds: string[]
): void {
  const prev = useJournalStore.getState().segments;
  const prevMeta = new Map(
    prev.map((s) => [
      s.id,
      { pos: s.position_index, jid: getSegmentJournalId(s), pid: getSegmentPageId(s) },
    ])
  );
  const reindexed = reindexPositionsByJournal(newSegments);
  const touchedSet = new Set(touchedIds);

  for (const s of reindexed) {
    const before = prevMeta.get(s.id);
    const jid = getSegmentJournalId(s);
    const pid = getSegmentPageId(s);
    if (
      touchedSet.has(s.id) ||
      !before ||
      before.pos !== s.position_index ||
      before.jid !== jid ||
      before.pid !== pid
    ) {
      markDirty(s);
    }
  }

  useJournalStore.setState((state) => ({
    segments: reindexed,
    segmentsRevision: state.segmentsRevision + 1,
  }));
}

function deriveMovedPageTitle(segs: JournalSegment[], fallback = 'Moved note'): string {
  for (const s of segs) {
    const raw = (s.text ?? '').trim();
    if (raw.length > 0) {
      const firstLine = raw.split(/\r?\n/)[0].trim();
      if (firstLine.length > 0) {
        return firstLine.length > 48 ? `${firstLine.slice(0, 47).trimEnd()}…` : firstLine;
      }
    }
  }
  return fallback;
}

/**
 * Prune an untouched empty Quiet Binder page stub (`Untitled page` with zero
 * countable segments) when navigating away so tapping "+ Page" and backing out
 * doesn't leave behind empty clutter.
 */
function pruneEmptyBinderPageStub(
  prevPageId: string,
  pages: JournalPage[],
  segments: JournalSegment[]
): { nextPages: JournalPage[]; nextSegments: JournalSegment[] } {
  const page = pages.find((p) => p.id === prevPageId);
  if (!page) return { nextPages: pages, nextSegments: segments };
  const trimmedTitle = page.title.trim();
  const isDefaultTitle =
    trimmedTitle.length === 0 || trimmedTitle.toLowerCase() === 'untitled page';
  if (!isDefaultTitle) return { nextPages: pages, nextSegments: segments };

  const pageSegs = segments.filter((s) => getSegmentPageId(s) === prevPageId);
  if (pageSegs.some(isCountableEntrySegment)) {
    return { nextPages: pages, nextSegments: segments };
  }

  const stubSegIds = pageSegs.map((s) => s.id);
  const stubSet = new Set(stubSegIds);
  for (const stubId of stubSegIds) {
    pendingUpserts.delete(stubId);
    pendingDeletes.delete(stubId);
  }
  pendingPageTouches.delete(prevPageId);

  const db = dbRef;
  if (db) {
    void db
      .withTransactionAsync(async () => {
        for (const stubId of stubSegIds) {
          await db.runAsync(`DELETE FROM journal_segments WHERE id = ?;`, stubId);
        }
        await db.runAsync(`DELETE FROM journal_pages WHERE id = ?;`, prevPageId);
      })
      .catch(() => {});
  }

  return {
    nextPages: pages.filter((p) => p.id !== prevPageId),
    nextSegments:
      stubSegIds.length > 0
        ? segments.filter((s) => !stubSet.has(s.id))
        : segments,
  };
}

/** Per-journal reference counts for hashtags so `updateSegmentText` updates tags in O(tags in segment). */
const tagCountsByJournal = new Map<string, Map<string, number>>();

function computeIncrementalSlices(
  prevSegments: JournalSegment[],
  prevByJournal: Record<string, JournalSegment[]>,
  prevTags: Record<string, string[]>,
  prevDates: Record<string, string[]>,
  nextSegments: JournalSegment[]
): {
  segmentsByJournalId: Record<string, JournalSegment[]>;
  tagsByJournalId: Record<string, string[]>;
  datesByJournalId: Record<string, string[]>;
} {
  const nextGrouped = new Map<string, JournalSegment[]>();
  for (const seg of nextSegments) {
    const jid = getSegmentJournalId(seg);
    let bucket = nextGrouped.get(jid);
    if (!bucket) {
      bucket = [];
      nextGrouped.set(jid, bucket);
    }
    bucket.push(seg);
  }

  const nextByJournal: Record<string, JournalSegment[]> = {};
  const nextTags: Record<string, string[]> = {};
  const nextDates: Record<string, string[]> = {};

  for (const [jid, list] of nextGrouped.entries()) {
    const prevList = prevByJournal[jid];
    const unchanged =
      prevList !== undefined &&
      prevList.length === list.length &&
      prevList.every((item, idx) => item === list[idx]);

    if (unchanged) {
      nextByJournal[jid] = prevList;
      nextTags[jid] = prevTags[jid] ?? [];
      nextDates[jid] = prevDates[jid] ?? [];
    } else {
      nextByJournal[jid] = list;
      const counts = new Map<string, number>();
      const dateSet = new Set<string>();
      for (const seg of list) {
        if (seg.parent_date) dateSet.add(seg.parent_date);
        if (seg.text) {
          const seen = new Set(extractHashtags(seg.text));
          for (const t of seen) {
            counts.set(t, (counts.get(t) ?? 0) + 1);
          }
        }
      }
      tagCountsByJournal.set(jid, counts);
      const nextTagsArr = Array.from(counts.keys()).sort();
      const prevTagsArr = prevTags[jid];
      nextTags[jid] =
        prevTagsArr !== undefined &&
        prevTagsArr.length === nextTagsArr.length &&
        prevTagsArr.every((item, idx) => item === nextTagsArr[idx])
          ? prevTagsArr
          : nextTagsArr;

      const nextDatesArr = Array.from(dateSet).sort();
      const prevDatesArr = prevDates[jid];
      nextDates[jid] =
        prevDatesArr !== undefined &&
        prevDatesArr.length === nextDatesArr.length &&
        prevDatesArr.every((item, idx) => item === nextDatesArr[idx])
          ? prevDatesArr
          : nextDatesArr;
    }
  }

  for (const jid of tagCountsByJournal.keys()) {
    if (!nextGrouped.has(jid)) {
      tagCountsByJournal.delete(jid);
    }
  }

  // Keep reference stability when no journal bucket actually changed.
  if (
    prevSegments.length === nextSegments.length &&
    Object.keys(prevByJournal).length === Object.keys(nextByJournal).length &&
    Object.keys(nextByJournal).every((jid) => nextByJournal[jid] === prevByJournal[jid])
  ) {
    return {
      segmentsByJournalId: prevByJournal,
      tagsByJournalId: prevTags,
      datesByJournalId: prevDates,
    };
  }

  return {
    segmentsByJournalId: nextByJournal,
    tagsByJournalId: nextTags,
    datesByJournalId: nextDates,
  };
}

export const useJournalStore = create<JournalStoreState>((rawSet, get, api) => {
  const set: typeof rawSet = (partial, replace) => {
    rawSet((state) => {
      const patch =
        typeof partial === 'function'
          ? (partial as (s: JournalStoreState) => Partial<JournalStoreState> | JournalStoreState)(state)
          : partial;
      if (
        !patch ||
        !('segments' in patch) ||
        'segmentsByJournalId' in patch ||
        !patch.segments ||
        patch.segments === state.segments
      ) {
        return patch as Partial<JournalStoreState>;
      }
      const slices = computeIncrementalSlices(
        state.segments,
        state.segmentsByJournalId,
        state.tagsByJournalId,
        state.datesByJournalId,
        patch.segments
      );
      return { ...(patch as Partial<JournalStoreState>), ...slices };
    }, replace as false);
  };
  api.setState = set;

  return {
  journals: [createMainJournalRecord()],
  sections: [],
  pages: [],
  activeJournalId: MAIN_JOURNAL_ID,
  activePageId: null,
  segments: [],
  segmentsByJournalId: {},
  tagsByJournalId: {},
  datesByJournalId: {},
  loading: false,
  hasLoadedOnce: false,
  segmentsRevision: 0,
  startupBehavior: 'resume_last',
  saving: false,
  lastSavedAt: null,

  clearPendingQueues: clearPendingWriteQueues,

  load: async (db, options) => {
    const flushBeforeLoad = options?.flushBeforeLoad ?? true;
    const forceReplace = options?.forceReplace ?? false;
    dbRef = db;
    set({ loading: true });
    try {
      // Drain active editor drafts & commit queued SQLite writes before reading
      // so pull-to-refresh or reload never overwrites recent edits with stale rows.
      if (flushBeforeLoad) {
        await flushPending();
      } else if (forceReplace) {
        clearPendingWriteQueues();
      }

      const [journals, sections, pages, rows, savedActiveId, savedActivePageId, startupRow] = await Promise.all([
        getAllJournals(db),
        getAllJournalSections(db).catch(() => []),
        getAllJournalPages(db).catch(() => []),
        db.getAllAsync<SegmentRow>(
          `SELECT id, journal_id, page_id, created_at, updated_at, segment_type, text, position_index, parent_date, starred, deleted_at
           FROM journal_segments
           WHERE deleted_at IS NULL
           ORDER BY journal_id ASC, position_index ASC;`
        ),
        getLastActiveJournalId(db),
        getLastActivePageId(db),
        db
          .getFirstAsync<{ value: string }>(
            `SELECT value FROM app_settings WHERE key = 'startup_behavior';`
          )
          .catch(() => null),
      ]);

      const validJournalIds = new Set(journals.map((j) => j.id));
      const loadedSegments = rows.map((r) => {
        const seg = rowToSegment(r);
        const jid = getSegmentJournalId(seg);
        return validJournalIds.has(jid)
          ? seg
          : { ...seg, journal_id: MAIN_JOURNAL_ID, page_id: null };
      });

      // Merge by edit revision when reloading in place so typing that occurred
      // while the SQLite read was in flight is never overwritten by older DB text.
      let segments: JournalSegment[];
      if (forceReplace) {
        segments = sortAllSegments(loadedSegments);
      } else {
        const currentById = new Map(get().segments.map((s) => [s.id, s]));
        const loadedIds = new Set<string>();
        const merged: JournalSegment[] = [];
        for (const dbSeg of loadedSegments) {
          loadedIds.add(dbSeg.id);
          const editRev = editRevisions.get(dbSeg.id) ?? 0;
          const committedRev = committedRevisions.get(dbSeg.id) ?? 0;
          const localSeg = currentById.get(dbSeg.id);
          if (localSeg && editRev > committedRev && !pendingDeletes.has(dbSeg.id)) {
            merged.push(localSeg);
          } else if (!pendingDeletes.has(dbSeg.id)) {
            merged.push(dbSeg);
          }
        }
        // Keep brand-new locally inserted segments not yet committed to SQLite.
        for (const [id, pendingSeg] of pendingUpserts.entries()) {
          if (!loadedIds.has(id) && !pendingDeletes.has(id) && !pendingSeg.deleted_at) {
            const jid = getSegmentJournalId(pendingSeg);
            merged.push(
              validJournalIds.has(jid)
                ? pendingSeg
                : { ...pendingSeg, journal_id: MAIN_JOURNAL_ID, page_id: null }
            );
          }
        }
        segments = sortAllSegments(merged);
      }

      const isColdLoad = !get().hasLoadedOnce;
      const startupBehavior: 'resume_last' | 'always_today' =
        startupRow?.value === 'always_today' ? 'always_today' : 'resume_last';

      let nextActive: string;
      let nextPageId: string | null;
      if (isColdLoad) {
        if (startupBehavior === 'always_today') {
          nextActive = MAIN_JOURNAL_ID;
          nextPageId = null;
        } else {
          const savedJournal =
            savedActiveId &&
            journals.some((j) => j.id === savedActiveId && j.archived_at == null)
              ? savedActiveId
              : MAIN_JOURNAL_ID;
          nextActive = savedJournal;
          nextPageId =
            savedActivePageId &&
            pages.some(
              (p) =>
                p.id === savedActivePageId &&
                p.journal_id === nextActive &&
                p.deleted_at == null
            )
              ? savedActivePageId
              : null;
        }
      } else {
        const currentActive = get().activeJournalId;
        nextActive = validJournalIds.has(currentActive)
          ? currentActive
          : validJournalIds.has(savedActiveId)
            ? savedActiveId
            : MAIN_JOURNAL_ID;

        const candidatePageId = get().activePageId;
        nextPageId =
          candidatePageId &&
          pages.some(
            (p) =>
              p.id === candidatePageId &&
              p.journal_id === nextActive &&
              p.deleted_at == null
          )
            ? candidatePageId
            : null;
      }

      set((state) => ({
        journals,
        sections,
        pages,
        activeJournalId: nextActive,
        activePageId: nextPageId,
        segments,
        loading: false,
        hasLoadedOnce: true,
        segmentsRevision: state.segmentsRevision + 1,
        startupBehavior,
      }));
    } catch (err) {
      set({ loading: false });
      // eslint-disable-next-line no-console
      console.error('[journalStore] load failed:', err);
      throw err;
    }
  },

  setActiveJournal: (journalId) => {
    const {
      journals,
      pages,
      activeJournalId: prevJournalId,
      activePageId: prevPageId,
      segments,
    } = get();
    const targetExists = journals.some((j) => j.id === journalId);
    const nextId = targetExists ? journalId : MAIN_JOURNAL_ID;

    let nextPages = pages;
    let nextSegments = segments;

    // Prune any untouched empty Binder page stub before switching journals
    if (prevPageId && prevJournalId !== nextId) {
      const pruned = pruneEmptyBinderPageStub(prevPageId, nextPages, nextSegments);
      nextPages = pruned.nextPages;
      nextSegments = pruned.nextSegments;
    }

    // Req 12: If leaving an empty journal that only has untouched blank text stub(s),
    // prune them cleanly without recording tombstones so empty journals stay at 0.
    if (prevJournalId && prevJournalId !== nextId) {
      const prevSegs = nextSegments.filter(
        (s) => getSegmentJournalId(s) === prevJournalId
      );
      const hasRealEntries = prevSegs.some(isCountableEntrySegment);
      if (!hasRealEntries && prevSegs.length > 0) {
        const stubIds = prevSegs
          .filter((s) => isTextSegment(s) && (s.text ?? '').trim().length === 0)
          .map((s) => s.id);
        if (stubIds.length > 0) {
          const stubSet = new Set(stubIds);
          nextSegments = nextSegments.filter((s) => !stubSet.has(s.id));
          for (const stubId of stubIds) {
            pendingUpserts.delete(stubId);
            pendingDeletes.delete(stubId);
          }
          const db = dbRef;
          if (db) {
            void db
              .withTransactionAsync(async () => {
                for (const stubId of stubIds) {
                  await db.runAsync(`DELETE FROM journal_segments WHERE id = ?;`, stubId);
                }
              })
              .catch(() => {});
          }
        }
      }
    }

    set({
      activeJournalId: nextId,
      activePageId: null,
      pages: nextPages,
      segments: nextSegments,
    });
    void setLastActiveJournalId(nextId, dbRef);
    void setLastActivePageId(null, dbRef);
  },

  setActivePage: (pageId) => {
    const { pages, segments, activeJournalId, activePageId: prevPageId } = get();
    let nextPages = pages;
    let nextSegments = segments;

    if (prevPageId && prevPageId !== pageId) {
      const pruned = pruneEmptyBinderPageStub(prevPageId, nextPages, nextSegments);
      nextPages = pruned.nextPages;
      nextSegments = pruned.nextSegments;
    }

    if (!pageId) {
      set({ activePageId: null, pages: nextPages, segments: nextSegments });
      void setLastActivePageId(null, dbRef);
      return;
    }
    const match = nextPages.find(
      (p) => p.id === pageId && p.journal_id === activeJournalId
    );
    const resolvedId = match ? match.id : null;
    set({
      activePageId: resolvedId,
      pages: nextPages,
      segments: nextSegments,
    });
    void setLastActivePageId(resolvedId, dbRef);
  },

  createJournal: async (rawName, layoutMode = 'binder', appearance) => {
    const name = rawName.trim();
    if (!name) {
      throw new Error('Journal name cannot be empty.');
    }
    const now = Date.now();
    const existing = get().journals;
    const maxSort = existing.reduce((m, j) => Math.max(m, j.sort_order), 0);
    const journal: Journal = {
      id: generateJournalId(),
      name,
      is_main: false,
      layout_mode: layoutMode === 'binder' ? 'binder' : 'stream',
      archived_at: null,
      sort_order: maxSort + 1,
      accent_color: appearance?.accent_color ?? null,
      icon: appearance?.icon ?? null,
      created_at: now,
      updated_at: now,
    };
    // Optimistic state update so the UI responds immediately even if SQLite is busy
    set({ journals: [...existing, journal] });
    try {
      await upsertJournal(journal, dbRef);
      notifyFlushListeners();
      return journal;
    } catch (err) {
      set((s) => ({
        journals: s.journals.filter((j) => j.id !== journal.id),
      }));
      throw err;
    }
  },

  setJournalLayoutMode: async (journalId, targetMode) => {
    if (journalId === MAIN_JOURNAL_ID) return;
    await flushPending();

    const { journals, sections, pages, segments, activeJournalId, activePageId } = get();
    const journal = journals.find((j) => j.id === journalId);
    if (!journal || journal.is_main) return;
    const currentMode = getJournalLayoutMode(journal);
    if (currentMode === targetMode) return;

    const now = Date.now();
    const plan = planJournalLayoutConversion({
      journalId,
      targetMode,
      segments,
      pages,
      sections,
      generatePageId,
      now,
    });

    await convertJournalLayoutModeRow({
      journalId,
      targetMode,
      createdPages: plan.createdPages,
      updatedSegments: plan.updatedSegments,
      droppedEmptyStubIds: plan.droppedEmptyStubIds,
      deletedPageIds: plan.deletedPageIds,
      deletedSectionIds: plan.deletedSectionIds,
      updatedAt: now,
      dbOverride: dbRef,
    });

    for (const stubId of plan.droppedEmptyStubIds) {
      pendingUpserts.delete(stubId);
      pendingDeletes.delete(stubId);
    }
    for (const pid of plan.deletedPageIds) {
      pendingPageTouches.delete(pid);
    }

    const deletedPageSet = new Set(plan.deletedPageIds);
    const deletedSectionSet = new Set(plan.deletedSectionIds);
    const otherSegments = segments.filter((s) => getSegmentJournalId(s) !== journalId);
    const nextSegments = sortAllSegments([...otherSegments, ...plan.updatedSegments]);
    const nextPages = [
      ...plan.createdPages,
      ...pages.filter((p) => !deletedPageSet.has(p.id)),
    ];
    const nextSections = sections.filter((s) => !deletedSectionSet.has(s.id));
    const nextJournals = journals.map((j) =>
      j.id === journalId ? { ...j, layout_mode: targetMode, updated_at: now } : j
    );

    const nextActivePageId = activeJournalId === journalId ? null : activePageId;
    set({
      journals: nextJournals,
      sections: nextSections,
      pages: nextPages,
      segments: nextSegments,
      activePageId: nextActivePageId,
    });
    if (activeJournalId === journalId) {
      void setLastActivePageId(null, dbRef);
    }
    notifyFlushListeners();
  },

  renameJournal: async (journalId, rawName) => {
    if (journalId === MAIN_JOURNAL_ID) return;
    const name = rawName.trim();
    if (!name) return;
    const now = Date.now();
    await renameJournalRow(journalId, name, now, dbRef);
    set({
      journals: get().journals.map((j) =>
        j.id === journalId ? { ...j, name, updated_at: now } : j
      ),
    });
    notifyFlushListeners();
  },

  archiveJournal: async (journalId) => {
    if (journalId === MAIN_JOURNAL_ID) return;
    const now = Date.now();
    await setJournalArchivedRow(journalId, now, now, dbRef);
    set({
      journals: get().journals.map((j) =>
        j.id === journalId ? { ...j, archived_at: now, updated_at: now } : j
      ),
    });
    notifyFlushListeners();
  },

  unarchiveJournal: async (journalId) => {
    if (journalId === MAIN_JOURNAL_ID) return;
    const now = Date.now();
    await setJournalArchivedRow(journalId, null, now, dbRef);
    set({
      journals: get().journals.map((j) =>
        j.id === journalId ? { ...j, archived_at: null, updated_at: now } : j
      ),
    });
    notifyFlushListeners();
  },

  deleteJournal: async (journalId) => {
    if (journalId === MAIN_JOURNAL_ID) return;
    // Flush any pending edits first so nothing is lost
    await flushPending();

    const now = Date.now();
    const { segments, journals, activeJournalId } = get();

    const doomedSegs = segments.filter(
      (s) => getSegmentJournalId(s) === journalId
    );
    const realToMove = doomedSegs.filter(isCountableEntrySegment);
    const emptyStubs = doomedSegs.filter(
      (s) => isTextSegment(s) && (s.text ?? '').trim().length === 0
    );
    const otherStructuralToDrop = doomedSegs.filter(
      (s) => !isCountableEntrySegment(s) && !(isTextSegment(s) && (s.text ?? '').trim().length === 0)
    );
    const droppedStubIds = [...emptyStubs, ...otherStructuralToDrop].map((s) => s.id);

    const existingMainSegs = segments.filter(
      (s) => getSegmentJournalId(s) === MAIN_JOURNAL_ID
    );
    const mergedMainSegs =
      realToMove.length > 0
        ? insertChronologically(existingMainSegs, realToMove, MAIN_JOURNAL_ID, now)
        : existingMainSegs;

    await deleteJournalMovingEntriesToMain({
      journalId,
      updatedMainSegments: mergedMainSegs,
      droppedEmptyStubIds: droppedStubIds,
      dbOverride: dbRef,
    });

    const otherJournalsSegs = segments.filter((s) => {
      const jid = getSegmentJournalId(s);
      return jid !== journalId && jid !== MAIN_JOURNAL_ID;
    });

    const nextSegments = sortAllSegments([...mergedMainSegs, ...otherJournalsSegs]);
    const nextJournals = journals.filter((j) => j.id !== journalId);
    const nextSections = get().sections.filter((s) => s.journal_id !== journalId);
    const nextPages = get().pages.filter((p) => p.journal_id !== journalId);
    const nextActiveId =
      activeJournalId === journalId ? MAIN_JOURNAL_ID : activeJournalId;

    set({
      journals: nextJournals,
      sections: nextSections,
      pages: nextPages,
      segments: nextSegments,
      activeJournalId: nextActiveId,
      activePageId: activeJournalId === journalId ? null : get().activePageId,
      lastSavedAt: now,
    });
    if (nextActiveId !== activeJournalId) {
      void setLastActiveJournalId(nextActiveId, dbRef);
    }
    notifyFlushListeners();
  },

  createSection: async (journalId, rawName, parentSectionId = null) => {
    const name = rawName.trim();
    if (!name) {
      throw new Error('Section name cannot be empty.');
    }
    const now = Date.now();
    const existing = get().sections;
    const maxSort = existing
      .filter((s) => s.journal_id === journalId)
      .reduce((m, s) => Math.max(m, s.sort_order), -1);
    const section: JournalSection = {
      id: generateSectionId(),
      journal_id: journalId,
      name,
      sort_order: maxSort + 1,
      parent_section_id: parentSectionId ?? null,
      deleted_at: null,
      created_at: now,
      updated_at: now,
    };
    set({ sections: [...existing, section] });
    try {
      await upsertJournalSection(section, dbRef);
      notifyFlushListeners();
      return section;
    } catch (err) {
      set((s) => ({
        sections: s.sections.filter((sec) => sec.id !== section.id),
      }));
      throw err;
    }
  },

  updateJournalAppearance: async (journalId, patch) => {
    const now = Date.now();
    const prev = get().journals;
    set({
      journals: prev.map((j) =>
        j.id === journalId
          ? {
              ...j,
              accent_color:
                patch.accent_color !== undefined ? patch.accent_color : j.accent_color,
              icon: patch.icon !== undefined ? patch.icon : j.icon,
              updated_at: now,
            }
          : j
      ),
    });
    try {
      await updateJournalAppearanceRow(journalId, patch, now, dbRef);
      notifyFlushListeners();
    } catch (err) {
      set({ journals: prev });
      throw err;
    }
  },

  reorderJournals: async (orderedIds) => {
    const now = Date.now();
    const rank = new Map<string, number>();
    let idx = 1;
    for (const id of orderedIds) {
      if (id === MAIN_JOURNAL_ID) continue;
      rank.set(id, idx);
      idx += 1;
    }
    const prev = get().journals;
    set({
      journals: prev.map((j) => {
        if (j.is_main || j.id === MAIN_JOURNAL_ID) return j;
        const r = rank.get(j.id);
        return r !== undefined ? { ...j, sort_order: r, updated_at: now } : j;
      }),
    });
    try {
      await updateJournalSortOrders(orderedIds, now, dbRef);
      notifyFlushListeners();
    } catch (err) {
      set({ journals: prev });
      throw err;
    }
  },

  toggleSegmentStar: async (segmentId) => {
    const now = Date.now();
    let nextVal = false;
    const prev = get().segments;
    const next = prev.map((s) => {
      if (s.id !== segmentId) return s;
      nextVal = !Boolean(s.starred);
      return { ...s, starred: nextVal, updated_at: now };
    });
    set({ segments: next });
    await setSegmentStarred(segmentId, nextVal, now, dbRef);
    notifyFlushListeners();
    return nextVal;
  },

  togglePagePin: async (pageId) => {
    const now = Date.now();
    let nextVal = false;
    const prev = get().pages;
    const next = prev.map((p) => {
      if (p.id !== pageId) return p;
      nextVal = !Boolean(p.pinned);
      return { ...p, pinned: nextVal, updated_at: now };
    });
    set({ pages: next });
    await setPagePinned(pageId, nextVal, now, dbRef);
    notifyFlushListeners();
    return nextVal;
  },

  softDeleteSegments: async (segmentIds) => {
    const idSet = new Set(segmentIds);
    const snapshot = get().segments.filter((s) => idSet.has(s.id));
    if (snapshot.length === 0) return [];
    const now = Date.now();
    for (const id of idSet) pendingUpserts.delete(id);
    applyStructure(
      get().segments.filter((s) => !idSet.has(s.id)),
      []
    );
    await softDeleteSegmentRows(Array.from(idSet), now, dbRef);
    notifyFlushListeners();
    return snapshot;
  },

  restoreSegments: async (snapshot) => {
    if (snapshot.length === 0) return;
    const now = Date.now();
    const ids = snapshot.map((s) => s.id);
    await restoreTrashedSegments(ids, now, dbRef);
    const restored = snapshot.map((s) => ({
      ...s,
      deleted_at: null,
      updated_at: now,
    }));
    const existingIds = new Set(get().segments.map((s) => s.id));
    const combined = sortAllSegments([
      ...get().segments,
      ...restored.filter((s) => !existingIds.has(s.id)),
    ]);
    applyStructure(combined, ids);
  },

  softDeletePage: async (pageId) => {
    const page = get().pages.find((p) => p.id === pageId);
    if (!page) return null;
    const segs = get().segments.filter((s) => getSegmentPageId(s) === pageId);
    const now = Date.now();
    for (const s of segs) pendingUpserts.delete(s.id);
    await softDeletePageRow(pageId, now, dbRef);
    set((st) => ({
      pages: st.pages.filter((p) => p.id !== pageId),
      segments: st.segments.filter((s) => getSegmentPageId(s) !== pageId),
      activePageId: st.activePageId === pageId ? null : st.activePageId,
      lastSavedAt: now,
    }));
    if (get().activePageId === null) void setLastActivePageId(null, dbRef);
    notifyFlushListeners();
    return { page, segments: segs };
  },

  restorePage: async (snapshot) => {
    const now = Date.now();
    await restoreTrashedPage(snapshot.page.id, now, dbRef);
    const restoredPage: JournalPage = {
      ...snapshot.page,
      deleted_at: null,
      updated_at: now,
    };
    const restoredSegs = snapshot.segments.map((s) => ({
      ...s,
      deleted_at: null,
      updated_at: now,
    }));
    set((st) => {
      const hasPage = st.pages.some((p) => p.id === restoredPage.id);
      const existingSegIds = new Set(st.segments.map((s) => s.id));
      return {
        pages: hasPage ? st.pages : [...st.pages, restoredPage],
        segments: sortAllSegments([
          ...st.segments,
          ...restoredSegs.filter((s) => !existingSegIds.has(s.id)),
        ]),
        lastSavedAt: now,
      };
    });
    notifyFlushListeners();
  },

  moveSegmentsToDate: (segmentIds, targetDate) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate) || segmentIds.length === 0) return;
    const idSet = new Set(segmentIds);
    const now = Date.now();
    const updated = get().segments.map((s) =>
      idSet.has(s.id) ? { ...s, parent_date: targetDate, updated_at: now } : s
    );
    const [y, m, d] = targetDate.split('-').map(Number);
    const fallbackSortTs = new Date(y, (m ?? 1) - 1, d ?? 1).getTime();
    const sorted = [...updated].sort((a, b) => {
      const jA = getSegmentJournalId(a);
      const jB = getSegmentJournalId(b);
      if (jA !== jB) return jA.localeCompare(jB);
      const dayA = a.parent_date ?? '';
      const dayB = b.parent_date ?? '';
      if (dayA !== dayB) return dayA.localeCompare(dayB);
      const tA = a.created_at || fallbackSortTs;
      const tB = b.created_at || fallbackSortTs;
      if (tA !== tB) return tA - tB;
      return a.position_index - b.position_index;
    });
    applyStructure(sorted, Array.from(idSet));
  },

  moveSegmentWithinGroup: (segmentId, direction) => {
    const segs = get().segments;
    const target = segs.find((s) => s.id === segmentId);
    if (!target) return false;
    const jid = getSegmentJournalId(target);
    const pid = getSegmentPageId(target);
    const pdate = target.parent_date;

    const siblingIndices: number[] = [];
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (getSegmentJournalId(s) !== jid) continue;
      if (getSegmentPageId(s) !== pid) continue;
      if (pid === null && s.parent_date !== pdate) continue;
      siblingIndices.push(i);
    }
    const posInGroup = siblingIndices.findIndex((idx) => segs[idx].id === segmentId);
    if (posInGroup < 0) return false;
    const swapPos = direction === 'up' ? posInGroup - 1 : posInGroup + 1;
    if (swapPos < 0 || swapPos >= siblingIndices.length) return false;

    const idxA = siblingIndices[posInGroup];
    const idxB = siblingIndices[swapPos];
    const now = Date.now();
    const next = [...segs];
    const segA = { ...next[idxA], updated_at: now };
    const segB = { ...next[idxB], updated_at: now };
    next[idxA] = segB;
    next[idxB] = segA;
    applyStructure(next, [segA.id, segB.id]);
    return true;
  },

  duplicateSegment: (segmentId) => {
    const segs = get().segments;
    const idx = segs.findIndex((s) => s.id === segmentId);
    if (idx < 0) return null;
    const orig = segs[idx];
    const now = Date.now();
    const clone = createSegment(orig.segment_type, orig.text, idx + 1, orig.parent_date, {
      journal_id: getSegmentJournalId(orig),
      page_id: getSegmentPageId(orig),
      created_at: now,
      updated_at: now,
      starred: Boolean(orig.starred),
      deleted_at: null,
    });
    const next = [...segs.slice(0, idx + 1), clone, ...segs.slice(idx + 1)];
    applyStructure(next, [clone.id]);
    return clone;
  },

  duplicatePage: async (pageId) => {
    const orig = get().pages.find((p) => p.id === pageId);
    if (!orig) return null;
    const now = Date.now();
    const clonePage: JournalPage = {
      id: generatePageId(),
      journal_id: orig.journal_id,
      section_id: orig.section_id,
      title: `${orig.title} (Copy)`,
      sort_order: orig.sort_order + 1,
      pinned: false,
      deleted_at: null,
      created_at: now,
      updated_at: now,
    };
    const origSegs = get().segments.filter((s) => getSegmentPageId(s) === pageId);
    const clonedSegs = origSegs.map((s, i) =>
      createSegment(s.segment_type, s.text, i, s.parent_date, {
        journal_id: orig.journal_id,
        page_id: clonePage.id,
        created_at: now + i,
        updated_at: now + i,
        starred: Boolean(s.starred),
        deleted_at: null,
      })
    );
    set((st) => ({ pages: [...st.pages, clonePage] }));
    await upsertJournalPage(clonePage, dbRef);
    if (clonedSegs.length > 0) {
      applyStructure(
        [...get().segments, ...clonedSegs],
        clonedSegs.map((s) => s.id)
      );
    }
    notifyFlushListeners();
    return clonePage;
  },

  splitSegmentAtText: (segmentId, beforeText, afterText) => {
    const segs = get().segments;
    const idx = segs.findIndex((s) => s.id === segmentId);
    if (idx < 0) return null;
    const orig = segs[idx];
    const now = Date.now();
    const updatedOrig: JournalSegment = {
      ...orig,
      text: beforeText,
      updated_at: now,
    };
    const second = createSegment('text', afterText, idx + 1, orig.parent_date, {
      journal_id: getSegmentJournalId(orig),
      page_id: getSegmentPageId(orig),
      created_at: now + 1,
      updated_at: now + 1,
    });
    const next = [...segs.slice(0, idx), updatedOrig, second, ...segs.slice(idx + 1)];
    applyStructure(next, [updatedOrig.id, second.id]);
    return second;
  },

  mergeTextSegments: async (segmentIds) => {
    const idSet = new Set(segmentIds);
    const selected = get().segments.filter(
      (s) => idSet.has(s.id) && isTextSegment(s)
    );
    if (selected.length < 2) return null;
    const first = selected[0];
    const rest = selected.slice(1);
    const combinedText = selected
      .map((s) => (s.text ?? '').trim())
      .filter((t) => t.length > 0)
      .join('\n\n');
    const now = Date.now();
    const removedIds = new Set(rest.map((s) => s.id));
    for (const id of removedIds) pendingUpserts.delete(id);
    const next = get()
      .segments.filter((s) => !removedIds.has(s.id))
      .map((s) =>
        s.id === first.id ? { ...s, text: combinedText, updated_at: now } : s
      );
    applyStructure(next, [first.id]);
    await softDeleteSegmentRows(Array.from(removedIds), now, dbRef);
    notifyFlushListeners();
    return {
      targetId: first.id,
      previousTargetText: first.text ?? '',
      removed: rest,
    };
  },

  restoreMergedSegments: async (targetId, previousTargetText, removed) => {
    get().updateSegmentText(targetId, previousTargetText);
    if (removed.length > 0) {
      await get().restoreSegments(removed);
    }
  },

  insertTextSegmentAfter: (afterSegmentId, text) => {
    const segs = get().segments;
    const idx = segs.findIndex((s) => s.id === afterSegmentId);
    if (idx < 0) return null;
    const anchor = segs[idx];
    const now = Date.now();
    const seg = createSegment('text', text, idx + 1, anchor.parent_date, {
      journal_id: getSegmentJournalId(anchor),
      page_id: getSegmentPageId(anchor),
      created_at: now,
      updated_at: now,
    });
    const next = [...segs.slice(0, idx + 1), seg, ...segs.slice(idx + 1)];
    applyStructure(next, [seg.id]);
    return seg;
  },

  renameSection: async (sectionId, rawName) => {
    const name = rawName.trim();
    if (!name) return;
    const now = Date.now();
    await renameJournalSectionRow(sectionId, name, now, dbRef);
    set({
      sections: get().sections.map((s) =>
        s.id === sectionId ? { ...s, name, updated_at: now } : s
      ),
    });
    notifyFlushListeners();
  },

  deleteSection: async (sectionId) => {
    const now = Date.now();
    await deleteSectionMovingPagesToUnfiled(sectionId, now, dbRef);
    set({
      sections: get().sections.filter((s) => s.id !== sectionId),
      pages: get().pages.map((p) =>
        p.section_id === sectionId ? { ...p, section_id: null, updated_at: now } : p
      ),
    });
    notifyFlushListeners();
  },

  createPage: async (journalId, opts) => {
    const now = Date.now();
    const title = (opts?.title ?? '').trim() || 'Untitled page';
    const sectionId = opts?.sectionId ?? null;
    const existing = get().pages;
    const maxSort = existing
      .filter((p) => p.journal_id === journalId && p.section_id === sectionId)
      .reduce((m, p) => Math.max(m, p.sort_order), -1);
    const page: JournalPage = {
      id: generatePageId(),
      journal_id: journalId,
      section_id: sectionId,
      title,
      sort_order: maxSort + 1,
      created_at: now,
      updated_at: now,
    };
    set({ pages: [page, ...existing] });
    try {
      await upsertJournalPage(page, dbRef);
      notifyFlushListeners();
      return page;
    } catch (err) {
      set((s) => ({
        pages: s.pages.filter((p) => p.id !== page.id),
      }));
      throw err;
    }
  },

  renamePage: async (pageId, rawTitle) => {
    const title = rawTitle.trim() || 'Untitled page';
    const now = Date.now();
    await updateJournalPageRow(pageId, { title }, now, dbRef);
    set({
      pages: get().pages.map((p) =>
        p.id === pageId ? { ...p, title, updated_at: now } : p
      ),
    });
    notifyFlushListeners();
  },

  movePageToSection: async (pageId, sectionId) => {
    const now = Date.now();
    await updateJournalPageRow(pageId, { section_id: sectionId ?? null }, now, dbRef);
    set({
      pages: get().pages.map((p) =>
        p.id === pageId
          ? { ...p, section_id: sectionId ?? null, updated_at: now }
          : p
      ),
    });
    notifyFlushListeners();
  },

  deletePage: async (pageId) => {
    await flushPending();
    const { segments, pages, activePageId } = get();
    const doomedIds = segments
      .filter((s) => getSegmentPageId(s) === pageId)
      .map((s) => s.id);
    if (doomedIds.length > 0) {
      const doomedSet = new Set(doomedIds);
      applyStructure(
        segments.filter((s) => !doomedSet.has(s.id)),
        []
      );
      for (const id of doomedIds) {
        markDeleted(id);
      }
      await flushPending();
    }
    pendingPageTouches.delete(pageId);
    await deleteJournalPageRow(pageId, dbRef);
    set({
      pages: pages.filter((p) => p.id !== pageId),
      activePageId: activePageId === pageId ? null : activePageId,
    });
    notifyFlushListeners();
  },

  movePageToJournal: async (pageId, targetJournalId, targetSectionId = null) => {
    const { journals, pages, segments, activePageId } = get();
    const page = pages.find((p) => p.id === pageId);
    const targetJournal = journals.find((j) => j.id === targetJournalId);
    if (!page || !targetJournal || page.journal_id === targetJournalId) {
      return null;
    }
    const pageSegs = segments.filter((s) => getSegmentPageId(s) === pageId);
    const countable = pageSegs.filter(isCountableEntrySegment);
    const movingSegs = countable.length > 0 ? countable : pageSegs;

    const snapshot: MoveUndoSnapshot = {
      movedIds: movingSegs.map((s) => s.id),
      targetJournalId,
      previousSegments: segments.map((s) => ({ ...s })),
      previousPages: pages.map((p) => ({ ...p })),
    };

    const now = Date.now();
    const targetIsBinder = getJournalLayoutMode(targetJournal) === 'binder';
    const movingSet = new Set(movingSegs.map((s) => s.id));
    const remaining = segments.filter((s) => !movingSet.has(s.id));
    const targetExisting = remaining.filter(
      (s) => getSegmentJournalId(s) === targetJournalId
    );
    const others = remaining.filter(
      (s) => getSegmentJournalId(s) !== targetJournalId
    );

    if (targetIsBinder) {
      // Move page record itself into the destination binder journal
      await updateJournalPageRow(
        pageId,
        { journal_id: targetJournalId, section_id: targetSectionId ?? null },
        now,
        dbRef
      );
      const updatedTarget = insertChronologically(
        targetExisting,
        movingSegs,
        targetJournalId,
        now,
        pageId
      );
      applyStructure(
        sortAllSegments([...others, ...updatedTarget]),
        movingSegs.map((s) => s.id)
      );
      set({
        pages: pages.map((p) =>
          p.id === pageId
            ? {
                ...p,
                journal_id: targetJournalId,
                section_id: targetSectionId ?? null,
                updated_at: now,
              }
            : p
        ),
        activePageId: activePageId === pageId ? null : activePageId,
      });
    } else {
      // Moving a binder page into a stream journal: flatten its writing chronologically
      // with page_id = null and remove the now-empty page record.
      const updatedTarget = insertChronologically(
        targetExisting,
        movingSegs,
        targetJournalId,
        now,
        null
      );
      applyStructure(
        sortAllSegments([...others, ...updatedTarget]),
        movingSegs.map((s) => s.id)
      );
      pendingPageTouches.delete(pageId);
      await deleteJournalPageRow(pageId, dbRef);
      set({
        pages: pages.filter((p) => p.id !== pageId),
        activePageId: activePageId === pageId ? null : activePageId,
      });
    }

    await flushPending();
    notifyFlushListeners();
    return snapshot;
  },

  moveSegments: (segmentIds, targetJournalId, opts) => {
    if (segmentIds.length === 0) return null;
    const { segments, journals, pages } = get();
    const targetJournal = journals.find((j) => j.id === targetJournalId);
    if (!targetJournal) return null;

    const idSet = new Set(segmentIds);
    const moving = segments.filter(
      (s) => idSet.has(s.id) && getSegmentJournalId(s) !== targetJournalId
    );
    if (moving.length === 0) return null;

    const now = Date.now();
    const targetIsBinder = getJournalLayoutMode(targetJournal) === 'binder';
    let targetPageId: string | null = null;
    let createdPage: JournalPage | null = null;

    if (targetIsBinder) {
      const sectionId = opts?.targetSectionId ?? null;
      const maxSort = pages
        .filter((p) => p.journal_id === targetJournalId && p.section_id === sectionId)
        .reduce((m, p) => Math.max(m, p.sort_order), -1);
      createdPage = {
        id: generatePageId(),
        journal_id: targetJournalId,
        section_id: sectionId,
        title: (opts?.targetPageTitle ?? '').trim() || deriveMovedPageTitle(moving),
        sort_order: maxSort + 1,
        created_at: now,
        updated_at: now,
      };
      targetPageId = createdPage.id;
      void upsertJournalPage(createdPage, dbRef);
      set({ pages: [createdPage, ...pages] });
    }

    const snapshot: MoveUndoSnapshot = {
      movedIds: moving.map((s) => s.id),
      targetJournalId,
      previousSegments: segments.map((s) => ({ ...s })),
      createdPageId: createdPage?.id ?? null,
      previousPages: pages.map((p) => ({ ...p })),
    };

    const movingSet = new Set(moving.map((s) => s.id));
    const remaining = segments.filter((s) => !movingSet.has(s.id));
    const targetExisting = remaining.filter(
      (s) => getSegmentJournalId(s) === targetJournalId
    );
    const others = remaining.filter(
      (s) => getSegmentJournalId(s) !== targetJournalId
    );

    const updatedTarget = insertChronologically(
      targetExisting,
      moving,
      targetJournalId,
      now,
      targetPageId
    );

    const combined = sortAllSegments([...others, ...updatedTarget]);
    applyStructure(
      combined,
      moving.map((s) => s.id)
    );
    void flushPending();
    return snapshot;
  },

  restoreMoveUndo: (snapshot) => {
    const now = Date.now();
    const movedSet = new Set(snapshot.movedIds);
    const restored = snapshot.previousSegments.map((s) =>
      movedSet.has(s.id) ? { ...s, updated_at: now } : { ...s }
    );
    if (snapshot.createdPageId) {
      pendingPageTouches.delete(snapshot.createdPageId);
      void deleteJournalPageRow(snapshot.createdPageId, dbRef);
    }
    if (snapshot.previousPages) {
      const db = dbRef;
      if (db) {
        void db
          .withTransactionAsync(async () => {
            for (const p of snapshot.previousPages!) {
              await upsertJournalPage(p, db);
            }
          })
          .catch(() => {});
      }
      set({ pages: snapshot.previousPages.map((p) => ({ ...p })) });
    }
    applyStructure(sortAllSegments(restored), snapshot.movedIds);
    void flushPending();
  },

  insertSegment: (seg, atIndex) => {
    const segs = get().segments;
    const normalized: JournalSegment = {
      ...seg,
      journal_id: seg.journal_id || get().activeJournalId || MAIN_JOURNAL_ID,
    };
    const idx = atIndex ?? segs.length;
    applyStructure(
      [...segs.slice(0, idx), normalized, ...segs.slice(idx)],
      [normalized.id]
    );
  },

  insertSegments: (newSegs, atIndex) => {
    const segs = get().segments;
    const fallbackJournal = get().activeJournalId || MAIN_JOURNAL_ID;
    const normalized = newSegs.map((s) => ({
      ...s,
      journal_id: s.journal_id || fallbackJournal,
    }));
    const next = [
      ...segs.slice(0, atIndex),
      ...normalized,
      ...segs.slice(atIndex),
    ];
    applyStructure(
      next,
      normalized.map((s) => s.id)
    );
  },

  updateSegmentText: (id, text) => {
    const state = get();
    const idx = state.segments.findIndex((s) => s.id === id);
    if (idx === -1) return;
    const prev = state.segments[idx];
    if ((prev.text ?? '') === text) return;

    const now = Date.now();
    const changed: JournalSegment = { ...prev, text, updated_at: now };
    const nextSegs = state.segments.slice();
    nextSegs[idx] = changed;

    const jid = getSegmentJournalId(changed);
    const prevBucket = state.segmentsByJournalId[jid];
    const bIdx = prevBucket ? prevBucket.findIndex((s) => s.id === id) : -1;

    if (prevBucket && bIdx !== -1) {
      const nextBucket = prevBucket.slice();
      nextBucket[bIdx] = changed;
      const nextByJournal = { ...state.segmentsByJournalId, [jid]: nextBucket };

      let counts = tagCountsByJournal.get(jid);
      if (!counts) {
        counts = new Map<string, number>();
        for (const seg of prevBucket) {
          if (seg.text) {
            const seen = new Set(extractHashtags(seg.text));
            for (const t of seen) {
              counts.set(t, (counts.get(t) ?? 0) + 1);
            }
          }
        }
        tagCountsByJournal.set(jid, counts);
      }

      const oldSet = prev.text ? new Set(extractHashtags(prev.text)) : null;
      const newSet = text ? new Set(extractHashtags(text)) : null;
      let tagsChanged = false;
      if (oldSet) {
        for (const t of oldSet) {
          if (!newSet || !newSet.has(t)) {
            const nextCount = (counts.get(t) ?? 1) - 1;
            if (nextCount <= 0) {
              counts.delete(t);
              tagsChanged = true;
            } else {
              counts.set(t, nextCount);
            }
          }
        }
      }
      if (newSet) {
        for (const t of newSet) {
          if (!oldSet || !oldSet.has(t)) {
            const nextCount = (counts.get(t) ?? 0) + 1;
            counts.set(t, nextCount);
            if (nextCount === 1) {
              tagsChanged = true;
            }
          }
        }
      }

      const nextTagsByJournal = tagsChanged
        ? { ...state.tagsByJournalId, [jid]: Array.from(counts.keys()).sort() }
        : state.tagsByJournalId;

      rawSet({
        segments: nextSegs,
        segmentsByJournalId: nextByJournal,
        tagsByJournalId: nextTagsByJournal,
        datesByJournalId: state.datesByJournalId,
        segmentsRevision: state.segmentsRevision + 1,
      });
    } else {
      set({
        segments: nextSegs,
        segmentsRevision: state.segmentsRevision + 1,
      });
    }

    markDirty(changed);
  },

  deleteSegment: (id) => {
    const segs = get().segments;
    applyStructure(
      segs.filter((s) => s.id !== id),
      []
    );
    markDeleted(id);
  },

  replaceRange: (startIndex, newSegs) => {
    const segs = get().segments;
    const safeStart = Math.max(0, Math.min(startIndex, segs.length));
    const fallbackJournal =
      segs[safeStart]?.journal_id || get().activeJournalId || MAIN_JOURNAL_ID;
    const normalized = newSegs.map((s) => ({
      ...s,
      journal_id: s.journal_id || fallbackJournal,
    }));
    const next = [
      ...segs.slice(0, safeStart),
      ...normalized,
      ...segs.slice(safeStart + 1),
    ];
    applyStructure(
      next,
      normalized.map((s) => s.id)
    );
  },

  reorderSegments: () => {
    const segs = get().segments;
    applyStructure(
      segs,
      segs.map((s) => s.id)
    );
  },

  flush: flushPending,

  _replaceSegments: (segs) =>
    set((state) => ({
      segments: sortAllSegments(segs),
      segmentsRevision: state.segmentsRevision + 1,
    })),
  };
});
