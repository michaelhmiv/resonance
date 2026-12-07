/**
 * SQLite queries for the `journals` table (Migration v8).
 *
 * Enforces locked invariants:
 *  - Main Journal (`id = 'main'`, `is_main = 1`) always exists and can never be
 *    renamed, archived, or deleted in v1.
 *  - Deleting a journal never destroys writing: in one transaction, all its
 *    entries are reassigned to `'main'` via in-place UPSERT (preserving FKs on
 *    diary_media, vectors, and people), the journal row is deleted, and a
 *    `'journal'` sync tombstone is recorded.
 */

import { MAIN_JOURNAL_ID, type Journal, type JournalSegment } from '@resonance/core';
import { getDatabase, type DatabaseConnection } from '../database';
import { recordTombstone } from './tombstoneQueries';

const KEY_LAST_ACTIVE_JOURNAL_ID = 'last_active_journal_id';

export interface JournalRow {
  id: string;
  name: string;
  is_main: number;
  archived_at: number | null;
  sort_order: number;
  created_at: number;
  updated_at: number;
}

export function rowToJournal(row: JournalRow): Journal {
  return {
    id: row.id,
    name: row.name,
    is_main: row.is_main === 1 || row.id === MAIN_JOURNAL_ID,
    archived_at: row.archived_at ?? null,
    sort_order: row.sort_order ?? 0,
    created_at: row.created_at ?? 0,
    updated_at: row.updated_at ?? 0,
  };
}

export function createMainJournalRecord(): Journal {
  return {
    id: MAIN_JOURNAL_ID,
    name: 'Main Journal',
    is_main: true,
    archived_at: null,
    sort_order: 0,
    created_at: 0,
    updated_at: 0,
  };
}

export function generateJournalId(): string {
  return `jrn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export async function getAllJournals(
  dbOverride?: DatabaseConnection | null
): Promise<Journal[]> {
  const db = dbOverride ?? getDatabase();
  if (!db) return [createMainJournalRecord()];

  await db.runAsync(
    `INSERT OR IGNORE INTO journals
       (id, name, is_main, archived_at, sort_order, created_at, updated_at)
     VALUES (?, 'Main Journal', 1, NULL, 0, 0, 0);`,
    [MAIN_JOURNAL_ID]
  );

  const rows = await db.getAllAsync<JournalRow>(
    `SELECT id, name, is_main, archived_at, sort_order, created_at, updated_at
     FROM journals
     ORDER BY is_main DESC, sort_order ASC, created_at ASC;`
  );
  const mapped = rows.map(rowToJournal);
  if (!mapped.some((j) => j.id === MAIN_JOURNAL_ID)) {
    mapped.unshift(createMainJournalRecord());
  }
  return mapped;
}

export async function upsertJournal(
  journal: Journal,
  dbOverride?: DatabaseConnection | null
): Promise<void> {
  const db = dbOverride ?? getDatabase();
  if (!db) return;
  await db.runAsync(
    `INSERT INTO journals
       (id, name, is_main, archived_at, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       is_main = excluded.is_main,
       archived_at = excluded.archived_at,
       sort_order = excluded.sort_order,
       updated_at = excluded.updated_at;`,
    [
      journal.id,
      journal.name,
      journal.is_main ? 1 : 0,
      journal.archived_at,
      journal.sort_order,
      journal.created_at,
      journal.updated_at,
    ]
  );
}

export async function renameJournalRow(
  journalId: string,
  name: string,
  updatedAt: number,
  dbOverride?: DatabaseConnection | null
): Promise<void> {
  if (journalId === MAIN_JOURNAL_ID) return;
  const db = dbOverride ?? getDatabase();
  if (!db) return;
  await db.runAsync(
    `UPDATE journals SET name = ?, updated_at = ? WHERE id = ? AND is_main = 0;`,
    [name, updatedAt, journalId]
  );
}

export async function setJournalArchivedRow(
  journalId: string,
  archivedAt: number | null,
  updatedAt: number,
  dbOverride?: DatabaseConnection | null
): Promise<void> {
  if (journalId === MAIN_JOURNAL_ID) return;
  const db = dbOverride ?? getDatabase();
  if (!db) return;
  await db.runAsync(
    `UPDATE journals SET archived_at = ?, updated_at = ? WHERE id = ? AND is_main = 0;`,
    [archivedAt, updatedAt, journalId]
  );
}

/**
 * Atomically delete a non-main journal while preserving all of its writing:
 *  1. Upsert the chronologically merged Main segments (in-place UPDATE on
 *     existing IDs so ON DELETE CASCADE FKs on media/vectors/people stay intact).
 *  2. Delete any empty stub segments left behind in the deleted journal.
 *  3. Delete the journal row from `journals`.
 *  4. Record a `'journal'` tombstone for two-way sync.
 */
export async function deleteJournalMovingEntriesToMain(params: {
  journalId: string;
  updatedMainSegments: JournalSegment[];
  droppedEmptyStubIds: string[];
  dbOverride?: DatabaseConnection | null;
}): Promise<void> {
  const { journalId, updatedMainSegments, droppedEmptyStubIds, dbOverride } = params;
  if (journalId === MAIN_JOURNAL_ID) {
    throw new Error('Cannot delete the built-in Main Journal.');
  }
  const db = dbOverride ?? getDatabase();
  if (!db) return;

  await db.withTransactionAsync(async () => {
    for (const seg of updatedMainSegments) {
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
        [
          seg.id,
          MAIN_JOURNAL_ID,
          seg.created_at,
          seg.updated_at,
          seg.segment_type,
          seg.text,
          seg.position_index,
          seg.parent_date,
        ]
      );
    }

    for (const stubId of droppedEmptyStubIds) {
      await db.runAsync(`DELETE FROM journal_segments WHERE id = ?;`, [stubId]);
    }

    await db.runAsync(`DELETE FROM journals WHERE id = ? AND is_main = 0;`, [journalId]);
    await recordTombstone('journal', journalId, db);
  });
}

export async function getLastActiveJournalId(
  dbOverride?: DatabaseConnection | null
): Promise<string> {
  const db = dbOverride ?? getDatabase();
  if (!db) return MAIN_JOURNAL_ID;
  try {
    const row = await db.getFirstAsync<{ value: string }>(
      `SELECT value FROM app_settings WHERE key = ?;`,
      [KEY_LAST_ACTIVE_JOURNAL_ID]
    );
    return row?.value || MAIN_JOURNAL_ID;
  } catch {
    return MAIN_JOURNAL_ID;
  }
}

export async function setLastActiveJournalId(
  journalId: string,
  dbOverride?: DatabaseConnection | null
): Promise<void> {
  const db = dbOverride ?? getDatabase();
  if (!db) return;
  try {
    await db.runAsync(
      `INSERT INTO app_settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value;`,
      [KEY_LAST_ACTIVE_JOURNAL_ID, journalId]
    );
  } catch {
    // Non-fatal UI preference
  }
}
