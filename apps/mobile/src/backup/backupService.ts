/**
 * Backup & Restore Orchestrator (Manual `.resbackup` + Google Drive `appDataFolder`).
 *
 * Implements:
 *  - Q5: Automatic one-way Google Drive backup + manual ID-merging restore.
 *  - Q6/Q7: Non-destructive union-merge preserving same-ID prose conflicts.
 *  - Q10: Manual `.resbackup` export via OS share sheet, defaulting to configured
 *         E2EE passphrase if set (with explicit unencrypted option).
 *  - Q12: Mandatory state-only pre-restore safety snapshot before every restore.
 *  - Q16: Split Drive layout (state + content-addressed immutable blobs).
 *  - Q17: Small state JSON allowed on any network; large blobs Wi-Fi-only by default.
 */

import * as FileSystem from 'expo-file-system/legacy';
import { File as ExpoFile } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import * as Network from 'expo-network';
import Constants from 'expo-constants';
import {
  BACKUP_FORMAT_VERSION,
  assertSupportedBackupFormat,
  createEncryptionEnvelope,
  decryptBackupBytes,
  encryptBackupBytes,
  mergeDurableStateAsync,
  sha256Hex,
  unlockEncryptionEnvelope,
  type BackupDurableState,
  type BackupManifest,
  type DriveRemoteManifest,
  type RestoreSummary,
} from '@resonance/core';
import { getDatabase } from '../db/database';
import {
  applyMergedStateToDatabase,
  collectLocalDurableState,
  loadBookTitleLookup,
} from './backupSerializer';
import {
  BACKUPS_ROOT_DIR,
  ensureBackupsDir,
  inspectBackupArchiveFile,
  readAndExtractBackupArchiveFile,
  writeBackupArchiveFile,
} from './backupArchive';
import {
  loadConfiguredEncryption,
  saveUnlockedEncryption,
} from './backupCryptoStore';
import { createPreRestoreSnapshotWithState } from './snapshotManager';
import {
  DriveProviderError,
  googleDriveProvider,
} from './providers/googleDriveProvider';
import { PERSONAL_FILES_DIR } from '../personal/personalLibraryService';
import {
  acquireBackgroundTask,
  releaseBackgroundTask,
  updateBackgroundTask,
} from '../utils/backgroundKeepAlive';

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();
const DIARY_MEDIA_ROOT = `${FileSystem.documentDirectory ?? ''}diary_media/`;

export interface ManualExportResult {
  path: string;
  manifest: BackupManifest;
  sizeBytes: number;
  shared: boolean;
}

/**
 * Export a single self-contained `.resbackup` file and open the OS share sheet (Q10).
 * Reuses the user's configured E2EE passphrase by default if `encrypt: true` and no
 * custom passphrase is passed.
 */
export async function exportManualBackup(options: {
  includePersonalFiles: boolean;
  includeDiaryMedia: boolean;
  encrypt: boolean;
  customPassphrase?: string;
  excludeGoogleDriveSyncedBooks?: boolean;
}): Promise<ManualExportResult> {
  await ensureBackupsDir();

  let encryption: { dataKey: Uint8Array; header: NonNullable<BackupManifest['crypto']> } | null =
    null;
  if (options.encrypt) {
    if (options.customPassphrase?.trim()) {
      const env = createEncryptionEnvelope(options.customPassphrase.trim());
      encryption = { dataKey: env.dataKey, header: env.header };
    } else {
      const configured = await loadConfiguredEncryption();
      if (!configured) {
        throw new Error(
          'No backup passphrase configured. Set a passphrase or choose unencrypted export.'
        );
      }
      encryption = configured;
    }
  }

  const [collected, bookLookup] = await Promise.all([
    collectLocalDurableState({
      includePersonalFiles: options.includePersonalFiles,
      includeDiaryMedia: options.includeDiaryMedia,
      excludeGoogleDriveSyncedBooks: options.excludeGoogleDriveSyncedBooks ?? true,
    }),
    loadBookTitleLookup(),
  ]);

  const stamp = new Date().toISOString().slice(0, 10);
  const destPath = `${BACKUPS_ROOT_DIR}resonance-backup-${stamp}.resbackup`;

  const written = await writeBackupArchiveFile({
    destPath,
    state: collected.state,
    blobs: collected.blobs,
    encryption,
    bookLookup,
  });

  let shared = false;
  try {
    if (await Sharing.isAvailableAsync()) {
      await Sharing.shareAsync(written.path, {
        mimeType: 'application/zip',
        dialogTitle: 'Export Resonance Backup',
        UTI: 'public.zip-archive',
      });
      shared = true;
    }
  } catch {
    // Non-fatal: file is still written locally
  }

  return { ...written, shared };
}

/** Pick a `.resbackup` file via the OS picker and inspect its manifest for pre-restore preview (Q11). */
export async function pickBackupFileForPreview(): Promise<{
  fileUri: string;
  manifest: BackupManifest;
} | null> {
  const picked = await ExpoFile.pickFileAsync({ multipleFiles: false });
  const file = Array.isArray(picked) ? picked[0] : picked;
  if (!file?.uri) return null;

  // Copy to local temp staging so Android content:// URIs are safely readable
  await ensureBackupsDir();
  const stagedPath = `${BACKUPS_ROOT_DIR}import-staging.resbackup`;
  await FileSystem.copyAsync({ from: file.uri, to: stagedPath });
  const manifest = await inspectBackupArchiveFile(stagedPath);
  return { fileUri: stagedPath, manifest };
}

/**
 * Restore from a `.resbackup` file:
 *  1. Snapshot current on-device SQLite state (Q12)
 *  2. Decrypt (if E2EE), verify SHA-256, extract blobs
 *  3. Deterministically ID-merge (Q6/Q7 union-merge)
 *  4. Apply atomically & kick off local-only re-embed (Q13)
 */
export async function restoreFromBackupFile(params: {
  fileUri: string;
  secret?: string;
  applySettings: boolean;
  lastSyncedAt?: number | null;
}): Promise<RestoreSummary> {
  const { snapshot, localState } = await createPreRestoreSnapshotWithState();
  const extracted = await readAndExtractBackupArchiveFile({
    fileUri: params.fileUri,
    secret: params.secret,
  });

  const mergedRes = await mergeDurableStateAsync(localState, extracted.state, {
    applySettings: params.applySettings,
    honorTombstones: false, // Q7: manual restore is non-destructive union-merge
    lastSyncedAt: params.lastSyncedAt ?? null,
  });

  const applied = await applyMergedStateToDatabase({
    merged: mergedRes.merged,
    applySettings: params.applySettings,
    restoredPersonalFiles: extracted.restoredPersonalFiles,
  });

  return {
    journalAdded: mergedRes.journalAdded,
    journalUpdated: mergedRes.journalUpdated,
    journalConflictsPreserved: mergedRes.conflicts.length,
    highlightsMerged: mergedRes.merged.highlights.length,
    annotationsMerged: mergedRes.merged.annotations.length,
    bookmarksMerged: mergedRes.merged.bookmarks.length,
    personalBooksAdded: mergedRes.personalBooksAdded.length,
    personalBooksRestoredFiles: applied.personalBooksRestored,
    personalBooksStubbed: applied.personalBooksStubbed,
    diaryMediaRestoredFiles: extracted.diaryMediaRestoredFiles,
    settingsApplied: params.applySettings,
    snapshotPath: snapshot.path,
    conflicts: mergedRes.conflicts,
  };
}

/**
 * Back up durable state + missing content-addressed blobs to Google Drive `appDataFolder` (Q16, Q17).
 * Never duplicates personal book binaries already living in the user's Google Drive folder
 * (`source_origin === 'google_drive_saf'`), while always backing up their metadata, OCR text,
 * highlights, notes, bookmarks, and reading progress.
 */
export async function backupToGoogleDrive(options: {
  includePersonalFiles: boolean;
  includeDiaryMedia: boolean;
  wifiOnlyBlobs: boolean;
  encrypt: boolean;
  onProgress?: (progress: { stage: string; current: number; total: number }) => void;
}): Promise<{ manifest: DriveRemoteManifest; skippedBlobsForCellular: boolean }> {
  // Check network connectivity first (offline-first: fail quietly when offline)
  const net = await Network.getNetworkStateAsync().catch(() => null);
  if (net && net.isConnected === false) {
    throw new DriveProviderError('NETWORK', 'Device is offline.');
  }
  const isWifi = net?.type === Network.NetworkStateType.WIFI;

  let encryption = options.encrypt ? await loadConfiguredEncryption() : null;
  if (options.encrypt && !encryption) {
    throw new Error('Encryption is enabled, but no passphrase is configured on this device.');
  }

  const collected = await collectLocalDurableState({
    includePersonalFiles: options.includePersonalFiles,
    includeDiaryMedia: options.includeDiaryMedia,
    excludeGoogleDriveSyncedBooks: true,
  });

  const existingManifest = await googleDriveProvider.getRemoteManifest();
  const blobIndex: DriveRemoteManifest['blobIndex'] = {
    ...(existingManifest?.blobIndex ?? {}),
  };

  // Upload missing content-addressed blobs (Wi-Fi gated if wifiOnlyBlobs=true; Q17)
  const missingBlobs = collected.blobs.filter((b) => !blobIndex[b.sha256]);
  let skippedBlobsForCellular = false;

  if (missingBlobs.length > 0 && options.wifiOnlyBlobs && !isWifi) {
    skippedBlobsForCellular = true;
  } else if (missingBlobs.length > 0) {
    acquireBackgroundTask('cloud_backup', {
      title: 'Backing up to Google Drive',
      text: `Uploading ${missingBlobs.length} file(s)…`,
      progress: 0,
      max: missingBlobs.length,
    });
    try {
      await ensureBackupsDir();
      for (let i = 0; i < missingBlobs.length; i++) {
        const blob = missingBlobs[i];
        options.onProgress?.({
          stage: 'Uploading files',
          current: i + 1,
          total: missingBlobs.length,
        });
        updateBackgroundTask('cloud_backup', {
          title: 'Backing up to Google Drive',
          text: `Uploading file ${i + 1} of ${missingBlobs.length}…`,
          progress: i + 1,
          max: missingBlobs.length,
        });

        let uploadPath = blob.localPath;
        let tempEncPath: string | null = null;

        if (encryption) {
          const raw = await new ExpoFile(blob.localPath).bytes();
          const enc = encryptBackupBytes(raw, encryption.dataKey, blob.sha256);
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
          tempEncPath = `${BACKUPS_ROOT_DIR}tmp-enc-${blob.sha256.slice(0, 12)}.bin`;
          new ExpoFile(tempEncPath).write(enc);
          uploadPath = tempEncPath;
        }

        try {
          const uploaded = await googleDriveProvider.uploadBlobFromFile({
            sha256: blob.sha256,
            localPath: uploadPath,
          });
          blobIndex[blob.sha256] = {
            fileId: uploaded.fileId,
            kind: blob.kind,
            ext: blob.ext,
            bytes: blob.bytes,
            encrypted: Boolean(encryption),
            entityId: blob.entityId,
          };
          await recordUploadedBlobState({
            sha256: blob.sha256,
            kind: blob.kind,
            fileId: uploaded.fileId,
            bytes: blob.bytes,
            encrypted: Boolean(encryption),
          });
        } finally {
          if (tempEncPath) {
            await FileSystem.deleteAsync(tempEncPath, { idempotent: true }).catch(
              () => {}
            );
          }
        }
      }
    } finally {
      releaseBackgroundTask('cloud_backup');
    }
  }

  // Upload small mutable state payload
  options.onProgress?.({ stage: 'Uploading journal state', current: 1, total: 1 });
  const stateJsonBytes = utf8Encoder.encode(JSON.stringify(collected.state));
  const stateSha256 = sha256Hex(stateJsonBytes);
  const encMode = encryption ? 'passphrase-v1' : 'none';
  let stateFileId: string;
  if (
    existingManifest?.stateFileId &&
    existingManifest.stateSha256 === stateSha256 &&
    existingManifest.encryption === encMode
  ) {
    stateFileId = existingManifest.stateFileId;
  } else {
    const statePayload = encryption
      ? encryptBackupBytes(stateJsonBytes, encryption.dataKey, 'state.json')
      : stateJsonBytes;
    const uploadedState = await googleDriveProvider.uploadState(
      statePayload,
      existingManifest?.stateFileId ?? null
    );
    stateFileId = uploadedState.fileId;
  }

  const appVersion =
    (Constants.expoConfig?.version as string | undefined) ?? '1.0.0';
  const totalBlobBytes = Object.values(blobIndex).reduce(
    (sum, b) => sum + (b.bytes || 0),
    0
  );

  const newManifest: DriveRemoteManifest = {
    formatVersion: BACKUP_FORMAT_VERSION,
    appVersion,
    schemaVersion: collected.state.schemaVersion,
    revision: (existingManifest?.revision ?? 0) + 1,
    updatedAt: Date.now(),
    deviceId: collected.state.deviceId,
    encryption: encryption ? 'passphrase-v1' : 'none',
    crypto: encryption?.header,
    stateFileId,
    stateSha256,
    counts: {
      journals: collected.state.journals?.length ?? 1,
      journalSegments: collected.state.journalSegments.length,
      highlights: collected.state.highlights.length,
      annotations: collected.state.annotations.length,
      bookmarks: collected.state.bookmarks.length,
      personalBooks: collected.state.personalBooks.length,
      diaryMedia: collected.state.diaryMedia.length,
      blobs: Object.keys(blobIndex).length,
      totalBlobBytes,
    },
    blobIndex,
  };

  await googleDriveProvider.uploadManifest(newManifest);
  return { manifest: newManifest, skippedBlobsForCellular };
}

/**
 * Restore from Google Drive `appDataFolder` with mandatory pre-restore snapshot (Q12)
 * and deterministic ID-merge (Q6, Q7).
 */
export async function restoreFromGoogleDrive(params: {
  secret?: string;
  applySettings: boolean;
  lastSyncedAt?: number | null;
  onProgress?: (progress: { stage: string; current: number; total: number }) => void;
}): Promise<RestoreSummary> {
  const manifest = await googleDriveProvider.getRemoteManifest();
  if (!manifest) {
    throw new Error('No Resonance backup was found in your Google Drive.');
  }
  assertSupportedBackupFormat(manifest.formatVersion);

  let dataKey: Uint8Array | null = null;
  if (manifest.encryption === 'passphrase-v1') {
    if (!manifest.crypto) {
      throw new Error('Remote backup is missing its encryption header.');
    }
    if (params.secret?.trim()) {
      dataKey = await saveUnlockedEncryption(manifest.crypto, params.secret.trim());
    } else {
      const configured = await loadConfiguredEncryption();
      if (!configured) {
        throw new Error('This backup is encrypted. Enter your passphrase or Recovery Key.');
      }
      dataKey = configured.dataKey;
    }
  }

  // 1. Pre-restore safety snapshot (Q12)
  const { snapshot, localState } = await createPreRestoreSnapshotWithState();

  // 2. Download & verify state
  params.onProgress?.({ stage: 'Downloading journal state', current: 0, total: 1 });
  const rawState = await googleDriveProvider.downloadState(manifest.stateFileId);
  const plainStateBytes =
    manifest.encryption === 'passphrase-v1' && dataKey
      ? decryptBackupBytes(rawState, dataKey, 'state.json')
      : rawState;
  if (manifest.stateSha256 && sha256Hex(plainStateBytes) !== manifest.stateSha256) {
    throw new Error('Remote backup integrity check failed (SHA-256 mismatch).');
  }
  const remoteState = JSON.parse(
    utf8Decoder.decode(plainStateBytes)
  ) as BackupDurableState;
  assertSupportedBackupFormat(remoteState.formatVersion);

  // 3. Download missing blobs from Drive
  const restoredPersonalFiles = new Map<string, string>();
  let diaryMediaRestoredFiles = 0;
  const mediaRelById = new Map<string, { rel: string; thumbRel: string | null }>();
  for (const m of remoteState.diaryMedia) {
    mediaRelById.set(m.id, { rel: m.relative_path, thumbRel: m.thumb_relative_path });
  }

  const blobEntries = Object.entries(manifest.blobIndex ?? {});
  if (blobEntries.length > 0) {
    acquireBackgroundTask('cloud_backup', {
      title: 'Restoring from Google Drive',
      text: `Downloading ${blobEntries.length} file(s)…`,
      progress: 0,
      max: blobEntries.length,
    });
    try {
      await ensureBackupsDir();
      for (let i = 0; i < blobEntries.length; i++) {
        const [sha, meta] = blobEntries[i];
        params.onProgress?.({
          stage: 'Downloading files',
          current: i + 1,
          total: blobEntries.length,
        });
        updateBackgroundTask('cloud_backup', {
          title: 'Restoring from Google Drive',
          text: `Downloading file ${i + 1} of ${blobEntries.length}…`,
          progress: i + 1,
          max: blobEntries.length,
        });

        let destPath: string | null = null;
        if (meta.kind === 'personal_book') {
          await ensureDir(PERSONAL_FILES_DIR);
          destPath = `${PERSONAL_FILES_DIR}${meta.entityId}.${meta.ext}`;
        } else {
          const m = mediaRelById.get(meta.entityId);
          const rel = meta.kind === 'diary_thumb' ? m?.thumbRel : m?.rel;
          if (rel) {
            destPath = `${DIARY_MEDIA_ROOT}${rel.replace(/^\/+/, '').replace(/^diary_media\//, '')}`;
            await ensureDir(destPath.slice(0, destPath.lastIndexOf('/') + 1));
          }
        }
        if (!destPath) continue;

        const existsInfo = await FileSystem.getInfoAsync(destPath);
        if (existsInfo.exists) {
          if (meta.kind === 'personal_book') {
            restoredPersonalFiles.set(meta.entityId, destPath);
          }
          continue;
        }

        const tempPath = `${BACKUPS_ROOT_DIR}tmp-dl-${sha.slice(0, 12)}.bin`;
        try {
          await googleDriveProvider.downloadBlobToFile({
            fileId: meta.fileId,
            destPath: tempPath,
          });
          if (meta.encrypted && dataKey) {
            const encBytes = await new ExpoFile(tempPath).bytes();
            const plain = decryptBackupBytes(encBytes, dataKey, sha);
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            new ExpoFile(destPath).write(plain);
          } else {
            await FileSystem.moveAsync({ from: tempPath, to: destPath });
          }
          if (meta.kind === 'personal_book') {
            restoredPersonalFiles.set(meta.entityId, destPath);
          } else {
            diaryMediaRestoredFiles += 1;
          }
        } finally {
          await FileSystem.deleteAsync(tempPath, { idempotent: true }).catch(() => {});
        }
      }
    } finally {
      releaseBackgroundTask('cloud_backup');
    }
  }

  // 4. Merge & apply atomically
  const mergedRes = await mergeDurableStateAsync(localState, remoteState, {
    applySettings: params.applySettings,
    honorTombstones: false,
    lastSyncedAt: params.lastSyncedAt ?? null,
  });

  const applied = await applyMergedStateToDatabase({
    merged: mergedRes.merged,
    applySettings: params.applySettings,
    restoredPersonalFiles,
  });

  return {
    journalAdded: mergedRes.journalAdded,
    journalUpdated: mergedRes.journalUpdated,
    journalConflictsPreserved: mergedRes.conflicts.length,
    highlightsMerged: mergedRes.merged.highlights.length,
    annotationsMerged: mergedRes.merged.annotations.length,
    bookmarksMerged: mergedRes.merged.bookmarks.length,
    personalBooksAdded: mergedRes.personalBooksAdded.length,
    personalBooksRestoredFiles: applied.personalBooksRestored,
    personalBooksStubbed: applied.personalBooksStubbed,
    diaryMediaRestoredFiles,
    settingsApplied: params.applySettings,
    snapshotPath: snapshot.path,
    conflicts: mergedRes.conflicts,
  };
}

async function recordUploadedBlobState(params: {
  sha256: string;
  kind: string;
  fileId: string;
  bytes: number;
  encrypted: boolean;
}): Promise<void> {
  const db = getDatabase();
  if (!db) return;
  await db
    .runAsync(
      `INSERT INTO backup_blob_state
         (sha256, provider, kind, remote_file_id, byte_size, encrypted, uploaded_at)
       VALUES (?, 'google_drive', ?, ?, ?, ?, ?)
       ON CONFLICT(sha256, provider, encrypted) DO UPDATE SET
         remote_file_id = excluded.remote_file_id,
         uploaded_at = excluded.uploaded_at;`,
      [
        params.sha256,
        params.kind,
        params.fileId,
        params.bytes,
        params.encrypted ? 1 : 0,
        Date.now(),
      ]
    )
    .catch(() => {});
}

async function ensureDir(dir: string): Promise<void> {
  if (!dir) return;
  const info = await FileSystem.getInfoAsync(dir);
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  }
}
