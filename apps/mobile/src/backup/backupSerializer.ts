/**
 * SQLite ↔ BackupDurableState serializer & transactional applier.
 *
 * Enforces all locked data-model decisions:
 *  - Q1: Word-tab durable facts included in core state.
 *  - Q2: Diary media metadata + people always included; binary media files opt-in.
 *  - Q3: Personal library metadata + OCR passages (`ocr_required = 1`) included;
 *        source files restored to `PERSONAL_FILES_DIR` and re-extracted cleanly.
 *  - Q4: Portable `app_settings` allowlist; zero `expo-secure-store` secrets.
 *  - Q13: Post-restore re-embedding is strictly local-only (`voyage-4-nano`);
 *         never auto-spends Resonance Cloud Credits or BYOK OpenRouter tokens.
 */

import * as FileSystem from 'expo-file-system/legacy';
import { File as ExpoFile } from 'expo-file-system';
import {
  BACKUP_FORMAT_VERSION,
  MAIN_JOURNAL_ID,
  PORTABLE_SETTINGS_ALLOWLIST,
  extractDocumentFromBytesAsync,
  filterPortableSettings,
  processPersonalDocument,
  sha256Hex,
  type BackupAnnotation,
  type BackupBlobKind,
  type BackupBookmark,
  type BackupDiaryMedia,
  type BackupDiaryMediaPerson,
  type BackupDiaryPerson,
  type BackupDurableState,
  type BackupHighlight,
  type BackupJournal,
  type BackupJournalPage,
  type BackupJournalSection,
  type BackupJournalSegment,
  type BackupJournalSegmentPerson,
  type BackupOcrPassage,
  type BackupPersonalBook,
  type BackupPinnedEcho,
  type BackupReadingEvent,
  type BackupReadingProgress,
  type BackupResonanceEvent,
  type PersonalSourceFormat,
  type PersonalSourceOrigin,
} from '@resonance/core';
import { getDatabase } from '../db/database';
import { CURRENT_SCHEMA_VERSION } from '../db/schema';
import { getAllTombstones } from '../db/queries/tombstoneQueries';
import {
  savePersonalWork,
  savePersonalWorkStub,
} from '../db/queries/libraryQueries';
import { useJournalStore } from '../journal/journalStore';
import { useSettingsStore } from '../settings/settingsStore';
import { useOpenRouterStore } from '../openrouter/openrouterStore';
import { useDiaryMediaStore } from '../diary/diaryMediaService';
import {
  PERSONAL_FILES_DIR,
  usePersonalLibraryStore,
} from '../personal/personalLibraryService';
import {
  clearHighlightVectors,
  clearLibraryVectors,
  storeSegmentVector,
} from '../embedding/resonanceService';
import { backfillUnembeddedHighlights } from '../embedding/highlightEmbeddingService';
import { useOfflineEngineStore } from '../packages/offlineEngineManager';
import {
  getQuietWindowRemainingMs,
  scheduleQuietWork,
} from '../utils/foregroundScheduler';

const KEY_BACKUP_DEVICE_ID = 'backup_device_id';
const DIARY_MEDIA_ROOT = `${FileSystem.documentDirectory ?? ''}diary_media/`;

export interface LocalBlobRef {
  sha256: string;
  kind: BackupBlobKind;
  localPath: string;
  ext: string;
  bytes: number;
  entityId: string;
}

export interface CollectedLocalBackup {
  state: BackupDurableState;
  blobs: LocalBlobRef[];
}

export async function getOrCreateDeviceId(): Promise<string> {
  const db = getDatabase();
  if (!db) return `dev_${Date.now().toString(36)}`;
  try {
    const row = await db.getFirstAsync<{ value: string }>(
      `SELECT value FROM app_settings WHERE key = ?;`,
      [KEY_BACKUP_DEVICE_ID]
    );
    if (row?.value) return row.value;
    const generated = `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    await db.runAsync(
      `INSERT INTO app_settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value;`,
      [KEY_BACKUP_DEVICE_ID, generated]
    );
    return generated;
  } catch {
    return `dev_${Date.now().toString(36)}`;
  }
}

function toDiaryRelativePath(uri: string): string {
  const idx = uri.indexOf('diary_media/');
  if (idx >= 0) return uri.slice(idx + 'diary_media/'.length);
  const parts = uri.split('/');
  return parts[parts.length - 1] || 'media.bin';
}

function fromDiaryRelativePath(rel: string): string {
  const clean = rel.replace(/^\/+/, '').replace(/^diary_media\//, '');
  return `${DIARY_MEDIA_ROOT}${clean}`;
}

function extFromPath(p: string, fallback = 'bin'): string {
  const m = /\.([a-zA-Z0-9]{1,8})$/.exec(p);
  return m ? m[1].toLowerCase() : fallback;
}

async function computeFileSha256AndSize(
  filePath: string
): Promise<{ sha256: string; bytes: number } | null> {
  try {
    const info = await FileSystem.getInfoAsync(filePath);
    if (!info.exists) return null;
    const file = new ExpoFile(filePath);
    const bytes = await file.bytes();
    return { sha256: sha256Hex(bytes), bytes: bytes.byteLength };
  } catch {
    return null;
  }
}

export async function loadBookTitleLookup(): Promise<
  Record<string, { title: string; author?: string | null }>
> {
  const db = getDatabase();
  if (!db) return {};
  try {
    const rows = await db.getAllAsync<{
      id: string;
      title: string | null;
      author: string | null;
    }>(`SELECT id, title, author FROM books;`);
    const out: Record<string, { title: string; author?: string | null }> = {};
    for (const r of rows) {
      if (r.title) {
        out[r.id] = { title: r.title, author: r.author };
      }
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Flush pending journal edits and collect all durable SQLite tables + optional
 * local binary blob references.
 */
export async function collectLocalDurableState(options: {
  includePersonalFiles: boolean;
  includeDiaryMedia: boolean;
  /** When true (default for Google Drive backups), omit binaries for books already synced from Google Drive. */
  excludeGoogleDriveSyncedBooks?: boolean;
}): Promise<CollectedLocalBackup> {
  // Always flush debounced journal edits before reading SQLite
  await useJournalStore.getState().flush();

  const db = getDatabase();
  if (!db) throw new Error('Database not initialized');

  const deviceId = await getOrCreateDeviceId();
  const [
    journals,
    journalSections,
    journalPages,
    journalSegments,
    highlights,
    annotations,
    bookmarks,
    readingProgress,
    readingEvents,
    resonanceEvents,
    diaryPeople,
    diaryMediaRows,
    diaryMediaPeople,
    journalSegmentPeople,
    personalBookRows,
    pinnedEchoes,
    rawSettingsRows,
    tombstones,
  ] = await Promise.all([
    db.getAllAsync<BackupJournal>(
      `SELECT id, name, is_main, layout_mode, archived_at, sort_order, accent_color, icon, created_at, updated_at
       FROM journals ORDER BY is_main DESC, sort_order ASC, created_at ASC;`
    ),
    db.getAllAsync<BackupJournalSection>(
      `SELECT id, journal_id, name, sort_order, parent_section_id, deleted_at, created_at, updated_at
       FROM journal_sections ORDER BY journal_id ASC, sort_order ASC, created_at ASC;`
    ),
    db.getAllAsync<BackupJournalPage>(
      `SELECT id, journal_id, section_id, title, sort_order, pinned, deleted_at, created_at, updated_at
       FROM journal_pages ORDER BY journal_id ASC, sort_order ASC, updated_at DESC;`
    ),
    db.getAllAsync<BackupJournalSegment>(
      `SELECT id, journal_id, page_id, created_at, updated_at, segment_type, text, position_index, parent_date, starred, deleted_at
       FROM journal_segments ORDER BY journal_id ASC, position_index ASC;`
    ),
    db.getAllAsync<BackupHighlight>(
      `SELECT id, verse_ref, color, created_at, start_offset, end_offset,
              selected_text, note_text, note_updated_at, updated_at,
              book_id, chapter_id, quote_prefix, quote_suffix, tags_json, style
       FROM highlights;`
    ),
    db.getAllAsync<BackupAnnotation>(
      `SELECT id, verse_ref, translation, text, created_at FROM annotations;`
    ),
    db.getAllAsync<BackupBookmark>(
      `SELECT id, verse_ref, created_at, label, book_id, chapter_id FROM bookmarks;`
    ),
    db.getAllAsync<BackupReadingProgress>(
      `SELECT book_id, chapter_id, chapter_index, block_index, verse_number, scroll_pct, updated_at
       FROM reading_progress;`
    ),
    db.getAllAsync<BackupReadingEvent>(
      `SELECT id, book_id, chapter, verse_ref, created_at FROM reading_events;`
    ),
    db.getAllAsync<BackupResonanceEvent>(
      `SELECT id, event_type, source_node_id, source_type, source_id, payload, created_at
       FROM resonance_events;`
    ),
    db.getAllAsync<BackupDiaryPerson>(
      `SELECT id, name, relationship, created_at FROM diary_people;`
    ),
    db.getAllAsync<{
      id: string;
      segment_id: string;
      kind: 'voice' | 'photo' | 'video';
      local_uri: string;
      thumb_uri: string | null;
      mime_type: string;
      byte_size: number;
      duration_ms: number | null;
      width: number | null;
      height: number | null;
      caption: string | null;
      transcript: string | null;
      ai_summary: string | null;
      ocr_text: string | null;
      moment_type: string | null;
      location_label: string | null;
      captured_at: number;
      processing_status: 'queued' | 'processing' | 'ready' | 'error';
      ai_model_used: string | null;
      waveform_json?: string | null;
      created_at: number;
      updated_at: number;
    }>(`SELECT * FROM diary_media;`),
    db.getAllAsync<BackupDiaryMediaPerson>(
      `SELECT media_id, person_id FROM diary_media_people;`
    ),
    db.getAllAsync<BackupJournalSegmentPerson>(
      `SELECT segment_id, person_id FROM journal_segment_people;`
    ),
    db.getAllAsync<{
      book_id: string;
      title: string | null;
      author: string | null;
      era: string | null;
      package_id: string | null;
      source_format: string;
      source_filename: string;
      local_file_path: string | null;
      file_size_bytes: number;
      file_hash: string;
      content_sha256?: string | null;
      source_origin?: string | null;
      collection: string;
      tags_json: string;
      notes: string;
      include_in_resonance: number;
      ocr_required: number;
      warnings_json: string;
      imported_at: number;
      updated_at: number;
      cover_uri?: string | null;
      cover_color?: string | null;
    }>(
      `SELECT pb.book_id, b.title, b.author, b.era, b.package_id,
              pb.source_format, pb.source_filename, pb.local_file_path,
              pb.file_size_bytes, pb.file_hash, pb.content_sha256, pb.source_origin,
              pb.collection, pb.tags_json,
              pb.notes, pb.include_in_resonance, pb.ocr_required,
              pb.warnings_json, pb.imported_at, pb.updated_at,
              pb.cover_uri, pb.cover_color
       FROM personal_books pb
       CROSS JOIN books b ON b.id = pb.book_id;`
    ),
    db.getAllAsync<BackupPinnedEcho>(
      `SELECT id, source_kind, source_id, source_excerpt, target_kind, target_id,
              target_ref, target_book_id, target_chapter, target_verse,
              target_passage_id, target_text, why_summary, created_at, updated_at
       FROM pinned_echoes ORDER BY created_at DESC;`
    ),
    db.getAllAsync<{ key: string; value: string }>(
      `SELECT key, value FROM app_settings WHERE key IN (${PORTABLE_SETTINGS_ALLOWLIST.map(() => '?').join(', ')});`,
      [...PORTABLE_SETTINGS_ALLOWLIST]
    ),
    getAllTombstones(db),
  ]);

  const rawSettingsMap: Record<string, string> = {};
  for (const r of rawSettingsRows) rawSettingsMap[r.key] = r.value;
  const portableSettings = filterPortableSettings(rawSettingsMap);

  const blobs: LocalBlobRef[] = [];
  const seenBlobHashes = new Set<string>();

  // Load persistent file hash cache only when hashing media binaries
  const hashCacheMap = new Map<string, { byte_size: number; mtime_ms: number; sha256: string }>();
  if (options.includeDiaryMedia && diaryMediaRows.length > 0) {
    try {
      const cacheRows = await db.getAllAsync<{
        local_path: string;
        byte_size: number;
        mtime_ms: number;
        sha256: string;
      }>(`SELECT local_path, byte_size, mtime_ms, sha256 FROM backup_file_hash_cache;`);
      for (const cr of cacheRows) {
        hashCacheMap.set(cr.local_path, cr);
      }
    } catch {
      // Older DB before Migration v14
    }
  }
  const hashCacheUpserts: Array<{ localPath: string; byteSize: number; mtimeMs: number; sha256: string }> = [];

  const hashFileCached = async (
    filePath: string
  ): Promise<{ sha256: string; bytes: number } | null> => {
    try {
      const info = await FileSystem.getInfoAsync(filePath);
      if (!info.exists) return null;
      const size = typeof (info as { size?: number }).size === 'number' ? (info as { size: number }).size : -1;
      const mtime =
        typeof (info as { modificationTime?: number }).modificationTime === 'number'
          ? Math.round((info as { modificationTime: number }).modificationTime)
          : -1;
      const cached = hashCacheMap.get(filePath);
      if (cached && size >= 0 && mtime >= 0 && cached.byte_size === size && cached.mtime_ms === mtime) {
        return { sha256: cached.sha256, bytes: cached.byte_size };
      }
      const hashed = await computeFileSha256AndSize(filePath);
      await yieldToUi();
      if (hashed && size >= 0 && mtime >= 0) {
        hashCacheUpserts.push({
          localPath: filePath,
          byteSize: hashed.bytes,
          mtimeMs: mtime,
          sha256: hashed.sha256,
        });
      }
      return hashed;
    } catch {
      return null;
    }
  };

  // Diary media metadata + optional binary files (Q2)
  const diaryMedia: BackupDiaryMedia[] = [];
  let mediaIter = 0;
  for (const m of diaryMediaRows) {
    mediaIter += 1;
    let fileSha: string | null = null;
    let thumbSha: string | null = null;
    if (options.includeDiaryMedia && m.local_uri) {
      const hashed = await hashFileCached(m.local_uri);
      if (hashed) {
        fileSha = hashed.sha256;
        if (!seenBlobHashes.has(hashed.sha256)) {
          seenBlobHashes.add(hashed.sha256);
          blobs.push({
            sha256: hashed.sha256,
            kind: 'diary_media',
            localPath: m.local_uri,
            ext: extFromPath(m.local_uri, m.kind === 'voice' ? 'm4a' : m.kind === 'photo' ? 'jpg' : 'mp4'),
            bytes: hashed.bytes,
            entityId: m.id,
          });
        }
      }
      if (m.thumb_uri && m.thumb_uri !== m.local_uri) {
        const th = await hashFileCached(m.thumb_uri);
        if (th) {
          thumbSha = th.sha256;
          if (!seenBlobHashes.has(th.sha256)) {
            seenBlobHashes.add(th.sha256);
            blobs.push({
              sha256: th.sha256,
              kind: 'diary_thumb',
              localPath: m.thumb_uri,
              ext: extFromPath(m.thumb_uri, 'jpg'),
              bytes: th.bytes,
              entityId: m.id,
            });
          }
        }
      }
    } else if (mediaIter % 40 === 0) {
      await yieldToUi();
    }

    diaryMedia.push({
      id: m.id,
      segment_id: m.segment_id,
      kind: m.kind,
      relative_path: toDiaryRelativePath(m.local_uri),
      thumb_relative_path: m.thumb_uri ? toDiaryRelativePath(m.thumb_uri) : null,
      file_sha256: fileSha,
      thumb_sha256: thumbSha,
      mime_type: m.mime_type,
      byte_size: m.byte_size,
      duration_ms: m.duration_ms,
      width: m.width,
      height: m.height,
      caption: m.caption,
      transcript: m.transcript,
      ai_summary: m.ai_summary,
      ocr_text: m.ocr_text,
      moment_type: m.moment_type,
      location_label: m.location_label,
      captured_at: m.captured_at,
      processing_status: m.processing_status,
      ai_model_used: m.ai_model_used,
      waveform_json: m.waveform_json ?? null,
      created_at: m.created_at,
      updated_at: m.updated_at,
    });
  }

  if (hashCacheUpserts.length > 0) {
    try {
      const nowTs = Date.now();
      for (let i = 0; i < hashCacheUpserts.length; i += 50) {
        const chunk = hashCacheUpserts.slice(i, i + 50);
        const ph = chunk.map(() => '(?, ?, ?, ?, ?)').join(', ');
        const args: Array<string | number> = [];
        for (const row of chunk) {
          args.push(row.localPath, row.byteSize, row.mtimeMs, row.sha256, nowTs);
        }
        await db.runAsync(
          `INSERT INTO backup_file_hash_cache (local_path, byte_size, mtime_ms, sha256, updated_at)
           VALUES ${ph}
           ON CONFLICT(local_path) DO UPDATE SET
             byte_size = excluded.byte_size,
             mtime_ms = excluded.mtime_ms,
             sha256 = excluded.sha256,
             updated_at = excluded.updated_at;`,
          args
        );
      }
    } catch {
      // Non-fatal cache write
    }
  }

  // Batch OCR passages for all ocr_required=1 personal books in ONE indexed query
  const ocrBookIds = personalBookRows.filter((pb) => pb.ocr_required === 1).map((pb) => pb.book_id);
  const ocrPassagesByBook = new Map<string, BackupOcrPassage[]>();
  if (ocrBookIds.length > 0) {
    const ph = ocrBookIds.map(() => '?').join(', ');
    const allOcrRows = await db.getAllAsync<{
      book_id: string;
      chapter: number | null;
      chunk_id: number | null;
      division: string | null;
      text: string | null;
    }>(
      `SELECT book_id, chapter, chunk_id, division, text
       FROM passages WHERE book_id IN (${ph}) ORDER BY book_id, chunk_id ASC;`,
      ocrBookIds
    );
    for (const p of allOcrRows) {
      let arr = ocrPassagesByBook.get(p.book_id);
      if (!arr) {
        arr = [];
        ocrPassagesByBook.set(p.book_id, arr);
      }
      arr.push({
        chapter: p.chapter ?? 1,
        chunk_id: p.chunk_id ?? arr.length,
        division: p.division ?? null,
        text: p.text ?? '',
      });
    }
  }

  // Personal books + OCR passages for ocr_required=1 + smart local-only source files (Q3)
  const personalBooks: BackupPersonalBook[] = [];
  for (const pb of personalBookRows) {
    const ocrPassages = ocrPassagesByBook.get(pb.book_id);

    const origin = pb.source_origin ?? 'local';
    const isGoogleDriveSyncedBook = origin === 'google_drive_saf';
    const shouldUploadBinary =
      options.includePersonalFiles &&
      Boolean(pb.local_file_path) &&
      !(options.excludeGoogleDriveSyncedBooks && isGoogleDriveSyncedBook);

    // Never overwrite legacy `file_hash` (FNV64) with SHA-256! Track SHA-256
    // cleanly in `content_sha256` (reusing stored hash whenever size still matches).
    let contentSha256 = pb.content_sha256 ? pb.content_sha256.trim().toLowerCase() || null : null;
    if (pb.local_file_path && (!contentSha256 || shouldUploadBinary)) {
      let reusedBytes: number | null = null;
      if (contentSha256 && shouldUploadBinary && pb.file_size_bytes > 0) {
        try {
          const info = await FileSystem.getInfoAsync(pb.local_file_path);
          if (info.exists && (info as { size?: number }).size === pb.file_size_bytes) {
            reusedBytes = pb.file_size_bytes;
          }
        } catch {
          // fall through to re-hash
        }
      }
      if (reusedBytes !== null) {
        if (!seenBlobHashes.has(contentSha256!)) {
          seenBlobHashes.add(contentSha256!);
          blobs.push({
            sha256: contentSha256!,
            kind: 'personal_book',
            localPath: pb.local_file_path,
            ext: pb.source_format || extFromPath(pb.local_file_path, 'bin'),
            bytes: reusedBytes,
            entityId: pb.book_id,
          });
        }
      } else {
        const hashed = await computeFileSha256AndSize(pb.local_file_path);
        await yieldToUi();
        if (hashed) {
          if (!contentSha256) {
            contentSha256 = hashed.sha256;
            await db
              .runAsync(
                `UPDATE personal_books SET content_sha256 = ? WHERE book_id = ? AND content_sha256 IS NULL;`,
                [contentSha256, pb.book_id]
              )
              .catch(() => {});
          }
          if (shouldUploadBinary && !seenBlobHashes.has(hashed.sha256)) {
            seenBlobHashes.add(hashed.sha256);
            blobs.push({
              sha256: hashed.sha256,
              kind: 'personal_book',
              localPath: pb.local_file_path,
              ext: pb.source_format || extFromPath(pb.local_file_path, 'bin'),
              bytes: hashed.bytes,
              entityId: pb.book_id,
            });
          }
        }
      }
    }

    personalBooks.push({
      book_id: pb.book_id,
      title: pb.title ?? pb.source_filename,
      author: pb.author,
      era: pb.era,
      package_id: pb.package_id,
      source_format: pb.source_format,
      source_filename: pb.source_filename,
      file_size_bytes: pb.file_size_bytes,
      file_hash: pb.file_hash,
      content_sha256: contentSha256,
      source_origin: origin,
      collection: pb.collection,
      tags_json: pb.tags_json,
      notes: pb.notes,
      include_in_resonance: pb.include_in_resonance,
      ocr_required: pb.ocr_required,
      warnings_json: pb.warnings_json,
      imported_at: pb.imported_at,
      updated_at: pb.updated_at,
      cover_uri: pb.cover_uri ?? null,
      cover_color: pb.cover_color ?? null,
      ocr_passages: ocrPassages && ocrPassages.length > 0 ? ocrPassages : undefined,
    });
  }

  return {
    state: {
      formatVersion: BACKUP_FORMAT_VERSION,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      exportedAt: Date.now(),
      deviceId,
      journals,
      journalSections,
      journalPages,
      journalSegments,
      highlights,
      annotations,
      bookmarks,
      readingProgress,
      readingEvents,
      resonanceEvents,
      diaryPeople,
      diaryMedia,
      diaryMediaPeople,
      journalSegmentPeople,
      personalBooks,
      pinnedEchoes,
      portableSettings,
      tombstones,
    },
    blobs,
  };
}

/**
 * Order sections parents-before-children so nested `parent_section_id` FKs always
 * succeed under `PRAGMA foreign_keys = ON` even when `child.sort_order < parent.sort_order`.
 */
function sortSectionsParentFirst(sections: BackupJournalSection[]): BackupJournalSection[] {
  const byId = new Map<string, BackupJournalSection>();
  for (const s of sections) byId.set(s.id, s);
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const out: BackupJournalSection[] = [];
  const visit = (sec: BackupJournalSection) => {
    if (visited.has(sec.id)) return;
    if (visiting.has(sec.id)) return;
    visiting.add(sec.id);
    const pid = sec.parent_section_id ?? null;
    if (pid && pid !== sec.id) {
      const parent = byId.get(pid);
      if (parent && parent.journal_id === sec.journal_id && !visiting.has(pid)) {
        visit(parent);
      }
    }
    visiting.delete(sec.id);
    visited.add(sec.id);
    out.push(sec);
  };
  for (const s of sections) visit(s);
  return out;
}

async function execBatchedDeleteByIds(
  db: NonNullable<ReturnType<typeof getDatabase>>,
  table: string,
  idColumn: string,
  ids: string[],
  batchSize = 200
): Promise<void> {
  for (let i = 0; i < ids.length; i += batchSize) {
    const chunk = ids.slice(i, i + batchSize);
    const ph = chunk.map(() => '?').join(', ');
    await db.runAsync(`DELETE FROM ${table} WHERE ${idColumn} IN (${ph});`, chunk);
  }
}

async function execBatchedInsert<T>(
  db: NonNullable<ReturnType<typeof getDatabase>>,
  rows: T[],
  batchSize: number,
  buildStmt: (chunk: T[]) => { sql: string; params: Array<string | number | null> }
): Promise<void> {
  for (let i = 0; i < rows.length; i += batchSize) {
    const chunk = rows.slice(i, i + batchSize);
    const { sql, params } = buildStmt(chunk);
    await db.runAsync(sql, params);
  }
}

function sameScalar(a: unknown, b: unknown): boolean {
  return (a ?? null) === (b ?? null);
}

/**
 * Atomically apply a merged `BackupDurableState` to SQLite, restore personal book
 * passages (reusing preserved OCR passages or re-extracting from restored source
 * files), reload all Zustand stores, and trigger local-only re-embedding (Q13).
 *
 * Uses diff-based batched `ON CONFLICT DO UPDATE` upserts + selective deletes so:
 *  - Unchanged `journal_segments` are never wiped (preserving 100% of `journal_segment_vectors`).
 *  - Unchanged `diary_media` never triggers `ON DELETE CASCADE` on `diary_media_people`.
 *  - Nested `journal_sections` always insert parents before children (`PRAGMA foreign_keys = ON`).
 */
export async function applyMergedStateToDatabase(params: {
  merged: BackupDurableState;
  applySettings: boolean;
  restoredPersonalFiles: Map<string, string>; // book_id -> localFilePath
}): Promise<{ personalBooksRestored: number; personalBooksStubbed: number }> {
  const db = getDatabase();
  if (!db) throw new Error('Database not initialized');
  const { merged, applySettings, restoredPersonalFiles } = params;

  // Read and diff existing tables in scoped groups so large table snapshots & Maps
  // become GC-eligible immediately after producing compact upsert/delete arrays.
  const rawJournals: BackupJournal[] =
    merged.journals && merged.journals.length > 0
      ? merged.journals
      : [
          {
            id: MAIN_JOURNAL_ID,
            name: 'Main Journal',
            is_main: 1,
            layout_mode: 'stream',
            archived_at: null,
            sort_order: 0,
            created_at: 0,
            updated_at: 0,
          },
        ];
  const journalsToApply: BackupJournal[] = rawJournals.map((j) => ({
    ...j,
    is_main: j.id === MAIN_JOURNAL_ID ? 1 : j.is_main ? 1 : 0,
    layout_mode: j.id === MAIN_JOURNAL_ID ? 'stream' : j.layout_mode === 'binder' ? 'binder' : 'stream',
    archived_at: j.id === MAIN_JOURNAL_ID ? null : (j.archived_at ?? null),
    sort_order: j.sort_order ?? 0,
    accent_color: j.accent_color ?? null,
    icon: j.icon ?? null,
    created_at: j.created_at ?? 0,
    updated_at: j.updated_at ?? 0,
  }));
  if (!journalsToApply.some((j) => j.id === MAIN_JOURNAL_ID)) {
    journalsToApply.unshift({
      id: MAIN_JOURNAL_ID,
      name: 'Main Journal',
      is_main: 1,
      layout_mode: 'stream',
      archived_at: null,
      sort_order: 0,
      created_at: 0,
      updated_at: 0,
    });
  }

  let deleteJournalIds: string[] = [];
  let upsertJournals: BackupJournal[] = [];
  let deleteSectionIds: string[] = [];
  let upsertSections: BackupJournalSection[] = [];
  let deletePageIds: string[] = [];
  let upsertPages: BackupJournalPage[] = [];
  {
    const [exJournals, exSections, exPages] = await Promise.all([
      db.getAllAsync<BackupJournal>(
        `SELECT id, name, is_main, layout_mode, archived_at, sort_order, accent_color, icon, created_at, updated_at FROM journals;`
      ),
      db.getAllAsync<BackupJournalSection>(
        `SELECT id, journal_id, name, sort_order, parent_section_id, deleted_at, created_at, updated_at FROM journal_sections;`
      ),
      db.getAllAsync<BackupJournalPage>(
        `SELECT id, journal_id, section_id, title, sort_order, pinned, deleted_at, created_at, updated_at FROM journal_pages;`
      ),
    ]);

    const exJournalMap = new Map(exJournals.map((j) => [j.id, j]));
    const nextJournalIds = new Set(journalsToApply.map((j) => j.id));
    deleteJournalIds = exJournals.filter((j) => !nextJournalIds.has(j.id)).map((j) => j.id);
    upsertJournals = journalsToApply.filter((j) => {
      const ex = exJournalMap.get(j.id);
      return (
        !ex ||
        !sameScalar(ex.name, j.name) ||
        !sameScalar(ex.is_main, j.is_main) ||
        !sameScalar(ex.layout_mode, j.layout_mode) ||
        !sameScalar(ex.archived_at, j.archived_at) ||
        !sameScalar(ex.sort_order, j.sort_order) ||
        !sameScalar(ex.accent_color, j.accent_color) ||
        !sameScalar(ex.icon, j.icon) ||
        !sameScalar(ex.created_at, j.created_at) ||
        !sameScalar(ex.updated_at, j.updated_at)
      );
    });

    // Topological sort for nested journal_sections (parents before children; reverse for deletes)
    const orderedSections = sortSectionsParentFirst(merged.journalSections ?? []);
    const exSectionMap = new Map(exSections.map((s) => [s.id, s]));
    const nextSectionIds = new Set(orderedSections.map((s) => s.id));
    deleteSectionIds = sortSectionsParentFirst(
      exSections.filter((s) => !nextSectionIds.has(s.id))
    )
      .reverse()
      .map((s) => s.id);
    upsertSections = orderedSections.filter((s) => {
      const ex = exSectionMap.get(s.id);
      return (
        !ex ||
        !sameScalar(ex.journal_id, s.journal_id) ||
        !sameScalar(ex.name, s.name) ||
        !sameScalar(ex.sort_order ?? 0, s.sort_order ?? 0) ||
        !sameScalar(ex.parent_section_id, s.parent_section_id) ||
        !sameScalar(ex.deleted_at, s.deleted_at) ||
        !sameScalar(ex.created_at ?? 0, s.created_at ?? 0) ||
        !sameScalar(ex.updated_at ?? 0, s.updated_at ?? 0)
      );
    });

    const mergedPages = merged.journalPages ?? [];
    const exPageMap = new Map(exPages.map((p) => [p.id, p]));
    const nextPageIds = new Set(mergedPages.map((p) => p.id));
    deletePageIds = exPages.filter((p) => !nextPageIds.has(p.id)).map((p) => p.id);
    upsertPages = mergedPages.filter((p) => {
      const ex = exPageMap.get(p.id);
      const pinned = p.pinned ? 1 : 0;
      return (
        !ex ||
        !sameScalar(ex.journal_id, p.journal_id) ||
        !sameScalar(ex.section_id, p.section_id) ||
        !sameScalar(ex.title, p.title) ||
        !sameScalar(ex.sort_order ?? 0, p.sort_order ?? 0) ||
        !sameScalar(ex.pinned ? 1 : 0, pinned) ||
        !sameScalar(ex.deleted_at, p.deleted_at) ||
        !sameScalar(ex.created_at ?? 0, p.created_at ?? 0) ||
        !sameScalar(ex.updated_at ?? 0, p.updated_at ?? 0)
      );
    });
  }

  let deleteSegIds: string[] = [];
  let upsertSegments: BackupJournalSegment[] = [];
  {
    const exSegments = await db.getAllAsync<BackupJournalSegment>(
      `SELECT id, journal_id, page_id, created_at, updated_at, segment_type, text, position_index, parent_date, starred, deleted_at FROM journal_segments;`
    );
    const exSegMap = new Map(exSegments.map((s) => [s.id, s]));
    const nextSegIds = new Set(merged.journalSegments.map((s) => s.id));
    deleteSegIds = exSegments.filter((s) => !nextSegIds.has(s.id)).map((s) => s.id);
    upsertSegments = merged.journalSegments.filter((s) => {
      const ex = exSegMap.get(s.id);
      const jid = s.journal_id || MAIN_JOURNAL_ID;
      const starred = s.starred ? 1 : 0;
      return (
        !ex ||
        !sameScalar(ex.journal_id, jid) ||
        !sameScalar(ex.page_id, s.page_id) ||
        !sameScalar(ex.created_at, s.created_at) ||
        !sameScalar(ex.updated_at, s.updated_at) ||
        !sameScalar(ex.segment_type, s.segment_type) ||
        !sameScalar(ex.text, s.text) ||
        !sameScalar(ex.position_index, s.position_index) ||
        !sameScalar(ex.parent_date, s.parent_date) ||
        !sameScalar(ex.starred ? 1 : 0, starred) ||
        !sameScalar(ex.deleted_at, s.deleted_at)
      );
    });
  }

  await yieldToUi();

  let upsertHighlights: BackupHighlight[] = [];
  let upsertAnnotations: BackupAnnotation[] = [];
  let upsertBookmarks: BackupBookmark[] = [];
  let upsertProgress: BackupReadingProgress[] = [];
  {
    const [exHighlights, exAnnotations, exBookmarks, exProgress] = await Promise.all([
      db.getAllAsync<BackupHighlight>(
        `SELECT id, verse_ref, color, created_at, start_offset, end_offset, selected_text, note_text, note_updated_at, updated_at, book_id, chapter_id, quote_prefix, quote_suffix, tags_json, style FROM highlights;`
      ),
      db.getAllAsync<BackupAnnotation>(
        `SELECT id, verse_ref, translation, text, created_at FROM annotations;`
      ),
      db.getAllAsync<BackupBookmark>(
        `SELECT id, verse_ref, created_at, label, book_id, chapter_id FROM bookmarks;`
      ),
      db.getAllAsync<BackupReadingProgress>(
        `SELECT book_id, chapter_id, chapter_index, block_index, verse_number, scroll_pct, updated_at FROM reading_progress;`
      ),
    ]);

    const exHlMap = new Map(exHighlights.map((h) => [h.id, h]));
    upsertHighlights = merged.highlights.filter((h) => {
      const ex = exHlMap.get(h.id);
      return (
        !ex ||
        !sameScalar(ex.verse_ref, h.verse_ref) ||
        !sameScalar(ex.color, h.color) ||
        !sameScalar(ex.start_offset, h.start_offset) ||
        !sameScalar(ex.end_offset, h.end_offset) ||
        !sameScalar(ex.selected_text, h.selected_text) ||
        !sameScalar(ex.note_text, h.note_text) ||
        !sameScalar(ex.note_updated_at, h.note_updated_at) ||
        !sameScalar(ex.updated_at, h.updated_at) ||
        !sameScalar(ex.book_id, h.book_id) ||
        !sameScalar(ex.chapter_id, h.chapter_id) ||
        !sameScalar(ex.quote_prefix, h.quote_prefix) ||
        !sameScalar(ex.quote_suffix, h.quote_suffix) ||
        !sameScalar(ex.tags_json ?? '[]', h.tags_json ?? '[]') ||
        !sameScalar(ex.style ?? 'fill', h.style ?? 'fill')
      );
    });

    const exAnnMap = new Map(exAnnotations.map((a) => [a.id, a]));
    upsertAnnotations = merged.annotations.filter((a) => {
      const ex = exAnnMap.get(a.id);
      return (
        !ex ||
        !sameScalar(ex.verse_ref, a.verse_ref) ||
        !sameScalar(ex.translation, a.translation) ||
        !sameScalar(ex.text, a.text) ||
        !sameScalar(ex.created_at, a.created_at)
      );
    });

    const exBmMap = new Map(exBookmarks.map((b) => [b.id, b]));
    upsertBookmarks = merged.bookmarks.filter((b) => {
      const ex = exBmMap.get(b.id);
      return (
        !ex ||
        !sameScalar(ex.verse_ref, b.verse_ref) ||
        !sameScalar(ex.created_at, b.created_at) ||
        !sameScalar(ex.label, b.label) ||
        !sameScalar(ex.book_id, b.book_id) ||
        !sameScalar(ex.chapter_id, b.chapter_id)
      );
    });

    const exProgMap = new Map(exProgress.map((p) => [p.book_id, p]));
    upsertProgress = merged.readingProgress.filter((p) => {
      const ex = exProgMap.get(p.book_id);
      return (
        !ex ||
        !sameScalar(ex.chapter_id, p.chapter_id) ||
        !sameScalar(ex.chapter_index, p.chapter_index) ||
        !sameScalar(ex.block_index, p.block_index) ||
        !sameScalar(ex.verse_number, p.verse_number) ||
        !sameScalar(ex.scroll_pct, p.scroll_pct) ||
        !sameScalar(ex.updated_at, p.updated_at)
      );
    });
  }

  let insertReadingEvents: BackupReadingEvent[] = [];
  let insertResEvents: BackupResonanceEvent[] = [];
  let insertPeople: BackupDiaryPerson[] = [];
  let upsertMedia: BackupDiaryMedia[] = [];
  let insertMp: BackupDiaryMediaPerson[] = [];
  let insertSp: BackupJournalSegmentPerson[] = [];
  let upsertPinnedEchoes: BackupPinnedEcho[] = [];
  let upsertTombstones: BackupDurableState['tombstones'] = [];
  const upsertSettings: Array<[string, string]> = [];
  {
    const [
      exReadingEvents,
      exResEvents,
      exPeople,
      exMedia,
      exMediaPeople,
      exSegPeople,
      exPinnedEchoes,
      exTombstones,
      exSettings,
    ] = await Promise.all([
      db.getAllAsync<{ id: string }>(`SELECT id FROM reading_events;`),
      db.getAllAsync<{ id: string }>(`SELECT id FROM resonance_events;`),
      db.getAllAsync<{ id: string }>(`SELECT id FROM diary_people;`),
      db.getAllAsync<{
        id: string;
        segment_id: string;
        kind: string;
        local_uri: string;
        thumb_uri: string | null;
        mime_type: string;
        byte_size: number;
        duration_ms: number | null;
        width: number | null;
        height: number | null;
        caption: string | null;
        transcript: string | null;
        ai_summary: string | null;
        ocr_text: string | null;
        moment_type: string | null;
        location_label: string | null;
        captured_at: number;
        processing_status: string;
        ai_model_used: string | null;
        waveform_json: string | null;
        created_at: number;
        updated_at: number;
      }>(
        `SELECT id, segment_id, kind, local_uri, thumb_uri, mime_type, byte_size, duration_ms, width, height, caption, transcript, ai_summary, ocr_text, moment_type, location_label, captured_at, processing_status, ai_model_used, waveform_json, created_at, updated_at FROM diary_media;`
      ),
      db.getAllAsync<BackupDiaryMediaPerson>(`SELECT media_id, person_id FROM diary_media_people;`),
      db.getAllAsync<BackupJournalSegmentPerson>(`SELECT segment_id, person_id FROM journal_segment_people;`),
      db.getAllAsync<BackupPinnedEcho>(
        `SELECT id, source_kind, source_id, source_excerpt, target_kind, target_id, target_ref, target_book_id, target_chapter, target_verse, target_passage_id, target_text, why_summary, created_at, updated_at FROM pinned_echoes;`
      ),
      db.getAllAsync<{ entity_type: string; entity_id: string; deleted_at: number }>(
        `SELECT entity_type, entity_id, deleted_at FROM sync_tombstones;`
      ),
      applySettings
        ? db.getAllAsync<{ key: string; value: string }>(
            `SELECT key, value FROM app_settings WHERE key IN (${PORTABLE_SETTINGS_ALLOWLIST.map(() => '?').join(', ')});`,
            [...PORTABLE_SETTINGS_ALLOWLIST]
          )
        : Promise.resolve([]),
    ]);

    const exReIds = new Set(exReadingEvents.map((r) => r.id));
    insertReadingEvents = merged.readingEvents.filter((r) => !exReIds.has(r.id));

    const exResIds = new Set(exResEvents.map((r) => r.id));
    insertResEvents = merged.resonanceEvents.filter((r) => !exResIds.has(r.id));

    const exPeopleIds = new Set(exPeople.map((p) => p.id));
    insertPeople = merged.diaryPeople.filter((p) => !exPeopleIds.has(p.id));

    const exMediaMap = new Map(exMedia.map((m) => [m.id, m]));
    upsertMedia = merged.diaryMedia.filter((m) => {
      const ex = exMediaMap.get(m.id);
      const localUri = fromDiaryRelativePath(m.relative_path);
      const thumbUri = m.thumb_relative_path ? fromDiaryRelativePath(m.thumb_relative_path) : null;
      return (
        !ex ||
        !sameScalar(ex.segment_id, m.segment_id) ||
        !sameScalar(ex.kind, m.kind) ||
        !sameScalar(ex.local_uri, localUri) ||
        !sameScalar(ex.thumb_uri, thumbUri) ||
        !sameScalar(ex.mime_type, m.mime_type) ||
        !sameScalar(ex.byte_size, m.byte_size) ||
        !sameScalar(ex.duration_ms, m.duration_ms) ||
        !sameScalar(ex.width, m.width) ||
        !sameScalar(ex.height, m.height) ||
        !sameScalar(ex.caption, m.caption) ||
        !sameScalar(ex.transcript, m.transcript) ||
        !sameScalar(ex.ai_summary, m.ai_summary) ||
        !sameScalar(ex.ocr_text, m.ocr_text) ||
        !sameScalar(ex.moment_type, m.moment_type) ||
        !sameScalar(ex.location_label, m.location_label) ||
        !sameScalar(ex.captured_at, m.captured_at) ||
        !sameScalar(ex.processing_status, m.processing_status) ||
        !sameScalar(ex.ai_model_used, m.ai_model_used) ||
        !sameScalar(ex.waveform_json, m.waveform_json) ||
        !sameScalar(ex.created_at, m.created_at) ||
        !sameScalar(ex.updated_at, m.updated_at)
      );
    });

    const exMpSet = new Set(exMediaPeople.map((l) => `${l.media_id}::${l.person_id}`));
    insertMp = merged.diaryMediaPeople.filter((l) => !exMpSet.has(`${l.media_id}::${l.person_id}`));

    const exSpSet = new Set(exSegPeople.map((l) => `${l.segment_id}::${l.person_id}`));
    insertSp = merged.journalSegmentPeople.filter((l) => !exSpSet.has(`${l.segment_id}::${l.person_id}`));

    const exPeMap = new Map(exPinnedEchoes.map((pe) => [pe.id, pe]));
    upsertPinnedEchoes = (merged.pinnedEchoes ?? []).filter((pe) => {
      const ex = exPeMap.get(pe.id);
      return (
        !ex ||
        !sameScalar(ex.source_excerpt, pe.source_excerpt) ||
        !sameScalar(ex.target_ref, pe.target_ref) ||
        !sameScalar(ex.target_text, pe.target_text) ||
        !sameScalar(ex.why_summary, pe.why_summary) ||
        !sameScalar(ex.updated_at, pe.updated_at)
      );
    });

    const exTombMap = new Map(
      exTombstones.map((t) => [`${t.entity_type}::${t.entity_id}`, t.deleted_at])
    );
    upsertTombstones = merged.tombstones.filter((t) => {
      const prev = exTombMap.get(`${t.entity_type}::${t.entity_id}`);
      return prev === undefined || t.deleted_at > prev;
    });

    if (applySettings) {
      const exSetMap = new Map(exSettings.map((r) => [r.key, r.value]));
      const safe = filterPortableSettings(merged.portableSettings);
      for (const [k, v] of Object.entries(safe)) {
        if (exSetMap.get(k) !== v) upsertSettings.push([k, v]);
      }
    }
  }

  await yieldToUi();

  await db.withTransactionAsync(async () => {
    // 1. Selective deletes in FK-safe child -> parent order
    if (deleteSegIds.length > 0) {
      await execBatchedDeleteByIds(db, 'journal_segments', 'id', deleteSegIds);
    }
    if (deletePageIds.length > 0) {
      await execBatchedDeleteByIds(db, 'journal_pages', 'id', deletePageIds);
    }
    if (deleteSectionIds.length > 0) {
      await execBatchedDeleteByIds(db, 'journal_sections', 'id', deleteSectionIds);
    }
    if (deleteJournalIds.length > 0) {
      await execBatchedDeleteByIds(db, 'journals', 'id', deleteJournalIds);
    }

    // 2. Journals, nested sections (parents before children!), pages, segments
    if (upsertJournals.length > 0) {
      await execBatchedInsert(db, upsertJournals, 50, (chunk) => {
        const vals: Array<string | number | null> = [];
        for (const j of chunk) {
          vals.push(j.id, j.name, j.is_main, j.layout_mode ?? 'stream', j.archived_at ?? null, j.sort_order ?? 0, j.accent_color ?? null, j.icon ?? null, j.created_at ?? 0, j.updated_at ?? 0);
        }
        return {
          sql: `INSERT INTO journals (id, name, is_main, layout_mode, archived_at, sort_order, accent_color, icon, created_at, updated_at)
                VALUES ${chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}
                ON CONFLICT(id) DO UPDATE SET
                  name = excluded.name, is_main = excluded.is_main, layout_mode = excluded.layout_mode,
                  archived_at = excluded.archived_at, sort_order = excluded.sort_order,
                  accent_color = excluded.accent_color, icon = excluded.icon,
                  created_at = excluded.created_at, updated_at = excluded.updated_at;`,
          params: vals,
        };
      });
    }

    if (upsertSections.length > 0) {
      await execBatchedInsert(db, upsertSections, 80, (chunk) => {
        const vals: Array<string | number | null> = [];
        for (const s of chunk) {
          vals.push(s.id, s.journal_id, s.name, s.sort_order ?? 0, s.parent_section_id ?? null, s.deleted_at ?? null, s.created_at ?? 0, s.updated_at ?? 0);
        }
        return {
          sql: `INSERT INTO journal_sections (id, journal_id, name, sort_order, parent_section_id, deleted_at, created_at, updated_at)
                VALUES ${chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}
                ON CONFLICT(id) DO UPDATE SET
                  journal_id = excluded.journal_id, name = excluded.name, sort_order = excluded.sort_order,
                  parent_section_id = excluded.parent_section_id, deleted_at = excluded.deleted_at,
                  created_at = excluded.created_at, updated_at = excluded.updated_at;`,
          params: vals,
        };
      });
    }

    if (upsertPages.length > 0) {
      await execBatchedInsert(db, upsertPages, 80, (chunk) => {
        const vals: Array<string | number | null> = [];
        for (const p of chunk) {
          vals.push(p.id, p.journal_id, p.section_id ?? null, p.title, p.sort_order ?? 0, p.pinned ? 1 : 0, p.deleted_at ?? null, p.created_at ?? 0, p.updated_at ?? 0);
        }
        return {
          sql: `INSERT INTO journal_pages (id, journal_id, section_id, title, sort_order, pinned, deleted_at, created_at, updated_at)
                VALUES ${chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}
                ON CONFLICT(id) DO UPDATE SET
                  journal_id = excluded.journal_id, section_id = excluded.section_id, title = excluded.title,
                  sort_order = excluded.sort_order, pinned = excluded.pinned, deleted_at = excluded.deleted_at,
                  created_at = excluded.created_at, updated_at = excluded.updated_at;`,
          params: vals,
        };
      });
    }

    if (upsertSegments.length > 0) {
      await execBatchedInsert(db, upsertSegments, 50, (chunk) => {
        const vals: Array<string | number | null> = [];
        for (const s of chunk) {
          vals.push(s.id, s.journal_id || MAIN_JOURNAL_ID, s.page_id ?? null, s.created_at, s.updated_at, s.segment_type, s.text, s.position_index, s.parent_date, s.starred ? 1 : 0, s.deleted_at ?? null);
        }
        return {
          sql: `INSERT INTO journal_segments (id, journal_id, page_id, created_at, updated_at, segment_type, text, position_index, parent_date, starred, deleted_at)
                VALUES ${chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}
                ON CONFLICT(id) DO UPDATE SET
                  journal_id = excluded.journal_id, page_id = excluded.page_id, created_at = excluded.created_at,
                  updated_at = excluded.updated_at, segment_type = excluded.segment_type, text = excluded.text,
                  position_index = excluded.position_index, parent_date = excluded.parent_date,
                  starred = excluded.starred, deleted_at = excluded.deleted_at;`,
          params: vals,
        };
      });
    }

    // 3. Word-tab durable facts (Q1)
    if (upsertHighlights.length > 0) {
      await execBatchedInsert(db, upsertHighlights, 50, (chunk) => {
        const vals: Array<string | number | null> = [];
        for (const h of chunk) {
          vals.push(h.id, h.verse_ref, h.color, h.created_at, h.start_offset, h.end_offset, h.selected_text, h.note_text, h.note_updated_at, h.updated_at, h.book_id, h.chapter_id, h.quote_prefix, h.quote_suffix, h.tags_json ?? '[]', h.style ?? 'fill');
        }
        return {
          sql: `INSERT INTO highlights (id, verse_ref, color, created_at, start_offset, end_offset, selected_text, note_text, note_updated_at, updated_at, book_id, chapter_id, quote_prefix, quote_suffix, tags_json, style)
                VALUES ${chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}
                ON CONFLICT(id) DO UPDATE SET
                  verse_ref = excluded.verse_ref, color = excluded.color, start_offset = excluded.start_offset,
                  end_offset = excluded.end_offset, selected_text = excluded.selected_text, note_text = excluded.note_text,
                  note_updated_at = excluded.note_updated_at, updated_at = excluded.updated_at, book_id = excluded.book_id,
                  chapter_id = excluded.chapter_id, quote_prefix = excluded.quote_prefix, quote_suffix = excluded.quote_suffix,
                  tags_json = excluded.tags_json, style = excluded.style;`,
          params: vals,
        };
      });
    }

    if (upsertAnnotations.length > 0) {
      await execBatchedInsert(db, upsertAnnotations, 80, (chunk) => {
        const vals: Array<string | number | null> = [];
        for (const a of chunk) vals.push(a.id, a.verse_ref, a.translation, a.text, a.created_at);
        return {
          sql: `INSERT INTO annotations (id, verse_ref, translation, text, created_at)
                VALUES ${chunk.map(() => '(?, ?, ?, ?, ?)').join(', ')}
                ON CONFLICT(id) DO UPDATE SET
                  verse_ref = excluded.verse_ref, translation = excluded.translation,
                  text = excluded.text, created_at = excluded.created_at;`,
          params: vals,
        };
      });
    }

    if (upsertBookmarks.length > 0) {
      await execBatchedInsert(db, upsertBookmarks, 80, (chunk) => {
        const vals: Array<string | number | null> = [];
        for (const b of chunk) vals.push(b.id, b.verse_ref, b.created_at, b.label, b.book_id, b.chapter_id);
        return {
          sql: `INSERT INTO bookmarks (id, verse_ref, created_at, label, book_id, chapter_id)
                VALUES ${chunk.map(() => '(?, ?, ?, ?, ?, ?)').join(', ')}
                ON CONFLICT(id) DO UPDATE SET
                  verse_ref = excluded.verse_ref, created_at = excluded.created_at,
                  label = excluded.label, book_id = excluded.book_id, chapter_id = excluded.chapter_id;`,
          params: vals,
        };
      });
    }

    if (upsertProgress.length > 0) {
      await execBatchedInsert(db, upsertProgress, 80, (chunk) => {
        const vals: Array<string | number | null> = [];
        for (const p of chunk) vals.push(p.book_id, p.chapter_id, p.chapter_index, p.block_index, p.verse_number, p.scroll_pct, p.updated_at);
        return {
          sql: `INSERT INTO reading_progress (book_id, chapter_id, chapter_index, block_index, verse_number, scroll_pct, updated_at)
                VALUES ${chunk.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(', ')}
                ON CONFLICT(book_id) DO UPDATE SET
                  chapter_id = excluded.chapter_id, chapter_index = excluded.chapter_index,
                  block_index = excluded.block_index, verse_number = excluded.verse_number,
                  scroll_pct = excluded.scroll_pct, updated_at = excluded.updated_at;`,
          params: vals,
        };
      });
    }

    if (insertReadingEvents.length > 0) {
      await execBatchedInsert(db, insertReadingEvents, 80, (chunk) => {
        const vals: Array<string | number | null> = [];
        for (const re of chunk) vals.push(re.id, re.book_id, re.chapter, re.verse_ref, re.created_at);
        return {
          sql: `INSERT OR IGNORE INTO reading_events (id, book_id, chapter, verse_ref, created_at)
                VALUES ${chunk.map(() => '(?, ?, ?, ?, ?)').join(', ')};`,
          params: vals,
        };
      });
    }

    if (insertResEvents.length > 0) {
      await execBatchedInsert(db, insertResEvents, 80, (chunk) => {
        const vals: Array<string | number | null> = [];
        for (const ev of chunk) vals.push(ev.id, ev.event_type, ev.source_node_id, ev.source_type, ev.source_id, ev.payload ?? '{}', ev.created_at);
        return {
          sql: `INSERT OR IGNORE INTO resonance_events (id, event_type, source_node_id, source_type, source_id, payload, created_at)
                VALUES ${chunk.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(', ')};`,
          params: vals,
        };
      });
    }

    // 4. Multimodal Diary people & media (Q2) — ON CONFLICT DO UPDATE (never cascade-wipe diary_media_people!)
    if (insertPeople.length > 0) {
      await execBatchedInsert(db, insertPeople, 80, (chunk) => {
        const vals: Array<string | number | null> = [];
        for (const p of chunk) vals.push(p.id, p.name, p.relationship, p.created_at);
        return {
          sql: `INSERT OR IGNORE INTO diary_people (id, name, relationship, created_at)
                VALUES ${chunk.map(() => '(?, ?, ?, ?)').join(', ')};`,
          params: vals,
        };
      });
    }

    if (upsertMedia.length > 0) {
      await execBatchedInsert(db, upsertMedia, 35, (chunk) => {
        const vals: Array<string | number | null> = [];
        for (const m of chunk) {
          const localUri = fromDiaryRelativePath(m.relative_path);
          const thumbUri = m.thumb_relative_path ? fromDiaryRelativePath(m.thumb_relative_path) : null;
          vals.push(m.id, m.segment_id, m.kind, localUri, thumbUri, m.mime_type, m.byte_size, m.duration_ms, m.width, m.height, m.caption, m.transcript, m.ai_summary, m.ocr_text, m.moment_type, m.location_label, m.captured_at, m.processing_status, null, m.ai_model_used, m.waveform_json ?? null, m.created_at, m.updated_at);
        }
        return {
          sql: `INSERT INTO diary_media (id, segment_id, kind, local_uri, thumb_uri, mime_type, byte_size, duration_ms, width, height, caption, transcript, ai_summary, ocr_text, moment_type, location_label, captured_at, processing_status, processing_error, ai_model_used, waveform_json, created_at, updated_at)
                VALUES ${chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}
                ON CONFLICT(id) DO UPDATE SET
                  segment_id = excluded.segment_id, kind = excluded.kind, local_uri = excluded.local_uri,
                  thumb_uri = excluded.thumb_uri, mime_type = excluded.mime_type, byte_size = excluded.byte_size,
                  duration_ms = excluded.duration_ms, width = excluded.width, height = excluded.height,
                  caption = excluded.caption, transcript = excluded.transcript, ai_summary = excluded.ai_summary,
                  ocr_text = excluded.ocr_text, moment_type = excluded.moment_type, location_label = excluded.location_label,
                  captured_at = excluded.captured_at, processing_status = excluded.processing_status,
                  processing_error = excluded.processing_error, ai_model_used = excluded.ai_model_used,
                  waveform_json = excluded.waveform_json, created_at = excluded.created_at, updated_at = excluded.updated_at;`,
          params: vals,
        };
      });
    }

    if (insertMp.length > 0) {
      await execBatchedInsert(db, insertMp, 100, (chunk) => {
        const vals: Array<string | number | null> = [];
        for (const l of chunk) vals.push(l.media_id, l.person_id);
        return {
          sql: `INSERT OR IGNORE INTO diary_media_people (media_id, person_id)
                VALUES ${chunk.map(() => '(?, ?)').join(', ')};`,
          params: vals,
        };
      });
    }

    if (insertSp.length > 0) {
      await execBatchedInsert(db, insertSp, 100, (chunk) => {
        const vals: Array<string | number | null> = [];
        for (const l of chunk) vals.push(l.segment_id, l.person_id);
        return {
          sql: `INSERT OR IGNORE INTO journal_segment_people (segment_id, person_id)
                VALUES ${chunk.map(() => '(?, ?)').join(', ')};`,
          params: vals,
        };
      });
    }

    // 4b. Pinned / saved favorite Echo connections (format v4+)
    if (upsertPinnedEchoes.length > 0) {
      await execBatchedInsert(db, upsertPinnedEchoes, 50, (chunk) => {
        const vals: Array<string | number | null> = [];
        for (const pe of chunk) {
          vals.push(pe.id, pe.source_kind, pe.source_id, pe.source_excerpt, pe.target_kind, pe.target_id, pe.target_ref, pe.target_book_id ?? null, pe.target_chapter ?? null, pe.target_verse ?? null, pe.target_passage_id ?? null, pe.target_text, pe.why_summary ?? null, pe.created_at, pe.updated_at);
        }
        return {
          sql: `INSERT INTO pinned_echoes (id, source_kind, source_id, source_excerpt, target_kind, target_id, target_ref, target_book_id, target_chapter, target_verse, target_passage_id, target_text, why_summary, created_at, updated_at)
                VALUES ${chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}
                ON CONFLICT(id) DO UPDATE SET
                  source_excerpt = excluded.source_excerpt, target_ref = excluded.target_ref,
                  target_text = excluded.target_text, why_summary = excluded.why_summary,
                  updated_at = excluded.updated_at;`,
          params: vals,
        };
      });
    }

    // 5. Tombstones
    if (upsertTombstones.length > 0) {
      await execBatchedInsert(db, upsertTombstones, 100, (chunk) => {
        const vals: Array<string | number | null> = [];
        for (const t of chunk) vals.push(t.entity_type, t.entity_id, t.deleted_at);
        return {
          sql: `INSERT INTO sync_tombstones (entity_type, entity_id, deleted_at)
                VALUES ${chunk.map(() => '(?, ?, ?)').join(', ')}
                ON CONFLICT(entity_type, entity_id) DO UPDATE SET
                  deleted_at = MAX(sync_tombstones.deleted_at, excluded.deleted_at);`,
          params: vals,
        };
      });
    }

    // 6. Portable settings (Q4, Q11)
    if (upsertSettings.length > 0) {
      await execBatchedInsert(db, upsertSettings, 100, (chunk) => {
        const vals: Array<string | number | null> = [];
        for (const [k, v] of chunk) vals.push(k, v);
        return {
          sql: `INSERT INTO app_settings (key, value)
                VALUES ${chunk.map(() => '(?, ?)').join(', ')}
                ON CONFLICT(key) DO UPDATE SET value = excluded.value;`,
          params: vals,
        };
      });
    }
  });

  // 6. Restore personal books (outside the main tx so async PDF/EPUB extraction yields cleanly)
  let personalBooksRestored = 0;
  let personalBooksStubbed = 0;
  let restoreBookIter = 0;
  for (const pb of merged.personalBooks) {
    restoreBookIter += 1;
    if (restoreBookIter > 1) await yieldToUi();
    const existingCountRow = await db.getFirstAsync<{ n: number }>(
      `SELECT COUNT(*) AS n FROM passages WHERE book_id = ?;`,
      [pb.book_id]
    );
    const alreadyHasPassages = (existingCountRow?.n ?? 0) > 0;
    const restoredPath =
      restoredPersonalFiles.get(pb.book_id) ??
      `${PERSONAL_FILES_DIR}${pb.book_id}.${pb.source_format || 'bin'}`;
    const origin = (pb.source_origin as PersonalSourceOrigin | undefined) ?? 'local';

    if (alreadyHasPassages) {
      if (pb.cover_uri !== undefined || pb.cover_color !== undefined) {
        await db
          .runAsync(
            `UPDATE personal_books SET cover_uri = COALESCE(?, cover_uri), cover_color = COALESCE(?, cover_color) WHERE book_id = ?;`,
            [pb.cover_uri ?? null, pb.cover_color ?? null, pb.book_id]
          )
          .catch(() => {});
      }
      continue;
    }

    // Q3: If OCR'd PDF passages were preserved in the backup, restore them directly
    if (pb.ocr_passages && pb.ocr_passages.length > 0) {
      await savePersonalWork({
        bookId: pb.book_id,
        title: pb.title,
        author: pb.author ?? '',
        era: pb.era ?? 'Personal',
        collection: pb.collection,
        tags: safeParseStringArray(pb.tags_json),
        notes: pb.notes,
        sourceFormat: pb.source_format as PersonalSourceFormat,
        sourceFilename: pb.source_filename,
        localFilePath: restoredPath,
        fileSizeBytes: pb.file_size_bytes,
        fileHash: pb.file_hash,
        contentSha256: pb.content_sha256 ?? null,
        sourceOrigin: origin,
        syncStatus: 'ready',
        includeInResonance: pb.include_in_resonance === 1,
        ocrRequired: true,
        warnings: safeParseStringArray(pb.warnings_json),
        importedAt: pb.imported_at,
        updatedAt: pb.updated_at,
        chunks: pb.ocr_passages.map((p) => ({
          chapter: p.chapter,
          chunkIndex: p.chunk_id,
          division: p.division ?? null,
          text: p.text,
          kind: 'prose' as const,
          words: p.text.split(/\s+/).filter(Boolean).length,
          unitSeqs: [p.chunk_id],
        })),
      });
      personalBooksRestored += 1;
      continue;
    }

    // Otherwise re-extract passages from the restored source file on disk if present
    let extractedFromDisk = false;
    try {
      const info = await FileSystem.getInfoAsync(restoredPath);
      if (info.exists) {
        const rawBytes = await new ExpoFile(restoredPath).bytes();
        const extracted = await extractDocumentFromBytesAsync(
          rawBytes,
          pb.source_filename,
          pb.source_format as PersonalSourceFormat
        );
        const processed = processPersonalDocument(extracted);
        await savePersonalWork({
          bookId: pb.book_id,
          title: pb.title,
          author: pb.author ?? '',
          era: pb.era ?? 'Personal',
          collection: pb.collection,
          tags: safeParseStringArray(pb.tags_json),
          notes: pb.notes,
          sourceFormat: pb.source_format as PersonalSourceFormat,
          sourceFilename: pb.source_filename,
          localFilePath: restoredPath,
          fileSizeBytes: rawBytes.byteLength,
          fileHash: pb.file_hash,
          contentSha256: pb.content_sha256 ?? sha256Hex(rawBytes),
          sourceOrigin: origin,
          syncStatus: 'ready',
          includeInResonance: pb.include_in_resonance === 1,
          ocrRequired: processed.ocrRequired,
          warnings: processed.warnings,
          importedAt: pb.imported_at,
          updatedAt: pb.updated_at,
          chunks: processed.chunks,
        });
        personalBooksRestored += 1;
        extractedFromDisk = true;
      }
    } catch {
      // Fall through to metadata stub below so book_id & hashes are NEVER lost
    }

    // Preserve a lightweight metadata stub with the exact original `book_id` & hashes
    // so connecting/scanning the user's Google Drive or local folder hydrates the book
    // in place and automatically reconnects 100% of highlights, notes, bookmarks, and progress!
    if (!extractedFromDisk) {
      try {
        await savePersonalWorkStub({
          bookId: pb.book_id,
          title: pb.title,
          author: pb.author ?? '',
          era: pb.era ?? 'Personal',
          collection: pb.collection,
          tags: safeParseStringArray(pb.tags_json),
          notes: pb.notes,
          sourceFormat: pb.source_format as PersonalSourceFormat,
          sourceFilename: pb.source_filename,
          fileSizeBytes: pb.file_size_bytes,
          fileHash: pb.file_hash,
          contentSha256: pb.content_sha256 ?? null,
          sourceOrigin: origin,
          includeInResonance: pb.include_in_resonance === 1,
          ocrRequired: pb.ocr_required === 1,
          warnings: safeParseStringArray(pb.warnings_json),
          importedAt: pb.imported_at,
          updatedAt: pb.updated_at,
        });
        personalBooksStubbed += 1;
      } catch {
        // Non-fatal
      }
    }

    if (pb.cover_uri !== undefined || pb.cover_color !== undefined) {
      await db
        .runAsync(
          `UPDATE personal_books SET cover_uri = COALESCE(?, cover_uri), cover_color = COALESCE(?, cover_color) WHERE book_id = ?;`,
          [pb.cover_uri ?? null, pb.cover_color ?? null, pb.book_id]
        )
        .catch(() => {});
    }
  }

  // 7. Reload all Zustand stores & invalidate in-memory vector caches
  clearLibraryVectors();
  clearHighlightVectors();
  await Promise.all([
    useJournalStore.getState().load(db, { flushBeforeLoad: false, forceReplace: true }),
    useSettingsStore.getState().load(),
    useOpenRouterStore.getState().load(),
    useDiaryMediaStore.getState().loadAll(),
    usePersonalLibraryStore.getState().refreshWorks(),
  ]);

  // 8. Q13: Post-restore re-embedding is strictly LOCAL-ONLY (voyage-4-nano 512d;
  // zero cloud credits spent). Serialize backfills and folder scan through the
  // quiet-window scheduler so they never compete with first interaction.
  const offlineReady = useOfflineEngineStore.getState().phase === 'ready';
  const shouldScanFolder =
    personalBooksStubbed > 0 && Boolean(usePersonalLibraryStore.getState().connectedFolderUri);
  if (offlineReady || shouldScanFolder) {
    scheduleQuietWork(() => {
      void (async () => {
        if (offlineReady) {
          await backfillRestoredJournalVectors(db);
          await backfillUnembeddedHighlights();
          if (useSettingsStore.getState().autoEmbedPersonalFiles) {
            await usePersonalLibraryStore.getState().processEmbeddingQueue();
          }
        }
        if (shouldScanFolder && usePersonalLibraryStore.getState().connectedFolderUri) {
          await usePersonalLibraryStore.getState().runAutoScanIfDue({
            trigger: 'launch',
            force: true,
          });
        }
      })();
    }, 1200);
  }

  return { personalBooksRestored, personalBooksStubbed };
}

function yieldToUi(ms = 0): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function backfillRestoredJournalVectors(
  db: NonNullable<ReturnType<typeof getDatabase>>
): Promise<void> {
  try {
    const missing = await db.getAllAsync<{ id: string; text: string | null }>(
      `SELECT js.id, js.text
       FROM journal_segments js
       LEFT JOIN journal_segment_vectors jsv
         ON jsv.segment_id = js.id AND jsv.model_id = 'voyage-4-nano'
       WHERE jsv.segment_id IS NULL
         AND js.deleted_at IS NULL
         AND js.segment_type IN ('text', 'voice', 'photo', 'video')
         AND js.text IS NOT NULL
         AND LENGTH(TRIM(js.text)) >= 12
       ORDER BY js.created_at DESC
       LIMIT 300;`
    );
    for (const seg of missing) {
      const quietMs = getQuietWindowRemainingMs();
      if (quietMs > 0) {
        await yieldToUi(Math.min(quietMs, 1500));
      }
      const cleaned = seg.text?.trim() ?? '';
      if (cleaned.length < 12) continue;
      await storeSegmentVector(seg.id, cleaned).catch(() => {});
      await yieldToUi();
    }
  } catch {
    // Non-fatal: segments embed lazily on next edit/search
  }
}

function safeParseStringArray(json: string | null | undefined): string[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export async function estimateBackupAttachmentBytes(): Promise<{
  personalFilesBytes: number;
  personalFilesCount: number;
  driveSyncedBooksCount: number;
  diaryMediaBytes: number;
  diaryMediaCount: number;
}> {
  const db = getDatabase();
  if (!db) {
    return {
      personalFilesBytes: 0,
      personalFilesCount: 0,
      driveSyncedBooksCount: 0,
      diaryMediaBytes: 0,
      diaryMediaCount: 0,
    };
  }
  try {
    const [pbStats, dm] = await Promise.all([
      db.getFirstAsync<{ local_count: number | null; local_bytes: number | null; drive_count: number | null }>(
        `SELECT
           COALESCE(SUM(CASE WHEN COALESCE(source_origin, 'local') != 'google_drive_saf' AND COALESCE(sync_status, 'ready') = 'ready' THEN 1 ELSE 0 END), 0) AS local_count,
           COALESCE(SUM(CASE WHEN COALESCE(source_origin, 'local') != 'google_drive_saf' AND COALESCE(sync_status, 'ready') = 'ready' THEN file_size_bytes ELSE 0 END), 0) AS local_bytes,
           COALESCE(SUM(CASE WHEN source_origin = 'google_drive_saf' THEN 1 ELSE 0 END), 0) AS drive_count
         FROM personal_books;`
      ),
      db.getFirstAsync<{ n: number; bytes: number | null }>(
        `SELECT COUNT(*) AS n, COALESCE(SUM(byte_size), 0) AS bytes FROM diary_media;`
      ),
    ]);
    return {
      personalFilesCount: pbStats?.local_count ?? 0,
      personalFilesBytes: pbStats?.local_bytes ?? 0,
      driveSyncedBooksCount: pbStats?.drive_count ?? 0,
      diaryMediaCount: dm?.n ?? 0,
      diaryMediaBytes: dm?.bytes ?? 0,
    };
  } catch {
    return {
      personalFilesBytes: 0,
      personalFilesCount: 0,
      driveSyncedBooksCount: 0,
      diaryMediaBytes: 0,
      diaryMediaCount: 0,
    };
  }
}
