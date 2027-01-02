/**
 * Single-file `.resbackup` archive builder & reader (Q10, Q12, Q16, Q19).
 *
 * Uses RFC-compliant ZIP container (`createZipArchive` / `openZipArchive`) with:
 *  - `manifest.json` (formatVersion, counts, encryption header, stateSha256, blobs)
 *  - `state.json` or `state.json.enc`
 *  - `blobs/personal/<sha256>.<ext>[.enc]`
 *  - `blobs/media/<sha256>.<ext>[.enc]`
 */

import * as FileSystem from 'expo-file-system/legacy';
import { File as ExpoFile } from 'expo-file-system';
import Constants from 'expo-constants';
import {
  BACKUP_FORMAT_VERSION,
  assertSupportedBackupFormat,
  buildMarkdownVaultFiles,
  createZipArchiveAsync,
  decryptBackupBytes,
  encryptBackupBytes,
  openZipArchive,
  sha256Hex,
  unlockEncryptionEnvelope,
  type BackupBlobDescriptor,
  type BackupCryptoHeader,
  type BackupDurableState,
  type BackupManifest,
  type ZipWriteEntry,
} from '@resonance/core';
import type { LocalBlobRef } from './backupSerializer';
import { PERSONAL_FILES_DIR } from '../personal/personalLibraryService';

export const BACKUPS_ROOT_DIR = `${FileSystem.documentDirectory ?? ''}backups/`;
const DIARY_MEDIA_ROOT = `${FileSystem.documentDirectory ?? ''}diary_media/`;

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

export async function ensureBackupsDir(): Promise<void> {
  const info = await FileSystem.getInfoAsync(BACKUPS_ROOT_DIR);
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(BACKUPS_ROOT_DIR, { intermediates: true });
  }
}

export async function writeBackupArchiveFile(params: {
  destPath: string;
  state: BackupDurableState;
  blobs: LocalBlobRef[];
  encryption?: { dataKey: Uint8Array; header: BackupCryptoHeader } | null;
  bookLookup?: Record<string, { title: string; author?: string | null }>;
}): Promise<{ path: string; manifest: BackupManifest; sizeBytes: number }> {
  await ensureBackupsDir();

  const stateJsonBytes = utf8Encoder.encode(JSON.stringify(params.state));
  const stateSha256 = sha256Hex(stateJsonBytes);
  const encrypted = Boolean(params.encryption);

  const stateEntryName = encrypted ? 'state.json.enc' : 'state.json';
  const statePayload = params.encryption
    ? encryptBackupBytes(stateJsonBytes, params.encryption.dataKey, 'state.json')
    : stateJsonBytes;

  const entries: ZipWriteEntry[] = [];
  const blobDescriptors: BackupBlobDescriptor[] = [];
  let totalBlobBytes = 0;

  for (const blob of params.blobs) {
    try {
      const info = await FileSystem.getInfoAsync(blob.localPath);
      if (!info.exists) continue;
      const raw = await new ExpoFile(blob.localPath).bytes();
      const folder = blob.kind === 'personal_book' ? 'blobs/personal' : 'blobs/media';
      const suffix = encrypted ? '.enc' : '';
      const archivePath = `${folder}/${blob.sha256}.${blob.ext}${suffix}`;
      const payload = params.encryption
        ? encryptBackupBytes(raw, params.encryption.dataKey, blob.sha256)
        : raw;

      entries.push({ name: archivePath, data: payload });
      blobDescriptors.push({
        sha256: blob.sha256,
        kind: blob.kind,
        archivePath,
        ext: blob.ext,
        bytes: raw.byteLength,
        encrypted,
        entityId: blob.entityId,
      });
      totalBlobBytes += raw.byteLength;
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    } catch {
      // Skip unreadable file without aborting state backup
    }
  }

  // Dual-readable zero-lock-in archive: for unencrypted `.resbackup` ZIPs, also
  // bundle the lightweight `readable/` Markdown Vault so users can inspect every
  // journal entry, transcript, highlight, note, and bookmark in any text editor
  // decades from now without Resonance installed.
  if (!encrypted) {
    try {
      const vault = buildMarkdownVaultFiles(params.state, {
        includeMediaLinks: false,
        bookLookup: params.bookLookup,
        skipHashes: true,
      });
      for (const mdFile of vault.files) {
        entries.push({
          name: `readable/${mdFile.relativePath}`,
          data: utf8Encoder.encode(mdFile.content),
        });
      }
    } catch {
      // Non-fatal: machine-readable state.json is still intact
    }
  }

  const appVersion =
    (Constants.expoConfig?.version as string | undefined) ?? '1.0.0';

  const manifest: BackupManifest = {
    formatVersion: BACKUP_FORMAT_VERSION,
    appVersion,
    schemaVersion: params.state.schemaVersion,
    createdAt: params.state.exportedAt,
    deviceId: params.state.deviceId,
    encryption: encrypted ? 'passphrase-v1' : 'none',
    crypto: params.encryption?.header,
    stateEntry: stateEntryName,
    stateSha256,
    counts: {
      journals: params.state.journals?.length ?? 1,
      journalSegments: params.state.journalSegments.length,
      highlights: params.state.highlights.length,
      annotations: params.state.annotations.length,
      bookmarks: params.state.bookmarks.length,
      personalBooks: params.state.personalBooks.length,
      diaryMedia: params.state.diaryMedia.length,
      blobs: blobDescriptors.length,
      totalBlobBytes,
    },
    blobs: blobDescriptors,
  };

  entries.unshift(
    { name: 'manifest.json', data: utf8Encoder.encode(JSON.stringify(manifest, null, 2)) },
    { name: stateEntryName, data: statePayload }
  );

  const zipBytes = await createZipArchiveAsync(entries);
  const destFile = new ExpoFile(params.destPath);
  destFile.write(zipBytes);

  return { path: params.destPath, manifest, sizeBytes: zipBytes.byteLength };
}

/** Read and validate only `manifest.json` from a `.resbackup` file (for pre-restore preview; Q11, Q19). */
export async function inspectBackupArchiveFile(
  fileUri: string
): Promise<BackupManifest> {
  const bytes = await new ExpoFile(fileUri).bytes();
  const zip = openZipArchive(bytes);
  const manifestText = zip.readText('manifest.json');
  if (!manifestText) {
    throw new Error('This file is not a valid Resonance backup (missing manifest.json).');
  }
  const manifest = JSON.parse(manifestText) as BackupManifest;
  assertSupportedBackupFormat(manifest.formatVersion);
  return manifest;
}

/**
 * Decrypt (if E2EE), verify SHA-256, parse durable state, and extract any bundled
 * personal-library & diary-media blobs onto disk.
 */
export async function readAndExtractBackupArchiveFile(params: {
  fileUri: string;
  secret?: string;
}): Promise<{
  manifest: BackupManifest;
  state: BackupDurableState;
  restoredPersonalFiles: Map<string, string>;
  diaryMediaRestoredFiles: number;
}> {
  const bytes = await new ExpoFile(params.fileUri).bytes();
  const zip = openZipArchive(bytes);
  const manifestText = zip.readText('manifest.json');
  if (!manifestText) {
    throw new Error('This file is not a valid Resonance backup (missing manifest.json).');
  }
  const manifest = JSON.parse(manifestText) as BackupManifest;
  assertSupportedBackupFormat(manifest.formatVersion);

  let dataKey: Uint8Array | null = null;
  if (manifest.encryption === 'passphrase-v1') {
    if (!manifest.crypto) {
      throw new Error('Backup is marked encrypted but is missing its encryption header.');
    }
    dataKey = unlockEncryptionEnvelope(manifest.crypto, params.secret ?? '');
  }

  const rawStateEntry = zip.readEntry(manifest.stateEntry);
  if (!rawStateEntry) {
    throw new Error(`Backup archive is missing ${manifest.stateEntry}.`);
  }

  const statePlainBytes =
    manifest.encryption === 'passphrase-v1' && dataKey
      ? decryptBackupBytes(rawStateEntry, dataKey, 'state.json')
      : rawStateEntry;

  const actualSha = sha256Hex(statePlainBytes);
  if (manifest.stateSha256 && actualSha !== manifest.stateSha256) {
    throw new Error('Backup integrity check failed (state SHA-256 mismatch).');
  }

  const state = JSON.parse(utf8Decoder.decode(statePlainBytes)) as BackupDurableState;
  assertSupportedBackupFormat(state.formatVersion);

  const restoredPersonalFiles = new Map<string, string>();
  let diaryMediaRestoredFiles = 0;

  // Map diary media ID -> relative path so restored blobs land in exact directory
  const mediaRelById = new Map<string, { rel: string; thumbRel: string | null }>();
  for (const m of state.diaryMedia) {
    mediaRelById.set(m.id, { rel: m.relative_path, thumbRel: m.thumb_relative_path });
  }

  for (const blob of manifest.blobs) {
    const rawBlob = zip.readEntry(blob.archivePath);
    if (!rawBlob) continue;
    const plainBlob =
      blob.encrypted && dataKey
        ? decryptBackupBytes(rawBlob, dataKey, blob.sha256)
        : rawBlob;

    if (blob.kind === 'personal_book') {
      await ensureDir(PERSONAL_FILES_DIR);
      const dest = `${PERSONAL_FILES_DIR}${blob.entityId}.${blob.ext}`;
      const info = await FileSystem.getInfoAsync(dest);
      if (!info.exists) {
        new ExpoFile(dest).write(plainBlob);
      }
      restoredPersonalFiles.set(blob.entityId, dest);
    } else if (blob.kind === 'diary_media' || blob.kind === 'diary_thumb') {
      const entry = mediaRelById.get(blob.entityId);
      const rel = blob.kind === 'diary_thumb' ? entry?.thumbRel : entry?.rel;
      if (!rel) continue;
      const dest = `${DIARY_MEDIA_ROOT}${rel.replace(/^\/+/, '').replace(/^diary_media\//, '')}`;
      const parentDir = dest.slice(0, dest.lastIndexOf('/') + 1);
      await ensureDir(parentDir);
      const info = await FileSystem.getInfoAsync(dest);
      if (!info.exists) {
        new ExpoFile(dest).write(plainBlob);
        diaryMediaRestoredFiles += 1;
      }
    }
  }

  return { manifest, state, restoredPersonalFiles, diaryMediaRestoredFiles };
}

async function ensureDir(dir: string): Promise<void> {
  if (!dir) return;
  const info = await FileSystem.getInfoAsync(dir);
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  }
}
