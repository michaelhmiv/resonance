/**
 * Backup & Sync Zustand Store + Debounced Auto-Backup Coordinator (Q17, Q18).
 *
 * Preferences are stored in `app_settings` under non-portable `backup_*` keys
 * (strictly excluded from PORTABLE_SETTINGS_ALLOWLIST).
 *
 * Quiet UX posture (Q18):
 *  - Zero banners when offline (changes queue quietly).
 *  - Active large transfers surface in `BackgroundActivityBar`.
 *  - Persistent auth/quota failures track `firstConsecutiveErrorAt` and expose
 *    `shouldShowErrorBadge` only after 48 hours (`BACKUP_ERROR_BADGE_THRESHOLD_MS`).
 */

import { InteractionManager } from 'react-native';
import { scheduleQuietWork } from '../utils/foregroundScheduler';
import { create } from 'zustand';
import { BACKUP_ERROR_BADGE_THRESHOLD_MS } from '@resonance/core/backup-types';
import type { DriveRemoteManifest, RestoreSummary } from '@resonance/core/backup-types';
import { getDatabase } from '../db/database';
import type { LocalSafetySnapshot } from './snapshotManager';

const KEYS = {
  autoBackupEnabled: 'backup_auto_enabled',
  includePersonalFiles: 'backup_include_personal_files',
  includeDiaryMedia: 'backup_include_diary_media',
  wifiOnlyBlobs: 'backup_wifi_only_blobs',
  encryptionEnabled: 'backup_encryption_enabled',
  lastBackupAt: 'backup_last_backup_at',
  dirty: 'backup_dirty',
  firstErrorAt: 'backup_first_error_at',
  lastErrorKind: 'backup_last_error_kind',
  lastErrorMessage: 'backup_last_error_message',
} as const;

/** Minimum gap between automatic debounced backups (5 minutes; Q17). */
const AUTO_BACKUP_THROTTLE_MS = 5 * 60 * 1000;
const AUTO_BACKUP_DEBOUNCE_MS = 8_000;
const STARTUP_CATCHUP_DELAY_MS = 4_000;

export type BackupStatus = 'idle' | 'backing_up' | 'restoring' | 'error';

export interface BackupProgressState {
  stage: string;
  current: number;
  total: number;
}

export interface BackupStoreState {
  loaded: boolean;
  status: BackupStatus;
  progress: BackupProgressState | null;
  connectedEmail: string | null;
  autoBackupEnabled: boolean;
  includePersonalFiles: boolean;
  includeDiaryMedia: boolean;
  wifiOnlyBlobs: boolean;
  encryptionEnabled: boolean;
  hasConfiguredPassphrase: boolean;
  lastBackupAt: number | null;
  firstConsecutiveErrorAt: number | null;
  lastErrorKind: 'auth' | 'quota' | 'other' | null;
  lastErrorMessage: string | null;
  skippedBlobsForCellular: boolean;
  snapshots: LocalSafetySnapshot[];
  dirty: boolean;

  load: () => Promise<void>;
  refreshSnapshots: () => Promise<void>;
  connectGoogleDrive: () => Promise<string | null>;
  disconnectGoogleDrive: () => Promise<void>;
  setAutoBackupEnabled: (v: boolean) => void;
  setIncludePersonalFiles: (v: boolean) => void;
  setIncludeDiaryMedia: (v: boolean) => void;
  setWifiOnlyBlobs: (v: boolean) => void;
  enableEncryption: (passphrase: string) => Promise<{ recoveryKey: string }>;
  disableEncryption: () => Promise<void>;
  markDirtyAndScheduleAutoBackup: () => void;
  runAutoBackupIfDue: (options?: { force?: boolean }) => Promise<void>;
  backupNow: () => Promise<DriveRemoteManifest | null>;
  restoreFromDrive: (params: {
    secret?: string;
    applySettings: boolean;
  }) => Promise<RestoreSummary>;
  undoRestore: () => Promise<boolean>;
  shouldShowErrorBadge: () => boolean;
}

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let syncInFlight = false;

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

export const useBackupStore = create<BackupStoreState>((set, get) => ({
  loaded: false,
  status: 'idle',
  progress: null,
  connectedEmail: null,
  autoBackupEnabled: false,
  includePersonalFiles: true, // Q3: default-on for local books (Wi-Fi only); Drive-synced books are never duplicated
  includeDiaryMedia: false, // Q2: opt-in toggle
  wifiOnlyBlobs: true, // Q17: Wi-Fi only for large blobs by default
  encryptionEnabled: false,
  hasConfiguredPassphrase: false,
  lastBackupAt: null,
  firstConsecutiveErrorAt: null,
  lastErrorKind: null,
  lastErrorMessage: null,
  skippedBlobsForCellular: false,
  snapshots: [],
  dirty: false,

  async load() {
    const db = getDatabase();
    const map = new Map<string, string>();
    if (db) {
      try {
        const rows = await db.getAllAsync<{ key: string; value: string }>(
          `SELECT key, value FROM app_settings WHERE key LIKE 'backup_%';`
        );
        for (const r of rows) map.set(r.key, r.value);
      } catch {
        // ignore
      }
    }

    const [account, encMaterial, snapshots] = await Promise.all([
      import('./providers/googleDriveProvider')
        .then(({ googleDriveProvider }) => googleDriveProvider.getConnectedAccount())
        .catch(() => null),
      import('./backupCryptoStore').then(({ loadConfiguredEncryption }) =>
        loadConfiguredEncryption()
      ),
      import('./snapshotManager').then(({ listPreRestoreSnapshots }) =>
        listPreRestoreSnapshots()
      ),
    ]);

    const parseBool = (k: string, fallback: boolean) => {
      const v = map.get(k);
      return v === undefined ? fallback : v === 'true';
    };
    const parseNum = (k: string) => {
      const v = map.get(k);
      if (!v) return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };

    const errKindRaw = map.get(KEYS.lastErrorKind);
    const lastErrorKind =
      errKindRaw === 'auth' || errKindRaw === 'quota' || errKindRaw === 'other'
        ? errKindRaw
        : null;

    const loadedDirty = parseBool(KEYS.dirty, false);
    const loadedAuto = parseBool(KEYS.autoBackupEnabled, false);
    const loadedEmail = account?.email ?? null;

    set({
      loaded: true,
      connectedEmail: loadedEmail,
      autoBackupEnabled: loadedAuto,
      includePersonalFiles: parseBool(KEYS.includePersonalFiles, true),
      includeDiaryMedia: parseBool(KEYS.includeDiaryMedia, false),
      wifiOnlyBlobs: parseBool(KEYS.wifiOnlyBlobs, true),
      encryptionEnabled: parseBool(KEYS.encryptionEnabled, false) && Boolean(encMaterial),
      hasConfiguredPassphrase: Boolean(encMaterial),
      lastBackupAt: parseNum(KEYS.lastBackupAt),
      dirty: loadedDirty,
      firstConsecutiveErrorAt: parseNum(KEYS.firstErrorAt),
      lastErrorKind,
      lastErrorMessage: map.get(KEYS.lastErrorMessage) ?? null,
      snapshots,
    });

    // If edits were queued before the last app restart/kill, defer catch-up until
    // first-paint interactions settle so cold boot never contends with SQLite.
    if (loadedDirty && loadedAuto && loadedEmail) {
      InteractionManager.runAfterInteractions(() => {
        setTimeout(() => {
          void get().runAutoBackupIfDue();
        }, STARTUP_CATCHUP_DELAY_MS);
      });
    }
  },

  async refreshSnapshots() {
    const { listPreRestoreSnapshots } = await import('./snapshotManager');
    const snapshots = await listPreRestoreSnapshots();
    set({ snapshots });
  },

  async connectGoogleDrive() {
    const { googleDriveProvider } = await import('./providers/googleDriveProvider');
    const account = await googleDriveProvider.connect();
    persistKey(KEYS.autoBackupEnabled, 'true');
    persistKey(KEYS.dirty, 'true');
    persistKey(KEYS.firstErrorAt, null);
    persistKey(KEYS.lastErrorKind, null);
    persistKey(KEYS.lastErrorMessage, null);
    set({
      connectedEmail: account.email ?? 'Google Account',
      autoBackupEnabled: true,
      dirty: true,
      firstConsecutiveErrorAt: null,
      lastErrorKind: null,
      lastErrorMessage: null,
      status: 'idle',
    });
    return account.email;
  },

  async disconnectGoogleDrive() {
    const { googleDriveProvider } = await import('./providers/googleDriveProvider');
    await googleDriveProvider.disconnect();
    persistKey(KEYS.autoBackupEnabled, 'false');
    set({
      connectedEmail: null,
      autoBackupEnabled: false,
      status: 'idle',
      progress: null,
    });
  },

  setAutoBackupEnabled(v) {
    set({ autoBackupEnabled: v });
    persistKey(KEYS.autoBackupEnabled, v ? 'true' : 'false');
    if (v && get().dirty) {
      void get().runAutoBackupIfDue();
    }
  },

  setIncludePersonalFiles(v) {
    set({ includePersonalFiles: v });
    persistKey(KEYS.includePersonalFiles, v ? 'true' : 'false');
  },

  setIncludeDiaryMedia(v) {
    set({ includeDiaryMedia: v });
    persistKey(KEYS.includeDiaryMedia, v ? 'true' : 'false');
  },

  setWifiOnlyBlobs(v) {
    set({ wifiOnlyBlobs: v });
    persistKey(KEYS.wifiOnlyBlobs, v ? 'true' : 'false');
  },

  async enableEncryption(passphrase) {
    const { setupBackupEncryption } = await import('./backupCryptoStore');
    const { recoveryKey } = await setupBackupEncryption(passphrase);
    persistKey(KEYS.encryptionEnabled, 'true');
    set({ encryptionEnabled: true, hasConfiguredPassphrase: true });
    return { recoveryKey };
  },

  async disableEncryption() {
    const { clearConfiguredEncryption } = await import('./backupCryptoStore');
    await clearConfiguredEncryption();
    persistKey(KEYS.encryptionEnabled, 'false');
    set({ encryptionEnabled: false, hasConfiguredPassphrase: false });
  },

  markDirtyAndScheduleAutoBackup() {
    if (!get().dirty) {
      set({ dirty: true });
      persistKey(KEYS.dirty, 'true');
    }
    const state = get();
    if (!state.autoBackupEnabled || !state.connectedEmail) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      scheduleQuietWork(
        () => {
          void get().runAutoBackupIfDue();
        },
        0,
        {
          shouldDefer: () => {
            try {
              return Boolean(
                require('../personal/personalLibraryService').usePersonalLibraryStore.getState().batchImporting
              );
            } catch {
              return false;
            }
          },
        }
      );
    }, AUTO_BACKUP_DEBOUNCE_MS);
  },

  async runAutoBackupIfDue(options = {}) {
    const state = get();
    if (!state.autoBackupEnabled || !state.connectedEmail) return;
    if (!options.force && !state.dirty) return;
    if (
      !options.force &&
      state.lastBackupAt &&
      Date.now() - state.lastBackupAt < AUTO_BACKUP_THROTTLE_MS
    ) {
      return;
    }
    // Pause auto-backup cleanly if Drive quota was exceeded (Q19)
    if (!options.force && state.lastErrorKind === 'quota') return;
    await get().backupNow().catch(() => {});
  },

  async backupNow() {
    if (syncInFlight) return null;
    const state = get();
    if (!state.connectedEmail) {
      throw new Error('Connect a Google account first.');
    }

    syncInFlight = true;
    set({ status: 'backing_up', progress: { stage: 'Preparing backup', current: 0, total: 1 } });
    try {
      const { backupToGoogleDrive } = await import('./backupService');
      const res = await backupToGoogleDrive({
        includePersonalFiles: state.includePersonalFiles,
        includeDiaryMedia: state.includeDiaryMedia,
        wifiOnlyBlobs: state.wifiOnlyBlobs,
        encrypt: state.encryptionEnabled && state.hasConfiguredPassphrase,
        onProgress: (progress) => set({ progress }),
      });

      const now = Date.now();
      persistKey(KEYS.lastBackupAt, String(now));
      persistKey(KEYS.dirty, 'false');
      persistKey(KEYS.firstErrorAt, null);
      persistKey(KEYS.lastErrorKind, null);
      persistKey(KEYS.lastErrorMessage, null);

      set({
        status: 'idle',
        progress: null,
        lastBackupAt: now,
        firstConsecutiveErrorAt: null,
        lastErrorKind: null,
        lastErrorMessage: null,
        skippedBlobsForCellular: res.skippedBlobsForCellular,
        dirty: false,
      });
      return res.manifest;
    } catch (err) {
      const { DriveProviderError } = await import('./providers/googleDriveProvider');
      // Q18: Zero banners/errors recorded when merely offline; stay queued
      if (err instanceof DriveProviderError && err.code === 'NETWORK') {
        set({ status: 'idle', progress: null });
        return null;
      }

      const errKind: 'auth' | 'quota' | 'other' =
        err instanceof DriveProviderError
          ? err.code === 'AUTH_EXPIRED'
            ? 'auth'
            : err.code === 'QUOTA_EXCEEDED'
              ? 'quota'
              : 'other'
          : 'other';
      const msg = err instanceof Error ? err.message : 'Backup failed.';
      const firstErr = get().firstConsecutiveErrorAt ?? Date.now();

      persistKey(KEYS.firstErrorAt, String(firstErr));
      persistKey(KEYS.lastErrorKind, errKind);
      persistKey(KEYS.lastErrorMessage, msg);

      set({
        status: 'error',
        progress: null,
        firstConsecutiveErrorAt: firstErr,
        lastErrorKind: errKind,
        lastErrorMessage: msg,
      });
      throw err;
    } finally {
      syncInFlight = false;
    }
  },

  async restoreFromDrive(params) {
    if (syncInFlight) {
      throw new Error('Another backup or restore is already running.');
    }
    syncInFlight = true;
    set({ status: 'restoring', progress: { stage: 'Downloading backup', current: 0, total: 1 } });
    try {
      const [{ restoreFromGoogleDrive }, { listPreRestoreSnapshots }] = await Promise.all([
        import('./backupService'),
        import('./snapshotManager'),
      ]);
      const summary = await restoreFromGoogleDrive({
        secret: params.secret,
        applySettings: params.applySettings,
        lastSyncedAt: get().lastBackupAt,
        onProgress: (progress) => set({ progress }),
      });
      const snapshots = await listPreRestoreSnapshots();
      set({ status: 'idle', progress: null, snapshots });
      return summary;
    } catch (err) {
      set({ status: 'idle', progress: null });
      throw err;
    } finally {
      syncInFlight = false;
    }
  },

  async undoRestore() {
    const { listPreRestoreSnapshots, undoLastRestore } = await import('./snapshotManager');
    const ok = await undoLastRestore();
    const snapshots = await listPreRestoreSnapshots();
    set({ snapshots });
    return ok;
  },

  shouldShowErrorBadge() {
    const s = get();
    if (!s.firstConsecutiveErrorAt) return false;
    if (s.lastErrorKind !== 'auth' && s.lastErrorKind !== 'quota') return false;
    return Date.now() - s.firstConsecutiveErrorAt >= BACKUP_ERROR_BADGE_THRESHOLD_MS;
  },
}));
