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
       INNER JOIN books b ON b.id = pb.book_id;`
    ),
    db.getAllAsync<BackupPinnedEcho>(
      `SELECT id, source_kind, source_id, source_excerpt, target_kind, target_id,
              target_ref, target_book_id, target_chapter, target_verse,
              target_passage_id, target_text, why_summary, created_at, updated_at
       FROM pinned_echoes ORDER BY created_at DESC;`
    ),
    db.getAllAsync<{ key: string; value: string }>(
      `SELECT key, value FROM app_settings;`
    ),
    getAllTombstones(db),
  ]);

  const rawSettingsMap: Record<string, string> = {};
  for (const r of rawSettingsRows) rawSettingsMap[r.key] = r.value;
  const portableSettings = filterPortableSettings(rawSettingsMap);

  const blobs: LocalBlobRef[] = [];
  const seenBlobHashes = new Set<string>();

  // Diary media metadata + optional binary files (Q2)
  const diaryMedia: BackupDiaryMedia[] = [];
  let mediaIter = 0;
  for (const m of diaryMediaRows) {
    mediaIter += 1;
    let fileSha: string | null = null;
    let thumbSha: string | null = null;
    if (options.includeDiaryMedia && m.local_uri) {
      const hashed = await computeFileSha256AndSize(m.local_uri);
      await yieldToUi();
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
        const th = await computeFileSha256AndSize(m.thumb_uri);
        await yieldToUi();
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
    } else if (mediaIter % 20 === 0) {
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

  // Personal books + OCR passages for ocr_required=1 + smart local-only source files (Q3)
  const personalBooks: BackupPersonalBook[] = [];
  for (const pb of personalBookRows) {
    let ocrPassages: BackupOcrPassage[] | undefined;
    if (pb.ocr_required === 1) {
      const pRows = await db.getAllAsync<{
        chapter: number | null;
        chunk_id: number | null;
        division: string | null;
        text: string | null;
      }>(
        `SELECT chapter, chunk_id, division, text
         FROM passages WHERE book_id = ? ORDER BY chunk_id ASC;`,
        [pb.book_id]
      );
      if (pRows.length > 0) {
        ocrPassages = pRows.map((p, idx) => ({
          chapter: p.chapter ?? 1,
          chunk_id: p.chunk_id ?? idx,
          division: p.division ?? null,
          text: p.text ?? '',
        }));
      }
    }

    const origin = pb.source_origin ?? 'local';
    const isGoogleDriveSyncedBook = origin === 'google_drive_saf';
    const shouldUploadBinary =
      options.includePersonalFiles &&
      Boolean(pb.local_file_path) &&
      !(options.excludeGoogleDriveSyncedBooks && isGoogleDriveSyncedBook);

    // Never overwrite legacy `file_hash` (FNV64) with SHA-256! Track SHA-256
    // cleanly in `content_sha256` (backfilling once from disk for older books).
    let contentSha256 = pb.content_sha256 ?? null;
    if (pb.local_file_path && (!contentSha256 || shouldUploadBinary)) {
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
      ocr_passages: ocrPassages,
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
 * Atomically apply a merged `BackupDurableState` to SQLite, restore personal book
 * passages (reusing preserved OCR passages or re-extracting from restored source
 * files), reload all Zustand stores, and trigger local-only re-embedding (Q13).
 */
export async function applyMergedStateToDatabase(params: {
  merged: BackupDurableState;
  applySettings: boolean;
  restoredPersonalFiles: Map<string, string>; // book_id -> localFilePath
}): Promise<{ personalBooksRestored: number; personalBooksStubbed: number }> {
  const db = getDatabase();
  if (!db) throw new Error('Database not initialized');
  const { merged, applySettings, restoredPersonalFiles } = params;

  await db.withTransactionAsync(async () => {
    // 0. Journals (replace with merged set, always guaranteeing 'main')
    await db.runAsync(`DELETE FROM journals;`);
    const journalsToApply: BackupJournal[] =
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
    for (const j of journalsToApply) {
      const layoutMode =
        j.id === MAIN_JOURNAL_ID
          ? 'stream'
          : j.layout_mode === 'binder'
            ? 'binder'
            : 'stream';
      await db.runAsync(
        `INSERT INTO journals
           (id, name, is_main, layout_mode, archived_at, sort_order, accent_color, icon, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
        [
          j.id,
          j.name,
          j.id === MAIN_JOURNAL_ID ? 1 : j.is_main ? 1 : 0,
          layoutMode,
          j.id === MAIN_JOURNAL_ID ? null : (j.archived_at ?? null),
          j.sort_order ?? 0,
          j.accent_color ?? null,
          j.icon ?? null,
          j.created_at ?? 0,
          j.updated_at ?? 0,
        ]
      );
    }
    await db.runAsync(
      `INSERT OR IGNORE INTO journals
         (id, name, is_main, layout_mode, archived_at, sort_order, accent_color, icon, created_at, updated_at)
       VALUES (?, 'Main Journal', 1, 'stream', NULL, 0, NULL, NULL, 0, 0);`,
      [MAIN_JOURNAL_ID]
    );

    // 0b. Quiet Binder sections & pages (format v3+, nested/trash/pin v4+)
    await db.runAsync(`DELETE FROM journal_sections;`);
    for (const sec of merged.journalSections ?? []) {
      await db.runAsync(
        `INSERT INTO journal_sections
           (id, journal_id, name, sort_order, parent_section_id, deleted_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
        [
          sec.id,
          sec.journal_id,
          sec.name,
          sec.sort_order ?? 0,
          sec.parent_section_id ?? null,
          sec.deleted_at ?? null,
          sec.created_at ?? 0,
          sec.updated_at ?? 0,
        ]
      );
    }

    await db.runAsync(`DELETE FROM journal_pages;`);
    for (const page of merged.journalPages ?? []) {
      await db.runAsync(
        `INSERT INTO journal_pages
           (id, journal_id, section_id, title, sort_order, pinned, deleted_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`,
        [
          page.id,
          page.journal_id,
          page.section_id ?? null,
          page.title,
          page.sort_order ?? 0,
          page.pinned ? 1 : 0,
          page.deleted_at ?? null,
          page.created_at ?? 0,
          page.updated_at ?? 0,
        ]
      );
    }

    // 1. Journal segments (replace with merged per-journal contiguous 0..n-1 set)
    await db.runAsync(`DELETE FROM journal_segments;`);
    for (const seg of merged.journalSegments) {
      await db.runAsync(
        `INSERT INTO journal_segments
           (id, journal_id, page_id, created_at, updated_at, segment_type, text, position_index, parent_date, starred, deleted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
        [
          seg.id,
          seg.journal_id || MAIN_JOURNAL_ID,
          seg.page_id ?? null,
          seg.created_at,
          seg.updated_at,
          seg.segment_type,
          seg.text,
          seg.position_index,
          seg.parent_date,
          seg.starred ? 1 : 0,
          seg.deleted_at ?? null,
        ]
      );
    }

    // 2. Word-tab durable facts (Q1)
    for (const h of merged.highlights) {
      await db.runAsync(
        `INSERT INTO highlights
           (id, verse_ref, color, created_at, start_offset, end_offset,
            selected_text, note_text, note_updated_at, updated_at,
            book_id, chapter_id, quote_prefix, quote_suffix, tags_json, style)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           verse_ref = excluded.verse_ref,
           color = excluded.color,
           start_offset = excluded.start_offset,
           end_offset = excluded.end_offset,
           selected_text = excluded.selected_text,
           note_text = excluded.note_text,
           note_updated_at = excluded.note_updated_at,
           updated_at = excluded.updated_at,
           book_id = excluded.book_id,
           chapter_id = excluded.chapter_id,
           quote_prefix = excluded.quote_prefix,
           quote_suffix = excluded.quote_suffix,
           tags_json = excluded.tags_json,
           style = excluded.style;`,
        [
          h.id,
          h.verse_ref,
          h.color,
          h.created_at,
          h.start_offset,
          h.end_offset,
          h.selected_text,
          h.note_text,
          h.note_updated_at,
          h.updated_at,
          h.book_id,
          h.chapter_id,
          h.quote_prefix,
          h.quote_suffix,
          h.tags_json ?? '[]',
          h.style ?? 'fill',
        ]
      );
    }

    for (const a of merged.annotations) {
      await db.runAsync(
        `INSERT OR REPLACE INTO annotations (id, verse_ref, translation, text, created_at)
         VALUES (?, ?, ?, ?, ?);`,
        [a.id, a.verse_ref, a.translation, a.text, a.created_at]
      );
    }

    for (const b of merged.bookmarks) {
      await db.runAsync(
        `INSERT OR REPLACE INTO bookmarks (id, verse_ref, created_at, label, book_id, chapter_id)
         VALUES (?, ?, ?, ?, ?, ?);`,
        [b.id, b.verse_ref, b.created_at, b.label, b.book_id, b.chapter_id]
      );
    }

    for (const p of merged.readingProgress) {
      await db.runAsync(
        `INSERT OR REPLACE INTO reading_progress
           (book_id, chapter_id, chapter_index, block_index, verse_number, scroll_pct, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?);`,
        [
          p.book_id,
          p.chapter_id,
          p.chapter_index,
          p.block_index,
          p.verse_number,
          p.scroll_pct,
          p.updated_at,
        ]
      );
    }

    for (const re of merged.readingEvents) {
      await db.runAsync(
        `INSERT OR IGNORE INTO reading_events (id, book_id, chapter, verse_ref, created_at)
         VALUES (?, ?, ?, ?, ?);`,
        [re.id, re.book_id, re.chapter, re.verse_ref, re.created_at]
      );
    }

    for (const ev of merged.resonanceEvents) {
      await db.runAsync(
        `INSERT OR IGNORE INTO resonance_events
           (id, event_type, source_node_id, source_type, source_id, payload, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?);`,
        [
          ev.id,
          ev.event_type,
          ev.source_node_id,
          ev.source_type,
          ev.source_id,
          ev.payload ?? '{}',
          ev.created_at,
        ]
      );
    }

    // 3. Multimodal Diary people & media (Q2)
    for (const person of merged.diaryPeople) {
      await db.runAsync(
        `INSERT OR IGNORE INTO diary_people (id, name, relationship, created_at)
         VALUES (?, ?, ?, ?);`,
        [person.id, person.name, person.relationship, person.created_at]
      );
    }

    for (const m of merged.diaryMedia) {
      const localUri = fromDiaryRelativePath(m.relative_path);
      const thumbUri = m.thumb_relative_path
        ? fromDiaryRelativePath(m.thumb_relative_path)
        : null;
      await db.runAsync(
        `INSERT OR REPLACE INTO diary_media
           (id, segment_id, kind, local_uri, thumb_uri, mime_type, byte_size,
            duration_ms, width, height, caption, transcript, ai_summary, ocr_text,
            moment_type, location_label, captured_at, processing_status,
            processing_error, ai_model_used, waveform_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?);`,
        [
          m.id,
          m.segment_id,
          m.kind,
          localUri,
          thumbUri,
          m.mime_type,
          m.byte_size,
          m.duration_ms,
          m.width,
          m.height,
          m.caption,
          m.transcript,
          m.ai_summary,
          m.ocr_text,
          m.moment_type,
          m.location_label,
          m.captured_at,
          m.processing_status,
          m.ai_model_used,
          m.waveform_json ?? null,
          m.created_at,
          m.updated_at,
        ]
      );
    }

    for (const link of merged.diaryMediaPeople) {
      await db.runAsync(
        `INSERT OR IGNORE INTO diary_media_people (media_id, person_id) VALUES (?, ?);`,
        [link.media_id, link.person_id]
      );
    }
    for (const link of merged.journalSegmentPeople) {
      await db.runAsync(
        `INSERT OR IGNORE INTO journal_segment_people (segment_id, person_id) VALUES (?, ?);`,
        [link.segment_id, link.person_id]
      );
    }

    // 3b. Pinned / saved favorite Echo connections (format v4+)
    for (const pe of merged.pinnedEchoes ?? []) {
      await db.runAsync(
        `INSERT INTO pinned_echoes
           (id, source_kind, source_id, source_excerpt, target_kind, target_id,
            target_ref, target_book_id, target_chapter, target_verse,
            target_passage_id, target_text, why_summary, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           source_excerpt = excluded.source_excerpt,
           target_ref = excluded.target_ref,
           target_text = excluded.target_text,
           why_summary = excluded.why_summary,
           updated_at = excluded.updated_at;`,
        [
          pe.id,
          pe.source_kind,
          pe.source_id,
          pe.source_excerpt,
          pe.target_kind,
          pe.target_id,
          pe.target_ref,
          pe.target_book_id ?? null,
          pe.target_chapter ?? null,
          pe.target_verse ?? null,
          pe.target_passage_id ?? null,
          pe.target_text,
          pe.why_summary ?? null,
          pe.created_at,
          pe.updated_at,
        ]
      );
    }

    // 4. Tombstones
    for (const t of merged.tombstones) {
      await db.runAsync(
        `INSERT INTO sync_tombstones (entity_type, entity_id, deleted_at)
         VALUES (?, ?, ?)
         ON CONFLICT(entity_type, entity_id) DO UPDATE SET
           deleted_at = MAX(sync_tombstones.deleted_at, excluded.deleted_at);`,
        [t.entity_type, t.entity_id, t.deleted_at]
      );
    }

    // 5. Portable settings (Q4, Q11)
    if (applySettings) {
      const safe = filterPortableSettings(merged.portableSettings);
      for (const [k, v] of Object.entries(safe)) {
        await db.runAsync(
          `INSERT INTO app_settings (key, value) VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value;`,
          [k, v]
        );
      }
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

function yieldToUi(ms = 16): Promise<void> {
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
    const [pbLocal, pbDrive, dm] = await Promise.all([
      db.getFirstAsync<{ n: number; bytes: number | null }>(
        `SELECT COUNT(*) AS n, COALESCE(SUM(file_size_bytes), 0) AS bytes
         FROM personal_books
         WHERE COALESCE(source_origin, 'local') != 'google_drive_saf'
           AND COALESCE(sync_status, 'ready') = 'ready';`
      ),
      db.getFirstAsync<{ n: number }>(
        `SELECT COUNT(*) AS n
         FROM personal_books
         WHERE source_origin = 'google_drive_saf';`
      ),
      db.getFirstAsync<{ n: number; bytes: number | null }>(
        `SELECT COUNT(*) AS n, COALESCE(SUM(byte_size), 0) AS bytes FROM diary_media;`
      ),
    ]);
    return {
      personalFilesCount: pbLocal?.n ?? 0,
      personalFilesBytes: pbLocal?.bytes ?? 0,
      driveSyncedBooksCount: pbDrive?.n ?? 0,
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
