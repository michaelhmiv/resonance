/**
 * Pre-restore local safety snapshot manager (Q12).
 *
 * Before every restore, captures a state-only `.resbackup` snapshot in
 * `backups/pre-restore-<timestamp>.resbackup`, retains the latest 2 snapshots
 * (`MAX_PRE_RESTORE_SNAPSHOTS`), and supports one-tap "Undo last restore".
 */

import * as FileSystem from 'expo-file-system/legacy';
import { MAX_PRE_RESTORE_SNAPSHOTS, type BackupDurableState } from '@resonance/core';
import {
  BACKUPS_ROOT_DIR,
  ensureBackupsDir,
  readAndExtractBackupArchiveFile,
  writeBackupArchiveFile,
} from './backupArchive';
import {
  applyMergedStateToDatabase,
  collectLocalDurableState,
} from './backupSerializer';

const SNAPSHOT_PREFIX = 'pre-restore-';
const SNAPSHOT_SUFFIX = '.resbackup';

export interface LocalSafetySnapshot {
  filename: string;
  path: string;
  createdAt: number;
}

/** List retained pre-restore snapshots, newest first. */
export async function listPreRestoreSnapshots(): Promise<LocalSafetySnapshot[]> {
  try {
    await ensureBackupsDir();
    const names = await FileSystem.readDirectoryAsync(BACKUPS_ROOT_DIR);
    const snapshots: LocalSafetySnapshot[] = [];
    for (const name of names) {
      if (!name.startsWith(SNAPSHOT_PREFIX) || !name.endsWith(SNAPSHOT_SUFFIX)) {
        continue;
      }
      const tsStr = name.slice(SNAPSHOT_PREFIX.length, -SNAPSHOT_SUFFIX.length);
      const ts = Number(tsStr);
      snapshots.push({
        filename: name,
        path: `${BACKUPS_ROOT_DIR}${name}`,
        createdAt: Number.isFinite(ts) ? ts : 0,
      });
    }
    snapshots.sort((a, b) => b.createdAt - a.createdAt);
    return snapshots;
  } catch {
    return [];
  }
}

/** Create a state-only pre-restore snapshot and also return the collected state for merge reuse. */
export async function createPreRestoreSnapshotWithState(
  preCollectedState?: BackupDurableState
): Promise<{ snapshot: LocalSafetySnapshot; localState: BackupDurableState }> {
  await ensureBackupsDir();
  const ts = Date.now();
  const filename = `${SNAPSHOT_PREFIX}${ts}${SNAPSHOT_SUFFIX}`;
  const destPath = `${BACKUPS_ROOT_DIR}${filename}`;

  const localState =
    preCollectedState ??
    (
      await collectLocalDurableState({
        includePersonalFiles: false,
        includeDiaryMedia: false,
      })
    ).state;

  await writeBackupArchiveFile({
    destPath,
    state: localState,
    blobs: [],
    encryption: null,
  });

  // Prune snapshots beyond MAX_PRE_RESTORE_SNAPSHOTS (2)
  const all = await listPreRestoreSnapshots();
  for (const stale of all.slice(MAX_PRE_RESTORE_SNAPSHOTS)) {
    await FileSystem.deleteAsync(stale.path, { idempotent: true }).catch(() => {});
  }

  return {
    snapshot: { filename, path: destPath, createdAt: ts },
    localState,
  };
}

/** Create a state-only pre-restore snapshot and prune older ones beyond 2 (Q12). */
export async function createPreRestoreSnapshot(): Promise<LocalSafetySnapshot> {
  const { snapshot } = await createPreRestoreSnapshotWithState();
  return snapshot;
}

/** Roll back SQLite durable state to the most recent pre-restore safety snapshot (Q12). */
export async function undoLastRestore(): Promise<boolean> {
  const snapshots = await listPreRestoreSnapshots();
  const latest = snapshots[0];
  if (!latest) return false;

  const extracted = await readAndExtractBackupArchiveFile({
    fileUri: latest.path,
  });

  await applyMergedStateToDatabase({
    merged: extracted.state,
    applySettings: true,
    restoredPersonalFiles: new Map(),
  });

  // Remove the consumed snapshot so tapping undo again doesn't loop
  await FileSystem.deleteAsync(latest.path, { idempotent: true }).catch(() => {});
  return true;
}
