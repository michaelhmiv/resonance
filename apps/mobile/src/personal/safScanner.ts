/**
 * TypeScript bridge to the native Android `ResonanceSafBridge` module
 * (injected by `./plugins/withSafBridge.js`), with graceful fallback when
 * running on iOS, web, or Expo Go.
 */

import { NativeModules, Platform } from 'react-native';
import type { PersonalSourceOrigin } from '@resonance/core';

export interface NativeSafTreeEntry {
  uri: string;
  docId: string;
  displayName: string;
  mimeType: string;
  sizeBytes: number;
  lastModifiedMs: number;
  relativePath: string;
}

export interface NativeSafTreeScanResult {
  permissionLost: boolean;
  rootDisplayName: string | null;
  foldersScanned: number;
  failedSubfolders: number;
  hitLimit: boolean;
  timedOut?: boolean;
  entries: NativeSafTreeEntry[];
}

export interface NativeSafWriteFileInput {
  relativePath: string;
  content: string;
  mimeType?: string;
}

export interface NativeSafWriteResult {
  written: number;
  failed: number;
  permissionLost: boolean;
  writtenPaths?: string[];
  error?: string;
}

export interface NativeSafDeleteResult {
  deleted: number;
  error?: string;
}

interface NativeSafBridgeSpec {
  getTreeDisplayName(treeUriString: string): Promise<string | null>;
  cancelDirectoryScan?(): void;
  listDirectoryTree(
    treeUriString: string,
    maxDepth: number,
    maxFolders: number,
    maxFiles: number
  ): Promise<string>;
  writeTextFilesToTree(treeUriString: string, filesJson: string): Promise<string>;
  deleteFilesFromTree?(treeUriString: string, pathsJson: string): Promise<string>;
}

function getNativeBridge(): NativeSafBridgeSpec | null {
  if (Platform.OS !== 'android') return null;
  const mod = (NativeModules as Record<string, unknown>).ResonanceSafBridge as
    | NativeSafBridgeSpec
    | undefined;
  if (!mod || typeof mod.listDirectoryTree !== 'function') return null;
  return mod;
}

export function isNativeSafBridgeAvailable(): boolean {
  return getNativeBridge() !== null;
}

export function isGoogleDriveSafUri(uri: string | null | undefined): boolean {
  if (!uri) return false;
  const lower = uri.toLowerCase();
  return (
    lower.includes('com.google.android.apps.docs.storage') ||
    lower.includes('com.google.android.apps.docs')
  );
}

export function detectSourceOriginFromUri(
  uri: string | null | undefined,
  source?: 'picked' | 'device_folder' | 'inbox' | 'paste'
): PersonalSourceOrigin {
  if (source === 'paste') return 'paste';
  if (isGoogleDriveSafUri(uri)) return 'google_drive_saf';
  if (source === 'device_folder') return 'folder_sync';
  return 'local';
}

export async function getSafTreeDisplayNameNative(
  treeUri: string
): Promise<string | null> {
  const bridge = getNativeBridge();
  if (!bridge || !treeUri.startsWith('content://')) return null;
  try {
    const name = await bridge.getTreeDisplayName(treeUri);
    return typeof name === 'string' && name.trim().length > 0 ? name.trim() : null;
  } catch {
    return null;
  }
}

export async function listSafDirectoryTreeNative(params: {
  treeUri: string;
  maxDepth: number;
  maxFolders: number;
  maxFiles: number;
}): Promise<NativeSafTreeScanResult | null> {
  const bridge = getNativeBridge();
  if (!bridge || !params.treeUri.startsWith('content://')) return null;
  const rawJson = await bridge.listDirectoryTree(
    params.treeUri,
    params.maxDepth,
    params.maxFolders,
    params.maxFiles
  );
  const parsed = JSON.parse(rawJson) as NativeSafTreeScanResult;
  return {
    permissionLost: Boolean(parsed.permissionLost),
    rootDisplayName:
      typeof parsed.rootDisplayName === 'string' && parsed.rootDisplayName.trim()
        ? parsed.rootDisplayName.trim()
        : null,
    foldersScanned: Number(parsed.foldersScanned) || 0,
    failedSubfolders: Number(parsed.failedSubfolders) || 0,
    hitLimit: Boolean(parsed.hitLimit),
    timedOut: Boolean(parsed.timedOut),
    entries: Array.isArray(parsed.entries) ? parsed.entries : [],
  };
}

export function cancelSafDirectoryScanNative(): void {
  const bridge = getNativeBridge();
  if (!bridge || typeof bridge.cancelDirectoryScan !== 'function') return;
  try {
    bridge.cancelDirectoryScan();
  } catch {
    // ignore
  }
}

export async function writeTextFilesToSafTreeNative(
  treeUri: string,
  files: NativeSafWriteFileInput[]
): Promise<NativeSafWriteResult | null> {
  const bridge = getNativeBridge();
  if (!bridge || !treeUri.startsWith('content://')) return null;
  const rawJson = await bridge.writeTextFilesToTree(treeUri, JSON.stringify(files));
  const parsed = JSON.parse(rawJson) as NativeSafWriteResult;
  return {
    written: Number(parsed.written) || 0,
    failed: Number(parsed.failed) || 0,
    permissionLost: Boolean(parsed.permissionLost),
    writtenPaths: Array.isArray(parsed.writtenPaths)
      ? parsed.writtenPaths.filter((p): p is string => typeof p === 'string')
      : undefined,
    error: typeof parsed.error === 'string' ? parsed.error : undefined,
  };
}

export async function deleteFilesFromSafTreeNative(
  treeUri: string,
  relativePaths: string[]
): Promise<NativeSafDeleteResult | null> {
  const bridge = getNativeBridge();
  if (!bridge || typeof bridge.deleteFilesFromTree !== 'function' || !treeUri.startsWith('content://')) {
    return null;
  }
  if (relativePaths.length === 0) return { deleted: 0 };
  const rawJson = await bridge.deleteFilesFromTree(treeUri, JSON.stringify(relativePaths));
  const parsed = JSON.parse(rawJson) as NativeSafDeleteResult;
  return {
    deleted: Number(parsed.deleted) || 0,
    error: typeof parsed.error === 'string' ? parsed.error : undefined,
  };
}
