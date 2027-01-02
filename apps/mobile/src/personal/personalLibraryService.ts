/**
 * Personal Library Service — individual file picking, user-owned folder
 * scanning (device storage, Google Drive, iCloud Drive, etc.), multi-format
 * extraction (EPUB, PDF, DOCX, HTML, MD, TXT), metadata editing, Library
 * persistence, and on-device 512d int8 embedding queue.
 *
 * Everything stays 100% on-device. User books enter the exact same chunking
 * pipeline (`chunking-spec.md` §7) and 512d `int8` vector space as the
 * built-in Library.
 */

import { AppState } from 'react-native';
import {
  Directory as ExpoDirectory,
  File as ExpoFile,
} from 'expo-file-system';
import * as FileSystem from 'expo-file-system/legacy';
import { create } from 'zustand';
import {
  DEFAULT_LOCAL_EMBEDDING_MODEL,
  EMBEDDING_DIM,
  base64ToBytes,
  bytesToBase64,
  computeContentFingerprint,
  detectPersonalFormat,
  detectPersonalFormatFromBytes,
  detectPersonalFormatFromHeaderBytes,
  detectPersonalFormatFromMime,
  extractDocumentFromBytes,
  extractDocumentFromBytesAsync,
  processPersonalDocument,
  processPersonalDocumentAsync,
  quantizeVectorInt8,
  sha256Hex,
  sha256HexAsync,
  type PersonalSourceFormat,
  type PersonalWorkMetadata,
  type PersonalWorkMetadataPatch,
  type ProcessedPersonalDocument,
} from '@resonance/core';
import { getDatabase } from '../db/database';
import {
  clearPersonalWorkVectors,
  deletePersonalWork,
  findPersonalWorkByAnyHash,
  findPersonalWorkByHash,
  getPersonalWork,
  getPersonalWorks,
  getUnembeddedPassagesForBook,
  savePassageVectorsBatchInt8,
  savePersonalWork,
  updatePersonalEmbeddingState,
  updatePersonalWorkMetadata,
  updatePersonalWorkSourceLink,
} from '../db/queries/libraryQueries';
import {
  embedPassage,
  embedPassagesBatch,
  ensureEmbeddingReady,
  getLastEmbeddingError,
  initEmbeddingModel,
  isEmbeddingReady,
} from '../embedding/embeddingService';
import {
  getActiveEmbeddingModelId,
  isOpenRouterEnabledForFeature,
  useOpenRouterStore,
} from '../openrouter/openrouterStore';
import { clearLibraryVectors } from '../embedding/resonanceService';
import { useOfflineEngineStore } from '../packages/offlineEngineManager';
import {
  AUTO_EMBED_PERSONAL_FILES_KEY,
  useSettingsStore,
} from '../settings/settingsStore';
import {
  acquireBackgroundTask,
  releaseBackgroundTask,
  updateBackgroundTask,
} from '../utils/backgroundKeepAlive';
import { getQuietWindowRemainingMs } from '../utils/foregroundScheduler';
import { notifyDurableDataChanged } from '../backup/backupDirtyNotifier';
import {
  cancelSafDirectoryScanNative,
  detectSourceOriginFromUri,
  getSafTreeDisplayNameNative,
  listSafDirectoryTreeNative,
} from './safScanner';

// ── Managed directories ─────────────────────────────────────────────────────

export const PERSONAL_LIBRARY_ROOT = `${FileSystem.documentDirectory ?? ''}personal_library/`;
export const PERSONAL_INBOX_DIR = `${PERSONAL_LIBRARY_ROOT}inbox/`;
export const PERSONAL_FILES_DIR = `${PERSONAL_LIBRARY_ROOT}files/`;
export const PERSONAL_COVERS_DIR = `${PERSONAL_LIBRARY_ROOT}covers/`;
const PERSONAL_STAGING_DIR = `${PERSONAL_LIBRARY_ROOT}staging/`;

const KEY_FOLDER_URI = 'personal_library_folder_uri';
const KEY_FOLDER_LABEL = 'personal_library_folder_label';
const KEY_BATCH_QUEUE = 'personal_batch_queue_v1';
const KEY_AUTO_SCAN_FREQUENCY = 'personal_auto_scan_frequency';
const KEY_AUTO_IMPORT_ENABLED = 'personal_auto_import_enabled';
const KEY_LAST_AUTO_SCAN_AT = 'personal_last_auto_scan_at';

export type FolderAutoScanFrequency = 'on_open' | 'daily' | 'weekly' | 'manual';

const AUTO_SCAN_INTERVAL_MS: Record<FolderAutoScanFrequency, number> = {
  on_open: 60 * 1000, // debounce rapid foreground switches to 1 min
  daily: 24 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000,
  manual: Number.POSITIVE_INFINITY,
};

// ── Types ───────────────────────────────────────────────────────────────────

export interface DiscoveredFolderFile {
  uri: string;
  filename: string;
  format: PersonalSourceFormat;
  source: 'picked' | 'device_folder' | 'inbox';
  /** Relative subfolder path inside the connected folder (null if root, picked, or inbox). */
  subfolder: string | null;
  sizeBytes: number;
  /** Optional provider last-modified timestamp (ms) for fast unchanged-file skip. */
  lastModifiedMs?: number | null;
  alreadyImportedBookId: string | null;
}

export interface ScanProgress {
  foldersScanned: number;
  filesFound: number;
}

export interface BatchImportProgress {
  currentIndex: number;
  total: number;
  currentFilename: string;
  stage: 'reading' | 'downloading' | 'extracting' | 'saving';
  /** Optional 0–100 sub-stage progress (e.g. chapter/page extraction). */
  stagePct?: number;
  imported: number;
  skipped: number;
  failed: number;
}

export type EmbeddingProgressPhase =
  | 'idle'
  | 'loading_model'
  | 'embedding'
  | 'error';

export interface EmbeddingProgress {
  phase: EmbeddingProgressPhase;
  bookId: string | null;
  bookTitle: string | null;
  /** 1-based index of the active book in the current queue pass. */
  queueIndex: number;
  /** Total pending books in the current queue pass. */
  queueTotal: number;
  embeddedChunks: number;
  totalChunks: number;
  error: string | null;
}

export interface InspectedDocument {
  file: DiscoveredFolderFile;
  rawBytes: Uint8Array;
  fileHash: string;
  /** Cryptographic SHA-256 of `rawBytes` for reliable move/restore re-linking. */
  contentSha256: string;
  processed: ProcessedPersonalDocument;
  duplicateWork: PersonalWorkMetadata | null;
  /** Non-null when this file matches a restored metadata stub awaiting hydration in place. */
  hydrateStubWork?: PersonalWorkMetadata | null;
}

export interface PersonalImportMetadataForm {
  title: string;
  author: string;
  era: string;
  collection: string;
  tags: string[];
  notes: string;
  includeInResonance: boolean;
  coverUri?: string | null;
  coverColor?: string | null;
}

export interface LastImportedNotice {
  bookId: string;
  title: string;
  ocrRequired: boolean;
  alreadyInLibrary?: boolean;
  timestamp: number;
}

export interface PersonalLibraryState {
  initialized: boolean;
  connectedFolderUri: string | null;
  connectedFolderLabel: string | null;
  folderPermissionLost: boolean;
  autoScanFrequency: FolderAutoScanFrequency;
  autoImportEnabled: boolean;
  lastAutoScanAt: number | null;
  pickedFiles: DiscoveredFolderFile[];
  discoveredFiles: DiscoveredFolderFile[];
  scanning: boolean;
  lastScannedAt: number | null;
  scanProgress: ScanProgress | null;
  scanNotice: string | null;
  scanError: string | null;
  works: PersonalWorkMetadata[];
  /** Global background batch-import state — survives closing modal & switching tabs. */
  batchImporting: boolean;
  batchProgress: BatchImportProgress | null;
  batchSummary: string | null;
  batchError: string | null;
  /** Non-blocking confirmation that a book just finished Stage 1 and is readable now. */
  lastImportedWork: LastImportedNotice | null;
  embeddingActiveBookId: string | null;
  embeddingPaused: boolean;
  /** Live embedding progress (model load, per-passage progress, or error). */
  embeddingProgress: EmbeddingProgress | null;
  /** Monotonic revision bumped whenever books/metadata change so LibraryBrowser refreshes. */
  libraryRevision: number;

  initialize: () => Promise<void>;
  refreshWorks: () => Promise<void>;
  setAutoScanFrequency: (freq: FolderAutoScanFrequency) => void;
  setAutoImportEnabled: (enabled: boolean) => void;
  runAutoScanIfDue: (options?: {
    trigger?: 'launch' | 'foreground' | 'connect' | 'manual';
    force?: boolean;
  }) => Promise<void>;
  pickFiles: () => Promise<DiscoveredFolderFile[]>;
  clearPickedFiles: () => void;
  connectDeviceFolder: () => Promise<boolean>;
  disconnectDeviceFolder: () => Promise<void>;
  scanFolders: (options?: {
    forceRestart?: boolean;
    autoImport?: boolean;
  }) => Promise<DiscoveredFolderFile[]>;
  cancelScan: () => void;
  inspectFile: (
    file: DiscoveredFolderFile,
    options?: {
      onStage?: (stage: 'reading' | 'downloading' | 'extracting') => void;
      onProgress?: (pct: number) => void;
      isCancelled?: () => boolean;
      skipExtractionOnDuplicate?: boolean;
    }
  ) => Promise<InspectedDocument>;
  commitImport: (
    inspected: InspectedDocument,
    meta: PersonalImportMetadataForm,
    options?: { replaceExistingBookId?: string; deferEmbedding?: boolean }
  ) => Promise<PersonalWorkMetadata>;
  startBatchImport: (
    targets: DiscoveredFolderFile[]
  ) => Promise<{ imported: number; lastBookId: string | null }>;
  cancelBatchImport: () => void;
  clearStuckBatchQueue: () => Promise<void>;
  clearBatchBanner: () => void;
  dismissLastImported: () => void;
  resumeBackgroundWork: () => Promise<void>;
  importPastedText: (
    rawText: string,
    format: 'txt' | 'md',
    meta: PersonalImportMetadataForm
  ) => Promise<PersonalWorkMetadata>;
  updateMetadata: (
    bookId: string,
    patch: PersonalWorkMetadataPatch
  ) => Promise<PersonalWorkMetadata | null>;
  removeWork: (bookId: string) => Promise<boolean>;
  reembedWork: (bookId: string) => Promise<void>;
  processEmbeddingQueue: (options?: {
    force?: boolean;
    retryErrors?: boolean;
  }) => Promise<void>;
  pauseEmbeddingQueue: () => void;
  clearEmbeddingError: () => void;
}

// ── Internal helpers ────────────────────────────────────────────────────────

type QueuedBatchFile = DiscoveredFolderFile & { attempts?: number };

const MAX_BATCH_ATTEMPTS = 2;
const STALE_BATCH_LOCK_MS = 90_000;
const STALE_EMBED_LOCK_MS = 90_000;
const LOCAL_BOOK_STAGE_TIMEOUT_MS = 60_000;
const CLOUD_BOOK_STAGE_TIMEOUT_MS = 120_000;

let embeddingLoopRunning = false;
let embeddingLoopLastActivityAt = 0;
let embeddingRunGeneration = 0;
let embeddingAbortController: AbortController | null = null;
let embeddingPauseFlag = false;
let embeddingRescanRequested = false;
let embeddingForceRequested = false;
let embeddingRetryErrorsRequested = false;
const sessionRetriedErrorBooks = new Set<string>();
let batchLoopRunning = false;
let batchLoopLastActivityAt = 0;
let batchRunGeneration = 0;
let batchCancelFlag = false;
let activeScanRunId = 0;
let activeScanPromise: Promise<DiscoveredFolderFile[]> | null = null;

function yieldToUi(ms = 20): Promise<void> {
  const delay = AppState.currentState === 'active' ? ms : Math.min(ms, 4);
  return new Promise((resolve) => setTimeout(resolve, delay));
}

const MAX_SCAN_DEPTH = 10;
const MAX_SCAN_FOLDERS = 300;
const MAX_SCAN_FILES = 1500;

async function ensurePersonalDirs(): Promise<void> {
  for (const dir of [
    PERSONAL_LIBRARY_ROOT,
    PERSONAL_INBOX_DIR,
    PERSONAL_FILES_DIR,
    PERSONAL_COVERS_DIR,
    PERSONAL_STAGING_DIR,
  ]) {
    try {
      const info = await FileSystem.getInfoAsync(dir);
      if (!info.exists) {
        await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
      }
    } catch {
      // ignore
    }
  }
}

async function persistExtractedCover(
  bookId: string,
  coverImage?: { base64: string; ext: 'jpg' | 'png' | 'webp' } | null
): Promise<string | null> {
  if (!coverImage?.base64) return null;
  await ensurePersonalDirs();
  const safeId = bookId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const dest = `${PERSONAL_COVERS_DIR}${safeId}.${coverImage.ext || 'jpg'}`;
  try {
    await FileSystem.writeAsStringAsync(dest, coverImage.base64, {
      encoding: FileSystem.EncodingType.Base64,
    });
    return dest;
  } catch {
    return null;
  }
}

export async function savePickedCoverImage(
  bookId: string,
  sourceUri: string
): Promise<string | null> {
  if (!sourceUri) return null;
  await ensurePersonalDirs();
  const safeId = bookId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const extMatch = /\.([a-zA-Z0-9]{2,5})(?:\?|$)/.exec(sourceUri);
  const ext = (extMatch?.[1] ?? 'jpg').toLowerCase();
  const safeExt = ext === 'png' || ext === 'webp' ? ext : 'jpg';
  const dest = `${PERSONAL_COVERS_DIR}${safeId}_${Date.now().toString(36)}.${safeExt}`;
  try {
    await FileSystem.copyAsync({ from: sourceUri, to: dest });
    return dest;
  } catch {
    return null;
  }
}

async function readSetting(key: string): Promise<string | null> {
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

async function writeSetting(key: string, value: string | null): Promise<boolean> {
  const db = getDatabase();
  if (!db) return false;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (value === null) {
        await db.runAsync(`DELETE FROM app_settings WHERE key = ?;`, [key]);
      } else {
        await db.runAsync(
          `INSERT INTO app_settings (key, value) VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value;`,
          [key, value]
        );
      }
      return true;
    } catch {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 250));
      }
    }
  }
  return false;
}

async function readBatchQueue(): Promise<QueuedBatchFile[]> {
  const raw = await readSetting(KEY_BATCH_QUEUE);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as QueuedBatchFile[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    await writeSetting(KEY_BATCH_QUEUE, null);
    return [];
  }
}

async function cleanupOrphanedStagingFiles(): Promise<void> {
  try {
    const queued = await readBatchQueue();
    const activeUris = new Set(queued.map((f) => f.uri));
    const entries = await FileSystem.readDirectoryAsync(PERSONAL_STAGING_DIR);
    for (const name of entries) {
      const fullUri = `${PERSONAL_STAGING_DIR}${name}`;
      if (!activeUris.has(fullUri)) {
        void FileSystem.deleteAsync(fullUri, { idempotent: true }).catch(() => {});
      }
    }
  } catch {
    // non-fatal
  }
}

/**
 * Returns whether newly added Personal Library files should be embedded
 * automatically on-device. Defaults to `true` unless the user explicitly
 * disabled it in Settings → Personal Library.
 */
async function isAutoEmbedEnabled(): Promise<boolean> {
  const settings = useSettingsStore.getState();
  if (settings.loaded) {
    return settings.autoEmbedPersonalFiles;
  }
  const raw = await readSetting(AUTO_EMBED_PERSONAL_FILES_KEY);
  if (raw === null) return true;
  return raw === 'true';
}

function isPickerCancelledError(err: unknown): boolean {
  if (!err) return false;
  const msg = err instanceof Error ? err.message : String(err);
  return /cancel/i.test(msg);
}

function isOpaqueProviderName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return true;
  if (/acc=\d+;doc=/i.test(trimmed) || /doc=encoded=/i.test(trimmed)) return true;
  if (/^encoded=/i.test(trimmed)) return true;
  // Pure opaque token without an extension (e.g. Drive / MediaStore IDs)
  if (!trimmed.includes('.') && /^[a-z0-9_-]{20,}$/i.test(trimmed)) return true;
  if (/^\d+$/.test(trimmed)) return true;
  return false;
}

function isGenericPlaceholderName(name: string): boolean {
  return /^(Google Drive|Cloud|Selected) (EPUB|PDF|DOCX|HTML|MD|TXT)\b/i.test(name);
}

function providerLabelFromUri(uri: string): string | null {
  const lower = uri.toLowerCase();
  if (lower.includes('com.google.android.apps.docs.storage')) return 'Google Drive';
  if (lower.includes('com.microsoft.skydrive') || lower.includes('onedrive')) {
    return 'OneDrive';
  }
  if (lower.includes('com.dropbox')) return 'Dropbox';
  return null;
}

function extractFilenameFromUri(uri: string): string {
  let decoded = uri;
  try {
    decoded = decodeURIComponent(uri);
  } catch {
    // keep raw
  }
  const withoutTrailingSlash = decoded.replace(/\/+$/, '');
  const tail = withoutTrailingSlash.split('/').pop() ?? withoutTrailingSlash;
  // Android external storage SAF URIs encode paths like `primary:Documents/book.epub`
  const afterColon = tail.includes(':') ? tail.split(':').pop() ?? tail : tail;
  const leaf = afterColon.split('/').pop() ?? afterColon;
  return leaf.trim();
}

function friendlyFolderLabel(uri: string): string {
  const provider = providerLabelFromUri(uri);
  let decoded = uri;
  try {
    decoded = decodeURIComponent(uri);
  } catch {
    // keep raw
  }
  const withoutScheme = decoded.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/\/+$/, '');
  const colonIdx = withoutScheme.lastIndexOf(':');
  if (colonIdx >= 0 && colonIdx < withoutScheme.length - 1) {
    const candidate = withoutScheme.slice(colonIdx + 1).replace(/^\/+/, '');
    if (candidate && !isOpaqueProviderName(candidate)) {
      return provider ? `${provider} · ${candidate}` : candidate;
    }
  }
  if (provider) {
    return `${provider} Folder`;
  }
  const parts = withoutScheme.split('/').filter((p) => p && !isOpaqueProviderName(p));
  const tail = parts.slice(-2).join('/');
  return tail || 'Connected Folder';
}

function makeFallbackFilename(
  uri: string,
  format: PersonalSourceFormat,
  index?: number
): string {
  const provider = providerLabelFromUri(uri) ?? 'Selected';
  const suffix = typeof index === 'number' ? ` #${index}` : '';
  return `${provider} ${format.toUpperCase()}${suffix}`;
}

function makePersonalBookId(titleOrFilename: string): string {
  const slug = titleOrFilename
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 42);
  const suffix = Date.now().toString(36).slice(-5);
  return `personal_${slug || 'work'}_${suffix}`;
}

const LOCAL_READ_TIMEOUT_MS = 25_000;
const CLOUD_READ_TIMEOUT_MS = 90_000;
const HEADER_PEEK_TIMEOUT_MS = 3_000;
const MAX_HEADER_PEEKS_PER_SCAN = 30;

function normalizeSafDirUri(uri: string): string {
  // Android SAF `content://` tree/document URIs break if Expo appends a trailing `/`,
  // while iOS `file://` directories require their trailing `/`.
  if (uri.startsWith('content://')) {
    return uri.replace(/\/+$/, '');
  }
  return uri;
}

function isGenericBinaryMime(mimeType: string | null | undefined): boolean {
  if (!mimeType) return true;
  const clean = mimeType.toLowerCase().split(';')[0].trim();
  return (
    clean === '' ||
    clean === 'application/octet-stream' ||
    clean === 'application/zip' ||
    clean === 'application/x-zip-compressed' ||
    clean === 'binary/octet-stream'
  );
}

/**
 * Copy an Android `content://` URI to local app staging via native I/O thread
 * (`FileSystem.copyAsync`) so temporary SAF read grants never expire and
 * subsequent reads never stall on ContentResolver streams.
 */
async function stageContentUriLocally(
  uri: string,
  hintExt = 'bin',
  timeoutMs?: number
): Promise<string | null> {
  if (!uri.startsWith('content://')) return null;
  await ensurePersonalDirs();
  const effectiveTimeout =
    timeoutMs ?? (providerLabelFromUri(uri) ? CLOUD_READ_TIMEOUT_MS : LOCAL_READ_TIMEOUT_MS);
  const safeExt = hintExt.replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'bin';
  const dest = `${PERSONAL_STAGING_DIR}stage_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 7)}.${safeExt}`;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let timedOut = false;
  try {
    const copyPromise = FileSystem.copyAsync({ from: uri, to: dest })
      .then(() => {
        if (timedOut) {
          void FileSystem.deleteAsync(dest, { idempotent: true }).catch(() => {});
          return null;
        }
        return dest;
      })
      .catch(() => {
        void FileSystem.deleteAsync(dest, { idempotent: true }).catch(() => {});
        return null;
      });
    const timeoutPromise = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        resolve(null);
      }, effectiveTimeout);
    });
    return await Promise.race([copyPromise, timeoutPromise]);
  } catch {
    void FileSystem.deleteAsync(dest, { idempotent: true }).catch(() => {});
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Non-blocking async 256-byte header peek on Android/iOS native I/O thread.
 * Never blocks the React Native JS thread (unlike synchronous JSI `FileHandle.readBytes`).
 */
async function peekHeaderFormatAsync(uri: string): Promise<PersonalSourceFormat | null> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const timeoutPromise = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), HEADER_PEEK_TIMEOUT_MS);
    });
    const readPromise = FileSystem.readAsStringAsync(uri, {
      encoding: FileSystem.EncodingType.Base64,
      position: 0,
      length: 256,
    })
      .then((b64) => detectPersonalFormatFromHeaderBytes(base64ToBytes(b64)))
      .catch(() => null);
    return await Promise.race([readPromise, timeoutPromise]);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function readUriBytes(uri: string): Promise<Uint8Array> {
  const provider = providerLabelFromUri(uri);
  const timeoutMs = provider ? CLOUD_READ_TIMEOUT_MS : LOCAL_READ_TIMEOUT_MS;
  const timeoutErr = new Error(
    provider
      ? `Timed out downloading from ${provider}. Check your connection or try importing fewer files at once.`
      : 'Timed out reading file from storage.'
  );

  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(timeoutErr), timeoutMs);
  });

  const readPromise = (async (): Promise<Uint8Array> => {
    // For Android SAF `content://` URIs, always stage to local storage via native
    // copyAsync first. Never fall back to raw `ExpoFile(content://).bytes()`, which
    // can hang indefinitely on Google Drive's ContentResolver stream bridge.
    let tempStaged: string | null = null;
    if (uri.startsWith('content://')) {
      tempStaged = await stageContentUriLocally(uri, 'bin', Math.max(10_000, timeoutMs - 2_000));
      if (!tempStaged) {
        throw new Error(
          provider
            ? `Could not download file from ${provider}. Check your connection or re-link the folder.`
            : 'Could not read file from storage. Permission may have expired.'
        );
      }
    }
    const targetUri = tempStaged ?? uri;
    try {
      const file = new ExpoFile(targetUri);
      const raw = await file.bytes();
      return raw instanceof Uint8Array ? raw : new Uint8Array(raw);
    } catch (modernErr) {
      // Fallback for any legacy file:// URI if ExpoFile fails
      try {
        const b64 = await FileSystem.readAsStringAsync(targetUri, {
          encoding: FileSystem.EncodingType.Base64,
        });
        return base64ToBytes(b64);
      } catch {
        throw modernErr;
      }
    } finally {
      if (tempStaged) {
        void FileSystem.deleteAsync(tempStaged, { idempotent: true }).catch(() => {});
      }
    }
  })();

  try {
    return await Promise.race([readPromise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function sortDiscoveredFiles(files: DiscoveredFolderFile[]): DiscoveredFolderFile[] {
  return [...files].sort((a, b) => {
    const aPicked = a.source === 'picked' ? 0 : 1;
    const bPicked = b.source === 'picked' ? 0 : 1;
    if (aPicked !== bPicked) return aPicked - bPicked;
    const aNew = a.alreadyImportedBookId === null ? 0 : 1;
    const bNew = b.alreadyImportedBookId === null ? 0 : 1;
    if (aNew !== bNew) return aNew - bNew;
    return a.filename.localeCompare(b.filename);
  });
}

// ── Zustand Store ───────────────────────────────────────────────────────────

let initializePromise: Promise<void> | null = null;
let readyListenerRegistered = false;

export const usePersonalLibraryStore = create<PersonalLibraryState>((set, get) => ({
  initialized: false,
  connectedFolderUri: null,
  connectedFolderLabel: null,
  folderPermissionLost: false,
  autoScanFrequency: 'daily',
  autoImportEnabled: true,
  lastAutoScanAt: null,
  pickedFiles: [],
  discoveredFiles: [],
  scanning: false,
  lastScannedAt: null,
  scanProgress: null,
  scanNotice: null,
  scanError: null,
  works: [],
  batchImporting: false,
  batchProgress: null,
  batchSummary: null,
  batchError: null,
  lastImportedWork: null,
  embeddingActiveBookId: null,
  embeddingPaused: false,
  embeddingProgress: null,
  libraryRevision: 0,

  async initialize() {
    if (get().initialized) return;
    if (initializePromise) return initializePromise;

    initializePromise = (async () => {
      await ensurePersonalDirs();
      const [
        folderUri,
        savedFolderLabel,
        rawFreq,
        rawAutoImport,
        rawLastAutoScan,
        works,
      ] = await Promise.all([
        readSetting(KEY_FOLDER_URI),
        readSetting(KEY_FOLDER_LABEL),
        readSetting(KEY_AUTO_SCAN_FREQUENCY),
        readSetting(KEY_AUTO_IMPORT_ENABLED),
        readSetting(KEY_LAST_AUTO_SCAN_AT),
        getPersonalWorks(),
      ]);

      const autoScanFrequency: FolderAutoScanFrequency =
        rawFreq === 'on_open' || rawFreq === 'daily' || rawFreq === 'weekly' || rawFreq === 'manual'
          ? rawFreq
          : 'daily';
      const autoImportEnabled = rawAutoImport === null ? true : rawAutoImport === 'true';
      const parsedLastAuto = rawLastAutoScan ? Number(rawLastAutoScan) : null;
      const lastAutoScanAt =
        parsedLastAuto !== null && Number.isFinite(parsedLastAuto) ? parsedLastAuto : null;

      // Repair any ugly opaque label persisted by earlier versions (e.g. `//com.google...`)
      let folderLabel = folderUri
        ? savedFolderLabel && !savedFolderLabel.startsWith('//') && !isOpaqueProviderName(savedFolderLabel)
          ? savedFolderLabel
          : friendlyFolderLabel(folderUri)
        : null;

      if (folderUri && (!folderLabel || folderLabel.includes('folder'))) {
        const nativeLabel = await getSafTreeDisplayNameNative(folderUri).catch(() => null);
        if (nativeLabel && !isOpaqueProviderName(nativeLabel)) {
          folderLabel = nativeLabel;
        }
      }

      if (folderUri && folderLabel && folderLabel !== savedFolderLabel) {
        void writeSetting(KEY_FOLDER_LABEL, folderLabel);
      }

      set({
        initialized: true,
        connectedFolderUri: folderUri,
        connectedFolderLabel: folderLabel,
        folderPermissionLost: false,
        autoScanFrequency,
        autoImportEnabled,
        lastAutoScanAt,
        works,
      });

      // Automatically embed pending personal books once the Offline Engine / embedder is ready
      if (!readyListenerRegistered) {
        readyListenerRegistered = true;
        useOfflineEngineStore.getState().registerOnReady(() => {
          void get().processEmbeddingQueue({ retryErrors: true });
        });
      }

      // Clean up orphaned staging copies left by any prior crash/timeout
      void cleanupOrphanedStagingFiles();

      // Serialize queue resumption before launch auto-scan so both never race
      // on cold boot before `batchLoopRunning` is set.
      const hasStubs = works.some((w) => w.syncStatus === 'needs_source_file');
      void get()
        .resumeBackgroundWork()
        .finally(() => {
          if (folderUri) {
            void get().runAutoScanIfDue({ trigger: 'launch', force: hasStubs });
          }
        });
    })().catch((err) => {
      initializePromise = null;
      throw err;
    });

    return initializePromise;
  },

  async refreshWorks() {
    const works = await getPersonalWorks();
    set((s) => ({ works, libraryRevision: s.libraryRevision + 1 }));
  },

  setAutoScanFrequency(freq) {
    set({ autoScanFrequency: freq });
    void writeSetting(KEY_AUTO_SCAN_FREQUENCY, freq);
    notifyDurableDataChanged('settings');
  },

  setAutoImportEnabled(enabled) {
    set({ autoImportEnabled: enabled });
    void writeSetting(KEY_AUTO_IMPORT_ENABLED, enabled ? 'true' : 'false');
    notifyDurableDataChanged('settings');
  },

  async runAutoScanIfDue(options = {}) {
    const state = get();
    if (!state.connectedFolderUri) return;
    if (state.batchImporting || batchLoopRunning || state.scanning) return;

    const trigger = options.trigger ?? 'foreground';
    const force = options.force === true;
    if (!force && trigger !== 'connect' && trigger !== 'manual') {
      const interval = AUTO_SCAN_INTERVAL_MS[state.autoScanFrequency];
      if (!Number.isFinite(interval)) return; // 'manual'
      const last = state.lastAutoScanAt ?? state.lastScannedAt ?? 0;
      if (Date.now() - last < interval) return;
    }

    try {
      await get().scanFolders({
        autoImport: state.autoImportEnabled,
      });
    } catch {
      // Non-fatal: background auto-scan stays quiet when offline or unavailable
    }
  },

  async pickFiles() {
    set({ scanError: null });
    try {
      const picked = await ExpoFile.pickFileAsync({ multipleFiles: true });
      if (picked.canceled || !picked.result || picked.result.length === 0) {
        return [];
      }

      const works = await getPersonalWorks();
      const importedByName = new Map<string, string>();
      for (const w of works) {
        if (w.syncStatus !== 'needs_source_file') {
          importedByName.set(w.sourceFilename.toLowerCase(), w.bookId);
        }
      }

      const added: DiscoveredFolderFile[] = [];
      const unsupported: string[] = [];
      let genericIdx = 1;

      for (const entry of picked.result) {
        const originalUri = entry.uri;

        // Prefer native ExpoFile.name (real display name on Android Downloads SAF URIs)
        let entryName = '';
        try {
          if (typeof entry.name === 'string' && entry.name.trim()) {
            entryName = entry.name.trim();
          }
        } catch {
          entryName = '';
        }
        const uriName = extractFilenameFromUri(originalUri);
        const rawName =
          entryName && !isOpaqueProviderName(entryName) ? entryName : uriName;
        const opaque = isOpaqueProviderName(rawName);

        let mimeType: string | null = null;
        try {
          mimeType = entry.type ?? null;
        } catch {
          mimeType = null;
        }

        let format: PersonalSourceFormat | null =
          (!opaque ? detectPersonalFormat(rawName) : null) ??
          detectPersonalFormatFromMime(mimeType);

        let sizeBytes = 0;
        try {
          if (typeof entry.size === 'number' && entry.size > 0) {
            sizeBytes = entry.size;
          }
        } catch {
          // ignore
        }

        // Stage Android `content://` picks into local app storage right away on native I/O
        // so temporary SAF read grants never expire while importing in the background.
        let effectiveUri = originalUri;
        if (originalUri.startsWith('content://')) {
          const staged = await stageContentUriLocally(originalUri, format ?? 'bin');
          if (!staged) {
            unsupported.push(opaque ? 'selected cloud file (download failed)' : `${rawName} (download failed)`);
            continue;
          }
          effectiveUri = staged;
          if (sizeBytes <= 0) {
            try {
              const info = await FileSystem.getInfoAsync(staged);
              const sz = (info as { size?: number }).size;
              if (typeof sz === 'number' && sz > 0) sizeBytes = sz;
            } catch {
              // ignore
            }
          }
        }

        // Fast 256-byte header peek if name + MIME didn't identify format (never read whole file here!)
        if (!format) {
          format = await peekHeaderFormatAsync(effectiveUri);
        }

        if (!format) {
          if (effectiveUri !== originalUri) {
            void FileSystem.deleteAsync(effectiveUri, { idempotent: true }).catch(() => {});
          }
          unsupported.push(opaque ? 'selected file' : rawName);
          continue;
        }

        const filename = opaque
          ? makeFallbackFilename(
              originalUri,
              format,
              picked.result.length > 1 ? genericIdx++ : undefined
            )
          : rawName;

        added.push({
          uri: effectiveUri,
          filename,
          format,
          source: 'picked',
          subfolder: null,
          sizeBytes,
          alreadyImportedBookId: opaque
            ? null
            : importedByName.get(filename.toLowerCase()) ?? null,
        });
      }

      if (added.length > 0) {
        const existingPicked = get().pickedFiles;
        const mergedPickedMap = new Map<string, DiscoveredFolderFile>();
        for (const f of existingPicked) mergedPickedMap.set(f.uri, f);
        for (const f of added) mergedPickedMap.set(f.uri, f);
        const nextPicked = Array.from(mergedPickedMap.values());

        const mergedDiscoveredMap = new Map<string, DiscoveredFolderFile>();
        for (const f of get().discoveredFiles) mergedDiscoveredMap.set(f.uri, f);
        for (const f of nextPicked) mergedDiscoveredMap.set(f.uri, f);

        set({
          pickedFiles: nextPicked,
          discoveredFiles: sortDiscoveredFiles(Array.from(mergedDiscoveredMap.values())),
        });
      }

      if (unsupported.length > 0) {
        set({
          scanError:
            unsupported.length === 1
              ? `Unsupported file (${unsupported[0]}). Choose EPUB, PDF, DOCX, HTML, Markdown, or TXT.`
              : `${unsupported.length} selected files are not supported. Choose EPUB, PDF, DOCX, HTML, Markdown, or TXT.`,
        });
      }

      return added;
    } catch (err) {
      if (isPickerCancelledError(err)) {
        return [];
      }
      set({
        scanError:
          err instanceof Error ? err.message : 'Could not open file picker.',
      });
      return [];
    }
  },

  clearPickedFiles() {
    set((s) => ({
      pickedFiles: [],
      discoveredFiles: s.discoveredFiles.filter((f) => f.source !== 'picked'),
    }));
  },

  async connectDeviceFolder() {
    set({ scanError: null, folderPermissionLost: false });
    try {
      const directory = await ExpoDirectory.pickDirectoryAsync();
      if (!directory || !directory.uri) {
        return false;
      }
      const nativeName = await getSafTreeDisplayNameNative(directory.uri).catch(() => null);
      const label =
        nativeName && !isOpaqueProviderName(nativeName)
          ? nativeName
          : friendlyFolderLabel(directory.uri);
      await writeSetting(KEY_FOLDER_URI, directory.uri);
      await writeSetting(KEY_FOLDER_LABEL, label);
      set({
        connectedFolderUri: directory.uri,
        connectedFolderLabel: label,
        folderPermissionLost: false,
        scanError: null,
      });
      await get().scanFolders({
        forceRestart: true,
        autoImport: get().autoImportEnabled,
      });
      return true;
    } catch (err) {
      if (isPickerCancelledError(err)) {
        return false;
      }
      set({
        scanError:
          err instanceof Error ? err.message : 'Could not open folder picker.',
      });
      return false;
    }
  },

  async disconnectDeviceFolder() {
    await writeSetting(KEY_FOLDER_URI, null);
    await writeSetting(KEY_FOLDER_LABEL, null);
    set({
      connectedFolderUri: null,
      connectedFolderLabel: null,
      folderPermissionLost: false,
      scanError: null,
    });
    await get().scanFolders({ forceRestart: true });
  },

  cancelScan() {
    activeScanRunId++;
    activeScanPromise = null;
    cancelSafDirectoryScanNative();
    if (get().scanning) {
      set({ scanning: false, scanProgress: null });
    }
  },

  async scanFolders(options = {}) {
    // Coalesce concurrent scan calls onto the active promise instead of aborting
    // a newly-started connect scan (fixes modal mount race condition).
    if (activeScanPromise && !options.forceRestart) {
      return activeScanPromise;
    }

    const runId = ++activeScanRunId;
    const task = (async (): Promise<DiscoveredFolderFile[]> => {
      set({
        scanning: true,
        scanProgress: { foldersScanned: 0, filesFound: 0 },
        scanNotice: null,
        scanError: null,
      });
      await ensurePersonalDirs();
      if (activeScanRunId !== runId) return get().discoveredFiles;
      const works = await getPersonalWorks();
      if (activeScanRunId !== runId) return get().discoveredFiles;

      const hasPendingStubs = works.some((w) => w.syncStatus === 'needs_source_file');
      const importedBySourceUri = new Map<string, PersonalWorkMetadata>();
      const importedByName = new Map<string, string>();
      for (const w of works) {
        if (w.syncStatus === 'needs_source_file') continue;
        if (w.sourceUri) importedBySourceUri.set(w.sourceUri, w);
        importedByName.set(w.sourceFilename.toLowerCase(), w.bookId);
      }

      const matchAlreadyImportedBookId = (
        uri: string,
        filename: string,
        sizeBytes: number,
        lastModifiedMs?: number | null
      ): string | null => {
        const byUri = importedBySourceUri.get(uri);
        if (byUri) {
          const sizeChanged =
            sizeBytes > 0 && byUri.fileSizeBytes > 0 && sizeBytes !== byUri.fileSizeBytes;
          const mtimeChanged =
            typeof lastModifiedMs === 'number' &&
            lastModifiedMs > 0 &&
            typeof byUri.sourceMtimeMs === 'number' &&
            byUri.sourceMtimeMs > 0 &&
            lastModifiedMs > byUri.sourceMtimeMs + 2000;
          if (!sizeChanged && !mtimeChanged) {
            return byUri.bookId;
          }
        }
        // Only match by filename when there are no restored stubs waiting to hydrate by SHA-256
        if (!hasPendingStubs && filename && !isGenericPlaceholderName(filename)) {
          return importedByName.get(filename.toLowerCase()) ?? null;
        }
        return null;
      };

      const discovered: DiscoveredFolderFile[] = [];
      const seenUris = new Set<string>();

      // 0. Include any individually picked files from the current session
      for (const picked of get().pickedFiles) {
        if (seenUris.has(picked.uri)) continue;
        seenUris.add(picked.uri);
        discovered.push({
          ...picked,
          alreadyImportedBookId:
            matchAlreadyImportedBookId(
              picked.uri,
              picked.filename,
              picked.sizeBytes,
              picked.lastModifiedMs
            ) ?? picked.alreadyImportedBookId,
        });
      }

      // 1. Recursively scan connected folder & subfolders (device storage, Google Drive, iCloud, etc.)
      const folderUri = get().connectedFolderUri;
      let scanNotice: string | null = null;
      if (folderUri) {
        try {
          const rootUri = normalizeSafDirUri(folderUri);
          const nativeScan = await listSafDirectoryTreeNative({
            treeUri: rootUri,
            maxDepth: MAX_SCAN_DEPTH,
            maxFolders: MAX_SCAN_FOLDERS,
            maxFiles: MAX_SCAN_FILES,
          });

          if (activeScanRunId !== runId) {
            return get().discoveredFiles;
          }

          if (nativeScan) {
            // Native Android DocumentsContract tree scan succeeded (fast IO thread, real filenames, EXTRA_LOADING wait!)
            if (nativeScan.rootDisplayName && !isOpaqueProviderName(nativeScan.rootDisplayName)) {
              const curLabel = get().connectedFolderLabel;
              if (curLabel !== nativeScan.rootDisplayName) {
                set({ connectedFolderLabel: nativeScan.rootDisplayName });
                void writeSetting(KEY_FOLDER_LABEL, nativeScan.rootDisplayName);
              }
            }

            if (nativeScan.permissionLost) {
              set({
                folderPermissionLost: true,
                scanError:
                  'Folder access permission expired. Tap "Change folder" to reconnect your folder.',
              });
            } else {
              set({ folderPermissionLost: false });
              let skippedGoogleDocs = 0;
              let skippedShortcuts = 0;
              let headerPeeksUsed = 0;
              let fallbackFileIdx = 1;
              let folderFilesFound = 0;
              let entryIdx = 0;

              for (const entry of nativeScan.entries) {
                if ((++entryIdx & 63) === 0) {
                  await yieldToUi();
                }
                if (activeScanRunId !== runId) {
                  return get().discoveredFiles;
                }
                const uri = entry.uri;
                if (!uri || seenUris.has(uri)) continue;

                const mimeLower = (entry.mimeType || '').toLowerCase();
                if (mimeLower.startsWith('application/vnd.google-apps.')) {
                  if (mimeLower === 'application/vnd.google-apps.document') {
                    skippedGoogleDocs++;
                  } else if (mimeLower === 'application/vnd.google-apps.shortcut') {
                    skippedShortcuts++;
                  }
                  continue;
                }

                const displayName = (entry.displayName || '').trim();
                let format: PersonalSourceFormat | null =
                  (displayName && !isOpaqueProviderName(displayName)
                    ? detectPersonalFormat(displayName)
                    : null) ?? detectPersonalFormatFromMime(entry.mimeType || null);

                if (
                  !format &&
                  (!displayName || isOpaqueProviderName(displayName)) &&
                  isGenericBinaryMime(entry.mimeType || null) &&
                  headerPeeksUsed < MAX_HEADER_PEEKS_PER_SCAN
                ) {
                  headerPeeksUsed++;
                  format = await peekHeaderFormatAsync(uri);
                  if (activeScanRunId !== runId) {
                    return get().discoveredFiles;
                  }
                }

                if (!format) continue;

                seenUris.add(uri);
                folderFilesFound++;
                const filename =
                  displayName && !isOpaqueProviderName(displayName)
                    ? displayName
                    : makeFallbackFilename(uri, format, fallbackFileIdx++);
                const sizeBytes = Number.isFinite(entry.sizeBytes) && entry.sizeBytes > 0 ? entry.sizeBytes : 0;
                const lastModifiedMs =
                  Number.isFinite(entry.lastModifiedMs) && entry.lastModifiedMs > 0
                    ? entry.lastModifiedMs
                    : null;

                discovered.push({
                  uri,
                  filename,
                  format,
                  source: 'device_folder',
                  subfolder: entry.relativePath ? entry.relativePath : null,
                  sizeBytes,
                  lastModifiedMs,
                  alreadyImportedBookId: matchAlreadyImportedBookId(
                    uri,
                    filename,
                    sizeBytes,
                    lastModifiedMs
                  ),
                });
              }

              set({
                scanProgress: {
                  foldersScanned: nativeScan.foldersScanned,
                  filesFound: folderFilesFound,
                },
              });

              const notices: string[] = [];
              if (nativeScan.timedOut) {
                notices.push(
                  `Folder scan paused after 90s (${folderFilesFound} books found across ${nativeScan.foldersScanned} folders). Link a smaller subfolder if your Drive tree is very large.`
                );
              } else if (nativeScan.hitLimit) {
                notices.push(
                  `Showing the first ${folderFilesFound} books across ${nativeScan.foldersScanned} folders. For massive cloud trees, link a more specific subfolder or use "Choose files".`
                );
              } else if (nativeScan.failedSubfolders > 0) {
                notices.push(
                  `Scanned ${nativeScan.foldersScanned} folder${nativeScan.foldersScanned === 1 ? '' : 's'} (${nativeScan.failedSubfolders} subfolder${nativeScan.failedSubfolders === 1 ? '' : 's'} could not be opened).`
                );
              }
              if (skippedGoogleDocs > 0) {
                notices.push(
                  `Skipped ${skippedGoogleDocs} native Google Doc${skippedGoogleDocs === 1 ? '' : 's'} (export as EPUB, PDF, or DOCX to import).`
                );
              }
              if (skippedShortcuts > 0) {
                notices.push(
                  `Skipped ${skippedShortcuts} Google Drive shortcut${skippedShortcuts === 1 ? '' : 's'} (link the target folder directly to import them).`
                );
              }
              scanNotice = notices.length > 0 ? notices.join(' ') : null;
            }
          } else {
            // Fallback path for iOS / web / Expo Go using expo-file-system Directory traversal
            interface QueueItem {
              dir: ExpoDirectory;
              relativePath: string;
              depth: number;
            }
            const queue: QueueItem[] = [
              { dir: new ExpoDirectory(rootUri), relativePath: '', depth: 0 },
            ];
            const visitedDirUris = new Set<string>([rootUri]);
            let foldersScanned = 0;
            let folderFilesFound = 0;
            let fallbackFileIdx = 1;
            let fallbackFolderIdx = 1;
            let headerPeeksUsed = 0;
            let skippedGoogleDocs = 0;
            let hitLimit = false;
            let failedSubfolders = 0;
            let lastProgressAt = 0;

            while (queue.length > 0) {
              if (activeScanRunId !== runId) {
                return get().discoveredFiles;
              }
              if (foldersScanned >= MAX_SCAN_FOLDERS || folderFilesFound >= MAX_SCAN_FILES) {
                hitLimit = true;
                break;
              }

              await yieldToUi(24);
              if (activeScanRunId !== runId) {
                return get().discoveredFiles;
              }

              const current = queue.shift()!;
              let entries: (ExpoDirectory | ExpoFile)[];
              try {
                entries = current.dir.list();
              } catch (dirErr) {
                if (current.depth === 0) {
                  throw dirErr;
                }
                failedSubfolders++;
                continue;
              }

              foldersScanned++;
              const hasSubdirs = entries.some((e) => e instanceof ExpoDirectory);
              const hasOpaqueEntry = entries.some(
                (e) =>
                  e instanceof ExpoFile &&
                  isOpaqueProviderName(extractFilenameFromUri(e.uri))
              );

              let resolvedNames: string[] | null = null;
              if (hasOpaqueEntry && !hasSubdirs && entries.length > 0 && entries.length <= 150) {
                await yieldToUi(20);
                if (activeScanRunId !== runId) {
                  return get().discoveredFiles;
                }
                try {
                  const info = current.dir.info();
                  if (Array.isArray(info.files) && info.files.length === entries.length) {
                    resolvedNames = info.files;
                  }
                } catch {
                  // Fall back to MIME/header detection
                }
              }

              for (let i = 0; i < entries.length; i++) {
                if (i > 0 && i % 4 === 0) {
                  await yieldToUi(16);
                  if (activeScanRunId !== runId) {
                    return get().discoveredFiles;
                  }
                }

                const entry = entries[i];

                if (entry instanceof ExpoDirectory) {
                  const cleanSubUri = normalizeSafDirUri(entry.uri);
                  if (
                    current.depth < MAX_SCAN_DEPTH &&
                    !visitedDirUris.has(cleanSubUri) &&
                    foldersScanned + queue.length < MAX_SCAN_FOLDERS
                  ) {
                    visitedDirUris.add(cleanSubUri);
                    const resolvedDirName = resolvedNames?.[i]?.trim() || '';
                    const uriLeaf = extractFilenameFromUri(cleanSubUri);
                    const folderName =
                      resolvedDirName && !isOpaqueProviderName(resolvedDirName)
                        ? resolvedDirName
                        : uriLeaf && !isOpaqueProviderName(uriLeaf)
                          ? uriLeaf
                          : `Subfolder ${fallbackFolderIdx++}`;
                    const nextRelative = current.relativePath
                      ? `${current.relativePath}/${folderName}`
                      : folderName;
                    queue.push({
                      dir:
                        cleanSubUri === entry.uri ? entry : new ExpoDirectory(cleanSubUri),
                      relativePath: nextRelative,
                      depth: current.depth + 1,
                    });
                  }
                  continue;
                }

                if (folderFilesFound >= MAX_SCAN_FILES) {
                  hitLimit = true;
                  break;
                }

                const uri = entry.uri;
                if (seenUris.has(uri)) continue;

                const resolvedName = resolvedNames?.[i]?.trim() || '';
                const uriLeaf = extractFilenameFromUri(uri);
                const candidateName =
                  resolvedName && !isOpaqueProviderName(resolvedName)
                    ? resolvedName
                    : !isOpaqueProviderName(uriLeaf)
                      ? uriLeaf
                      : '';

                let format: PersonalSourceFormat | null = candidateName
                  ? detectPersonalFormat(candidateName)
                  : null;

                let mimeType: string | null = null;
                if (!format) {
                  try {
                    mimeType = entry.type ?? null;
                  } catch {
                    mimeType = null;
                  }

                  if (mimeType?.toLowerCase().startsWith('application/vnd.google-apps.')) {
                    if (mimeType.toLowerCase() === 'application/vnd.google-apps.document') {
                      skippedGoogleDocs++;
                    }
                    continue;
                  }

                  format = detectPersonalFormatFromMime(mimeType);
                }

                if (
                  !format &&
                  !candidateName &&
                  isGenericBinaryMime(mimeType) &&
                  headerPeeksUsed < MAX_HEADER_PEEKS_PER_SCAN
                ) {
                  headerPeeksUsed++;
                  format = await peekHeaderFormatAsync(uri);
                  if (activeScanRunId !== runId) {
                    return get().discoveredFiles;
                  }
                }

                if (!format) continue;

                seenUris.add(uri);
                folderFilesFound++;
                const filename =
                  candidateName || makeFallbackFilename(uri, format, fallbackFileIdx++);

                let sizeBytes = 0;
                if (!uri.startsWith('content://')) {
                  try {
                    if (typeof entry.size === 'number' && entry.size > 0) {
                      sizeBytes = entry.size;
                    }
                  } catch {
                    // ignore
                  }
                }

                discovered.push({
                  uri,
                  filename,
                  format,
                  source: 'device_folder',
                  subfolder: current.relativePath || null,
                  sizeBytes,
                  alreadyImportedBookId: matchAlreadyImportedBookId(uri, filename, sizeBytes),
                });
              }

              const now = Date.now();
              if (now - lastProgressAt >= 250 || queue.length === 0) {
                lastProgressAt = now;
                set({
                  scanProgress: {
                    foldersScanned,
                    filesFound: folderFilesFound,
                  },
                });
              }
              await yieldToUi(20);
            }

            const notices: string[] = [];
            if (hitLimit) {
              notices.push(
                `Showing the first ${folderFilesFound} books across ${foldersScanned} folders. For massive cloud trees, link a more specific subfolder or use "Choose files".`
              );
            } else if (failedSubfolders > 0) {
              notices.push(
                `Scanned ${foldersScanned} folder${foldersScanned === 1 ? '' : 's'} (${failedSubfolders} subfolder${failedSubfolders === 1 ? '' : 's'} could not be opened).`
              );
            }
            if (skippedGoogleDocs > 0) {
              notices.push(
                `Skipped ${skippedGoogleDocs} native Google Doc${skippedGoogleDocs === 1 ? '' : 's'} (export as EPUB, PDF, or DOCX to import).`
              );
            }
            scanNotice = notices.length > 0 ? notices.join(' ') : null;
          }
        } catch (err) {
          if (activeScanRunId !== runId) {
            return get().discoveredFiles;
          }
          const rawMsg = err instanceof Error ? err.message : '';
          const provider = providerLabelFromUri(folderUri);
          set({
            scanError: provider
              ? `Could not read ${provider} folder (${rawMsg || 'permission or connection error'}). Try tapping "Change folder" to re-link it, or use "Choose files" above to import books directly.`
              : rawMsg
                ? `Could not read connected folder: ${rawMsg}`
                : 'Could not read connected folder. Try reconnecting it.',
          });
        }
      }

      if (activeScanRunId !== runId) {
        return get().discoveredFiles;
      }

      // 2. Scan managed Resonance Inbox folder
      try {
        const inboxFiles = await FileSystem.readDirectoryAsync(PERSONAL_INBOX_DIR);
        for (const name of inboxFiles) {
          const format = detectPersonalFormat(name);
          if (!format) continue;
          const uri = `${PERSONAL_INBOX_DIR}${name}`;
          if (seenUris.has(uri)) continue;
          seenUris.add(uri);
          let sizeBytes = 0;
          try {
            const info = await FileSystem.getInfoAsync(uri);
            const sz = (info as { size?: number }).size;
            if (typeof sz === 'number') sizeBytes = sz;
          } catch {
            // ignore
          }
          discovered.push({
            uri,
            filename: name,
            format,
            source: 'inbox',
            subfolder: null,
            sizeBytes,
            alreadyImportedBookId: matchAlreadyImportedBookId(uri, name, sizeBytes),
          });
        }
      } catch {
        // non-fatal
      }

      if (activeScanRunId !== runId) {
        return get().discoveredFiles;
      }

      const now = Date.now();
      const sorted = sortDiscoveredFiles(discovered);
      void writeSetting(KEY_LAST_AUTO_SCAN_AT, String(now));
      set({
        discoveredFiles: sorted,
        works,
        scanning: false,
        lastScannedAt: now,
        lastAutoScanAt: now,
        scanProgress: null,
        scanNotice,
      });

      // Auto-import newly discovered / stub-hydrating books from the connected folder
      if (options.autoImport && !batchLoopRunning && !get().folderPermissionLost) {
        const toAutoImport = sorted.filter(
          (f) => f.source === 'device_folder' && f.alreadyImportedBookId === null
        );
        if (toAutoImport.length > 0) {
          void get().startBatchImport(toAutoImport);
        }
      }

      return sorted;
    })();

    activeScanPromise = task;
    try {
      return await task;
    } finally {
      if (activeScanPromise === task) {
        activeScanPromise = null;
      }
    }
  },

  async inspectFile(file, options) {
    const isCloudProvider = Boolean(providerLabelFromUri(file.uri));
    options?.onStage?.(isCloudProvider ? 'downloading' : 'reading');
    const rawBytes = await readUriBytes(file.uri);
    if (options?.isCancelled?.()) {
      throw new Error('Import cancelled.');
    }

    options?.onStage?.('extracting');
    options?.onProgress?.(5);
    await yieldToUi(16);

    const fileHash = computeContentFingerprint(rawBytes);
    const contentSha256 = await sha256HexAsync(rawBytes);
    const matchedWork = await findPersonalWorkByAnyHash({ contentSha256, fileHash });
    if (options?.isCancelled?.()) {
      throw new Error('Import cancelled.');
    }

    // If this matches a restored metadata stub, hydrate it in place under its original
    // bookId so 100% of highlights, margin notes, bookmarks, and reading progress stay linked!
    const hydrateStubWork =
      matchedWork && matchedWork.syncStatus === 'needs_source_file' ? matchedWork : null;
    const duplicateWork =
      matchedWork && matchedWork.syncStatus !== 'needs_source_file' ? matchedWork : null;

    // If already imported and ready (e.g. user moved/renamed the file in Google Drive),
    // silently update its source link so future scans skip it without re-downloading!
    if (duplicateWork) {
      const origin = detectSourceOriginFromUri(file.uri, file.source);
      void updatePersonalWorkSourceLink(duplicateWork.bookId, {
        sourceUri: file.uri.startsWith(PERSONAL_STAGING_DIR) ? undefined : file.uri,
        sourceMtimeMs: file.lastModifiedMs ?? undefined,
        sourceOrigin: origin,
        contentSha256,
        sourceFilename: isGenericPlaceholderName(file.filename) ? undefined : file.filename,
      });
      set((s) => ({
        discoveredFiles: s.discoveredFiles.map((f) =>
          f.uri === file.uri ? { ...f, alreadyImportedBookId: duplicateWork.bookId } : f
        ),
      }));
      if (options?.skipExtractionOnDuplicate) {
        options?.onProgress?.(100);
        return {
          file: {
            ...file,
            sizeBytes: rawBytes.byteLength,
          },
          rawBytes,
          fileHash,
          contentSha256,
          processed: {
            format: file.format,
            filename: file.filename,
            suggestedTitle: duplicateWork.title,
            suggestedAuthor: duplicateWork.author,
            suggestedEra: duplicateWork.era,
            suggestedTags: duplicateWork.tags,
            suggestedNotes: duplicateWork.notes,
            units: [],
            chunks: [],
            divisions: [],
            wordCount: 0,
            quarantinedCount: 0,
            ocrRequired: duplicateWork.ocrRequired,
            warnings: [],
          },
          duplicateWork,
          hydrateStubWork: null,
        };
      }
    }

    await yieldToUi(16);

    let lastPctSent = 5;
    const extraction = await extractDocumentFromBytesAsync(
      rawBytes,
      file.filename,
      file.format,
      {
        includeRawText: false,
        isCancelled: options?.isCancelled,
        onProgress: (frac) => {
          const pct = Math.min(95, Math.max(8, Math.round(8 + frac * 87)));
          if (pct - lastPctSent >= 4 || pct >= 95) {
            lastPctSent = pct;
            options?.onProgress?.(pct);
          }
        },
      }
    );
    await yieldToUi(16);

    const processed = await processPersonalDocumentAsync(extraction, {
      includeUnits: false,
    });
    options?.onProgress?.(100);

    // If the source provider gave an opaque URI with a generic placeholder name,
    // upgrade the displayed/saved filename from extracted document metadata.
    let resolvedFilename = file.filename;
    if (
      isGenericPlaceholderName(file.filename) &&
      extraction.detectedMetadata.title?.trim()
    ) {
      resolvedFilename = `${extraction.detectedMetadata.title.trim()}.${extraction.format}`;
    }

    return {
      file: {
        ...file,
        filename: resolvedFilename,
        format: extraction.format,
        sizeBytes: rawBytes.byteLength,
      },
      rawBytes,
      fileHash,
      contentSha256,
      processed,
      duplicateWork,
      hydrateStubWork,
    };
  },

  async commitImport(inspected, meta, options = {}) {
    await ensurePersonalDirs();
    const stub = inspected.hydrateStubWork ?? null;
    const bookId =
      options.replaceExistingBookId ??
      stub?.bookId ??
      makePersonalBookId(meta.title || inspected.file.filename);
    const ext = inspected.file.format;
    const localFilePath = `${PERSONAL_FILES_DIR}${bookId}.${ext}`;
    const sourceOrigin = detectSourceOriginFromUri(inspected.file.uri, inspected.file.source);
    const sourceUri = inspected.file.uri.startsWith(PERSONAL_STAGING_DIR)
      ? null
      : inspected.file.uri;

    // Fast path: move an already-staged local file via native OS rename (< 2ms),
    // otherwise write bytes cleanly with UI yields.
    let savedOriginalFile = false;
    if (inspected.file.uri.startsWith(PERSONAL_STAGING_DIR)) {
      try {
        await FileSystem.moveAsync({ from: inspected.file.uri, to: localFilePath });
        savedOriginalFile = true;
      } catch {
        // Fall through to byte write below
      }
    }

    if (!savedOriginalFile) {
      await yieldToUi(16);
      try {
        const destFile = new ExpoFile(localFilePath);
        destFile.write(inspected.rawBytes);
      } catch {
        try {
          await FileSystem.writeAsStringAsync(
            localFilePath,
            bytesToBase64(inspected.rawBytes),
            { encoding: FileSystem.EncodingType.Base64 }
          );
        } catch {
          // Non-fatal: SQLite already holds the extracted passages
        }
      }
      await yieldToUi(16);
    }

    const coverUri =
      meta.coverUri !== undefined
        ? meta.coverUri
        : await persistExtractedCover(bookId, inspected.processed.coverImage);

    const saved = await savePersonalWork({
      bookId,
      title: meta.title.trim() || inspected.processed.suggestedTitle,
      author: meta.author.trim(),
      era: meta.era.trim() || 'Personal',
      collection: meta.collection.trim() || 'Personal Library',
      tags: meta.tags,
      notes: meta.notes.trim(),
      sourceFormat: inspected.file.format,
      sourceFilename: inspected.file.filename,
      localFilePath,
      fileSizeBytes: inspected.rawBytes.byteLength,
      fileHash: inspected.fileHash,
      contentSha256: inspected.contentSha256,
      sourceOrigin,
      sourceUri,
      sourceMtimeMs: inspected.file.lastModifiedMs ?? null,
      syncStatus: 'ready',
      includeInResonance: meta.includeInResonance,
      ocrRequired: inspected.processed.ocrRequired,
      warnings: inspected.processed.warnings,
      chunks: inspected.processed.chunks,
      importedAt: stub?.importedAt,
      coverUri: coverUri ?? null,
      coverColor: meta.coverColor ?? null,
    });

    // Mark the imported file in-memory so it flips from "New" to "In Library"
    // immediately without re-walking cloud subfolders on every book.
    set((s) => ({
      pickedFiles: s.pickedFiles.map((f) =>
        f.uri === inspected.file.uri
          ? {
              ...f,
              filename: inspected.file.filename,
              alreadyImportedBookId: saved.bookId,
            }
          : f
      ),
      discoveredFiles: s.discoveredFiles.map((f) =>
        f.uri === inspected.file.uri
          ? {
              ...f,
              filename: inspected.file.filename,
              alreadyImportedBookId: saved.bookId,
            }
          : f
      ),
      lastImportedWork: {
        bookId: saved.bookId,
        title: saved.title,
        ocrRequired: saved.ocrRequired,
        timestamp: Date.now(),
      },
    }));

    clearLibraryVectors();
    await get().refreshWorks();
    notifyDurableDataChanged('personal_library');

    // Defer background embedding until a batch finishes so SQLite transactions and
    // ONNX inference never collide with active file reads/parses.
    if (!options.deferEmbedding) {
      void get().processEmbeddingQueue();
    }
    return saved;
  },

  clearBatchBanner() {
    set({ batchSummary: null, batchError: null });
  },

  dismissLastImported() {
    set({ lastImportedWork: null });
  },

  cancelBatchImport() {
    batchCancelFlag = true;
    batchRunGeneration++;
    batchLoopRunning = false;
    batchLoopLastActivityAt = 0;
    void writeSetting(KEY_BATCH_QUEUE, null);
    void releaseBackgroundTask('personal_import');
    set({
      batchImporting: false,
      batchProgress: null,
      batchSummary: 'Import stopped.',
    });
  },

  async clearStuckBatchQueue() {
    batchCancelFlag = true;
    batchRunGeneration++;
    batchLoopRunning = false;
    batchLoopLastActivityAt = 0;
    await writeSetting(KEY_BATCH_QUEUE, null);
    void releaseBackgroundTask('personal_import');
    set({
      batchImporting: false,
      batchProgress: null,
      batchError: null,
      batchSummary: 'Cleared pending import queue.',
    });
    void cleanupOrphanedStagingFiles();
  },

  async startBatchImport(targets: DiscoveredFolderFile[]) {
    if (targets.length === 0) return { imported: 0, lastBookId: null };

    // Persist pending targets so closing the modal or backgrounding never loses the queue
    const queued: QueuedBatchFile[] = await readBatchQueue();
    const seen = new Set(queued.map((f) => f.uri));
    for (const t of targets) {
      if (!seen.has(t.uri)) {
        seen.add(t.uri);
        queued.push({ ...t, attempts: (t as QueuedBatchFile).attempts ?? 0 });
      }
    }
    await writeSetting(KEY_BATCH_QUEUE, JSON.stringify(queued));

    if (batchLoopRunning) {
      if (Date.now() - batchLoopLastActivityAt > STALE_BATCH_LOCK_MS) {
        // Recover automatically if a prior loop stalled on a hung native/network call
        batchRunGeneration++;
        batchLoopRunning = false;
      } else {
        return { imported: 0, lastBookId: null };
      }
    }

    const myGen = ++batchRunGeneration;
    const isStaleRun = () => batchRunGeneration !== myGen || batchCancelFlag;
    batchLoopRunning = true;
    batchLoopLastActivityAt = Date.now();
    batchCancelFlag = false;
    get().pauseEmbeddingQueue();

    const totalInitial = queued.length;
    const firstIsCloud = Boolean(providerLabelFromUri(queued[0].uri));
    void acquireBackgroundTask('personal_import', {
      title:
        totalInitial === 1
          ? 'Loading book into Library'
          : `Loading ${totalInitial} books into Library`,
      text: queued[0].filename,
      progress: 0,
      max: 100,
    });
    set({
      batchImporting: true,
      batchSummary: null,
      batchError: null,
      batchProgress: {
        currentIndex: 1,
        total: totalInitial,
        currentFilename: queued[0].filename,
        stage: firstIsCloud ? 'downloading' : 'reading',
        stagePct: 0,
        imported: 0,
        skipped: 0,
        failed: 0,
      },
    });

    let importedCount = 0;
    let skippedDupes = 0;
    let failedCount = 0;
    const errorSamples: string[] = [];
    const processedUrisThisRun = new Set<string>();
    let lastBookId: string | null = null;
    let lastDuplicateWork: PersonalWorkMetadata | null = null;
    let cancelled = false;

    try {
      while (true) {
        if (isStaleRun()) {
          cancelled = true;
          break;
        }
        batchLoopLastActivityAt = Date.now();

        // Re-read queue in case additional files were appended while running
        const rawRemaining = await readBatchQueue();
        const remaining = rawRemaining.filter((f) => !processedUrisThisRun.has(f.uri));
        if (remaining.length === 0) {
          if (rawRemaining.length > 0) {
            await writeSetting(KEY_BATCH_QUEUE, null);
          }
          break;
        }

        const file = remaining[0];
        const priorAttempts = typeof file.attempts === 'number' ? file.attempts : 0;

        // Poison-pill guard: if this file already crashed or stalled the app twice,
        // quarantine/skip it instead of trapping reopen in an infinite loop.
        if (priorAttempts >= MAX_BATCH_ATTEMPTS) {
          processedUrisThisRun.add(file.uri);
          failedCount++;
          if (file.uri.startsWith(PERSONAL_STAGING_DIR)) {
            void FileSystem.deleteAsync(file.uri, { idempotent: true }).catch(() => {});
          }
          if (errorSamples.length < 2) {
            errorSamples.push(`${file.filename}: skipped after repeated interruptions`);
          }
          const afterSkip = rawRemaining.filter((f) => f.uri !== file.uri);
          await writeSetting(
            KEY_BATCH_QUEUE,
            afterSkip.length > 0 ? JSON.stringify(afterSkip) : null
          );
          continue;
        }

        // Persist incremented attempt count BEFORE touching the file so an OOM/crash
        // during download or parsing is recorded on next cold boot.
        const markedQueue = rawRemaining.map((f) =>
          f.uri === file.uri ? { ...f, attempts: priorAttempts + 1 } : f
        );
        await writeSetting(KEY_BATCH_QUEUE, JSON.stringify(markedQueue));

        const processedSoFar = importedCount + skippedDupes + failedCount;
        const total = processedSoFar + remaining.length;
        const isCloud = Boolean(providerLabelFromUri(file.uri));
        const stageTimeoutMs = isCloud
          ? CLOUD_BOOK_STAGE_TIMEOUT_MS
          : LOCAL_BOOK_STAGE_TIMEOUT_MS;

        set({
          batchProgress: {
            currentIndex: processedSoFar + 1,
            total,
            currentFilename: file.filename,
            stage: isCloud ? 'downloading' : 'reading',
            stagePct: 0,
            imported: importedCount,
            skipped: skippedDupes,
            failed: failedCount,
          },
        });
        updateBackgroundTask('personal_import', {
          title:
            total === 1
              ? 'Loading book into Library'
              : `Loading ${processedSoFar + 1} of ${total} books`,
          text: `${isCloud ? 'Downloading' : 'Reading'} · ${file.filename}`,
          progress: Math.round(((processedSoFar + 0.1) / Math.max(1, total)) * 100),
          max: 100,
        });
        await yieldToUi();

        let timedOut = false;
        let stageTimer: ReturnType<typeof setTimeout> | null = null;
        const stageTimeoutPromise = new Promise<never>((_, reject) => {
          stageTimer = setTimeout(() => {
            timedOut = true;
            reject(
              new Error(
                isCloud
                  ? 'Timed out importing from cloud storage.'
                  : 'Timed out importing file.'
              )
            );
          }, stageTimeoutMs);
        });

        try {
          const result = await Promise.race([
            get().inspectFile(file, {
              skipExtractionOnDuplicate: true,
              isCancelled: () => isStaleRun() || timedOut,
              onStage: (stage) => {
                if (isStaleRun()) return;
                batchLoopLastActivityAt = Date.now();
                set({
                  batchProgress: {
                    currentIndex: processedSoFar + 1,
                    total,
                    currentFilename: file.filename,
                    stage,
                    stagePct: stage === 'extracting' ? 5 : undefined,
                    imported: importedCount,
                    skipped: skippedDupes,
                    failed: failedCount,
                  },
                });
              },
              onProgress: (pct) => {
                if (isStaleRun()) return;
                batchLoopLastActivityAt = Date.now();
                set((s) =>
                  s.batchProgress
                    ? {
                        batchProgress: {
                          ...s.batchProgress,
                          stage: 'extracting',
                          stagePct: pct,
                        },
                      }
                    : s
                );
                updateBackgroundTask('personal_import', {
                  title:
                    total === 1
                      ? 'Loading book into Library'
                      : `Loading ${processedSoFar + 1} of ${total} books`,
                  text: `Extracting (${pct}%) · ${file.filename}`,
                  progress: Math.round(
                    ((processedSoFar + 0.15 + (pct / 100) * 0.75) / Math.max(1, total)) * 100
                  ),
                  max: 100,
                });
              },
            }),
            stageTimeoutPromise,
          ]);

          if (isStaleRun()) {
            cancelled = true;
            break;
          }

          if (result.duplicateWork) {
            skippedDupes++;
            lastDuplicateWork = result.duplicateWork;
            if (file.uri.startsWith(PERSONAL_STAGING_DIR)) {
              void FileSystem.deleteAsync(file.uri, { idempotent: true }).catch(() => {});
            }
          } else if (result.processed.chunks.length === 0 && !result.processed.ocrRequired) {
            failedCount++;
            if (file.uri.startsWith(PERSONAL_STAGING_DIR)) {
              void FileSystem.deleteAsync(file.uri, { idempotent: true }).catch(() => {});
            }
            if (errorSamples.length < 2) {
              errorSamples.push(`${file.filename}: no readable text found`);
            }
          } else {
            const stub = result.hydrateStubWork ?? null;
            batchLoopLastActivityAt = Date.now();
            set({
              batchProgress: {
                currentIndex: processedSoFar + 1,
                total,
                currentFilename: stub?.title || result.processed.suggestedTitle || file.filename,
                stage: 'saving',
                stagePct: 98,
                imported: importedCount,
                skipped: skippedDupes,
                failed: failedCount,
              },
            });
            await yieldToUi();

            const saved = await Promise.race([
              get().commitImport(
                result,
                {
                  title: stub?.title || result.processed.suggestedTitle,
                  author: stub?.author || result.processed.suggestedAuthor,
                  era: stub?.era || result.processed.suggestedEra || 'Personal',
                  collection: stub?.collection || 'Personal Library',
                  tags: stub?.tags?.length ? stub.tags : result.processed.suggestedTags,
                  notes: stub?.notes || result.processed.suggestedNotes,
                  includeInResonance: stub
                    ? stub.includeInResonance
                    : !result.processed.ocrRequired,
                },
                {
                  replaceExistingBookId: stub?.bookId,
                  deferEmbedding: true,
                }
              ),
              stageTimeoutPromise,
            ]);
            importedCount++;
            lastBookId = saved.bookId;
          }
        } catch (err) {
          if (isStaleRun()) {
            cancelled = true;
            break;
          }
          failedCount++;
          if (file.uri.startsWith(PERSONAL_STAGING_DIR)) {
            void FileSystem.deleteAsync(file.uri, { idempotent: true }).catch(() => {});
          }
          const msg = err instanceof Error ? err.message : 'Unknown error';
          if (errorSamples.length < 2) {
            errorSamples.push(`${file.filename}: ${msg}`);
          }
        } finally {
          if (stageTimer) clearTimeout(stageTimer);
        }

        // Pop processed item by URI so any files appended mid-flight are preserved,
        // and track in-memory so a transient SQLite error can never loop infinitely.
        processedUrisThisRun.add(file.uri);
        const latestQueue = await readBatchQueue();
        const nextRemaining = latestQueue.filter((f) => f.uri !== file.uri);
        await writeSetting(
          KEY_BATCH_QUEUE,
          nextRemaining.length > 0 ? JSON.stringify(nextRemaining) : null
        );
        batchLoopLastActivityAt = Date.now();
        await yieldToUi();
      }

      if (cancelled) {
        await writeSetting(KEY_BATCH_QUEUE, null);
      }

      // If this run was superseded by cancelBatchImport() or a newer run, exit quietly
      if (batchRunGeneration !== myGen) {
        return { imported: importedCount, lastBookId };
      }

      if (importedCount === 0) {
        if (cancelled) {
          set({ batchSummary: 'Import stopped before any books were saved.' });
        } else if (skippedDupes > 0 && failedCount === 0) {
          set({
            batchSummary: `All ${skippedDupes} selected file${skippedDupes === 1 ? ' is' : 's are'} already in your Library.`,
            ...(lastDuplicateWork
              ? {
                  lastImportedWork: {
                    bookId: lastDuplicateWork.bookId,
                    title: lastDuplicateWork.title,
                    ocrRequired: lastDuplicateWork.ocrRequired,
                    alreadyInLibrary: true,
                    timestamp: Date.now(),
                  },
                }
              : {}),
          });
        } else {
          set({
            batchError:
              errorSamples.length > 0
                ? `Could not import selected files (${errorSamples.join('; ')}).`
                : 'No new readable passages were found in the selected files.',
          });
        }
      } else {
        const autoEmbed = await isAutoEmbedEnabled();
        const embedderReady =
          isOpenRouterEnabledForFeature('embeddings', 'books') ||
          isEmbeddingReady() ||
          useOfflineEngineStore.getState().groups.embedder.ready;
        const parts = [
          `Loaded ${importedCount} book${importedCount === 1 ? '' : 's'} into Library`,
        ];
        if (skippedDupes > 0) parts.push(`${skippedDupes} already in Library`);
        if (failedCount > 0) parts.push(`${failedCount} failed`);
        if (cancelled) parts.push('stopped early');
        if (autoEmbed && embedderReady) {
          parts.push('embedding separately in background');
        }
        set({
          batchSummary: parts.join(' · ') + '.',
          batchError: errorSamples.length > 0 ? errorSamples.join(' · ') : null,
        });
      }

      return { imported: importedCount, lastBookId };
    } finally {
      if (batchRunGeneration === myGen) {
        batchLoopRunning = false;
        batchLoopLastActivityAt = 0;
        batchCancelFlag = false;
        set({
          batchImporting: false,
          batchProgress: null,
        });
        // Kick off Stage 2 embedding BEFORE releasing Stage 1 keep-alive so Android's
        // dataSync foreground service transitions seamlessly without stopping if the
        // user already left the app during Stage 1.
        const embedPromise = get().processEmbeddingQueue();
        setTimeout(() => {
          void releaseBackgroundTask('personal_import');
        }, 300);
        void embedPromise;
      }
    }
  },

  async resumeBackgroundWork() {
    // 0. Recover from any stale/deadlocked in-memory lock (e.g. OS froze a background
    //    socket or native I/O call before the user reopened the app).
    if (batchLoopRunning && Date.now() - batchLoopLastActivityAt > STALE_BATCH_LOCK_MS) {
      batchRunGeneration++;
      batchLoopRunning = false;
      batchLoopLastActivityAt = 0;
      set({ batchImporting: false, batchProgress: null });
      void releaseBackgroundTask('personal_import');
    }
    if (embeddingLoopRunning && Date.now() - embeddingLoopLastActivityAt > STALE_EMBED_LOCK_MS) {
      embeddingRunGeneration++;
      embeddingAbortController?.abort();
      embeddingAbortController = null;
      embeddingLoopRunning = false;
      embeddingLoopLastActivityAt = 0;
      set({ embeddingActiveBookId: null, embeddingProgress: null });
      void releaseBackgroundTask('personal_embed');
    }

    // 1. Resume any interrupted personal batch import queue
    if (!batchLoopRunning) {
      const queued = await readBatchQueue();
      if (queued.length > 0) {
        void get().startBatchImport(queued);
        return; // startBatchImport triggers processEmbeddingQueue when done
      }
    }

    // 2. Resume any pending/interrupted book embeddings when auto-embed is on
    // (unless the user explicitly tapped Pause).
    if (!batchLoopRunning && !get().embeddingPaused && (await isAutoEmbedEnabled())) {
      const works = await getPersonalWorks();
      const hasPending = works.some(
        (w) =>
          w.totalChunks > 0 &&
          !w.ocrRequired &&
          (w.embeddingStatus === 'pending' ||
            w.embeddingStatus === 'embedding' ||
            (w.embeddingStatus === 'error' && !sessionRetriedErrorBooks.has(w.bookId)))
      );
      if (hasPending) {
        void get().processEmbeddingQueue({ retryErrors: true });
      }
    }
  },

  async importPastedText(rawText, format, meta) {
    await ensurePersonalDirs();
    const safeName = `${(meta.title.trim() || 'personal-note').replace(/[^a-zA-Z0-9_-]+/g, '_')}.${format}`;
    const encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
    const rawBytes = encoder
      ? encoder.encode(rawText)
      : Uint8Array.from(rawText.split('').map((c) => c.charCodeAt(0) & 0xff));
    const fileHash = computeContentFingerprint(rawBytes);
    const contentSha256 = sha256Hex(rawBytes);
    const extraction = extractDocumentFromBytes(rawBytes, safeName, format);
    const processed = processPersonalDocument(extraction);

    const bookId = makePersonalBookId(meta.title || safeName);
    const localFilePath = `${PERSONAL_FILES_DIR}${bookId}.${format}`;
    try {
      await FileSystem.writeAsStringAsync(localFilePath, rawText, {
        encoding: FileSystem.EncodingType.UTF8,
      });
    } catch {
      // non-fatal
    }

    const coverUri =
      meta.coverUri !== undefined
        ? meta.coverUri
        : await persistExtractedCover(bookId, processed.coverImage);

    const saved = await savePersonalWork({
      bookId,
      title: meta.title.trim() || processed.suggestedTitle,
      author: meta.author.trim(),
      era: meta.era.trim() || 'Personal',
      collection: meta.collection.trim() || 'Personal Library',
      tags: meta.tags,
      notes: meta.notes.trim(),
      sourceFormat: format,
      sourceFilename: safeName,
      localFilePath,
      fileSizeBytes: rawBytes.byteLength,
      fileHash,
      contentSha256,
      sourceOrigin: 'paste',
      syncStatus: 'ready',
      includeInResonance: meta.includeInResonance,
      ocrRequired: false,
      warnings: processed.warnings,
      chunks: processed.chunks,
      coverUri: coverUri ?? null,
      coverColor: meta.coverColor ?? null,
    });

    clearLibraryVectors();
    await get().refreshWorks();
    notifyDurableDataChanged('personal_library');
    void get().processEmbeddingQueue();
    return saved;
  },

  async updateMetadata(bookId, patch) {
    const updated = await updatePersonalWorkMetadata(bookId, patch);
    if (updated) {
      clearLibraryVectors();
      await get().refreshWorks();
      notifyDurableDataChanged('personal_library');
    }
    return updated;
  },

  async removeWork(bookId) {
    const ok = await deletePersonalWork(bookId);
    if (ok) {
      set((s) => ({
        pickedFiles: s.pickedFiles.map((f) =>
          f.alreadyImportedBookId === bookId ? { ...f, alreadyImportedBookId: null } : f
        ),
        discoveredFiles: s.discoveredFiles.map((f) =>
          f.alreadyImportedBookId === bookId ? { ...f, alreadyImportedBookId: null } : f
        ),
      }));
      clearLibraryVectors();
      await get().refreshWorks();
      notifyDurableDataChanged('personal_library');
    }
    return ok;
  },

  async reembedWork(bookId) {
    sessionRetriedErrorBooks.delete(bookId);
    await clearPersonalWorkVectors(bookId);
    clearLibraryVectors();
    await get().refreshWorks();
    void get().processEmbeddingQueue({ force: true, retryErrors: true });
  },

  pauseEmbeddingQueue() {
    embeddingPauseFlag = true;
    embeddingRunGeneration++;
    embeddingAbortController?.abort();
    embeddingAbortController = null;
    embeddingLoopRunning = false;
    embeddingLoopLastActivityAt = 0;
    void releaseBackgroundTask('personal_embed');
    set((s) => ({
      embeddingPaused: true,
      embeddingActiveBookId: null,
      embeddingProgress:
        s.embeddingProgress?.phase === 'error' ? s.embeddingProgress : null,
    }));
  },

  clearEmbeddingError() {
    set((s) => ({
      embeddingProgress:
        s.embeddingProgress?.phase === 'error' ? null : s.embeddingProgress,
    }));
  },

  async processEmbeddingQueue(options) {
    const force = options?.force === true;
    const retryErrors = options?.retryErrors === true;

    if (!force && !(await isAutoEmbedEnabled())) {
      return;
    }

    // Never collide with an active batch file import unless forced; batch finish auto-triggers us.
    if (!force && batchLoopRunning) {
      return;
    }

    if (embeddingLoopRunning) {
      if (Date.now() - embeddingLoopLastActivityAt > STALE_EMBED_LOCK_MS) {
        embeddingRunGeneration++;
        embeddingAbortController?.abort();
        embeddingAbortController = null;
        embeddingLoopRunning = false;
      } else {
        // Do NOT drop newly added books when a pass is already running or unwinding a pause.
        embeddingRescanRequested = true;
        if (force) embeddingForceRequested = true;
        if (retryErrors) embeddingRetryErrorsRequested = true;
        embeddingPauseFlag = false;
        set({ embeddingPaused: false });
        return;
      }
    }

    const myEmbedGen = ++embeddingRunGeneration;
    const isEmbedStale = () => embeddingRunGeneration !== myEmbedGen || embeddingPauseFlag;
    const abortCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    embeddingAbortController = abortCtrl;
    embeddingLoopRunning = true;
    embeddingLoopLastActivityAt = Date.now();
    embeddingPauseFlag = false;
    embeddingRescanRequested = false;
    embeddingForceRequested = force;
    embeddingRetryErrorsRequested = retryErrors;
    set({ embeddingPaused: false });

    let endedWithError = false;
    let keepAliveAcquired = false;

    try {
      while (!isEmbedStale()) {
        embeddingLoopLastActivityAt = Date.now();
        const passForce = embeddingForceRequested;
        const passRetryErrors = embeddingRetryErrorsRequested;
        embeddingRescanRequested = false;
        embeddingForceRequested = false;
        embeddingRetryErrorsRequested = false;

        if (!passForce && !(await isAutoEmbedEnabled())) {
          break;
        }

        // Check pending works BEFORE loading the 411 MB model so idle passes do zero work
        // and active passes immediately display book title + queue size during model load.
        const works = await getPersonalWorks();
        const pending = works.filter((w) => {
          if (w.totalChunks <= 0 || w.ocrRequired) return false;
          if (w.embeddingStatus === 'pending' || w.embeddingStatus === 'embedding') {
            return true;
          }
          if (w.embeddingStatus === 'error' && passRetryErrors) {
            return passForce || !sessionRetriedErrorBooks.has(w.bookId);
          }
          return false;
        });

        if (pending.length === 0) {
          if (embeddingRescanRequested) continue;
          break;
        }

        const openRouterBooksEnabled = isOpenRouterEnabledForFeature('embeddings', 'books');
        const activeBookModelId = getActiveEmbeddingModelId('books');

        // Ensure embedding backend is ready (OpenRouter cloud OR local Voyage-4-Nano ONNX)
        if (!openRouterBooksEnabled && !isEmbeddingReady()) {
          const engineState = useOfflineEngineStore.getState();
          const embedderDownloaded =
            engineState.phase === 'ready' || engineState.groups.embedder.ready;

          if (!embedderDownloaded && !passForce) {
            break;
          }

          if (!keepAliveAcquired) {
            keepAliveAcquired = true;
            await acquireBackgroundTask('personal_embed', {
              title: `Preparing embedder · ${pending[0].title}`,
              text: 'Loading Voyage-4-Nano in background…',
              progress: 0,
              max: 0,
            });
          }

          set({
            embeddingActiveBookId: pending[0].bookId,
            embeddingProgress: {
              phase: 'loading_model',
              bookId: pending[0].bookId,
              bookTitle: pending[0].title,
              queueIndex: 1,
              queueTotal: pending.length,
              embeddedChunks: pending[0].embeddedChunks,
              totalChunks: pending[0].totalChunks,
              error: null,
            },
          });
          await yieldToUi(16);

          const ok = await ensureEmbeddingReady('books');
          if (!ok) {
            const errMsg =
              getLastEmbeddingError() ??
              'Could not initialize the on-device Voyage-4-Nano embedder.';
            endedWithError = true;
            set({
              embeddingProgress: {
                phase: 'error',
                bookId: pending[0].bookId,
                bookTitle: pending[0].title,
                queueIndex: 1,
                queueTotal: pending.length,
                embeddedChunks: pending[0].embeddedChunks,
                totalChunks: pending[0].totalChunks,
                error: errMsg,
              },
            });
            break;
          }
        }

        if (!keepAliveAcquired) {
          keepAliveAcquired = true;
          await acquireBackgroundTask('personal_embed', {
            title: `Embedding "${pending[0].title}"`,
            text:
              pending.length > 1
                ? `Book 1 of ${pending.length} · running in background`
                : 'Embedding passages in background…',
            progress: pending[0].embeddedChunks,
            max: Math.max(1, pending[0].totalChunks),
          });
        }

        for (let wIdx = 0; wIdx < pending.length; wIdx++) {
          const work = pending[wIdx];
          if (isEmbedStale()) break;

          if (work.embeddingStatus === 'error') {
            sessionRetriedErrorBooks.add(work.bookId);
          }

          set({ embeddingActiveBookId: work.bookId });
          const {
            unembedded: remainingPassages,
            embeddedCount: initialEmbedded,
            totalCount: totalPassages,
          } = await getUnembeddedPassagesForBook(work.bookId, activeBookModelId);

          let embedded = initialEmbedded;
          let failed = false;
          let interrupted = false;
          let lastNotifyAt = 0;

          const patchWorkInStore = (patch: Partial<PersonalWorkMetadata>) => {
            set((s) => ({
              works: s.works.map((w) =>
                w.bookId === work.bookId ? { ...w, ...patch, updatedAt: Date.now() } : w
              ),
            }));
          };

          set({
            embeddingProgress: {
              phase: 'embedding',
              bookId: work.bookId,
              bookTitle: work.title,
              queueIndex: wIdx + 1,
              queueTotal: pending.length,
              embeddedChunks: embedded,
              totalChunks: totalPassages,
              error: null,
            },
          });
          updateBackgroundTask('personal_embed', {
            title: `Embedding "${work.title}"`,
            text: `${embedded}/${totalPassages} passages${
              pending.length > 1 ? ` · Book ${wIdx + 1}/${pending.length}` : ''
            }`,
            progress: embedded,
            max: Math.max(1, totalPassages),
          });
          lastNotifyAt = Date.now();

          await updatePersonalEmbeddingState(work.bookId, {
            status: 'embedding',
            embeddedChunks: embedded,
            totalChunks: totalPassages,
            modelId: activeBookModelId,
            error: null,
          });
          patchWorkInStore({
            embeddingStatus: 'embedding',
            embeddedChunks: embedded,
            totalChunks: totalPassages,
            embeddingModel: activeBookModelId,
            lastError: null,
          });

          const batchSize = openRouterBooksEnabled ? 32 : 1;
          const localVecBuffer: Array<{
            passageId: number;
            dim: number;
            scale: number;
            quantized: Int8Array;
          }> = [];
          let localBufferedModelId = activeBookModelId;

          const flushLocalBuffer = async () => {
            if (localVecBuffer.length === 0) return;
            const toWrite = localVecBuffer.splice(0, localVecBuffer.length);
            await savePassageVectorsBatchInt8(work.bookId, localBufferedModelId, toWrite);
          };

          for (let i = 0; i < remainingPassages.length; i += batchSize) {
            if (isEmbedStale()) break;
            embeddingLoopLastActivityAt = Date.now();
            const batch = remainingPassages.slice(i, i + batchSize);
            await yieldToUi();
            if (isEmbedStale()) break;
            if (!openRouterBooksEnabled) {
              const quietMs = getQuietWindowRemainingMs();
              if (quietMs > 0) {
                await new Promise((r) => setTimeout(r, Math.min(quietMs, 1200)));
                if (isEmbedStale()) break;
              }
            }

            const batchInput = batch.map((p) => ({
              text: p.text,
              titleContext: [work.title, work.author, p.division]
                .filter(Boolean)
                .join(' — '),
            }));

            let usedModelId = openRouterBooksEnabled
              ? activeBookModelId
              : DEFAULT_LOCAL_EMBEDDING_MODEL;
            let vectors: Array<Float32Array | null> = [];
            let batchFailed = false;

            // Automatic transient retry (e.g. Wi-Fi <-> 5G switch or momentary 429/502)
            // so background embedding keeps going without pausing on single network hiccups.
            const maxAttempts = openRouterBooksEnabled ? 3 : 2;
            for (let attempt = 0; attempt < maxAttempts; attempt++) {
              if (isEmbedStale()) break;
              try {
                if (openRouterBooksEnabled) {
                  const res = await embedPassagesBatch(batchInput, 'books', {
                    signal: abortCtrl?.signal,
                  });
                  usedModelId = res.modelId;
                  vectors = res.vectors;
                } else {
                  usedModelId = DEFAULT_LOCAL_EMBEDDING_MODEL;
                  vectors = [
                    await embedPassage(batchInput[0].text, batchInput[0].titleContext, 'books'),
                  ];
                }
              } catch {
                vectors = [];
              }

              const hasAllVectors =
                vectors.length >= batch.length &&
                batch.every((_, idx) => {
                  const v = vectors[idx];
                  return v !== null && v !== undefined && v.length > 0;
                });

              if (hasAllVectors) {
                batchFailed = false;
                break;
              }

              batchFailed = true;
              // Never retry if user paused, credits are exhausted, or local ONNX unloaded
              if (
                isEmbedStale() ||
                (openRouterBooksEnabled && useOpenRouterStore.getState().creditsExhausted) ||
                (!openRouterBooksEnabled && !isEmbeddingReady())
              ) {
                break;
              }
              if (attempt + 1 < maxAttempts) {
                const backoffMs = 1500 * Math.pow(2, attempt);
                await new Promise((r) => setTimeout(r, backoffMs));
              }
            }

            if (isEmbedStale()) break;
            embeddingLoopLastActivityAt = Date.now();

            if (!batchFailed) {
              const items: Array<{
                passageId: number;
                dim: number;
                scale: number;
                quantized: Int8Array;
              }> = [];
              for (let j = 0; j < batch.length; j++) {
                const vec = vectors[j];
                if (!vec || vec.length === 0) {
                  batchFailed = true;
                  break;
                }
                const { quantized, scale } = quantizeVectorInt8(vec, vec.length);
                items.push({
                  passageId: batch[j].id,
                  dim: vec.length,
                  scale,
                  quantized,
                });
              }
              if (!batchFailed && items.length > 0) {
                if (openRouterBooksEnabled) {
                  await savePassageVectorsBatchInt8(work.bookId, usedModelId, items);
                } else {
                  localBufferedModelId = usedModelId;
                  for (const item of items) localVecBuffer.push(item);
                  if (localVecBuffer.length >= 16) {
                    await flushLocalBuffer();
                  }
                }
                embedded += items.length;
              }
            }

            if (batchFailed) {
              if (!openRouterBooksEnabled && !isEmbeddingReady()) {
                interrupted = true;
              } else {
                failed = true;
              }
              break;
            }

            const pct = Math.min(
              100,
              Math.round((embedded / Math.max(1, totalPassages)) * 100)
            );

            set({
              embeddingProgress: {
                phase: 'embedding',
                bookId: work.bookId,
                bookTitle: work.title,
                queueIndex: wIdx + 1,
                queueTotal: pending.length,
                embeddedChunks: embedded,
                totalChunks: totalPassages,
                error: null,
              },
            });

            const now = Date.now();
            if (
              now - lastNotifyAt >= 250 ||
              embedded === 1 ||
              embedded === totalPassages
            ) {
              lastNotifyAt = now;
              updateBackgroundTask('personal_embed', {
                title: `Embedding "${work.title}"`,
                text: `${embedded}/${totalPassages} passages (${pct}%)${
                  pending.length > 1 ? ` · Book ${wIdx + 1}/${pending.length}` : ''
                }`,
                progress: embedded,
                max: Math.max(1, totalPassages),
              });
            }

            if (
              openRouterBooksEnabled ||
              embedded === 1 ||
              embedded % 16 === 0 ||
              embedded === totalPassages
            ) {
              await flushLocalBuffer();
              await updatePersonalEmbeddingState(work.bookId, {
                status: 'embedding',
                embeddedChunks: embedded,
                totalChunks: totalPassages,
                modelId: usedModelId,
              });
              patchWorkInStore({
                embeddingStatus: 'embedding',
                embeddedChunks: embedded,
                totalChunks: totalPassages,
                embeddingModel: usedModelId,
              });
            }
          }

          await flushLocalBuffer();

          if (isEmbedStale() || interrupted) {
            await updatePersonalEmbeddingState(work.bookId, {
              status: 'pending',
              embeddedChunks: embedded,
              totalChunks: totalPassages,
              modelId: activeBookModelId,
            });
            patchWorkInStore({
              embeddingStatus: 'pending',
              embeddedChunks: embedded,
              totalChunks: totalPassages,
              embeddingModel: activeBookModelId,
            });
            await get().refreshWorks();
            break;
          }

          if (failed) {
            const errMsg =
              getLastEmbeddingError() ??
              'Embedding paused before finishing. Tap Retry to resume.';
            endedWithError = true;
            await updatePersonalEmbeddingState(work.bookId, {
              status: 'error',
              embeddedChunks: embedded,
              totalChunks: totalPassages,
              modelId: activeBookModelId,
              error: errMsg,
            });
            patchWorkInStore({
              embeddingStatus: 'error',
              embeddedChunks: embedded,
              totalChunks: totalPassages,
              embeddingModel: activeBookModelId,
              lastError: errMsg,
            });
            set({
              embeddingProgress: {
                phase: 'error',
                bookId: work.bookId,
                bookTitle: work.title,
                queueIndex: wIdx + 1,
                queueTotal: pending.length,
                embeddedChunks: embedded,
                totalChunks: totalPassages,
                error: errMsg,
              },
            });
          } else {
            sessionRetriedErrorBooks.delete(work.bookId);
            await updatePersonalEmbeddingState(work.bookId, {
              status: 'ready',
              embeddedChunks: totalPassages,
              totalChunks: totalPassages,
              modelId: activeBookModelId,
              error: null,
            });
            patchWorkInStore({
              embeddingStatus: 'ready',
              embeddedChunks: totalPassages,
              totalChunks: totalPassages,
              embeddingModel: activeBookModelId,
              lastError: null,
            });
            clearLibraryVectors();
          }
          await get().refreshWorks();
        }
      }
    } catch (err) {
      if (isEmbedStale()) {
        return;
      }
      const errMsg = err instanceof Error ? err.message : String(err);
      endedWithError = true;
      set({
        embeddingProgress: {
          phase: 'error',
          bookId: null,
          bookTitle: null,
          queueIndex: 0,
          queueTotal: 0,
          embeddedChunks: 0,
          totalChunks: 0,
          error: `Embedding failed: ${errMsg}`,
        },
      });
    } finally {
      if (embeddingRunGeneration === myEmbedGen) {
        embeddingLoopRunning = false;
        embeddingLoopLastActivityAt = 0;
        if (embeddingAbortController === abortCtrl) {
          embeddingAbortController = null;
        }
        embeddingRescanRequested = false;
        embeddingForceRequested = false;
        embeddingRetryErrorsRequested = false;
        if (keepAliveAcquired) {
          void releaseBackgroundTask('personal_embed');
        }
        set((s) => ({
          embeddingActiveBookId: null,
          embeddingProgress: endedWithError ? s.embeddingProgress : null,
        }));
      }
    }
  },
}));
