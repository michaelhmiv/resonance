/**
 * Google Drive `appDataFolder` BackupProvider (Q15, Q16, Q19).
 *
 * Talks directly from the user's device to `https://www.googleapis.com/drive/v3`
 * and `https://www.googleapis.com/upload/drive/v3`. Resonance servers are never
 * contacted.
 *
 * Split layout inside `appDataFolder` (Q16):
 *  - `resonance-manifest-v1.json` — lightweight pointer & content-addressed blob index
 *  - `resonance-state-v1.bin`     — durable SQLite state JSON (optionally encrypted)
 *  - `blob-<sha256>.bin`          — immutable personal-library / diary-media blobs
 */

import * as FileSystem from 'expo-file-system/legacy';
import {
  assertSupportedBackupFormat,
  bytesToBase64,
  type BackupProvider,
  type BackupProviderAccount,
  type DriveRemoteManifest,
} from '@resonance/core';
import {
  getConnectedGoogleDriveAccount,
  getGoogleDriveAccessToken,
  signInToGoogleDrive,
  signOutFromGoogleDrive,
} from './googleDriveAuth';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3/files';

export const DRIVE_MANIFEST_FILENAME = 'resonance-manifest-v1.json';
export const DRIVE_STATE_FILENAME = 'resonance-state-v1.bin';

export type DriveErrorCode =
  | 'AUTH_EXPIRED'
  | 'QUOTA_EXCEEDED'
  | 'NETWORK'
  | 'API_ERROR';

export class DriveProviderError extends Error {
  readonly code: DriveErrorCode;
  readonly status?: number;

  constructor(code: DriveErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'DriveProviderError';
    this.code = code;
    this.status = status;
  }
}

async function classifyDriveHttpError(res: Response): Promise<DriveProviderError> {
  const bodyText = await res.text().catch(() => '');
  if (res.status === 401) {
    return new DriveProviderError(
      'AUTH_EXPIRED',
      'Google Drive sign-in expired. Reconnect your Google account in Settings.',
      401
    );
  }
  if (
    res.status === 403 &&
    (bodyText.includes('storageQuotaExceeded') ||
      bodyText.toLowerCase().includes('quota'))
  ) {
    return new DriveProviderError(
      'QUOTA_EXCEEDED',
      'Your Google Drive is full. Free up Drive space or exclude personal-library files in Settings.',
      403
    );
  }
  return new DriveProviderError(
    'API_ERROR',
    `Google Drive request failed (HTTP ${res.status}).`,
    res.status
  );
}

async function driveFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const token = await getGoogleDriveAccessToken().catch((err) => {
    throw new DriveProviderError(
      'AUTH_EXPIRED',
      err instanceof Error ? err.message : 'Google Drive auth expired.'
    );
  });
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(init.headers ?? {}),
      },
    });
  } catch (err) {
    throw new DriveProviderError(
      'NETWORK',
      err instanceof Error ? err.message : 'Network unavailable.'
    );
  }
  if (!res.ok) {
    throw await classifyDriveHttpError(res);
  }
  return res;
}

async function findAppDataFileByName(name: string): Promise<string | null> {
  const q = encodeURIComponent(`name = '${name.replace(/'/g, "\\'")}' and trashed = false`);
  const url = `${DRIVE_API_BASE}?spaces=appDataFolder&q=${q}&fields=files(id,name,modifiedTime)&pageSize=5`;
  const res = await driveFetch(url);
  const data = (await res.json()) as { files?: Array<{ id: string }> };
  return data.files?.[0]?.id ?? null;
}

async function multipartUploadBytes(params: {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
  existingFileId?: string | null;
}): Promise<{ fileId: string }> {
  const boundary = `resonance_bnd_${Date.now().toString(36)}`;
  const metadata = params.existingFileId
    ? { name: params.name, mimeType: params.mimeType }
    : { name: params.name, mimeType: params.mimeType, parents: ['appDataFolder'] };

  const body =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${params.mimeType}\r\n` +
    `Content-Transfer-Encoding: base64\r\n\r\n` +
    `${bytesToBase64(params.bytes)}\r\n` +
    `--${boundary}--`;

  const url = params.existingFileId
    ? `${DRIVE_UPLOAD_BASE}/${encodeURIComponent(params.existingFileId)}?uploadType=multipart&fields=id`
    : `${DRIVE_UPLOAD_BASE}?uploadType=multipart&fields=id`;

  const res = await driveFetch(url, {
    method: params.existingFileId ? 'PATCH' : 'POST',
    headers: {
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body,
  });
  const json = (await res.json()) as { id: string };
  return { fileId: json.id };
}

const RESUMABLE_STATE_THRESHOLD_BYTES = 256 * 1024;

async function resumableUploadBytes(params: {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
  existingFileId?: string | null;
}): Promise<{ fileId: string }> {
  const metadata = params.existingFileId
    ? { name: params.name, mimeType: params.mimeType }
    : { name: params.name, mimeType: params.mimeType, parents: ['appDataFolder'] };
  const initUrl = params.existingFileId
    ? `${DRIVE_UPLOAD_BASE}/${encodeURIComponent(params.existingFileId)}?uploadType=resumable&fields=id`
    : `${DRIVE_UPLOAD_BASE}?uploadType=resumable&fields=id`;

  const initRes = await driveFetch(initUrl, {
    method: params.existingFileId ? 'PATCH' : 'POST',
    headers: {
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': params.mimeType,
      'X-Upload-Content-Length': String(params.bytes.byteLength),
    },
    body: JSON.stringify(metadata),
  });
  const uploadUrl = initRes.headers.get('location');
  if (!uploadUrl) {
    throw new DriveProviderError(
      'API_ERROR',
      'Google Drive did not return a resumable upload location.'
    );
  }
  const putRes = await driveFetch(uploadUrl, {
    method: 'PUT',
    headers: {
      'Content-Type': params.mimeType,
    },
    body: params.bytes as unknown as BodyInit,
  });
  const json = (await putRes.json()) as { id: string };
  return { fileId: json.id };
}

export class GoogleDriveBackupProvider implements BackupProvider {
  readonly id = 'google_drive' as const;
  readonly label = 'Google Drive';

  private cachedManifestFileId: string | null = null;

  async connect(): Promise<BackupProviderAccount> {
    return signInToGoogleDrive();
  }

  async disconnect(): Promise<void> {
    this.cachedManifestFileId = null;
    await signOutFromGoogleDrive();
  }

  async getConnectedAccount(): Promise<BackupProviderAccount | null> {
    return getConnectedGoogleDriveAccount();
  }

  async getRemoteManifest(): Promise<DriveRemoteManifest | null> {
    const fileId = await findAppDataFileByName(DRIVE_MANIFEST_FILENAME);
    if (!fileId) return null;
    this.cachedManifestFileId = fileId;

    const res = await driveFetch(
      `${DRIVE_API_BASE}/${encodeURIComponent(fileId)}?alt=media`
    );
    const manifest = (await res.json()) as DriveRemoteManifest;
    assertSupportedBackupFormat(manifest.formatVersion);
    return manifest;
  }

  async uploadState(
    bytes: Uint8Array,
    existingFileId?: string | null
  ): Promise<{ fileId: string }> {
    const targetId =
      existingFileId ?? (await findAppDataFileByName(DRIVE_STATE_FILENAME));
    if (bytes.byteLength > RESUMABLE_STATE_THRESHOLD_BYTES) {
      return resumableUploadBytes({
        name: DRIVE_STATE_FILENAME,
        mimeType: 'application/octet-stream',
        bytes,
        existingFileId: targetId,
      });
    }
    return multipartUploadBytes({
      name: DRIVE_STATE_FILENAME,
      mimeType: 'application/octet-stream',
      bytes,
      existingFileId: targetId,
    });
  }

  async downloadState(fileId: string): Promise<Uint8Array> {
    const res = await driveFetch(
      `${DRIVE_API_BASE}/${encodeURIComponent(fileId)}?alt=media`
    );
    const buf = await res.arrayBuffer();
    return new Uint8Array(buf);
  }

  /**
   * Stream a binary blob file directly from disk to Drive `appDataFolder` via
   * Drive resumable upload + native `FileSystem.uploadAsync` (avoids loading
   * large PDFs/videos into Hermes JS heap).
   */
  async uploadBlobFromFile(params: {
    sha256: string;
    localPath: string;
    mimeType?: string;
  }): Promise<{ fileId: string }> {
    const name = `blob-${params.sha256}.bin`;
    const existing = await findAppDataFileByName(name);
    if (existing) return { fileId: existing };

    const mimeType = params.mimeType ?? 'application/octet-stream';
    const token = await getGoogleDriveAccessToken().catch((err) => {
      throw new DriveProviderError(
        'AUTH_EXPIRED',
        err instanceof Error ? err.message : 'Google Drive auth expired.'
      );
    });

    // 1. Initiate Drive resumable upload session
    const initRes = await driveFetch(`${DRIVE_UPLOAD_BASE}?uploadType=resumable&fields=id`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': mimeType,
      },
      body: JSON.stringify({
        name,
        mimeType,
        parents: ['appDataFolder'],
      }),
    });

    const uploadUrl = initRes.headers.get('location');
    if (!uploadUrl) {
      throw new DriveProviderError(
        'API_ERROR',
        'Google Drive did not return a resumable upload location.'
      );
    }

    // 2. Stream raw file bytes natively from disk
    const uploadRes = await FileSystem.uploadAsync(uploadUrl, params.localPath, {
      httpMethod: 'PUT',
      uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': mimeType,
      },
    });

    if (uploadRes.status === 401) {
      throw new DriveProviderError(
        'AUTH_EXPIRED',
        'Google Drive sign-in expired during upload.',
        401
      );
    }
    if (
      uploadRes.status === 403 &&
      uploadRes.body.toLowerCase().includes('quota')
    ) {
      throw new DriveProviderError(
        'QUOTA_EXCEEDED',
        'Your Google Drive is full. Free up Drive space or exclude personal-library files in Settings.',
        403
      );
    }
    if (uploadRes.status < 200 || uploadRes.status >= 300) {
      throw new DriveProviderError(
        'API_ERROR',
        `Google Drive blob upload failed (HTTP ${uploadRes.status}).`,
        uploadRes.status
      );
    }

    const parsed = JSON.parse(uploadRes.body) as { id: string };
    return { fileId: parsed.id };
  }

  /** Stream a blob from Drive `appDataFolder` directly to disk via native `downloadAsync`. */
  async downloadBlobToFile(params: {
    fileId: string;
    destPath: string;
  }): Promise<void> {
    const token = await getGoogleDriveAccessToken().catch((err) => {
      throw new DriveProviderError(
        'AUTH_EXPIRED',
        err instanceof Error ? err.message : 'Google Drive auth expired.'
      );
    });
    const url = `${DRIVE_API_BASE}/${encodeURIComponent(params.fileId)}?alt=media`;
    const result = await FileSystem.downloadAsync(url, params.destPath, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (result.status === 401) {
      throw new DriveProviderError(
        'AUTH_EXPIRED',
        'Google Drive sign-in expired during download.',
        401
      );
    }
    if (result.status < 200 || result.status >= 300) {
      throw new DriveProviderError(
        'API_ERROR',
        `Google Drive blob download failed (HTTP ${result.status}).`,
        result.status
      );
    }
  }

  async uploadManifest(
    manifest: DriveRemoteManifest,
    existingFileId?: string | null
  ): Promise<{ fileId: string }> {
    const targetId =
      existingFileId ??
      this.cachedManifestFileId ??
      (await findAppDataFileByName(DRIVE_MANIFEST_FILENAME));
    const bytes = new TextEncoder().encode(JSON.stringify(manifest));
    const res = await multipartUploadBytes({
      name: DRIVE_MANIFEST_FILENAME,
      mimeType: 'application/json',
      bytes,
      existingFileId: targetId,
    });
    this.cachedManifestFileId = res.fileId;
    return res;
  }

  async deleteRemoteBackup(): Promise<void> {
    const url = `${DRIVE_API_BASE}?spaces=appDataFolder&fields=files(id)&pageSize=100`;
    const res = await driveFetch(url);
    const data = (await res.json()) as { files?: Array<{ id: string }> };
    for (const f of data.files ?? []) {
      await driveFetch(`${DRIVE_API_BASE}/${encodeURIComponent(f.id)}`, {
        method: 'DELETE',
      }).catch(() => {});
    }
    this.cachedManifestFileId = null;
  }
}

export const googleDriveProvider = new GoogleDriveBackupProvider();
