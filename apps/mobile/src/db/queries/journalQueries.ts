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
} from '@resonance/core/types';
import { getDatabase, type DatabaseConnection } from '../database';
import { recordTombstone } from './tombstoneQueries';

const KEY_LAST_ACTIVE_JOURNAL_ID = 'last_active_journal_id';
const KEY_LAST_ACTIVE_PAGE_ID = 'last_active_page_id';

export interface JournalRow {
  id: string;
  name: string;
  is_main: number;
  layout_mode?: string | null;
  archived_at: number | null;
  sort_order: number;
  accent_color?: string | null;
  icon?: string | null;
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
    accent_color: row.accent_color ?? null,
    icon: row.icon ?? null,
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
    accent_color: null,
    icon: null,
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
       (id, name, is_main, layout_mode, archived_at, sort_order, accent_color, icon, created_at, updated_at)
     VALUES (?, 'Main Journal', 1, 'stream', NULL, 0, NULL, NULL, 0, 0);`,
    [MAIN_JOURNAL_ID]
  );

  const rows = await db.getAllAsync<JournalRow>(
    `SELECT id, name, is_main, layout_mode, archived_at, sort_order, accent_color, icon, created_at, updated_at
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
       (id, name, is_main, layout_mode, archived_at, sort_order, accent_color, icon, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       is_main = excluded.is_main,
       layout_mode = excluded.layout_mode,
       archived_at = excluded.archived_at,
       sort_order = excluded.sort_order,
       accent_color = excluded.accent_color,
       icon = excluded.icon,
       updated_at = excluded.updated_at;`,
    [
      journal.id,
      journal.name,
      journal.is_main ? 1 : 0,
      layoutMode,
      journal.archived_at,
      journal.sort_order,
      journal.accent_color ?? null,
      journal.icon ?? null,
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
 * Atomically convert a non-main journal between `'stream'` (Daily Stream) and
 * `'binder'` (Quiet Binder) while preserving all writing, media, echoes, and
 * sync tombstones:
 *  1. Updates `journals.layout_mode` and `updated_at`.
 *  2. Inserts any newly created Loose Pages (`stream -> binder`).
 *  3. Updates existing `journal_segments` in place (`page_id`, `position_index`,
 *     `updated_at`) so ON DELETE CASCADE foreign keys stay intact.
 *  4. Deletes untouched empty placeholder stubs.
 *  5. Deletes and tombstones old binder pages/sections (`binder -> stream`).
 */
export async function convertJournalLayoutModeRow(params: {
  journalId: string;
  targetMode: JournalLayoutMode;
  createdPages: JournalPage[];
  updatedSegments: JournalSegment[];
  droppedEmptyStubIds: string[];
  deletedPageIds: string[];
  deletedSectionIds: string[];
  updatedAt: number;
  dbOverride?: DatabaseConnection | null;
}): Promise<void> {
  const {
    journalId,
    targetMode,
    createdPages,
    updatedSegments,
    droppedEmptyStubIds,
    deletedPageIds,
    deletedSectionIds,
    updatedAt,
    dbOverride,
  } = params;
  if (journalId === MAIN_JOURNAL_ID) {
    throw new Error('Cannot change layout mode of the built-in Main Journal.');
  }
  const db = dbOverride ?? getDatabase();
  if (!db) return;

  await db.withTransactionAsync(async () => {
    await db.runAsync(
      `UPDATE journals SET layout_mode = ?, updated_at = ? WHERE id = ? AND is_main = 0;`,
      [targetMode, updatedAt, journalId]
    );

    for (const page of createdPages) {
      await db.runAsync(
        `INSERT INTO journal_pages
           (id, journal_id, section_id, title, sort_order, pinned, deleted_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           journal_id = excluded.journal_id,
           section_id = excluded.section_id,
           title = excluded.title,
           sort_order = excluded.sort_order,
           pinned = excluded.pinned,
           deleted_at = excluded.deleted_at,
           updated_at = excluded.updated_at;`,
        [
          page.id,
          page.journal_id,
          page.section_id ?? null,
          page.title,
          page.sort_order,
          page.pinned ? 1 : 0,
          page.deleted_at ?? null,
          page.created_at,
          page.updated_at,
        ]
      );
    }

    for (const seg of updatedSegments) {
      await db.runAsync(
        `UPDATE journal_segments
         SET page_id = ?, position_index = ?, updated_at = ?
         WHERE id = ? AND journal_id = ?;`,
        [seg.page_id ?? null, seg.position_index, seg.updated_at, seg.id, journalId]
      );
    }

    for (const stubId of droppedEmptyStubIds) {
      await db.runAsync(`DELETE FROM journal_segments WHERE id = ?;`, [stubId]);
    }

    for (const pageId of deletedPageIds) {
      await db.runAsync(`DELETE FROM journal_pages WHERE id = ?;`, [pageId]);
      await recordTombstone('journal_page', pageId, db);
    }

    for (const sectionId of deletedSectionIds) {
      await db.runAsync(`DELETE FROM journal_sections WHERE id = ?;`, [sectionId]);
      await recordTombstone('journal_section', sectionId, db);
    }
  });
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
  const rows = await db.getAllAsync<JournalSection>(
    `SELECT id, journal_id, name, sort_order, parent_section_id, deleted_at, created_at, updated_at
     FROM journal_sections
     WHERE deleted_at IS NULL
     ORDER BY journal_id ASC, sort_order ASC, created_at ASC;`
  );
  return rows.map((r) => ({
    ...r,
    parent_section_id: r.parent_section_id ?? null,
    deleted_at: r.deleted_at ?? null,
  }));
}

export async function upsertJournalSection(
  section: JournalSection,
  dbOverride?: DatabaseConnection | null
): Promise<void> {
  const db = dbOverride ?? getDatabase();
  if (!db) return;
  await db.runAsync(
    `INSERT INTO journal_sections
       (id, journal_id, name, sort_order, parent_section_id, deleted_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       journal_id = excluded.journal_id,
       name = excluded.name,
       sort_order = excluded.sort_order,
       parent_section_id = excluded.parent_section_id,
       deleted_at = excluded.deleted_at,
       updated_at = excluded.updated_at;`,
    [
      section.id,
      section.journal_id,
      section.name,
      section.sort_order,
      section.parent_section_id ?? null,
      section.deleted_at ?? null,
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
 * moves all child pages to Unfiled (`section_id = NULL`), promotes child
 * sections to top-level, deletes the section, and records a `'journal_section'`
 * sync tombstone in one transaction.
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
    await db.runAsync(
      `UPDATE journal_sections SET parent_section_id = NULL, updated_at = ? WHERE parent_section_id = ?;`,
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
  const rows = await db.getAllAsync<
    Omit<JournalPage, 'pinned'> & { pinned?: number | boolean | null }
  >(
    `SELECT id, journal_id, section_id, title, sort_order, pinned, deleted_at, created_at, updated_at
     FROM journal_pages
     WHERE deleted_at IS NULL
     ORDER BY journal_id ASC, sort_order ASC, updated_at DESC;`
  );
  return rows.map((r) => ({
    ...r,
    section_id: r.section_id ?? null,
    pinned: Boolean(r.pinned),
    deleted_at: r.deleted_at ?? null,
  }));
}

export async function upsertJournalPage(
  page: JournalPage,
  dbOverride?: DatabaseConnection | null
): Promise<void> {
  const db = dbOverride ?? getDatabase();
  if (!db) return;
  await db.runAsync(
    `INSERT INTO journal_pages
       (id, journal_id, section_id, title, sort_order, pinned, deleted_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       journal_id = excluded.journal_id,
       section_id = excluded.section_id,
       title = excluded.title,
       sort_order = excluded.sort_order,
       pinned = excluded.pinned,
       deleted_at = excluded.deleted_at,
       updated_at = excluded.updated_at;`,
    [
      page.id,
      page.journal_id,
      page.section_id ?? null,
      page.title,
      page.sort_order,
      page.pinned ? 1 : 0,
      page.deleted_at ?? null,
      page.created_at,
      page.updated_at,
    ]
  );
}

export async function updateJournalPageRow(
  pageId: string,
  patch: {
    title?: string;
    section_id?: string | null;
    journal_id?: string;
    sort_order?: number;
    pinned?: boolean;
    deleted_at?: number | null;
  },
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
  if (patch.pinned !== undefined) {
    sets.push('pinned = ?');
    args.push(patch.pinned ? 1 : 0);
  }
  if (patch.deleted_at !== undefined) {
    sets.push('deleted_at = ?');
    args.push(patch.deleted_at);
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

// ── Migration v11: Appearance, Reorder, Star/Pin, Trash Bin, On This Day ────

export async function updateJournalAppearanceRow(
  journalId: string,
  patch: { accent_color?: string | null; icon?: string | null },
  updatedAt: number,
  dbOverride?: DatabaseConnection | null
): Promise<void> {
  const db = dbOverride ?? getDatabase();
  if (!db) return;
  const sets: string[] = ['updated_at = ?'];
  const args: (string | number | null)[] = [updatedAt];
  if (patch.accent_color !== undefined) {
    sets.push('accent_color = ?');
    args.push(patch.accent_color);
  }
  if (patch.icon !== undefined) {
    sets.push('icon = ?');
    args.push(patch.icon);
  }
  args.push(journalId);
  await db.runAsync(`UPDATE journals SET ${sets.join(', ')} WHERE id = ?;`, args);
}

export async function updateJournalSortOrders(
  orderedIds: string[],
  updatedAt: number,
  dbOverride?: DatabaseConnection | null
): Promise<void> {
  const db = dbOverride ?? getDatabase();
  if (!db) return;
  await db.withTransactionAsync(async () => {
    let sortOrder = 1;
    for (const id of orderedIds) {
      if (id === MAIN_JOURNAL_ID) continue;
      await db.runAsync(
        `UPDATE journals SET sort_order = ?, updated_at = ? WHERE id = ? AND is_main = 0;`,
        [sortOrder, updatedAt, id]
      );
      sortOrder += 1;
    }
  });
}

export async function setSegmentStarred(
  segmentId: string,
  starred: boolean,
  updatedAt: number,
  dbOverride?: DatabaseConnection | null
): Promise<void> {
  const db = dbOverride ?? getDatabase();
  if (!db) return;
  await db.runAsync(
    `UPDATE journal_segments SET starred = ?, updated_at = ? WHERE id = ?;`,
    [starred ? 1 : 0, updatedAt, segmentId]
  );
}

export async function setPagePinned(
  pageId: string,
  pinned: boolean,
  updatedAt: number,
  dbOverride?: DatabaseConnection | null
): Promise<void> {
  const db = dbOverride ?? getDatabase();
  if (!db) return;
  await db.runAsync(
    `UPDATE journal_pages SET pinned = ?, updated_at = ? WHERE id = ?;`,
    [pinned ? 1 : 0, updatedAt, pageId]
  );
}

export async function softDeleteSegmentRows(
  ids: string[],
  deletedAt: number,
  dbOverride?: DatabaseConnection | null
): Promise<void> {
  if (ids.length === 0) return;
  const db = dbOverride ?? getDatabase();
  if (!db) return;
  await db.withTransactionAsync(async () => {
    for (const id of ids) {
      await db.runAsync(
        `UPDATE journal_segments SET deleted_at = ?, updated_at = ? WHERE id = ?;`,
        [deletedAt, deletedAt, id]
      );
    }
  });
}

export async function softDeletePageRow(
  pageId: string,
  deletedAt: number,
  dbOverride?: DatabaseConnection | null
): Promise<void> {
  const db = dbOverride ?? getDatabase();
  if (!db) return;
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      `UPDATE journal_pages SET deleted_at = ?, updated_at = ? WHERE id = ?;`,
      [deletedAt, deletedAt, pageId]
    );
    await db.runAsync(
      `UPDATE journal_segments SET deleted_at = ?, updated_at = ? WHERE page_id = ? AND deleted_at IS NULL;`,
      [deletedAt, deletedAt, pageId]
    );
  });
}

export async function softDeleteSectionRow(
  sectionId: string,
  deletedAt: number,
  dbOverride?: DatabaseConnection | null
): Promise<void> {
  const db = dbOverride ?? getDatabase();
  if (!db) return;
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      `UPDATE journal_sections SET deleted_at = ?, updated_at = ? WHERE id = ?;`,
      [deletedAt, deletedAt, sectionId]
    );
    await db.runAsync(
      `UPDATE journal_pages SET section_id = NULL, updated_at = ? WHERE section_id = ?;`,
      [deletedAt, sectionId]
    );
    await db.runAsync(
      `UPDATE journal_sections SET parent_section_id = NULL, updated_at = ? WHERE parent_section_id = ?;`,
      [deletedAt, sectionId]
    );
  });
}

export interface TrashedItems {
  segments: JournalSegment[];
  pages: JournalPage[];
  sections: JournalSection[];
}

export async function loadTrashedItems(
  dbOverride?: DatabaseConnection | null
): Promise<TrashedItems> {
  const db = dbOverride ?? getDatabase();
  if (!db) return { segments: [], pages: [], sections: [] };
  const [segRows, pageRows, secRows] = await Promise.all([
    db.getAllAsync<
      Omit<JournalSegment, 'starred'> & { starred?: number | null }
    >(
      `SELECT id, journal_id, page_id, created_at, updated_at, segment_type, text, position_index, parent_date, starred, deleted_at
       FROM journal_segments
       WHERE deleted_at IS NOT NULL
       ORDER BY deleted_at DESC;`
    ),
    db.getAllAsync<
      Omit<JournalPage, 'pinned'> & { pinned?: number | null }
    >(
      `SELECT id, journal_id, section_id, title, sort_order, pinned, deleted_at, created_at, updated_at
       FROM journal_pages
       WHERE deleted_at IS NOT NULL
       ORDER BY deleted_at DESC;`
    ),
    db.getAllAsync<JournalSection>(
      `SELECT id, journal_id, name, sort_order, parent_section_id, deleted_at, created_at, updated_at
       FROM journal_sections
       WHERE deleted_at IS NOT NULL
       ORDER BY deleted_at DESC;`
    ),
  ]);
  return {
    segments: segRows.map((r) => ({ ...r, starred: Boolean(r.starred) })),
    pages: pageRows.map((r) => ({ ...r, pinned: Boolean(r.pinned), section_id: r.section_id ?? null })),
    sections: secRows.map((r) => ({ ...r, parent_section_id: r.parent_section_id ?? null })),
  };
}

export async function restoreTrashedSegments(
  ids: string[],
  now = Date.now(),
  dbOverride?: DatabaseConnection | null
): Promise<void> {
  if (ids.length === 0) return;
  const db = dbOverride ?? getDatabase();
  if (!db) return;
  await db.withTransactionAsync(async () => {
    for (const id of ids) {
      await db.runAsync(
        `UPDATE journal_segments SET deleted_at = NULL, updated_at = ? WHERE id = ?;`,
        [now, id]
      );
    }
  });
}

export async function restoreTrashedPage(
  pageId: string,
  now = Date.now(),
  dbOverride?: DatabaseConnection | null
): Promise<void> {
  const db = dbOverride ?? getDatabase();
  if (!db) return;
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      `UPDATE journal_pages SET deleted_at = NULL, updated_at = ? WHERE id = ?;`,
      [now, pageId]
    );
    await db.runAsync(
      `UPDATE journal_segments SET deleted_at = NULL, updated_at = ? WHERE page_id = ?;`,
      [now, pageId]
    );
  });
}

export async function restoreTrashedSection(
  sectionId: string,
  now = Date.now(),
  dbOverride?: DatabaseConnection | null
): Promise<void> {
  const db = dbOverride ?? getDatabase();
  if (!db) return;
  await db.runAsync(
    `UPDATE journal_sections SET deleted_at = NULL, updated_at = ? WHERE id = ?;`,
    [now, sectionId]
  );
}

export async function permanentlyDeleteTrashedSegments(
  ids: string[],
  dbOverride?: DatabaseConnection | null
): Promise<void> {
  if (ids.length === 0) return;
  const db = dbOverride ?? getDatabase();
  if (!db) return;
  await db.withTransactionAsync(async () => {
    for (const id of ids) {
      await db.runAsync(`DELETE FROM journal_segments WHERE id = ?;`, [id]);
      await recordTombstone('journal_segment', id, db);
    }
  });
}

export async function permanentlyDeleteTrashedPage(
  pageId: string,
  dbOverride?: DatabaseConnection | null
): Promise<void> {
  const db = dbOverride ?? getDatabase();
  if (!db) return;
  await db.withTransactionAsync(async () => {
    const segRows = await db.getAllAsync<{ id: string }>(
      `SELECT id FROM journal_segments WHERE page_id = ?;`,
      [pageId]
    );
    for (const s of segRows) {
      await db.runAsync(`DELETE FROM journal_segments WHERE id = ?;`, [s.id]);
      await recordTombstone('journal_segment', s.id, db);
    }
    await db.runAsync(`DELETE FROM journal_pages WHERE id = ?;`, [pageId]);
    await recordTombstone('journal_page', pageId, db);
  });
}

export async function purgeExpiredTrash(
  cutoffMs: number,
  dbOverride?: DatabaseConnection | null
): Promise<{ segmentsPurged: number; pagesPurged: number; sectionsPurged: number }> {
  const db = dbOverride ?? getDatabase();
  if (!db) return { segmentsPurged: 0, pagesPurged: 0, sectionsPurged: 0 };

  let segmentsPurged = 0;
  let pagesPurged = 0;
  let sectionsPurged = 0;

  await db.withTransactionAsync(async () => {
    const oldSegs = await db.getAllAsync<{ id: string }>(
      `SELECT id FROM journal_segments WHERE deleted_at IS NOT NULL AND deleted_at < ?;`,
      [cutoffMs]
    );
    for (const s of oldSegs) {
      await db.runAsync(`DELETE FROM journal_segments WHERE id = ?;`, [s.id]);
      await recordTombstone('journal_segment', s.id, db);
      segmentsPurged += 1;
    }

    const oldPages = await db.getAllAsync<{ id: string }>(
      `SELECT id FROM journal_pages WHERE deleted_at IS NOT NULL AND deleted_at < ?;`,
      [cutoffMs]
    );
    for (const p of oldPages) {
      await db.runAsync(`DELETE FROM journal_pages WHERE id = ?;`, [p.id]);
      await recordTombstone('journal_page', p.id, db);
      pagesPurged += 1;
    }

    const oldSecs = await db.getAllAsync<{ id: string }>(
      `SELECT id FROM journal_sections WHERE deleted_at IS NOT NULL AND deleted_at < ?;`,
      [cutoffMs]
    );
    for (const sec of oldSecs) {
      await db.runAsync(`DELETE FROM journal_sections WHERE id = ?;`, [sec.id]);
      await recordTombstone('journal_section', sec.id, db);
      sectionsPurged += 1;
    }
  });

  return { segmentsPurged, pagesPurged, sectionsPurged };
}

export async function loadOnThisDaySegments(
  journalId: string,
  mmdd: string,
  excludeYear: string,
  dbOverride?: DatabaseConnection | null
): Promise<JournalSegment[]> {
  const db = dbOverride ?? getDatabase();
  if (!db) return [];
  const rows = await db.getAllAsync<
    Omit<JournalSegment, 'starred'> & { starred?: number | null }
  >(
    `SELECT id, journal_id, page_id, created_at, updated_at, segment_type, text, position_index, parent_date, starred, deleted_at
     FROM journal_segments
     WHERE journal_id = ?
       AND deleted_at IS NULL
       AND segment_type IN ('text', 'voice', 'photo', 'video')
       AND parent_date LIKE ?
       AND SUBSTR(parent_date, 1, 4) != ?
       AND TRIM(COALESCE(text, '')) != ''
     ORDER BY parent_date DESC, created_at ASC
     LIMIT 10;`,
    [journalId, `%-${mmdd}`, excludeYear]
  );
  return rows.map((r) => ({ ...r, starred: Boolean(r.starred) }));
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

export async function getLastActivePageId(
  dbOverride?: DatabaseConnection | null
): Promise<string | null> {
  const db = dbOverride ?? getDatabase();
  if (!db) return null;
  try {
    const row = await db.getFirstAsync<{ value: string }>(
      `SELECT value FROM app_settings WHERE key = ?;`,
      [KEY_LAST_ACTIVE_PAGE_ID]
    );
    return row?.value || null;
  } catch {
    return null;
  }
}

export async function setLastActivePageId(
  pageId: string | null,
  dbOverride?: DatabaseConnection | null
): Promise<void> {
  const db = dbOverride ?? getDatabase();
  if (!db) return;
  try {
    if (!pageId) {
      await db.runAsync(`DELETE FROM app_settings WHERE key = ?;`, [
        KEY_LAST_ACTIVE_PAGE_ID,
      ]);
      return;
    }
    await db.runAsync(
      `INSERT INTO app_settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value;`,
      [KEY_LAST_ACTIVE_PAGE_ID, pageId]
    );
  } catch {
    // Non-fatal UI preference
  }
}
