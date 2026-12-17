/**
 * Journal document store — the living document state across multiple journals.
 *
 * Single source of truth for the `journals` list, `activeJournalId`, and the
 * ordered segment list across all journals. Loads from SQLite on mount, and
 * persists edits through a debounced auto-save (~1.2s after the last keystroke)
 * so writing always feels local and immediate while the database stays
 * consistent.
 *
 * `position_index` is kept contiguous `0..n-1` per `journal_id`, so structural
 * edits inside one journal only dirty rows belonging to that journal.
 */

import { create } from 'zustand';
import {
  MAIN_JOURNAL_ID,
  getSegmentJournalId,
  insertChronologically,
  isCountableEntrySegment,
  reindexPositionsByJournal,
  type Journal,
} from '@resonance/core';

import type { DatabaseConnection } from '../db/database';
import {
  createMainJournalRecord,
  deleteJournalMovingEntriesToMain,
  generateJournalId,
  getAllJournals,
  getLastActiveJournalId,
  renameJournalRow,
  setJournalArchivedRow,
  setLastActiveJournalId,
  upsertJournal,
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
}

export interface JournalStoreState {
  /** All journals (Main Journal + user-created active & archived journals). */
  journals: Journal[];
  /** Currently viewed journal ID (defaults to `'main'`). */
  activeJournalId: string;
  /** Ordered segments across all journals (per-journal contiguous position_index). */
  segments: JournalSegment[];
  /** True while the initial load from SQLite is in flight. */
  loading: boolean;
  /** True while a debounced flush is writing to SQLite. */
  saving: boolean;
  /** Ms timestamp of the last successful flush (null until first save). */
  lastSavedAt: number | null;

  /** Load journals, segments, and last active journal from SQLite. */
  load: (db: DatabaseConnection) => Promise<void>;
  /** Switch the active journal (pruning any untouched empty stub in the previous journal). */
  setActiveJournal: (journalId: string) => void;
  /** Create a new user journal and return it. */
  createJournal: (name: string) => Promise<Journal>;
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
  /**
   * Move one or more segments into `targetJournalId` in chronological order,
   * preserving `parent_date` and `created_at`. Returns an undo snapshot.
   */
  moveSegments: (
    segmentIds: string[],
    targetJournalId: string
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
let activeFlushPromise: Promise<void> | null = null;
const flushListeners = new Set<() => void>();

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
  pendingDeletes.delete(seg.id);
  pendingUpserts.set(seg.id, {
    ...seg,
    journal_id: getSegmentJournalId(seg),
  });
  scheduleSave();
}

/** Queue a segment for deletion (and drop any pending upsert). */
function markDeleted(id: string): void {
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
 * Race-free serialized drain of all queued upserts & deletes into SQLite:
 *  - Concurrent callers (e.g. AppState backgrounding, deleteJournal, backup)
 *    await the in-flight drain instead of returning prematurely.
 *  - Keystrokes arriving while a SQLite transaction is in flight are NEVER
 *    wiped: only the exact snapshotted entries written in that batch are
 *    removed from the queues, and the loop immediately drains any newer edits.
 */
export async function flushPending(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }

  if (activeFlushPromise) {
    await activeFlushPromise;
    if (pendingUpserts.size === 0 && pendingDeletes.size === 0) {
      return;
    }
    return flushPending();
  }

  const db = dbRef;
  if (!db) return;
  if (pendingUpserts.size === 0 && pendingDeletes.size === 0) return;

  const runDrain = async () => {
    useJournalStore.setState({ saving: true });
    let wroteAny = false;
    try {
      while (pendingUpserts.size > 0 || pendingDeletes.size > 0) {
        const batchUpserts = new Map(pendingUpserts);
        const batchDeletes = new Set(pendingDeletes);

        await db.withTransactionAsync(async () => {
          for (const seg of batchUpserts.values()) {
            await db.runAsync(
              `INSERT INTO journal_segments
                (id, journal_id, created_at, updated_at, segment_type, text, position_index, parent_date)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET
                 journal_id = excluded.journal_id,
                 updated_at = excluded.updated_at,
                 segment_type = excluded.segment_type,
                 text = excluded.text,
                 position_index = excluded.position_index,
                 parent_date = excluded.parent_date;`,
              seg.id,
              getSegmentJournalId(seg),
              seg.created_at,
              seg.updated_at,
              seg.segment_type,
              seg.text,
              seg.position_index,
              seg.parent_date
            );
          }
          for (const id of batchDeletes) {
            await db.runAsync(`DELETE FROM journal_segments WHERE id = ?;`, id);
            await recordTombstone('journal_segment', id, db);
          }
        });

        // Remove ONLY the exact committed entries so edits typed mid-transaction survive!
        for (const [id, committedSeg] of batchUpserts.entries()) {
          if (pendingUpserts.get(id) === committedSeg) {
            pendingUpserts.delete(id);
          }
        }
        for (const id of batchDeletes) {
          if (!pendingUpserts.has(id)) {
            pendingDeletes.delete(id);
          }
        }
        wroteAny = true;
      }

      useJournalStore.setState({ saving: false, lastSavedAt: Date.now() });
      if (wroteAny) {
        notifyFlushListeners();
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
    prev.map((s) => [s.id, { pos: s.position_index, jid: getSegmentJournalId(s) }])
  );
  const reindexed = reindexPositionsByJournal(newSegments);
  const touchedSet = new Set(touchedIds);

  for (const s of reindexed) {
    const before = prevMeta.get(s.id);
    const jid = getSegmentJournalId(s);
    if (
      touchedSet.has(s.id) ||
      !before ||
      before.pos !== s.position_index ||
      before.jid !== jid
    ) {
      markDirty(s);
    }
  }

  useJournalStore.setState({ segments: reindexed });
}

export const useJournalStore = create<JournalStoreState>((set, get) => ({
  journals: [createMainJournalRecord()],
  activeJournalId: MAIN_JOURNAL_ID,
  segments: [],
  loading: false,
  saving: false,
  lastSavedAt: null,

  load: async (db) => {
    dbRef = db;
    set({ loading: true });
    try {
      const [journals, rows, savedActiveId] = await Promise.all([
        getAllJournals(db),
        db.getAllAsync<SegmentRow>(
          `SELECT id, journal_id, created_at, updated_at, segment_type, text, position_index, parent_date
           FROM journal_segments ORDER BY journal_id ASC, position_index ASC;`
        ),
        getLastActiveJournalId(db),
      ]);

      const validJournalIds = new Set(journals.map((j) => j.id));
      const segments = sortAllSegments(
        rows.map((r) => {
          const seg = rowToSegment(r);
          const jid = getSegmentJournalId(seg);
          return validJournalIds.has(jid)
            ? seg
            : { ...seg, journal_id: MAIN_JOURNAL_ID };
        })
      );

      // Keep current activeJournalId if valid, else saved pref, else 'main'
      const currentActive = get().activeJournalId;
      const nextActive = validJournalIds.has(currentActive)
        ? currentActive
        : validJournalIds.has(savedActiveId)
          ? savedActiveId
          : MAIN_JOURNAL_ID;

      set({
        journals,
        activeJournalId: nextActive,
        segments,
        loading: false,
        lastSavedAt: Date.now(),
      });
    } catch (err) {
      set({ loading: false });
      // eslint-disable-next-line no-console
      console.error('[journalStore] load failed:', err);
      throw err;
    }
  },

  setActiveJournal: (journalId) => {
    const { journals, activeJournalId: prevJournalId, segments } = get();
    const targetExists = journals.some((j) => j.id === journalId);
    const nextId = targetExists ? journalId : MAIN_JOURNAL_ID;

    // Req 12: If leaving an empty journal that only has untouched blank text stub(s),
    // prune them cleanly without recording tombstones so empty journals stay at 0.
    let nextSegments = segments;
    if (prevJournalId && prevJournalId !== nextId) {
      const prevSegs = segments.filter(
        (s) => getSegmentJournalId(s) === prevJournalId
      );
      const hasRealEntries = prevSegs.some(isCountableEntrySegment);
      if (!hasRealEntries && prevSegs.length > 0) {
        const stubIds = prevSegs
          .filter((s) => isTextSegment(s) && (s.text ?? '').trim().length === 0)
          .map((s) => s.id);
        if (stubIds.length > 0) {
          const stubSet = new Set(stubIds);
          nextSegments = segments.filter((s) => !stubSet.has(s.id));
          for (const stubId of stubIds) {
            pendingUpserts.delete(stubId);
            pendingDeletes.delete(stubId);
          }
          const db = dbRef;
          if (db) {
            void (async () => {
              for (const stubId of stubIds) {
                await db
                  .runAsync(`DELETE FROM journal_segments WHERE id = ?;`, stubId)
                  .catch(() => {});
              }
            })();
          }
        }
      }
    }

    set({ activeJournalId: nextId, segments: nextSegments });
    void setLastActiveJournalId(nextId, dbRef);
  },

  createJournal: async (rawName) => {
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
      archived_at: null,
      sort_order: maxSort + 1,
      created_at: now,
      updated_at: now,
    };
    await upsertJournal(journal, dbRef);
    set({ journals: [...existing, journal] });
    notifyFlushListeners();
    return journal;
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
    const nextActiveId =
      activeJournalId === journalId ? MAIN_JOURNAL_ID : activeJournalId;

    set({
      journals: nextJournals,
      segments: nextSegments,
      activeJournalId: nextActiveId,
      lastSavedAt: now,
    });
    if (nextActiveId !== activeJournalId) {
      void setLastActiveJournalId(nextActiveId, dbRef);
    }
    notifyFlushListeners();
  },

  moveSegments: (segmentIds, targetJournalId) => {
    if (segmentIds.length === 0) return null;
    const { segments, journals } = get();
    if (!journals.some((j) => j.id === targetJournalId)) return null;

    const idSet = new Set(segmentIds);
    const moving = segments.filter(
      (s) => idSet.has(s.id) && getSegmentJournalId(s) !== targetJournalId
    );
    if (moving.length === 0) return null;

    const snapshot: MoveUndoSnapshot = {
      movedIds: moving.map((s) => s.id),
      targetJournalId,
      previousSegments: segments.map((s) => ({ ...s })),
    };

    const now = Date.now();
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
      now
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
    const segs = get().segments;
    let changed: JournalSegment | null = null;
    set({
      segments: segs.map((s) => {
        if (s.id !== id) return s;
        changed = { ...s, text, updated_at: Date.now() };
        return changed;
      }),
    });
    if (changed) {
      markDirty(changed);
    }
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

  _replaceSegments: (segs) => set({ segments: sortAllSegments(segs) }),
}));
