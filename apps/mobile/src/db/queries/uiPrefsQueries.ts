/**
 * Lightweight SQLite UI-preference helpers backed by `app_settings`.
 * Stores non-durable device-local UI state (scroll positions, recent searches,
 * dismissed banners, Binder sort/view mode, custom journal ordering flag)
 * plus a union query for segments that have Echo connections.
 */

import { getDatabase, type DatabaseConnection } from '../database';

export const PREF_SCROLL_POSITIONS = 'scroll_positions_json';
export const PREF_RECENT_SEARCHES = 'recent_journal_searches_json';
export const PREF_OTD_DISMISSED = 'otd_dismissed_date';
export const PREF_JOURNALS_CUSTOM_ORDER = 'journals_custom_order_enabled';
export const PREF_BINDER_SORT = 'binder_sort';
export const PREF_BINDER_VIEW_MODE = 'binder_view_mode';

export async function getUiPref(
  key: string,
  dbOverride?: DatabaseConnection | null
): Promise<string | null> {
  const db = dbOverride ?? getDatabase();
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

export async function setUiPref(
  key: string,
  value: string | null,
  dbOverride?: DatabaseConnection | null
): Promise<void> {
  const db = dbOverride ?? getDatabase();
  if (!db) return;
  try {
    if (value === null) {
      await db.runAsync(`DELETE FROM app_settings WHERE key = ?;`, [key]);
      return;
    }
    await db.runAsync(
      `INSERT INTO app_settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value;`,
      [key, value]
    );
  } catch {
    // Best-effort UI preference persistence
  }
}

export async function getJsonUiPref<T>(
  key: string,
  fallback: T,
  dbOverride?: DatabaseConnection | null
): Promise<T> {
  const raw = await getUiPref(key, dbOverride);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function setJsonUiPref<T>(
  key: string,
  value: T,
  dbOverride?: DatabaseConnection | null
): Promise<void> {
  await setUiPref(key, JSON.stringify(value), dbOverride);
}

/**
 * Returns segment IDs that have at least one Echo connection (cached result,
 * pinned echo, or non-dismissed resonance edge).
 */
export async function loadEchoedSegmentIds(
  dbOverride?: DatabaseConnection | null
): Promise<Set<string>> {
  const db = dbOverride ?? getDatabase();
  const ids = new Set<string>();
  if (!db) return ids;
  try {
    const rows = await db.getAllAsync<{ seg_id: string }>(
      `SELECT source_id AS seg_id FROM resonance_result_cache WHERE source_id IS NOT NULL
       UNION
       SELECT source_id AS seg_id FROM pinned_echoes WHERE source_id IS NOT NULL
       UNION
       SELECT REPLACE(source_node_id, 'journal:', '') AS seg_id
       FROM resonance_edges
       WHERE source_node_id LIKE 'journal:%' AND state != 'dismissed';`
    );
    for (const r of rows) {
      if (r.seg_id) ids.add(r.seg_id);
    }
  } catch {
    // Non-fatal if tables aren't populated yet
  }
  return ids;
}
