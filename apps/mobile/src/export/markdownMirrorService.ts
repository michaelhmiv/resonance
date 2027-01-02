/**
 * Live Automatic Markdown Folder Mirror Coordinator.
 *
 * Continuously mirrors a user's journals, voice transcripts, photo captions/OCR,
 * highlights, margin notes, bookmarks, and personal library catalog as clean,
 * plain-text Markdown files into either (or both):
 *   1. A user-picked device / Obsidian / Syncthing / iCloud folder (via Android
 *      native `ResonanceSafBridge.writeTextFilesToTree` for duplicate-free
 *      in-place updates, or `expo-file-system` on iOS).
 *   2. A visible `Resonance/` folder in the user's Google Drive (using Google's
 *      non-sensitive `drive.file` scope — grants access ONLY to files created
 *      by Resonance itself, never other Drive files).
 *
 * Uses per-file SHA-256 content hashes so incremental updates touch ONLY the
 * exact `.md` file(s) that actually changed (typically 1 small file per edit).
 */

import { InteractionManager } from 'react-native';
import { scheduleQuietWork } from '../utils/foregroundScheduler';
import { usePersonalLibraryStore } from '../personal/personalLibraryService';
import { create } from 'zustand';
import { Directory as ExpoDirectory } from 'expo-file-system';
import * as FileSystem from 'expo-file-system/legacy';
import * as Network from 'expo-network';
import {
  BACKUP_FORMAT_VERSION,
  MAIN_JOURNAL_ID,
  buildMarkdownVaultFilesIncrementalAsync,
  bytesToBase64,
  type BackupAnnotation,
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
  type BackupPersonalBook,
  type MarkdownVaultFile,
} from '@resonance/core';
import { getDatabase } from '../db/database';
import { loadBookTitleLookup } from '../backup/backupSerializer';
import {
  getGoogleDriveAccessToken,
  requestGoogleDriveFileMirrorScope,
} from '../backup/providers/googleDriveAuth';
import {
  deleteFilesFromSafTreeNative,
  getSafTreeDisplayNameNative,
  writeTextFilesToSafTreeNative,
} from '../personal/safScanner';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3/files';
const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';
const DRIVE_ROOT_FOLDER_NAME = 'Resonance';
const DRIVE_UPLOAD_CONCURRENCY = 3;
const SAF_MAX_FILES_PER_CHUNK = 32;
const SAF_MAX_BYTES_PER_CHUNK = 512 * 1024;

const KEYS = {
  localFolderUri: 'md_mirror_local_folder_uri',
  localFolderLabel: 'md_mirror_local_folder_label',
  localHashesJson: 'md_mirror_local_hashes_v1',
  driveEnabled: 'md_mirror_drive_enabled',
  driveFoldersJson: 'md_mirror_drive_folders_v1',
  driveFilesJson: 'md_mirror_drive_files_v1',
  lastSyncedAt: 'md_mirror_last_synced_at',
  dirty: 'md_mirror_dirty',
  watermark: 'md_mirror_watermark_v1',
  unitWatermarksJson: 'md_mirror_unit_watermarks_v1',
} as const;

const MIRROR_DEBOUNCE_MS = 10_000;
const MIRROR_THROTTLE_MS = 2 * 60 * 1000;
const STARTUP_MIRROR_DELAY_MS = 3_000;

const utf8Encoder = new TextEncoder();

function yieldToUi(ms = 0): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export type MarkdownMirrorStatus = 'idle' | 'syncing' | 'error';

export interface MarkdownMirrorState {
  loaded: boolean;
  status: MarkdownMirrorStatus;
  localFolderUri: string | null;
  localFolderLabel: string | null;
  localPermissionLost: boolean;
  driveMirrorEnabled: boolean;
  lastSyncedAt: number | null;
  lastFilesWritten: number;
  lastError: string | null;
  dirty: boolean;

  load: () => Promise<void>;
  connectLocalFolder: () => Promise<boolean>;
  disconnectLocalFolder: () => Promise<void>;
  setDriveMirrorEnabled: (enabled: boolean) => Promise<void>;
  markDirtyAndScheduleMirror: () => void;
  runAutoMirrorIfDue: (options?: { force?: boolean }) => Promise<void>;
  syncNow: () => Promise<{ writtenLocal: number; writtenDrive: number }>;
}

type DbHandle = NonNullable<ReturnType<typeof getDatabase>>;

interface MirrorWatermark {
  segMax: number;
  otherKey: string;
  key: string;
}

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let throttleRetryTimer: ReturnType<typeof setTimeout> | null = null;
let mirrorInFlight = false;

// Warm in-memory mirror cache (reset whenever DB instance changes)
let cachedDbRef: DbHandle | null = null;
let cachedMirrorState: BackupDurableState | null = null;
let cachedBookLookup: Record<string, { title: string; author?: string | null }> = {};
let cachedWatermark: MirrorWatermark | null = null;
let cachedSyncedWatermarkKey: string | null = null;
let cachedSyncedDestSig: string | null = null;
let cachedUnitWatermarks: Record<string, string> = {};
let cachedLocalHashes: Record<string, string> | null = null;
let cachedLocalHashesFolderUri: string | null = null;
const verifiedLocalDirs = new Set<string>();

function ensureMirrorCacheForDb(db: DbHandle | null): void {
  if (cachedDbRef !== db) {
    cachedDbRef = db;
    cachedMirrorState = null;
    cachedBookLookup = {};
    cachedWatermark = null;
    cachedSyncedWatermarkKey = null;
    cachedSyncedDestSig = null;
    cachedUnitWatermarks = {};
    cachedLocalHashes = null;
    cachedLocalHashesFolderUri = null;
    verifiedLocalDirs.clear();
  }
}

function persistKey(key: string, value: string | null): void {
  const db = getDatabase();
  if (!db) return;
  if (value === null) {
    db.runAsync(`DELETE FROM app_settings WHERE key = ?;`, [key]).catch(() => {});
  } else {
    db.runAsync(
      `INSERT INTO app_settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value;`,
      [key, value]
    ).catch(() => {});
  }
}

async function persistMirrorMetadataBatch(
  entries: Array<[string, string | null]>
): Promise<void> {
  const db = getDatabase();
  if (!db || entries.length === 0) return;
  try {
    await db.withTransactionAsync(async () => {
      for (const [key, value] of entries) {
        if (value === null) {
          await db.runAsync(`DELETE FROM app_settings WHERE key = ?;`, [key]);
        } else {
          await db.runAsync(
            `INSERT INTO app_settings (key, value) VALUES (?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value;`,
            [key, value]
          );
        }
      }
    });
  } catch {
    // Non-fatal metadata persistence
  }
}

async function readKey(key: string): Promise<string | null> {
  const db = getDatabase();
  if (!db) return null;
  try {
    const row = await db.getFirstAsync<{ value: string }>(
      `SELECT value FROM app_settings WHERE key = ?;`,
      [key]
    );
    return row?.value ?? null;
  } catch {
    return null;
  }
}

function safeParseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function fallbackFolderLabel(uri: string): string {
  try {
    const decoded = decodeURIComponent(uri).replace(/\/+$/, '');
    const colonIdx = decoded.lastIndexOf(':');
    const tail = colonIdx >= 0 ? decoded.slice(colonIdx + 1) : decoded;
    const parts = tail.split('/').filter(Boolean);
    const leaf = parts[parts.length - 1];
    if (leaf && !leaf.includes('encoded=') && !leaf.startsWith('acc=')) {
      return leaf;
    }
  } catch {
    // ignore
  }
  return 'Selected folder';
}

function toDiaryRelativePath(uri: string): string {
  const idx = uri.indexOf('diary_media/');
  if (idx >= 0) return uri.slice(idx + 'diary_media/'.length);
  const parts = uri.split('/');
  return parts[parts.length - 1] || 'media.bin';
}

/**
 * Lightweight SQLite watermark check using strictly standalone indexed `SELECT MAX(...)`
 * queries (all execute as `SEARCH ... USING COVERING INDEX`, zero `SCAN`s).
 */
async function computeMirrorWatermark(db: DbHandle): Promise<MirrorWatermark> {
  const readMax = async (sql: string): Promise<number> => {
    try {
      const r = await db.getFirstAsync<{ m: number | null }>(sql);
      return Number(r?.m ?? 0) || 0;
    } catch {
      return 0;
    }
  };
  const [
    segMax,
    journalMax,
    secMax,
    pageMax,
    hlMax,
    annMax,
    bmMax,
    pplMax,
    mediaMax,
    pbMax,
    tombMax,
  ] = await Promise.all([
    readMax(`SELECT MAX(updated_at) AS m FROM journal_segments;`),
    readMax(`SELECT MAX(updated_at) AS m FROM journals;`),
    readMax(`SELECT MAX(updated_at) AS m FROM journal_sections;`),
    readMax(`SELECT MAX(updated_at) AS m FROM journal_pages;`),
    readMax(`SELECT MAX(COALESCE(note_updated_at, updated_at, created_at)) AS m FROM highlights;`),
    readMax(`SELECT MAX(created_at) AS m FROM annotations;`),
    readMax(`SELECT MAX(created_at) AS m FROM bookmarks;`),
    readMax(`SELECT MAX(created_at) AS m FROM diary_people;`),
    readMax(`SELECT MAX(updated_at) AS m FROM diary_media;`),
    readMax(`SELECT MAX(updated_at) AS m FROM personal_books;`),
    readMax(`SELECT MAX(deleted_at) AS m FROM sync_tombstones;`),
  ]);
  const otherKey = `${journalMax}:${secMax}:${pageMax}:${hlMax}:${annMax}:${bmMax}:${pplMax}:${mediaMax}:${pbMax}:${tombMax}`;
  return {
    segMax,
    otherKey,
    key: `v1:${segMax}:${otherKey}`,
  };
}

/**
 * Lightweight Markdown-only state collector: reads ONLY the 11 tables rendered
 * into Markdown (skips `app_settings` / `cross_references`, `reading_progress`,
 * `reading_events`, `resonance_events`, `pinned_echoes`, OCR passages, and disk hashing).
 */
async function collectMarkdownMirrorState(db: DbHandle): Promise<BackupDurableState> {
  const [
    journals,
    journalSections,
    journalPages,
    journalSegments,
    highlights,
    annotations,
    bookmarks,
    diaryPeople,
    diaryMediaRows,
    diaryMediaPeople,
    journalSegmentPeople,
    personalBookRows,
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
    }>(
      `SELECT id, segment_id, kind, local_uri, thumb_uri, mime_type, byte_size,
              duration_ms, width, height, caption, transcript, ai_summary, ocr_text,
              moment_type, location_label, captured_at, processing_status,
              ai_model_used, waveform_json, created_at, updated_at
       FROM diary_media;`
    ),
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
    }>(
      `SELECT pb.book_id, b.title, b.author, b.era, b.package_id,
              pb.source_format, pb.source_filename, pb.file_size_bytes,
              pb.file_hash, pb.content_sha256, pb.source_origin,
              pb.collection, pb.tags_json, pb.notes, pb.include_in_resonance,
              pb.ocr_required, pb.warnings_json, pb.imported_at, pb.updated_at
       FROM personal_books pb
       CROSS JOIN books b ON b.id = pb.book_id;`
    ),
  ]);

  const diaryMedia: BackupDiaryMedia[] = diaryMediaRows.map((m) => ({
    id: m.id,
    segment_id: m.segment_id,
    kind: m.kind,
    relative_path: toDiaryRelativePath(m.local_uri),
    thumb_relative_path: m.thumb_uri ? toDiaryRelativePath(m.thumb_uri) : null,
    file_sha256: null,
    thumb_sha256: null,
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
  }));

  const personalBooks: BackupPersonalBook[] = personalBookRows.map((pb) => ({
    book_id: pb.book_id,
    title: pb.title ?? pb.source_filename,
    author: pb.author,
    era: pb.era,
    package_id: pb.package_id,
    source_format: pb.source_format,
    source_filename: pb.source_filename,
    file_size_bytes: pb.file_size_bytes,
    file_hash: pb.file_hash,
    content_sha256: pb.content_sha256 ?? null,
    source_origin: pb.source_origin ?? 'local',
    collection: pb.collection,
    tags_json: pb.tags_json,
    notes: pb.notes,
    include_in_resonance: pb.include_in_resonance,
    ocr_required: pb.ocr_required,
    warnings_json: pb.warnings_json,
    imported_at: pb.imported_at,
    updated_at: pb.updated_at,
  }));

  return {
    formatVersion: BACKUP_FORMAT_VERSION,
    schemaVersion: 14,
    exportedAt: 0,
    deviceId: 'mirror',
    journals,
    journalSections,
    journalPages,
    journalSegments,
    highlights,
    annotations,
    bookmarks,
    readingProgress: [],
    readingEvents: [],
    resonanceEvents: [],
    diaryPeople,
    diaryMedia,
    diaryMediaPeople,
    journalSegmentPeople,
    personalBooks,
    pinnedEchoes: [],
    portableSettings: {},
    tombstones: [],
  };
}

// ── Local / SAF Folder Incremental Mirror ───────────────────────────────────

async function loadLocalHashesCached(folderUri: string): Promise<Record<string, string>> {
  if (cachedLocalHashes && cachedLocalHashesFolderUri === folderUri) {
    return cachedLocalHashes;
  }
  const parsed = safeParseJson<Record<string, string>>(
    await readKey(KEYS.localHashesJson),
    {}
  );
  cachedLocalHashes = parsed;
  cachedLocalHashesFolderUri = folderUri;
  return parsed;
}

async function syncChangedFilesToLocalFolder(
  folderUri: string,
  changedCandidates: MarkdownVaultFile[],
  allExpectedPaths: string[],
  metaOut: Array<[string, string | null]>
): Promise<{ written: number; permissionLost: boolean }> {
  const prevHashes = await loadLocalHashesCached(folderUri);
  const expectedSet = new Set(allExpectedPaths);
  const stalePaths = Object.keys(prevHashes).filter((p) => !expectedSet.has(p));
  const changed = changedCandidates.filter((f) => prevHashes[f.relativePath] !== f.sha256);

  if (changed.length === 0 && stalePaths.length === 0) {
    return { written: 0, permissionLost: false };
  }

  // Android SAF `content://` tree URI -> chunked native in-place overwrite
  if (folderUri.startsWith('content://')) {
    let totalWritten = 0;
    const nextHashes = { ...prevHashes };
    let anyFailed = false;
    let lastError: string | undefined;

    for (let i = 0; i < changed.length; ) {
      const chunk: Array<{ relativePath: string; content: string; mimeType: string; sha256: string }> = [];
      let chunkBytes = 0;
      while (
        i < changed.length &&
        chunk.length < SAF_MAX_FILES_PER_CHUNK &&
        (chunk.length === 0 || chunkBytes + changed[i].content.length <= SAF_MAX_BYTES_PER_CHUNK)
      ) {
        const f = changed[i++];
        chunk.push({
          relativePath: f.relativePath,
          content: f.content,
          mimeType: 'text/markdown',
          sha256: f.sha256,
        });
        chunkBytes += f.content.length;
      }

      const nativeRes = await writeTextFilesToSafTreeNative(
        folderUri,
        chunk.map((c) => ({
          relativePath: c.relativePath,
          content: c.content,
          mimeType: c.mimeType,
        }))
      );
      if (!nativeRes) {
        throw new Error('Native folder mirror is unavailable in this build.');
      }
      if (nativeRes.permissionLost) {
        return { written: totalWritten + nativeRes.written, permissionLost: true };
      }
      totalWritten += nativeRes.written;
      if (nativeRes.failed > 0) {
        anyFailed = true;
        lastError = nativeRes.error;
      }
      const succeededSet = nativeRes.writtenPaths
        ? new Set(nativeRes.writtenPaths)
        : nativeRes.failed === 0
          ? new Set(chunk.map((c) => c.relativePath))
          : new Set<string>();
      for (const c of chunk) {
        if (succeededSet.has(c.relativePath)) {
          nextHashes[c.relativePath] = c.sha256;
        }
      }
      if (i < changed.length) await yieldToUi();
    }

    if (anyFailed && totalWritten === 0) {
      throw new Error(lastError || 'Could not write Markdown files to folder.');
    }

    if (stalePaths.length > 0 && !anyFailed) {
      await deleteFilesFromSafTreeNative(folderUri, stalePaths).catch(() => null);
      for (const sp of stalePaths) delete nextHashes[sp];
    }

    cachedLocalHashes = nextHashes;
    cachedLocalHashesFolderUri = folderUri;
    metaOut.push([KEYS.localHashesJson, JSON.stringify(nextHashes)]);
    return { written: totalWritten, permissionLost: false };
  }

  // iOS / standard `file://` directory path (with verifiedDirs cache)
  const base = folderUri.endsWith('/') ? folderUri : `${folderUri}/`;
  let written = 0;
  const nextHashes = { ...prevHashes };
  for (let i = 0; i < changed.length; i++) {
    if (i > 0 && i % 4 === 0) {
      await yieldToUi();
    }
    const f = changed[i];
    const dest = `${base}${f.relativePath}`;
    const parentDir = dest.slice(0, dest.lastIndexOf('/') + 1);
    if (parentDir && !verifiedLocalDirs.has(parentDir)) {
      const info = await FileSystem.getInfoAsync(parentDir);
      if (!info.exists) {
        await FileSystem.makeDirectoryAsync(parentDir, { intermediates: true });
      }
      verifiedLocalDirs.add(parentDir);
    }
    await FileSystem.writeAsStringAsync(dest, f.content, {
      encoding: FileSystem.EncodingType.UTF8,
    });
    nextHashes[f.relativePath] = f.sha256;
    written += 1;
  }

  for (const sp of stalePaths) {
    await FileSystem.deleteAsync(`${base}${sp}`, { idempotent: true }).catch(() => {});
    delete nextHashes[sp];
  }

  cachedLocalHashes = nextHashes;
  cachedLocalHashesFolderUri = folderUri;
  metaOut.push([KEYS.localHashesJson, JSON.stringify(nextHashes)]);
  return { written, permissionLost: false };
}

// ── Visible Google Drive `Resonance/` Markdown Mirror (`drive.file` scope) ──

interface DriveFileCacheEntry {
  fileId: string;
  sha256: string;
}

async function driveFileFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const token = await getGoogleDriveAccessToken();
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const err = new Error(
      res.status === 401 || res.status === 403
        ? 'Google Drive folder mirror needs permission. Toggle "Mirror Markdown to Google Drive" off and on to reconnect.'
        : `Google Drive mirror request failed (HTTP ${res.status}): ${text.slice(0, 120)}`
    );
    (err as Error & { status?: number }).status = res.status;
    throw err;
  }
  return res;
}

async function findOrCreateDriveFolder(
  name: string,
  parentId?: string | null
): Promise<string> {
  const escapedName = name.replace(/'/g, "\\'");
  const parentClause = parentId
    ? `'${parentId}' in parents`
    : `'root' in parents`;
  const q = encodeURIComponent(
    `name = '${escapedName}' and mimeType = '${DRIVE_FOLDER_MIME}' and ${parentClause} and trashed = false`
  );
  const listRes = await driveFileFetch(
    `${DRIVE_API_BASE}?q=${q}&fields=files(id,name)&pageSize=5`
  );
  const listData = (await listRes.json()) as { files?: Array<{ id: string }> };
  if (listData.files?.[0]?.id) {
    return listData.files[0].id;
  }

  const createRes = await driveFileFetch(`${DRIVE_API_BASE}?fields=id`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=UTF-8' },
    body: JSON.stringify({
      name,
      mimeType: DRIVE_FOLDER_MIME,
      ...(parentId ? { parents: [parentId] } : {}),
    }),
  });
  const created = (await createRes.json()) as { id: string };
  return created.id;
}

async function upsertDriveMarkdownFile(params: {
  name: string;
  parentFolderId: string;
  content: string;
  existingFileId?: string | null;
}): Promise<string> {
  const boundary = `res_md_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const metadata = params.existingFileId
    ? { name: params.name, mimeType: 'text/markdown' }
    : { name: params.name, mimeType: 'text/markdown', parents: [params.parentFolderId] };
  const b64 = bytesToBase64(utf8Encoder.encode(params.content));

  const body =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: text/markdown; charset=UTF-8\r\n` +
    `Content-Transfer-Encoding: base64\r\n\r\n` +
    `${b64}\r\n` +
    `--${boundary}--`;

  const url = params.existingFileId
    ? `${DRIVE_UPLOAD_BASE}/${encodeURIComponent(params.existingFileId)}?uploadType=multipart&fields=id`
    : `${DRIVE_UPLOAD_BASE}?uploadType=multipart&fields=id`;

  const res = await driveFileFetch(url, {
    method: params.existingFileId ? 'PATCH' : 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  });
  const json = (await res.json()) as { id: string };
  return json.id;
}

async function syncChangedFilesToGoogleDrive(
  changedCandidates: MarkdownVaultFile[],
  metaOut: Array<[string, string | null]>
): Promise<{ written: number; skippedOffline: boolean }> {
  const net = await Network.getNetworkStateAsync().catch(() => null);
  if (net && net.isConnected === false) {
    return { written: 0, skippedOffline: true };
  }

  const folderCache = safeParseJson<Record<string, string>>(
    await readKey(KEYS.driveFoldersJson),
    {}
  );
  const fileCache = safeParseJson<Record<string, DriveFileCacheEntry>>(
    await readKey(KEYS.driveFilesJson),
    {}
  );

  const changed = changedCandidates.filter(
    (f) => !fileCache[f.relativePath] || fileCache[f.relativePath].sha256 !== f.sha256
  );
  if (changed.length === 0) {
    return { written: 0, skippedOffline: false };
  }

  const inflightFolders = new Map<string, Promise<string>>();
  const ensureDriveFolderPath = (relDir: string): Promise<string> => {
    if (folderCache[relDir]) return Promise.resolve(folderCache[relDir]);
    const pending = inflightFolders.get(relDir);
    if (pending) return pending;

    const p = (async () => {
      if (!folderCache['']) {
        folderCache[''] = await findOrCreateDriveFolder(DRIVE_ROOT_FOLDER_NAME, null);
      }
      if (!relDir) return folderCache[''];
      if (folderCache[relDir]) return folderCache[relDir];

      const parts = relDir.split('/').filter(Boolean);
      let curPath = '';
      let parentId = folderCache[''];
      for (const part of parts) {
        curPath = curPath ? `${curPath}/${part}` : part;
        if (!folderCache[curPath]) {
          folderCache[curPath] = await findOrCreateDriveFolder(part, parentId);
        }
        parentId = folderCache[curPath];
      }
      return parentId;
    })();
    inflightFolders.set(relDir, p);
    p.finally(() => inflightFolders.delete(relDir));
    return p;
  };

  let written = 0;
  let nextIdx = 0;
  let firstError: unknown = null;

  const uploadOne = async (f: MarkdownVaultFile): Promise<void> => {
    const slashIdx = f.relativePath.lastIndexOf('/');
    const parentRel = slashIdx >= 0 ? f.relativePath.slice(0, slashIdx) : '';
    const fileName = slashIdx >= 0 ? f.relativePath.slice(slashIdx + 1) : f.relativePath;
    let parentFolderId = await ensureDriveFolderPath(parentRel);

    const existingId = fileCache[f.relativePath]?.fileId ?? null;
    let fileId: string;
    try {
      fileId = await upsertDriveMarkdownFile({
        name: fileName,
        parentFolderId,
        content: f.content,
        existingFileId: existingId,
      });
    } catch (err) {
      if ((err as { status?: number })?.status === 404) {
        try {
          fileId = await upsertDriveMarkdownFile({
            name: fileName,
            parentFolderId,
            content: f.content,
            existingFileId: null,
          });
        } catch (parentErr) {
          if ((parentErr as { status?: number })?.status === 404) {
            for (const k of Object.keys(folderCache)) delete folderCache[k];
            parentFolderId = await ensureDriveFolderPath(parentRel);
            fileId = await upsertDriveMarkdownFile({
              name: fileName,
              parentFolderId,
              content: f.content,
              existingFileId: null,
            });
          } else {
            throw parentErr;
          }
        }
      } else {
        throw err;
      }
    }

    fileCache[f.relativePath] = { fileId, sha256: f.sha256 };
    written += 1;
  };

  try {
    const workers = Array.from(
      { length: Math.min(DRIVE_UPLOAD_CONCURRENCY, changed.length) },
      async () => {
        while (nextIdx < changed.length && !firstError) {
          const item = changed[nextIdx++];
          try {
            await uploadOne(item);
          } catch (err) {
            firstError = err;
          }
        }
      }
    );
    await Promise.all(workers);
    if (firstError) throw firstError;
  } finally {
    if (written > 0 || Object.keys(folderCache).length > 0) {
      metaOut.push([KEYS.driveFoldersJson, JSON.stringify(folderCache)]);
      metaOut.push([KEYS.driveFilesJson, JSON.stringify(fileCache)]);
    }
  }
  return { written, skippedOffline: false };
}

// ── Zustand Store ───────────────────────────────────────────────────────────

export const useMarkdownMirrorStore = create<MarkdownMirrorState>((set, get) => ({
  loaded: false,
  status: 'idle',
  localFolderUri: null,
  localFolderLabel: null,
  localPermissionLost: false,
  driveMirrorEnabled: false,
  lastSyncedAt: null,
  lastFilesWritten: 0,
  lastError: null,
  dirty: false,

  async load() {
    ensureMirrorCacheForDb(getDatabase());
    const [
      localFolderUri,
      savedLabel,
      rawDriveEnabled,
      rawLastSynced,
      rawDirty,
      rawWatermark,
      rawUnitWms,
    ] = await Promise.all([
      readKey(KEYS.localFolderUri),
      readKey(KEYS.localFolderLabel),
      readKey(KEYS.driveEnabled),
      readKey(KEYS.lastSyncedAt),
      readKey(KEYS.dirty),
      readKey(KEYS.watermark),
      readKey(KEYS.unitWatermarksJson),
    ]);

    let localFolderLabel = savedLabel;
    if (localFolderUri && !localFolderLabel) {
      const nativeName = await getSafTreeDisplayNameNative(localFolderUri).catch(() => null);
      localFolderLabel = nativeName || fallbackFolderLabel(localFolderUri);
      persistKey(KEYS.localFolderLabel, localFolderLabel);
    }

    const driveMirrorEnabled = rawDriveEnabled === 'true';
    const parsedLast = rawLastSynced ? Number(rawLastSynced) : null;
    const lastSyncedAt = parsedLast !== null && Number.isFinite(parsedLast) ? parsedLast : null;
    const dirty = rawDirty === 'true';
    cachedSyncedWatermarkKey = rawWatermark;
    cachedUnitWatermarks = safeParseJson<Record<string, string>>(rawUnitWms, {});
    if (rawWatermark) {
      cachedSyncedDestSig = `${localFolderUri ?? ''}|${driveMirrorEnabled ? '1' : '0'}`;
    }

    set({
      loaded: true,
      localFolderUri,
      localFolderLabel,
      localPermissionLost: false,
      driveMirrorEnabled,
      lastSyncedAt,
      dirty,
    });

    if (dirty && (localFolderUri || driveMirrorEnabled)) {
      InteractionManager.runAfterInteractions(() => {
        setTimeout(() => {
          void get().runAutoMirrorIfDue();
        }, STARTUP_MIRROR_DELAY_MS);
      });
    }
  },

  async connectLocalFolder() {
    set({ lastError: null, localPermissionLost: false });
    try {
      const dir = await ExpoDirectory.pickDirectoryAsync();
      if (!dir?.uri) return false;
      const nativeName = await getSafTreeDisplayNameNative(dir.uri).catch(() => null);
      const label = nativeName || fallbackFolderLabel(dir.uri);
      cachedLocalHashes = {};
      cachedLocalHashesFolderUri = dir.uri;
      cachedSyncedWatermarkKey = null;
      cachedSyncedDestSig = null;
      cachedUnitWatermarks = {};
      verifiedLocalDirs.clear();
      await persistMirrorMetadataBatch([
        [KEYS.localFolderUri, dir.uri],
        [KEYS.localFolderLabel, label],
        [KEYS.localHashesJson, null],
        [KEYS.watermark, null],
        [KEYS.unitWatermarksJson, null],
        [KEYS.dirty, 'true'],
      ]);
      set({
        localFolderUri: dir.uri,
        localFolderLabel: label,
        localPermissionLost: false,
        dirty: true,
        lastError: null,
      });
      await get().syncNow();
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (/cancel/i.test(msg)) return false;
      set({ lastError: msg || 'Could not pick Markdown mirror folder.' });
      return false;
    }
  },

  async disconnectLocalFolder() {
    cachedLocalHashes = null;
    cachedLocalHashesFolderUri = null;
    cachedSyncedWatermarkKey = null;
    cachedSyncedDestSig = null;
    verifiedLocalDirs.clear();
    await persistMirrorMetadataBatch([
      [KEYS.localFolderUri, null],
      [KEYS.localFolderLabel, null],
      [KEYS.localHashesJson, null],
      [KEYS.watermark, null],
    ]);
    set({
      localFolderUri: null,
      localFolderLabel: null,
      localPermissionLost: false,
      lastError: null,
    });
  },

  async setDriveMirrorEnabled(enabled) {
    set({ lastError: null });
    if (enabled) {
      await requestGoogleDriveFileMirrorScope();
      cachedSyncedWatermarkKey = null;
      cachedSyncedDestSig = null;
      await persistMirrorMetadataBatch([
        [KEYS.driveEnabled, 'true'],
        [KEYS.watermark, null],
        [KEYS.dirty, 'true'],
      ]);
      set({ driveMirrorEnabled: true, dirty: true });
      await get().syncNow();
    } else {
      persistKey(KEYS.driveEnabled, 'false');
      set({ driveMirrorEnabled: false });
    }
  },

  markDirtyAndScheduleMirror() {
    const state = get();
    if (!state.localFolderUri && !state.driveMirrorEnabled) return;
    if (!state.dirty) {
      set({ dirty: true });
      persistKey(KEYS.dirty, 'true');
    }
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      scheduleQuietWork(
        () => {
          void get().runAutoMirrorIfDue();
        },
        0,
        { shouldDefer: () => usePersonalLibraryStore.getState().batchImporting }
      );
    }, MIRROR_DEBOUNCE_MS);
  },

  async runAutoMirrorIfDue(options = {}) {
    const state = get();
    if (!state.localFolderUri && !state.driveMirrorEnabled) return;
    if (!options.force && !state.dirty) return;
    if (!options.force && state.lastSyncedAt) {
      const elapsed = Date.now() - state.lastSyncedAt;
      if (elapsed < MIRROR_THROTTLE_MS) {
        if (!throttleRetryTimer) {
          throttleRetryTimer = setTimeout(() => {
            throttleRetryTimer = null;
            void get().runAutoMirrorIfDue();
          }, Math.max(1000, MIRROR_THROTTLE_MS - elapsed));
        }
        return;
      }
    }
    await get().syncNow().catch(() => {});
  },

  async syncNow() {
    if (mirrorInFlight) return { writtenLocal: 0, writtenDrive: 0 };
    const state = get();
    if (!state.localFolderUri && !state.driveMirrorEnabled) {
      return { writtenLocal: 0, writtenDrive: 0 };
    }
    const db = getDatabase();
    if (!db) return { writtenLocal: 0, writtenDrive: 0 };
    ensureMirrorCacheForDb(db);

    mirrorInFlight = true;
    const destSig = `${state.localFolderUri ?? ''}|${state.driveMirrorEnabled ? '1' : '0'}`;
    try {
      // 1. Ultra-fast indexed watermark pre-check (0 SCANs, <1ms!)
      const watermark = await computeMirrorWatermark(db);
      const localHashesReady =
        !state.localFolderUri ||
        (cachedLocalHashes !== null &&
          cachedLocalHashesFolderUri === state.localFolderUri &&
          Object.keys(cachedLocalHashes).length > 0);
      if (
        cachedSyncedWatermarkKey === watermark.key &&
        cachedSyncedDestSig === destSig &&
        localHashesReady &&
        !state.dirty
      ) {
        return { writtenLocal: 0, writtenDrive: 0 };
      }

      set({ status: 'syncing', lastError: null });

      // 2. Warm delta path when ONLY journal_segments.updated_at advanced
      let mirrorState: BackupDurableState;
      let bookLookup: Record<string, { title: string; author?: string | null }>;
      if (
        cachedMirrorState &&
        cachedWatermark &&
        cachedWatermark.otherKey === watermark.otherKey &&
        watermark.segMax > cachedWatermark.segMax
      ) {
        const deltaSegs = await db.getAllAsync<BackupJournalSegment>(
          `SELECT id, journal_id, page_id, created_at, updated_at, segment_type, text, position_index, parent_date, starred, deleted_at
           FROM journal_segments
           WHERE updated_at > ?
           ORDER BY updated_at ASC;`,
          [cachedWatermark.segMax]
        );
        if (deltaSegs.length > 0) {
          const idxById = new Map<string, number>();
          for (let i = 0; i < cachedMirrorState.journalSegments.length; i++) {
            idxById.set(cachedMirrorState.journalSegments[i].id, i);
          }
          for (const seg of deltaSegs) {
            const existingIdx = idxById.get(seg.id);
            if (existingIdx !== undefined) {
              cachedMirrorState.journalSegments[existingIdx] = seg;
            } else {
              idxById.set(seg.id, cachedMirrorState.journalSegments.length);
              cachedMirrorState.journalSegments.push(seg);
            }
          }
        }
        mirrorState = cachedMirrorState;
        bookLookup = cachedBookLookup;
      } else if (
        cachedMirrorState &&
        cachedWatermark &&
        cachedWatermark.key === watermark.key
      ) {
        mirrorState = cachedMirrorState;
        bookLookup = cachedBookLookup;
      } else {
        const [collectedState, lookup] = await Promise.all([
          collectMarkdownMirrorState(db),
          loadBookTitleLookup(),
        ]);
        mirrorState = collectedState;
        bookLookup = lookup;
        cachedMirrorState = mirrorState;
        cachedBookLookup = bookLookup;
        await yieldToUi();
      }

      const prevWms = cachedSyncedDestSig === destSig ? cachedUnitWatermarks : undefined;
      const incremental = await buildMarkdownVaultFilesIncrementalAsync(mirrorState, {
        includeMediaLinks: false,
        bookLookup,
        prevUnitWatermarks: prevWms,
      });

      const metaUpdates: Array<[string, string | null]> = [];
      let writtenLocal = 0;
      let writtenDrive = 0;
      let skippedDriveOffline = false;
      let localPermissionLost = false;
      const errors: string[] = [];

      if (state.localFolderUri) {
        try {
          const res = await syncChangedFilesToLocalFolder(
            state.localFolderUri,
            incremental.changedFiles,
            incremental.allExpectedPaths,
            metaUpdates
          );
          writtenLocal = res.written;
          localPermissionLost = res.permissionLost;
          if (res.permissionLost) {
            errors.push('Local Markdown folder permission expired — reconnect your folder.');
          }
        } catch (err) {
          errors.push(
            err instanceof Error ? err.message : 'Local Markdown mirror failed.'
          );
        }
      }

      if (state.driveMirrorEnabled) {
        try {
          const res = await syncChangedFilesToGoogleDrive(
            incremental.changedFiles,
            metaUpdates
          );
          writtenDrive = res.written;
          skippedDriveOffline = res.skippedOffline;
        } catch (err) {
          errors.push(
            err instanceof Error ? err.message : 'Google Drive Markdown mirror failed.'
          );
        }
      }

      const fullySynced = errors.length === 0 && !skippedDriveOffline;
      const now = Date.now();
      cachedWatermark = watermark;
      if (fullySynced) {
        cachedSyncedWatermarkKey = watermark.key;
        cachedSyncedDestSig = destSig;
        cachedUnitWatermarks = incremental.nextUnitWatermarks;
        metaUpdates.push([KEYS.watermark, watermark.key]);
        if (incremental.changedFiles.length > 0 || !prevWms) {
          metaUpdates.push([KEYS.unitWatermarksJson, JSON.stringify(incremental.nextUnitWatermarks)]);
        }
        metaUpdates.push([KEYS.lastSyncedAt, String(now)]);
        metaUpdates.push([KEYS.dirty, 'false']);
      }
      if (metaUpdates.length > 0) {
        await persistMirrorMetadataBatch(metaUpdates);
      }

      set({
        status: errors.length > 0 ? 'error' : 'idle',
        localPermissionLost,
        lastSyncedAt: fullySynced ? now : get().lastSyncedAt,
        lastFilesWritten: writtenLocal + writtenDrive,
        lastError: errors.length > 0 ? errors.join(' ') : null,
        dirty: !fullySynced,
      });

      return { writtenLocal, writtenDrive };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Markdown mirror failed.';
      set({ status: 'error', lastError: msg });
      throw err;
    } finally {
      mirrorInFlight = false;
    }
  },
}));
