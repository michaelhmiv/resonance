/**
 * Settings data access — storage accounting, export, and the destructive
 * "clear" actions used by the Privacy & Data section.
 *
 * Everything here reads or writes the single local SQLite database. No data
 * leaves the device.
 *
 * (design spec §8.2 — Storage / Privacy)
 */

import * as FileSystem from 'expo-file-system/legacy';

import { getDatabase, DATABASE_NAME } from '../database';
import { recordTombstone } from './tombstoneQueries';
import { EMBEDDING_DIM, MAIN_JOURNAL_ID } from '@resonance/core';
import { useJournalStore } from '../../journal/journalStore';
import { getDiaryStorageStats } from '../../diary/diaryMediaService';

// ── Storage accounting ────────────────────────────────────────────────────

export interface PackageStorage {
  /** Human label, e.g. "Journal", "World English Bible". */
  label: string;
  /** Number of rows / units backing this figure. */
  count: number;
  /** Estimated bytes occupied by this package's content. */
  bytes: number;
}

export interface MediaStorageBreakdown {
  voiceCount: number;
  voiceBytes: number;
  photoCount: number;
  photoBytes: number;
  videoCount: number;
  videoBytes: number;
  modelBytes: number;
  cacheBytes: number;
  totalMediaBytes: number;
}

export interface StorageInfo {
  /** On-disk size of the SQLite database file, if known. */
  dbFileSizeBytes: number;
  /** Sum of the per-package estimates (used when file size is unknown). */
  estimatedTotalBytes: number;
  packages: PackageStorage[];
  mediaBreakdown: MediaStorageBreakdown;
}

interface CountRow {
  n: number;
  chars: number | null;
}

interface TranslationRow {
  translation: string | null;
  n: number;
  chars: number | null;
}

/** Friendly name for a translation / package slug, or the raw slug. */
function translationLabel(slug: string): string {
  const map: Record<string, string> = {
    WEB: 'World English Bible',
    KJV: 'King James Version',
    ASV: 'American Standard Version',
  };
  return map[slug] ?? slug;
}

/**
 * Compute storage usage. Tries the on-disk SQLite file size for the headline
 * figure; the package breakdown is always estimated from row counts + text
 * length + vector byte size.
 */
export async function getStorageInfo(): Promise<StorageInfo> {
  const db = getDatabase();
  const packages: PackageStorage[] = [];
  let estimatedTotal = 0;
  let modelBytes = 0;

  if (db) {
    try {
      // ── Journal ──────────────────────────────────────────────────────
      const j = await db.getFirstAsync<CountRow>(
        `SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(text)), 0) AS chars
         FROM journal_segments WHERE segment_type = 'text';`
      );
      const jBytes = j?.chars ?? 0;
      packages.push({ label: 'Journal', count: j?.n ?? 0, bytes: jBytes });
      estimatedTotal += jBytes;

      // ── Per-translation Scripture ────────────────────────────────────
      const trans = await db.getAllAsync<TranslationRow>(
        `SELECT translation, COUNT(*) AS n, COALESCE(SUM(LENGTH(text)), 0) AS chars
         FROM passages
         WHERE translation IS NOT NULL
         GROUP BY translation
         ORDER BY translation;`
      );
      for (const t of trans) {
        const bytes = t.chars ?? 0;
        packages.push({
          label: translationLabel(t.translation ?? '?'),
          count: t.n,
          bytes,
        });
        estimatedTotal += bytes;
      }

      // ── Voices of the Church (translation IS NULL inside voice books) ─
      const v = await db.getFirstAsync<CountRow>(
        `SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(p.text)), 0) AS chars
         FROM passages p
         LEFT JOIN books b ON b.id = p.book_id
         WHERE p.translation IS NULL OR b.type = 'voice';`
      );
      const vBytes = v?.chars ?? 0;
      packages.push({
        label: 'Voices of the Church',
        count: v?.n ?? 0,
        bytes: vBytes,
      });
      estimatedTotal += vBytes;

      // ── Resonance vectors (journal + personal library 512d int8) ─────
      const vec = await db.getFirstAsync<CountRow>(
        `SELECT COUNT(*) AS n, 0 AS chars FROM journal_segment_vectors;`
      );
      const vecCount = vec?.n ?? 0;
      const vecBytes = vecCount * EMBEDDING_DIM * 4;
      packages.push({
        label: 'Journal vectors',
        count: vecCount,
        bytes: vecBytes,
      });
      estimatedTotal += vecBytes;

      const pv = await db.getFirstAsync<CountRow>(
        `SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(vector_int8)), 0) AS chars
         FROM passage_vectors;`
      );
      if (pv && pv.n > 0) {
        const pvBytes = (pv.chars ?? pv.n * EMBEDDING_DIM) + pv.n * 4;
        packages.push({
          label: 'Personal Library vectors (512d int8)',
          count: pv.n,
          bytes: pvBytes,
        });
        estimatedTotal += pvBytes;
      }

      const dl = await db.getFirstAsync<CountRow>(
        `SELECT COUNT(*) AS n, COALESCE(SUM(downloaded_bytes), 0) AS chars
         FROM offline_downloads
         WHERE status = 'complete';`
      );
      if (dl && (dl.chars ?? 0) > 0) {
        const dlBytes = dl.chars ?? 0;
        modelBytes = dlBytes;
        packages.push({
          label: 'Offline Resonance Engine & packs',
          count: dl.n,
          bytes: dlBytes,
        });
        estimatedTotal += dlBytes;
      }
    } catch {
      // ignore — fall through with whatever we gathered
    }
  }

  const diaryStats = await getDiaryStorageStats().catch(() => ({
    totalFiles: 0,
    voiceCount: 0,
    photoCount: 0,
    videoCount: 0,
    totalBytes: 0,
    voiceBytes: 0,
    photoBytes: 0,
    videoBytes: 0,
    thumbBytes: 0,
    cacheBytes: 0,
  }));

  const mediaBreakdown: MediaStorageBreakdown = {
    voiceCount: diaryStats.voiceCount,
    voiceBytes: diaryStats.voiceBytes,
    photoCount: diaryStats.photoCount,
    photoBytes: diaryStats.photoBytes,
    videoCount: diaryStats.videoCount,
    videoBytes: diaryStats.videoBytes,
    modelBytes,
    cacheBytes: diaryStats.cacheBytes,
    totalMediaBytes: diaryStats.voiceBytes + diaryStats.photoBytes + diaryStats.videoBytes + diaryStats.thumbBytes,
  };

  // ── On-disk database file size (the headline figure) ───────────────────
  let dbFileSizeBytes = 0;
  try {
    const dbPath = `${FileSystem.documentDirectory}SQLite/${DATABASE_NAME}`;
    const info = await FileSystem.getInfoAsync(dbPath);
    // `size` exists on native getInfoAsync results.
    const size = (info as { size?: number }).size;
    if (typeof size === 'number') {
      dbFileSizeBytes = size;
    }
  } catch {
    dbFileSizeBytes = 0;
  }

  return {
    dbFileSizeBytes,
    estimatedTotalBytes: estimatedTotal,
    packages,
    mediaBreakdown,
  };
}

/** Format a byte count as a compact human string (e.g. "1.2 MB"). */
export function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 KB';
  const KB = 1024;
  const MB = KB * 1024;
  if (bytes < MB) {
    const kb = bytes / KB;
    return kb < 10 ? `${kb.toFixed(1)} KB` : `${Math.round(kb)} KB`;
  }
  const mb = bytes / MB;
  return mb < 10 ? `${mb.toFixed(1)} MB` : `${Math.round(mb)} MB`;
}

// ── Journal export ────────────────────────────────────────────────────────

export interface JournalExport {
  /** Path to the written file, or null on failure. */
  path: string | null;
  segmentCount: number;
}

interface ExportSegRow {
  journal_id: string | null;
  created_at: number;
  segment_type: string;
  text: string | null;
  parent_date: string | null;
}

interface ExportJournalRow {
  id: string;
  name: string;
  is_main: number;
  archived_at: number | null;
}

/**
 * Export the journal as a plain-text document written to the app's document
 * directory. When >1 journal exists, entries are grouped under journal headings;
 * when only Main exists, the output format stays identical to before (Req 15).
 */
export async function exportJournalToFile(): Promise<JournalExport> {
  const db = getDatabase();
  if (!db) return { path: null, segmentCount: 0 };

  try {
    const [journals, rows] = await Promise.all([
      db.getAllAsync<ExportJournalRow>(
        `SELECT id, name, is_main, archived_at
         FROM journals
         ORDER BY is_main DESC, sort_order ASC, created_at ASC;`
      ),
      db.getAllAsync<ExportSegRow>(
        `SELECT journal_id, created_at, segment_type, text, parent_date
         FROM journal_segments
         ORDER BY COALESCE(parent_date, ''), position_index;`
      ),
    ]);

    const lines: string[] = ['Resonance — Journal Export', ''];
    const multiJournal = journals.length > 1;

    if (!multiJournal) {
      for (const r of rows) {
        if (r.segment_type === 'date_divider' && r.parent_date) {
          lines.push('', `── ${r.parent_date} ──`, '');
        } else if (r.segment_type === 'text' && r.text) {
          lines.push(r.text, '');
        }
      }
    } else {
      for (const j of journals) {
        const jRows = rows.filter(
          (r) => (r.journal_id || MAIN_JOURNAL_ID) === j.id
        );
        const label = j.is_main === 1 || j.id === MAIN_JOURNAL_ID
          ? 'Main Journal'
          : j.archived_at != null
            ? `${j.name} (Archived)`
            : j.name;
        lines.push('', `══ ${label} ══`, '');
        let lastDate: string | null = null;
        for (const r of jRows) {
          if (r.segment_type === 'text' && r.text) {
            if (r.parent_date && r.parent_date !== lastDate) {
              lines.push('', `── ${r.parent_date} ──`, '');
              lastDate = r.parent_date;
            }
            lines.push(r.text, '');
          }
        }
      }
    }

    const stamp = new Date().toISOString().slice(0, 10);
    const path = `${FileSystem.documentDirectory}resonance-journal-${stamp}.txt`;
    await FileSystem.writeAsStringAsync(
      path,
      lines.join('\n'),
      { encoding: 'utf8' }
    );

    return { path, segmentCount: rows.length };
  } catch {
    return { path: null, segmentCount: 0 };
  }
}

// ── Destructive actions ───────────────────────────────────────────────────

/**
 * Delete all journal segments (text, voice, photo, video, dividers), clean local
 * diary media files, record sync tombstones, and reset cleanly to Main Journal.
 */
export async function clearAllJournalData(): Promise<number> {
  const db = getDatabase();
  if (!db) return 0;
  try {
    // Ensure no pending debounced edits race back in after clearing
    await useJournalStore.getState().flush().catch(() => {});

    const [userJournals, allSections, allPages, allSegments, allMedia] =
      await Promise.all([
        db.getAllAsync<{ id: string }>(
          `SELECT id FROM journals WHERE is_main = 0 AND id != ?;`,
          [MAIN_JOURNAL_ID]
        ),
        db
          .getAllAsync<{ id: string }>(`SELECT id FROM journal_sections;`)
          .catch(() => []),
        db
          .getAllAsync<{ id: string }>(`SELECT id FROM journal_pages;`)
          .catch(() => []),
        db.getAllAsync<{ id: string }>(`SELECT id FROM journal_segments;`),
        db
          .getAllAsync<{ id: string; local_uri: string; thumb_uri: string | null }>(
            `SELECT id, local_uri, thumb_uri FROM diary_media;`
          )
          .catch(() => []),
      ]);

    for (const m of allMedia) {
      if (m.local_uri) {
        await FileSystem.deleteAsync(m.local_uri, { idempotent: true }).catch(() => {});
      }
      if (m.thumb_uri && m.thumb_uri !== m.local_uri) {
        await FileSystem.deleteAsync(m.thumb_uri, { idempotent: true }).catch(() => {});
      }
    }

    let removedChanges = 0;
    await db.withTransactionAsync(async () => {
      await db.runAsync(`DELETE FROM diary_media;`).catch(() => {});
      const result = await db.runAsync(`DELETE FROM journal_segments;`);
      removedChanges = result.changes;
      await db.runAsync(`DELETE FROM journal_pages;`).catch(() => {});
      await db.runAsync(`DELETE FROM journal_sections;`).catch(() => {});
      await db.runAsync(
        `DELETE FROM journals WHERE is_main = 0 AND id != ?;`,
        [MAIN_JOURNAL_ID]
      );
      for (const s of allSegments) {
        await recordTombstone('journal_segment', s.id, db);
      }
      for (const m of allMedia) {
        await recordTombstone('diary_media', m.id, db);
      }
      for (const p of allPages) {
        await recordTombstone('journal_page', p.id, db);
      }
      for (const sec of allSections) {
        await recordTombstone('journal_section', sec.id, db);
      }
      for (const j of userJournals) {
        await recordTombstone('journal', j.id, db);
      }
    });

    await useJournalStore.getState().load(db).catch(() => {});
    const { notifyDurableDataChanged } = await import('../../backup/backupDirtyNotifier');
    notifyDurableDataChanged('journal');
    return removedChanges;
  } catch {
    return 0;
  }
}

/** Delete the user's resonance (embedding) vectors. Rebuild on next index. */
export async function clearResonanceVectors(): Promise<number> {
  const db = getDatabase();
  if (!db) return 0;
  try {
    const result = await db.runAsync(
      `DELETE FROM journal_segment_vectors;`
    );
    return result.changes;
  } catch {
    return 0;
  }
}
