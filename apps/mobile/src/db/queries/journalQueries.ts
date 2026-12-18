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

import {
  MAIN_JOURNAL_ID,
  type Journal,
  type JournalLayoutMode,
  type JournalPage,
  type JournalSection,
  type JournalSegment,
} from '@resonance/core';
import { getDatabase, type DatabaseConnection } from '../database';
import { recordTombstone } from './tombstoneQueries';

const KEY_LAST_ACTIVE_JOURNAL_ID = 'last_active_journal_id';

export interface JournalRow {
  id: string;
  name: string;
  is_main: number;
  layout_mode?: string | null;
  archived_at: number | null;
  sort_order: number;
  created_at: number;
  updated_at: number;
}

export function rowToJournal(row: JournalRow): Journal {
  const isMain = row.is_main === 1 || row.id === MAIN_JOURNAL_ID;
  const layoutMode: JournalLayoutMode =
    !isMain && row.layout_mode === 'binder' ? 'binder' : 'stream';
  return {
    id: row.id,
    name: row.name,
    is_main: isMain,
    layout_mode: layoutMode,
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
    layout_mode: 'stream',
    archived_at: null,
    sort_order: 0,
    created_at: 0,
    updated_at: 0,
  };
}

export function generateJournalId(): string {
  return `jrn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function generateSectionId(): string {
  return `sec_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function generatePageId(): string {
  return `pg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export async function getAllJournals(
  dbOverride?: DatabaseConnection | null
): Promise<Journal[]> {
  const db = dbOverride ?? getDatabase();
  if (!db) return [createMainJournalRecord()];

  await db.runAsync(
    `INSERT OR IGNORE INTO journals
       (id, name, is_main, layout_mode, archived_at, sort_order, created_at, updated_at)
     VALUES (?, 'Main Journal', 1, 'stream', NULL, 0, 0, 0);`,
    [MAIN_JOURNAL_ID]
  );

  const rows = await db.getAllAsync<JournalRow>(
    `SELECT id, name, is_main, layout_mode, archived_at, sort_order, created_at, updated_at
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
  const layoutMode: JournalLayoutMode =
    journal.is_main || journal.id === MAIN_JOURNAL_ID
      ? 'stream'
      : journal.layout_mode === 'binder'
        ? 'binder'
        : 'stream';
  await db.runAsync(
    `INSERT INTO journals
       (id, name, is_main, layout_mode, archived_at, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       is_main = excluded.is_main,
       layout_mode = excluded.layout_mode,
       archived_at = excluded.archived_at,
       sort_order = excluded.sort_order,
       updated_at = excluded.updated_at;`,
    [
      journal.id,
      journal.name,
      journal.is_main ? 1 : 0,
      layoutMode,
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
           (id, journal_id, page_id, created_at, updated_at, segment_type, text, position_index, parent_date)
         VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           journal_id = excluded.journal_id,
           page_id = NULL,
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

    // Clean up and tombstone any Quiet Binder pages and sections belonging to this journal
    const pageRows = await db.getAllAsync<{ id: string }>(
      `SELECT id FROM journal_pages WHERE journal_id = ?;`,
      [journalId]
    );
    const sectionRows = await db.getAllAsync<{ id: string }>(
      `SELECT id FROM journal_sections WHERE journal_id = ?;`,
      [journalId]
    );
    await db.runAsync(`DELETE FROM journal_pages WHERE journal_id = ?;`, [journalId]);
    await db.runAsync(`DELETE FROM journal_sections WHERE journal_id = ?;`, [journalId]);
    for (const p of pageRows) {
      await recordTombstone('journal_page', p.id, db);
    }
    for (const sec of sectionRows) {
      await recordTombstone('journal_section', sec.id, db);
    }

    await db.runAsync(`DELETE FROM journals WHERE id = ? AND is_main = 0;`, [journalId]);
    await recordTombstone('journal', journalId, db);
  });
}

// ── Quiet Binder sections & pages (Migration v10) ─────────────────────────────

export async function getAllJournalSections(
  dbOverride?: DatabaseConnection | null
): Promise<JournalSection[]> {
  const db = dbOverride ?? getDatabase();
  if (!db) return [];
  return db.getAllAsync<JournalSection>(
    `SELECT id, journal_id, name, sort_order, created_at, updated_at
     FROM journal_sections
     ORDER BY journal_id ASC, sort_order ASC, created_at ASC;`
  );
}

export async function upsertJournalSection(
  section: JournalSection,
  dbOverride?: DatabaseConnection | null
): Promise<void> {
  const db = dbOverride ?? getDatabase();
  if (!db) return;
  await db.runAsync(
    `INSERT INTO journal_sections
       (id, journal_id, name, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       journal_id = excluded.journal_id,
       name = excluded.name,
       sort_order = excluded.sort_order,
       updated_at = excluded.updated_at;`,
    [
      section.id,
      section.journal_id,
      section.name,
      section.sort_order,
      section.created_at,
      section.updated_at,
    ]
  );
}

export async function renameJournalSectionRow(
  sectionId: string,
  name: string,
  updatedAt: number,
  dbOverride?: DatabaseConnection | null
): Promise<void> {
  const db = dbOverride ?? getDatabase();
  if (!db) return;
  await db.runAsync(
    `UPDATE journal_sections SET name = ?, updated_at = ? WHERE id = ?;`,
    [name, updatedAt, sectionId]
  );
}

/**
 * Delete a Quiet Binder section without losing any of its pages:
 * moves all child pages to Unfiled (`section_id = NULL`), deletes the section,
 * and records a `'journal_section'` sync tombstone in one transaction.
 */
export async function deleteSectionMovingPagesToUnfiled(
  sectionId: string,
  updatedAt: number,
  dbOverride?: DatabaseConnection | null
): Promise<void> {
  const db = dbOverride ?? getDatabase();
  if (!db) return;
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      `UPDATE journal_pages SET section_id = NULL, updated_at = ? WHERE section_id = ?;`,
      [updatedAt, sectionId]
    );
    await db.runAsync(`DELETE FROM journal_sections WHERE id = ?;`, [sectionId]);
    await recordTombstone('journal_section', sectionId, db);
  });
}

export async function getAllJournalPages(
  dbOverride?: DatabaseConnection | null
): Promise<JournalPage[]> {
  const db = dbOverride ?? getDatabase();
  if (!db) return [];
  const rows = await db.getAllAsync<JournalPage>(
    `SELECT id, journal_id, section_id, title, sort_order, created_at, updated_at
     FROM journal_pages
     ORDER BY journal_id ASC, sort_order ASC, updated_at DESC;`
  );
  return rows.map((r) => ({ ...r, section_id: r.section_id ?? null }));
}

export async function upsertJournalPage(
  page: JournalPage,
  dbOverride?: DatabaseConnection | null
): Promise<void> {
  const db = dbOverride ?? getDatabase();
  if (!db) return;
  await db.runAsync(
    `INSERT INTO journal_pages
       (id, journal_id, section_id, title, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       journal_id = excluded.journal_id,
       section_id = excluded.section_id,
       title = excluded.title,
       sort_order = excluded.sort_order,
       updated_at = excluded.updated_at;`,
    [
      page.id,
      page.journal_id,
      page.section_id ?? null,
      page.title,
      page.sort_order,
      page.created_at,
      page.updated_at,
    ]
  );
}

export async function updateJournalPageRow(
  pageId: string,
  patch: { title?: string; section_id?: string | null; journal_id?: string; sort_order?: number },
  updatedAt: number,
  dbOverride?: DatabaseConnection | null
): Promise<void> {
  const db = dbOverride ?? getDatabase();
  if (!db) return;
  const sets: string[] = ['updated_at = ?'];
  const args: (string | number | null)[] = [updatedAt];
  if (patch.title !== undefined) {
    sets.push('title = ?');
    args.push(patch.title);
  }
  if (patch.section_id !== undefined) {
    sets.push('section_id = ?');
    args.push(patch.section_id);
  }
  if (patch.journal_id !== undefined) {
    sets.push('journal_id = ?');
    args.push(patch.journal_id);
  }
  if (patch.sort_order !== undefined) {
    sets.push('sort_order = ?');
    args.push(patch.sort_order);
  }
  args.push(pageId);
  await db.runAsync(
    `UPDATE journal_pages SET ${sets.join(', ')} WHERE id = ?;`,
    args
  );
}

export async function deleteJournalPageRow(
  pageId: string,
  dbOverride?: DatabaseConnection | null
): Promise<void> {
  const db = dbOverride ?? getDatabase();
  if (!db) return;
  await db.withTransactionAsync(async () => {
    await db.runAsync(`DELETE FROM journal_pages WHERE id = ?;`, [pageId]);
    await recordTombstone('journal_page', pageId, db);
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
