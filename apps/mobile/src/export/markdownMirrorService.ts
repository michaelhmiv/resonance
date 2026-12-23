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
  buildMarkdownVaultFiles,
  bytesToBase64,
  type MarkdownVaultFile,
} from '@resonance/core';
import { getDatabase } from '../db/database';
import {
  collectLocalDurableState,
  loadBookTitleLookup,
} from '../backup/backupSerializer';
import {
  getGoogleDriveAccessToken,
  requestGoogleDriveFileMirrorScope,
} from '../backup/providers/googleDriveAuth';
import {
  getSafTreeDisplayNameNative,
  writeTextFilesToSafTreeNative,
} from '../personal/safScanner';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3/files';
const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';
const DRIVE_ROOT_FOLDER_NAME = 'Resonance';

const KEYS = {
  localFolderUri: 'md_mirror_local_folder_uri',
  localFolderLabel: 'md_mirror_local_folder_label',
  localHashesJson: 'md_mirror_local_hashes_v1',
  driveEnabled: 'md_mirror_drive_enabled',
  driveFoldersJson: 'md_mirror_drive_folders_v1',
  driveFilesJson: 'md_mirror_drive_files_v1',
  lastSyncedAt: 'md_mirror_last_synced_at',
  dirty: 'md_mirror_dirty',
} as const;

const MIRROR_DEBOUNCE_MS = 10_000;
const MIRROR_THROTTLE_MS = 2 * 60 * 1000;
const STARTUP_MIRROR_DELAY_MS = 3_000;

const utf8Encoder = new TextEncoder();

function yieldToUi(ms = 16): Promise<void> {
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

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let mirrorInFlight = false;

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

// ── Local / SAF Folder Incremental Mirror ───────────────────────────────────

async function syncChangedFilesToLocalFolder(
  folderUri: string,
  allFiles: MarkdownVaultFile[]
): Promise<{ written: number; permissionLost: boolean }> {
  const prevHashes = safeParseJson<Record<string, string>>(
    await readKey(KEYS.localHashesJson),
    {}
  );
  const changed = allFiles.filter((f) => prevHashes[f.relativePath] !== f.sha256);
  if (changed.length === 0) {
    return { written: 0, permissionLost: false };
  }

  // Android SAF `content://` tree URI -> native in-place overwrite (zero `file (1).md` dupes!)
  if (folderUri.startsWith('content://')) {
    const nativeRes = await writeTextFilesToSafTreeNative(
      folderUri,
      changed.map((f) => ({
        relativePath: f.relativePath,
        content: f.content,
        mimeType: 'text/markdown',
      }))
    );
    if (!nativeRes) {
      throw new Error('Native folder mirror is unavailable in this build.');
    }
    if (nativeRes.permissionLost) {
      return { written: nativeRes.written, permissionLost: true };
    }
    if (nativeRes.failed > 0 && nativeRes.written === 0) {
      throw new Error(nativeRes.error || 'Could not write Markdown files to folder.');
    }
    if (nativeRes.failed === 0) {
      const nextHashes = { ...prevHashes };
      for (const f of changed) nextHashes[f.relativePath] = f.sha256;
      persistKey(KEYS.localHashesJson, JSON.stringify(nextHashes));
    }
    return { written: nativeRes.written, permissionLost: false };
  }

  // iOS / standard `file://` directory path
  const base = folderUri.endsWith('/') ? folderUri : `${folderUri}/`;
  let written = 0;
  const nextHashes = { ...prevHashes };
  for (let i = 0; i < changed.length; i++) {
    if (i > 0 && i % 4 === 0) {
      await yieldToUi(16);
    }
    const f = changed[i];
    const dest = `${base}${f.relativePath}`;
    const parentDir = dest.slice(0, dest.lastIndexOf('/') + 1);
    if (parentDir) {
      const info = await FileSystem.getInfoAsync(parentDir);
      if (!info.exists) {
        await FileSystem.makeDirectoryAsync(parentDir, { intermediates: true });
      }
    }
    await FileSystem.writeAsStringAsync(dest, f.content, {
      encoding: FileSystem.EncodingType.UTF8,
    });
    nextHashes[f.relativePath] = f.sha256;
    written += 1;
  }
  persistKey(KEYS.localHashesJson, JSON.stringify(nextHashes));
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
  allFiles: MarkdownVaultFile[]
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

  const changed = allFiles.filter(
    (f) => !fileCache[f.relativePath] || fileCache[f.relativePath].sha256 !== f.sha256
  );
  if (changed.length === 0) {
    return { written: 0, skippedOffline: false };
  }

  const ensureDriveFolderPath = async (relDir: string): Promise<string> => {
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
  };

  let written = 0;
  try {
    for (const f of changed) {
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
          // Cached file or parent folder was deleted by user in Drive — recreate cleanly!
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
    }
  } finally {
    if (written > 0 || Object.keys(folderCache).length > 0) {
      persistKey(KEYS.driveFoldersJson, JSON.stringify(folderCache));
      persistKey(KEYS.driveFilesJson, JSON.stringify(fileCache));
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
    const [
      localFolderUri,
      savedLabel,
      rawDriveEnabled,
      rawLastSynced,
      rawDirty,
    ] = await Promise.all([
      readKey(KEYS.localFolderUri),
      readKey(KEYS.localFolderLabel),
      readKey(KEYS.driveEnabled),
      readKey(KEYS.lastSyncedAt),
      readKey(KEYS.dirty),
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
      persistKey(KEYS.localFolderUri, dir.uri);
      persistKey(KEYS.localFolderLabel, label);
      persistKey(KEYS.localHashesJson, null); // Fresh folder -> write full vault once
      persistKey(KEYS.dirty, 'true');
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
    persistKey(KEYS.localFolderUri, null);
    persistKey(KEYS.localFolderLabel, null);
    persistKey(KEYS.localHashesJson, null);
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
      persistKey(KEYS.driveEnabled, 'true');
      persistKey(KEYS.dirty, 'true');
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
    if (
      !options.force &&
      state.lastSyncedAt &&
      Date.now() - state.lastSyncedAt < MIRROR_THROTTLE_MS
    ) {
      return;
    }
    await get().syncNow().catch(() => {});
  },

  async syncNow() {
    if (mirrorInFlight) return { writtenLocal: 0, writtenDrive: 0 };
    const state = get();
    if (!state.localFolderUri && !state.driveMirrorEnabled) {
      return { writtenLocal: 0, writtenDrive: 0 };
    }

    mirrorInFlight = true;
    set({ status: 'syncing', lastError: null });
    try {
      const [collected, bookLookup] = await Promise.all([
        collectLocalDurableState({
          includePersonalFiles: false,
          includeDiaryMedia: false,
          excludeGoogleDriveSyncedBooks: true,
        }),
        loadBookTitleLookup(),
      ]);

      await yieldToUi(16);

      const vault = buildMarkdownVaultFiles(collected.state, {
        includeMediaLinks: false,
        bookLookup,
      });

      await yieldToUi(16);

      let writtenLocal = 0;
      let writtenDrive = 0;
      let skippedDriveOffline = false;
      let localPermissionLost = false;
      const errors: string[] = [];

      if (state.localFolderUri) {
        try {
          const res = await syncChangedFilesToLocalFolder(
            state.localFolderUri,
            vault.files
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
          const res = await syncChangedFilesToGoogleDrive(vault.files);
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
      if (fullySynced) {
        persistKey(KEYS.lastSyncedAt, String(now));
        persistKey(KEYS.dirty, 'false');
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
