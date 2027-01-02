/**
 * Sync tombstone helpers (Migration v7, Q5 & Q7).
 *
 * Records explicit deletions so future two-way sync won't resurrect deleted
 * entries. Pruned after 90 days (`TOMBSTONE_TTL_MS`).
 */

import {
  TOMBSTONE_TTL_MS,
  type BackupTombstone,
  type TombstoneEntityType,
} from '@resonance/core/backup-types';
import { getDatabase, type DatabaseConnection } from '../database';

export async function recordTombstone(
  entityType: TombstoneEntityType,
  entityId: string,
  dbOverride?: DatabaseConnection | null
): Promise<void> {
  const db = dbOverride ?? getDatabase();
  if (!db || !entityId) return;
  try {
    await db.runAsync(
      `INSERT INTO sync_tombstones (entity_type, entity_id, deleted_at)
       VALUES (?, ?, ?)
       ON CONFLICT(entity_type, entity_id) DO UPDATE SET deleted_at = excluded.deleted_at;`,
      [entityType, entityId, Date.now()]
    );
  } catch {
    // Non-fatal if table not migrated yet
  }
}

export async function getAllTombstones(
  dbOverride?: DatabaseConnection | null
): Promise<BackupTombstone[]> {
  const db = dbOverride ?? getDatabase();
  if (!db) return [];
  try {
    const cutoff = Date.now() - TOMBSTONE_TTL_MS;
    await db.runAsync(`DELETE FROM sync_tombstones WHERE deleted_at < ?;`, [cutoff]).catch(() => {});
    const rows = await db.getAllAsync<{
      entity_type: TombstoneEntityType;
      entity_id: string;
      deleted_at: number;
    }>(`SELECT entity_type, entity_id, deleted_at FROM sync_tombstones;`);
    return rows;
  } catch {
    return [];
  }
}
