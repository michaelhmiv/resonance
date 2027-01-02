/**
 * Pure, deterministic ID-based merge engine for Resonance Backup & Sync.
 *
 * Locked invariants:
 *  - Q1: Word-tab durable facts merged deterministically.
 *  - Q4: Portable settings filtered through PORTABLE_SETTINGS_SET allowlist.
 *  - Q6: Never silently overwrite prose on same-ID journal segment conflicts;
 *        keep newer text in place and insert older conflicting text adjacent.
 *  - Q7: Manual restore is non-destructive union-merge (`honorTombstones: false`);
 *        two-way sync honors `sync_tombstones` (pruned after 90 days).
 *  - Structural invariant: deduplicate `date_divider` and `verse_day` per
 *    `parent_date`, sort chronologically, and re-stamp `position_index` 0..n-1.
 */

import {
  PORTABLE_SETTINGS_SET,
  SUPPORTED_BACKUP_FORMAT_VERSION,
  TOMBSTONE_TTL_MS,
  type BackupAnnotation,
  type BackupBookmark,
  type BackupDiaryMedia,
  type BackupDiaryMediaPerson,
  type BackupDiaryPerson,
  type BackupDurableState,
  type BackupHighlight,
  type BackupJournal,
  type BackupJournalPage,
  type BackupJournalSection,
  type BackupJournalSegment,
  type BackupJournalSegmentPerson,
  type BackupPersonalBook,
  type BackupPinnedEcho,
  type BackupReadingEvent,
  type BackupReadingProgress,
  type BackupResonanceEvent,
  type BackupTombstone,
  type MergeConflict,
  type RestoreOptions,
  type TombstoneEntityType,
} from './backup-types';
import { MAIN_JOURNAL_ID } from './types';

export class UnsupportedBackupVersionError extends Error {
  readonly foundVersion: number;
  readonly supportedVersion: number;

  constructor(foundVersion: number, supportedVersion = SUPPORTED_BACKUP_FORMAT_VERSION) {
    super(
      `This backup uses format v${foundVersion}, which is newer than this version of Resonance supports (v${supportedVersion}). Please update Resonance to restore this backup.`
    );
    this.name = 'UnsupportedBackupVersionError';
    this.foundVersion = foundVersion;
    this.supportedVersion = supportedVersion;
  }
}

/** Hard-reject backups from a newer formatVersion (Q19). */
export function assertSupportedBackupFormat(formatVersion: number): void {
  if (
    !Number.isInteger(formatVersion) ||
    formatVersion < 1 ||
    formatVersion > SUPPORTED_BACKUP_FORMAT_VERSION
  ) {
    throw new UnsupportedBackupVersionError(formatVersion, SUPPORTED_BACKUP_FORMAT_VERSION);
  }
}

/** Filter raw `app_settings` rows through the strict portable allowlist (Q4). */
export function filterPortableSettings(
  settings: Record<string, string | null | undefined>
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(settings)) {
    if (PORTABLE_SETTINGS_SET.has(key) && typeof value === 'string') {
      out[key] = value;
    }
  }
  return out;
}

/** Prune tombstones older than TOMBSTONE_TTL_MS (90 days, Q7). */
export function pruneExpiredTombstones(
  tombstones: BackupTombstone[],
  now = Date.now()
): BackupTombstone[] {
  const cutoff = now - TOMBSTONE_TTL_MS;
  return tombstones.filter((t) => t.deleted_at >= cutoff);
}

function asciiCmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Merge tombstone lists by (entity_type, entity_id), keeping latest deleted_at. */
export function mergeTombstones(
  local: BackupTombstone[],
  remote: BackupTombstone[],
  now = Date.now()
): BackupTombstone[] {
  const map = new Map<string, BackupTombstone>();
  for (let i = 0; i < local.length; i++) {
    const t = local[i];
    const k = `${t.entity_type}:${t.entity_id}`;
    const prev = map.get(k);
    if (!prev || t.deleted_at > prev.deleted_at) map.set(k, t);
  }
  for (let i = 0; i < remote.length; i++) {
    const t = remote[i];
    const k = `${t.entity_type}:${t.entity_id}`;
    const prev = map.get(k);
    if (!prev || t.deleted_at > prev.deleted_at) map.set(k, t);
  }
  const cutoff = now - TOMBSTONE_TTL_MS;
  const out: BackupTombstone[] = [];
  for (const t of map.values()) {
    if (t.deleted_at >= cutoff) out.push(t);
  }
  return out;
}

const EMPTY_TOMB_MAP: ReadonlyMap<string, number> = new Map();

function buildTombstoneMap(
  tombstones: BackupTombstone[],
  entityType: TombstoneEntityType
): Map<string, number> {
  const map = new Map<string, number>();
  for (let i = 0; i < tombstones.length; i++) {
    const t = tombstones[i];
    if (t.entity_type === entityType) {
      const prev = map.get(t.entity_id);
      if (prev === undefined || t.deleted_at > prev) {
        map.set(t.entity_id, t.deleted_at);
      }
    }
  }
  return map;
}

function buildGroupedTombstoneMap(
  tombstones: BackupTombstone[]
): Map<TombstoneEntityType, Map<string, number>> {
  const grouped = new Map<TombstoneEntityType, Map<string, number>>();
  for (let i = 0; i < tombstones.length; i++) {
    const t = tombstones[i];
    let inner = grouped.get(t.entity_type);
    if (!inner) {
      inner = new Map<string, number>();
      grouped.set(t.entity_type, inner);
    }
    const prev = inner.get(t.entity_id);
    if (prev === undefined || t.deleted_at > prev) {
      inner.set(t.entity_id, t.deleted_at);
    }
  }
  return grouped;
}

function deriveParentDate(seg: BackupJournalSegment): string {
  if (seg.parent_date && /^\d{4}-\d{2}-\d{2}$/.test(seg.parent_date)) {
    return seg.parent_date;
  }
  const d = new Date(seg.created_at || 0);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function segmentTypeOrder(type: BackupJournalSegment['segment_type']): number {
  switch (type) {
    case 'date_divider':
      return 0;
    case 'verse_day':
      return 1;
    case 'text':
    case 'voice':
    case 'photo':
    case 'video':
      return 2;
    case 'footnote':
      return 3;
    case 'resonance_cards':
      return 4;
    default:
      return 5;
  }
}

const DEFAULT_MAIN_JOURNAL: BackupJournal = {
  id: MAIN_JOURNAL_ID,
  name: 'Main Journal',
  is_main: 1,
  layout_mode: 'stream',
  archived_at: null,
  sort_order: 0,
  created_at: 0,
  updated_at: 0,
};

export interface JournalsMergeResult {
  journals: BackupJournal[];
  validJournalIds: Set<string>;
}

/**
 * Deterministic merge of `journals` records (Backup Format v2):
 *  - Guarantees `'main'` always exists (`is_main: 1`, never archived, never tombstoned).
 *  - Merges user journals by `id` using LWW on `updated_at`.
 *  - Honors `'journal'` tombstones when `honorTombstones` is true (deleted_at >= updated_at).
 */
export function mergeJournals(
  local: BackupJournal[] = [],
  remote: BackupJournal[] = [],
  tombstones: BackupTombstone[] = [],
  honorTombstones = false
): JournalsMergeResult {
  const tombMap = honorTombstones
    ? buildTombstoneMap(tombstones, 'journal')
    : new Map<string, number>();

  const byId = new Map<string, BackupJournal>();
  byId.set(MAIN_JOURNAL_ID, { ...DEFAULT_MAIN_JOURNAL });

  for (const j of local) {
    if (j.id === MAIN_JOURNAL_ID) {
      byId.set(MAIN_JOURNAL_ID, {
        ...DEFAULT_MAIN_JOURNAL,
        name: j.name || DEFAULT_MAIN_JOURNAL.name,
        created_at: j.created_at ?? 0,
        updated_at: j.updated_at ?? 0,
      });
    } else {
      byId.set(j.id, {
        ...j,
        is_main: 0,
        layout_mode: j.layout_mode === 'binder' ? 'binder' : 'stream',
      });
    }
  }

  for (const r of remote) {
    if (r.id === MAIN_JOURNAL_ID) {
      const cur = byId.get(MAIN_JOURNAL_ID)!;
      if ((r.updated_at ?? 0) > (cur.updated_at ?? 0)) {
        byId.set(MAIN_JOURNAL_ID, {
          ...DEFAULT_MAIN_JOURNAL,
          name: r.name || DEFAULT_MAIN_JOURNAL.name,
          created_at: cur.created_at ?? r.created_at ?? 0,
          updated_at: r.updated_at ?? 0,
        });
      }
      continue;
    }
    const cur = byId.get(r.id);
    if (!cur || r.updated_at > cur.updated_at) {
      byId.set(r.id, {
        ...r,
        is_main: 0,
        layout_mode: r.layout_mode === 'binder' ? 'binder' : 'stream',
      });
    }
  }

  const journals = Array.from(byId.values())
    .filter((j) => {
      if (j.id === MAIN_JOURNAL_ID) return true;
      const deletedAt = tombMap.get(j.id);
      return deletedAt === undefined || j.updated_at > deletedAt;
    })
    .sort((a, b) => {
      if (a.id === MAIN_JOURNAL_ID) return -1;
      if (b.id === MAIN_JOURNAL_ID) return 1;
      if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
      if (a.created_at !== b.created_at) return a.created_at - b.created_at;
      return a.id.localeCompare(b.id);
    });

  return {
    journals,
    validJournalIds: new Set(journals.map((j) => j.id)),
  };
}

export interface JournalSectionsMergeResult {
  sections: BackupJournalSection[];
  sectionJournalMap: Map<string, string>;
}

/**
 * Deterministic merge of Quiet Binder `journal_sections` (Backup Format v3):
 *  - LWW by `updated_at`.
 *  - Honors `'journal_section'` tombstones when `honorTombstones` is true.
 *  - Drops sections belonging to missing/tombstoned journals.
 */
export function mergeJournalSections(
  local: BackupJournalSection[] = [],
  remote: BackupJournalSection[] = [],
  tombstones: BackupTombstone[] = [],
  honorTombstones = false,
  validJournalIds?: ReadonlySet<string>
): JournalSectionsMergeResult {
  const tombMap = honorTombstones
    ? buildTombstoneMap(tombstones, 'journal_section')
    : new Map<string, number>();

  const byId = new Map<string, BackupJournalSection>();
  for (const s of local) {
    byId.set(s.id, { ...s, parent_section_id: s.parent_section_id ?? null, deleted_at: s.deleted_at ?? null });
  }
  for (const r of remote) {
    const cur = byId.get(r.id);
    if (!cur || r.updated_at > cur.updated_at) {
      byId.set(r.id, { ...r, parent_section_id: r.parent_section_id ?? null, deleted_at: r.deleted_at ?? null });
    }
  }

  const surviving = Array.from(byId.values()).filter((s) => {
    if (validJournalIds && !validJournalIds.has(s.journal_id)) return false;
    const deletedAt = tombMap.get(s.id);
    return deletedAt === undefined || s.updated_at > deletedAt;
  });

  const survivingById = new Map<string, BackupJournalSection>();
  for (const s of surviving) survivingById.set(s.id, s);

  // O(N) memoized orphan & cycle guard for nested parent_section_id links (v4)
  const ancestorState = new Map<string, 1 | 2 | 3>(); // 1=visiting, 2=valid, 3=cycle
  const checkAncestorOk = (startId: string, journalId: string): boolean => {
    const chain: string[] = [];
    let curId: string | null = startId;
    while (curId) {
      const st = ancestorState.get(curId);
      if (st === 2) {
        const cur = survivingById.get(curId);
        const ok = Boolean(cur && cur.journal_id === journalId);
        for (let i = 0; i < chain.length; i++) ancestorState.set(chain[i], ok ? 2 : 3);
        return ok;
      }
      if (st === 1 || st === 3) {
        for (let i = 0; i < chain.length; i++) ancestorState.set(chain[i], 3);
        return false;
      }
      const cur = survivingById.get(curId);
      if (!cur || cur.journal_id !== journalId) {
        for (let i = 0; i < chain.length; i++) ancestorState.set(chain[i], 3);
        return false;
      }
      ancestorState.set(curId, 1);
      chain.push(curId);
      curId = cur.parent_section_id ?? null;
    }
    for (let i = 0; i < chain.length; i++) ancestorState.set(chain[i], 2);
    return true;
  };

  for (let i = 0; i < surviving.length; i++) {
    const s = surviving[i];
    const parentId = s.parent_section_id ?? null;
    if (!parentId) continue;
    if (parentId === s.id) {
      s.parent_section_id = null;
      continue;
    }
    const parent = survivingById.get(parentId);
    if (!parent || parent.journal_id !== s.journal_id || !checkAncestorOk(s.id, s.journal_id)) {
      s.parent_section_id = null;
    }
  }

  surviving.sort((a, b) => {
    if (a.journal_id !== b.journal_id) return asciiCmp(a.journal_id, b.journal_id);
    if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
    if (a.created_at !== b.created_at) return a.created_at - b.created_at;
    return asciiCmp(a.id, b.id);
  });

  const sectionJournalMap = new Map<string, string>();
  for (let i = 0; i < surviving.length; i++) {
    const s = surviving[i];
    sectionJournalMap.set(s.id, s.journal_id);
  }
  return { sections: surviving, sectionJournalMap };
}

export interface JournalPagesMergeResult {
  pages: BackupJournalPage[];
  pageJournalMap: Map<string, string>;
}

/**
 * Deterministic merge of Quiet Binder `journal_pages` (Backup Format v3):
 *  - LWW by `updated_at`.
 *  - Honors `'journal_page'` tombstones when `honorTombstones` is true.
 *  - Drops pages belonging to missing/tombstoned journals.
 *  - Clears `section_id` to `null` (Unfiled) if the section was deleted or belongs to another journal.
 */
export function mergeJournalPages(
  local: BackupJournalPage[] = [],
  remote: BackupJournalPage[] = [],
  tombstones: BackupTombstone[] = [],
  honorTombstones = false,
  validJournalIds?: ReadonlySet<string>,
  sectionJournalMap?: ReadonlyMap<string, string>
): JournalPagesMergeResult {
  const tombMap = honorTombstones
    ? buildTombstoneMap(tombstones, 'journal_page')
    : new Map<string, number>();

  const byId = new Map<string, BackupJournalPage>();
  for (const p of local) {
    byId.set(p.id, { ...p, section_id: p.section_id ?? null });
  }
  for (const r of remote) {
    const cur = byId.get(r.id);
    if (!cur || r.updated_at > cur.updated_at) {
      byId.set(r.id, { ...r, section_id: r.section_id ?? null });
    }
  }

  const pages = Array.from(byId.values())
    .filter((p) => {
      if (validJournalIds && !validJournalIds.has(p.journal_id)) return false;
      const deletedAt = tombMap.get(p.id);
      return deletedAt === undefined || p.updated_at > deletedAt;
    })
    .map((p) => {
      if (
        p.section_id &&
        sectionJournalMap &&
        sectionJournalMap.get(p.section_id) !== p.journal_id
      ) {
        return { ...p, section_id: null };
      }
      return p;
    })
    .sort((a, b) => {
      if (a.journal_id !== b.journal_id) return a.journal_id.localeCompare(b.journal_id);
      if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
      if (a.updated_at !== b.updated_at) return b.updated_at - a.updated_at;
      return a.id.localeCompare(b.id);
    });

  const pageJournalMap = new Map<string, string>();
  for (const p of pages) {
    pageJournalMap.set(p.id, p.journal_id);
  }
  return { pages, pageJournalMap };
}

export interface JournalMergeResult {
  segments: BackupJournalSegment[];
  added: number;
  updated: number;
  conflicts: MergeConflict[];
}

/**
 * Deterministic merge of `journal_segments` (Q6, Q7, Format v2):
 *  1. Merge by `id`.
 *  2. If both sides modified the same text segment with different non-empty text
 *     (and both changed since `lastSyncedAt`, or `lastSyncedAt` is unknown with
 *     different text on both sides), keep newer in place and preserve older text
 *     as an adjacent segment with a deterministic conflict ID (zero lost prose).
 *  3. Honor `journal_segment` tombstones when `honorTombstones` is true.
 *  4. Normalize `journal_id` to `'main'` if omitted or pointing to a deleted/missing
 *     journal (`validJournalIds` orphan guard — Req 14).
 *  5. Deduplicate `date_divider` and `verse_day` per `(journal_id, parent_date)`.
 *  6. Sort chronologically within each journal and re-stamp contiguous
 *     `position_index` `0..n-1` per `journal_id`.
 */
export function mergeJournalSegments(
  local: BackupJournalSegment[],
  remote: BackupJournalSegment[],
  options: {
    tombstones?: BackupTombstone[];
    precomputedTombMap?: ReadonlyMap<string, number>;
    honorTombstones?: boolean;
    lastSyncedAt?: number | null;
    validJournalIds?: ReadonlySet<string>;
    pageJournalMap?: ReadonlyMap<string, string>;
  } = {}
): JournalMergeResult {
  const honorTombstones = options.honorTombstones ?? false;
  const tombMap = honorTombstones
    ? (options.precomputedTombMap ?? buildTombstoneMap(options.tombstones ?? [], 'journal_segment'))
    : EMPTY_TOMB_MAP;

  const normalizeSeg = (seg: BackupJournalSegment): BackupJournalSegment => ({
    ...seg,
    journal_id: seg.journal_id || MAIN_JOURNAL_ID,
    page_id: seg.page_id ?? null,
    starred: seg.starred ? 1 : 0,
    deleted_at: seg.deleted_at ?? null,
  });

  const byId = new Map<string, BackupJournalSegment>();
  for (let i = 0; i < local.length; i++) {
    const seg = local[i];
    byId.set(seg.id, normalizeSeg(seg));
  }

  let added = 0;
  let updated = 0;
  const conflicts: MergeConflict[] = [];
  const conflictCopies: BackupJournalSegment[] = [];
  const sinceSync = options.lastSyncedAt ?? 0;

  for (let i = 0; i < remote.length; i++) {
    const r = normalizeSeg(remote[i]);
    const existing = byId.get(r.id);
    if (!existing) {
      byId.set(r.id, r);
      added += 1;
      continue;
    }

    const localText = (existing.text ?? '').trim();
    const remoteText = (r.text ?? '').trim();
    const textDiffers =
      existing.segment_type === 'text' &&
      r.segment_type === 'text' &&
      localText.length > 0 &&
      remoteText.length > 0 &&
      localText !== remoteText;

    const bothModifiedSinceSync =
      sinceSync > 0
        ? existing.updated_at > sinceSync && r.updated_at > sinceSync
        : existing.updated_at !== r.updated_at || localText !== remoteText;

    if (textDiffers && bothModifiedSinceSync) {
      // Q6: Never silently discard prose. Keep newer in place, preserve older adjacent.
      const remoteIsNewer = r.updated_at >= existing.updated_at;
      const winner = remoteIsNewer ? r : existing;
      const loser = remoteIsNewer ? existing : r;
      const conflictId = `${r.id}_conflict_${loser.updated_at}`;

      byId.set(r.id, winner);
      if (!byId.has(conflictId)) {
        conflictCopies.push({
          ...loser,
          id: conflictId,
          journal_id: winner.journal_id || MAIN_JOURNAL_ID,
          page_id: winner.page_id ?? loser.page_id ?? null,
          created_at: Math.max(winner.created_at, loser.created_at) + 1,
          updated_at: Math.max(winner.updated_at, loser.updated_at),
          parent_date: winner.parent_date ?? loser.parent_date,
        });
        conflicts.push({
          entityType: 'journal_segment',
          originalId: r.id,
          conflictCopyId: conflictId,
          parentDate: winner.parent_date ?? loser.parent_date,
        });
      }
      if (remoteIsNewer) updated += 1;
    } else if (r.updated_at > existing.updated_at) {
      byId.set(r.id, r);
      updated += 1;
    }
  }

  for (let i = 0; i < conflictCopies.length; i++) {
    const copy = conflictCopies[i];
    if (!byId.has(copy.id)) {
      byId.set(copy.id, copy);
    }
  }

  // Filter tombstones, apply orphan guard in place, and build Schwartzian sort keys in one pass
  const validJournals = options.validJournalIds;
  const pageJournalMap = options.pageJournalMap;
  const checkTombstones = honorTombstones && tombMap.size > 0;
  interface SortWrapped {
    seg: BackupJournalSegment;
    jid: string;
    isMain: boolean;
    day: string;
    ord: number;
  }
  const wrapped: SortWrapped[] = [];
  for (const seg of byId.values()) {
    if (checkTombstones) {
      const deletedAt = tombMap.get(seg.id);
      if (deletedAt !== undefined && seg.updated_at <= deletedAt) continue;
    }
    let jid = seg.journal_id || MAIN_JOURNAL_ID;
    if (validJournals && !validJournals.has(jid)) {
      jid = MAIN_JOURNAL_ID;
      seg.page_id = null;
    } else {
      if (seg.page_id && pageJournalMap && pageJournalMap.get(seg.page_id) !== jid) {
        seg.page_id = null;
      }
      if (jid === MAIN_JOURNAL_ID) seg.page_id = null;
    }
    seg.journal_id = jid;
    wrapped.push({
      seg,
      jid,
      isMain: jid === MAIN_JOURNAL_ID,
      day: deriveParentDate(seg),
      ord: segmentTypeOrder(seg.segment_type),
    });
  }

  // Sort by journal_id (main first), then chronologically within each journal
  wrapped.sort((a, b) => {
    if (a.jid !== b.jid) {
      if (a.isMain) return -1;
      if (b.isMain) return 1;
      return asciiCmp(a.jid, b.jid);
    }
    if (a.day !== b.day) return asciiCmp(a.day, b.day);
    if (a.ord !== b.ord) return a.ord - b.ord;
    if (a.seg.created_at !== b.seg.created_at) return a.seg.created_at - b.seg.created_at;
    if (a.seg.position_index !== b.seg.position_index) {
      return a.seg.position_index - b.seg.position_index;
    }
    return asciiCmp(a.seg.id, b.seg.id);
  });

  // Deduplicate structural singletons & re-stamp contiguous position_index 0..n-1 per journal_id
  const seenDateDividers = new Set<string>();
  const seenVerseDays = new Set<string>();
  const perJournalIndex = new Map<string, number>();
  const reindexed: BackupJournalSegment[] = [];
  for (let i = 0; i < wrapped.length; i++) {
    const w = wrapped[i];
    const seg = w.seg;
    if (seg.deleted_at == null) {
      if (seg.segment_type === 'date_divider') {
        const key = `${w.jid}::${w.day}`;
        if (seenDateDividers.has(key)) continue;
        seenDateDividers.add(key);
      } else if (seg.segment_type === 'verse_day') {
        const key = `${w.jid}::${w.day}`;
        if (seenVerseDays.has(key)) continue;
        seenVerseDays.add(key);
      }
    }
    const idx = perJournalIndex.get(w.jid) ?? 0;
    perJournalIndex.set(w.jid, idx + 1);
    seg.position_index = idx;
    reindexed.push(seg);
  }

  return { segments: reindexed, added, updated, conflicts };
}

export function mergePinnedEchoes(
  local: BackupPinnedEcho[] = [],
  remote: BackupPinnedEcho[] = [],
  tombstones: BackupTombstone[] = [],
  honorTombstones = false
): BackupPinnedEcho[] {
  const tombMap = honorTombstones
    ? buildTombstoneMap(tombstones, 'pinned_echo')
    : new Map<string, number>();

  const byId = new Map<string, BackupPinnedEcho>();
  for (const e of local) byId.set(e.id, { ...e });
  for (const r of remote) {
    const cur = byId.get(r.id);
    if (!cur || r.updated_at > cur.updated_at) {
      byId.set(r.id, { ...r });
    }
  }
  return Array.from(byId.values())
    .filter((e) => {
      const deletedAt = tombMap.get(e.id);
      return deletedAt === undefined || e.updated_at > deletedAt;
    })
    .sort((a, b) => b.created_at - a.created_at);
}

export function mergeHighlights(
  local: BackupHighlight[],
  remote: BackupHighlight[],
  tombstones: BackupTombstone[] = [],
  honorTombstones = false
): BackupHighlight[] {
  const tombMap = honorTombstones
    ? buildTombstoneMap(tombstones, 'highlight')
    : new Map<string, number>();
  const map = new Map<string, BackupHighlight>();
  for (const h of local) map.set(h.id, { ...h });
  for (const r of remote) {
    const cur = map.get(r.id);
    const rTs = r.updated_at ?? r.note_updated_at ?? r.created_at;
    const cTs = cur ? (cur.updated_at ?? cur.note_updated_at ?? cur.created_at) : -1;
    if (!cur || rTs > cTs) {
      map.set(r.id, { ...r });
    }
  }
  return Array.from(map.values()).filter((h) => {
    const deletedAt = tombMap.get(h.id);
    const ts = h.updated_at ?? h.note_updated_at ?? h.created_at;
    return deletedAt === undefined || ts > deletedAt;
  });
}

export function mergeAnnotations(
  local: BackupAnnotation[],
  remote: BackupAnnotation[],
  tombstones: BackupTombstone[] = [],
  honorTombstones = false
): BackupAnnotation[] {
  const tombMap = honorTombstones
    ? buildTombstoneMap(tombstones, 'annotation')
    : new Map<string, number>();
  const map = new Map<string, BackupAnnotation>();
  for (const a of local) map.set(a.id, { ...a });
  for (const r of remote) {
    const cur = map.get(r.id);
    if (!cur || r.created_at > cur.created_at) {
      map.set(r.id, { ...r });
    }
  }
  return Array.from(map.values()).filter((a) => {
    const deletedAt = tombMap.get(a.id);
    return deletedAt === undefined || a.created_at > deletedAt;
  });
}

export function mergeBookmarks(
  local: BackupBookmark[],
  remote: BackupBookmark[],
  tombstones: BackupTombstone[] = [],
  honorTombstones = false
): BackupBookmark[] {
  const tombMap = honorTombstones
    ? buildTombstoneMap(tombstones, 'bookmark')
    : new Map<string, number>();
  const byId = new Map<string, BackupBookmark>();
  const bySemanticKey = new Map<string, string>();
  const semKey = (b: BackupBookmark) =>
    `${b.book_id ?? ''}::${b.chapter_id ?? ''}::${b.verse_ref}`;

  for (const b of local) {
    byId.set(b.id, { ...b });
    bySemanticKey.set(semKey(b), b.id);
  }
  for (const r of remote) {
    const existingId = byId.has(r.id) ? r.id : bySemanticKey.get(semKey(r));
    if (!existingId) {
      byId.set(r.id, { ...r });
      bySemanticKey.set(semKey(r), r.id);
    } else {
      const cur = byId.get(existingId)!;
      if (r.created_at > cur.created_at) {
        byId.set(existingId, { ...r, id: existingId });
      }
    }
  }
  return Array.from(byId.values()).filter((b) => {
    const deletedAt = tombMap.get(b.id);
    return deletedAt === undefined || b.created_at > deletedAt;
  });
}

export function mergeReadingProgress(
  local: BackupReadingProgress[],
  remote: BackupReadingProgress[]
): BackupReadingProgress[] {
  const map = new Map<string, BackupReadingProgress>();
  for (const p of local) map.set(p.book_id, { ...p });
  for (const r of remote) {
    const cur = map.get(r.book_id);
    if (!cur || r.updated_at > cur.updated_at) {
      map.set(r.book_id, { ...r });
    }
  }
  return Array.from(map.values());
}

export function mergeReadingEvents(
  local: BackupReadingEvent[],
  remote: BackupReadingEvent[]
): BackupReadingEvent[] {
  const seen = new Set<string>();
  const out: BackupReadingEvent[] = [];
  for (let i = 0; i < local.length; i++) {
    const e = local[i];
    if (!seen.has(e.id)) {
      seen.add(e.id);
      out.push(e);
    }
  }
  for (let i = 0; i < remote.length; i++) {
    const e = remote[i];
    if (!seen.has(e.id)) {
      seen.add(e.id);
      out.push(e);
    }
  }
  return out;
}

export function mergeResonanceEvents(
  local: BackupResonanceEvent[],
  remote: BackupResonanceEvent[]
): BackupResonanceEvent[] {
  const seen = new Set<string>();
  const out: BackupResonanceEvent[] = [];
  for (let i = 0; i < local.length; i++) {
    const e = local[i];
    if (!seen.has(e.id)) {
      seen.add(e.id);
      out.push(e);
    }
  }
  for (let i = 0; i < remote.length; i++) {
    const e = remote[i];
    if (!seen.has(e.id)) {
      seen.add(e.id);
      out.push(e);
    }
  }
  return out;
}

export function mergeDiaryPeopleAndMedia(params: {
  localPeople: BackupDiaryPerson[];
  remotePeople: BackupDiaryPerson[];
  localMedia: BackupDiaryMedia[];
  remoteMedia: BackupDiaryMedia[];
  localMediaPeople: BackupDiaryMediaPerson[];
  remoteMediaPeople: BackupDiaryMediaPerson[];
  localSegmentPeople: BackupJournalSegmentPerson[];
  remoteSegmentPeople: BackupJournalSegmentPerson[];
  tombstones?: BackupTombstone[];
  honorTombstones?: boolean;
}): {
  people: BackupDiaryPerson[];
  media: BackupDiaryMedia[];
  mediaPeople: BackupDiaryMediaPerson[];
  segmentPeople: BackupJournalSegmentPerson[];
} {
  const honor = params.honorTombstones ?? false;
  const mediaTomb = honor
    ? buildTombstoneMap(params.tombstones ?? [], 'diary_media')
    : EMPTY_TOMB_MAP;
  const personTomb = honor
    ? buildTombstoneMap(params.tombstones ?? [], 'diary_person')
    : EMPTY_TOMB_MAP;

  // Merge people by case-insensitive name (since SQLite enforces UNIQUE COLLATE NOCASE)
  const personByLowerName = new Map<string, BackupDiaryPerson>();
  const idRemap = new Map<string, string>();
  for (let i = 0; i < params.localPeople.length; i++) {
    const p = params.localPeople[i];
    const key = p.name.trim().toLowerCase();
    personByLowerName.set(key, { ...p });
    idRemap.set(p.id, p.id);
  }
  for (let i = 0; i < params.remotePeople.length; i++) {
    const rp = params.remotePeople[i];
    const key = rp.name.trim().toLowerCase();
    const cur = personByLowerName.get(key);
    if (!cur) {
      personByLowerName.set(key, { ...rp });
      idRemap.set(rp.id, rp.id);
    } else {
      idRemap.set(rp.id, cur.id);
      if (!cur.relationship && rp.relationship) {
        cur.relationship = rp.relationship;
      }
    }
  }
  const people: BackupDiaryPerson[] = [];
  const validPersonIds = new Set<string>();
  for (const p of personByLowerName.values()) {
    const deletedAt = personTomb.get(p.id);
    if (deletedAt === undefined || p.created_at > deletedAt) {
      people.push(p);
      validPersonIds.add(p.id);
    }
  }

  // Merge media by id (LWW updated_at)
  const mediaMap = new Map<string, BackupDiaryMedia>();
  for (let i = 0; i < params.localMedia.length; i++) {
    const m = params.localMedia[i];
    mediaMap.set(m.id, { ...m });
  }
  for (let i = 0; i < params.remoteMedia.length; i++) {
    const rm = params.remoteMedia[i];
    const cur = mediaMap.get(rm.id);
    if (!cur || rm.updated_at > cur.updated_at) {
      mediaMap.set(rm.id, { ...rm });
    }
  }
  const media: BackupDiaryMedia[] = [];
  const validMediaIds = new Set<string>();
  for (const m of mediaMap.values()) {
    const deletedAt = mediaTomb.get(m.id);
    if (deletedAt === undefined || m.updated_at > deletedAt) {
      media.push(m);
      validMediaIds.add(m.id);
    }
  }

  // Merge join tables with remapped person IDs (avoid temp spread arrays)
  const mpSet = new Set<string>();
  const mediaPeople: BackupDiaryMediaPerson[] = [];
  const pushMp = (list: BackupDiaryMediaPerson[]) => {
    for (let i = 0; i < list.length; i++) {
      const link = list[i];
      const pid = idRemap.get(link.person_id) ?? link.person_id;
      if (!validPersonIds.has(pid) || !validMediaIds.has(link.media_id)) continue;
      const k = `${link.media_id}::${pid}`;
      if (!mpSet.has(k)) {
        mpSet.add(k);
        mediaPeople.push({ media_id: link.media_id, person_id: pid });
      }
    }
  };
  pushMp(params.localMediaPeople);
  pushMp(params.remoteMediaPeople);

  const spSet = new Set<string>();
  const segmentPeople: BackupJournalSegmentPerson[] = [];
  const pushSp = (list: BackupJournalSegmentPerson[]) => {
    for (let i = 0; i < list.length; i++) {
      const link = list[i];
      const pid = idRemap.get(link.person_id) ?? link.person_id;
      if (!validPersonIds.has(pid)) continue;
      const k = `${link.segment_id}::${pid}`;
      if (!spSet.has(k)) {
        spSet.add(k);
        segmentPeople.push({ segment_id: link.segment_id, person_id: pid });
      }
    }
  };
  pushSp(params.localSegmentPeople);
  pushSp(params.remoteSegmentPeople);

  return { people, media, mediaPeople, segmentPeople };
}

export function mergePersonalBooks(
  local: BackupPersonalBook[],
  remote: BackupPersonalBook[],
  tombstones: BackupTombstone[] = [],
  honorTombstones = false
): { books: BackupPersonalBook[]; addedBookIds: string[] } {
  const tombMap = honorTombstones
    ? buildTombstoneMap(tombstones, 'personal_book')
    : EMPTY_TOMB_MAP;

  const byId = new Map<string, BackupPersonalBook>();
  const byHash = new Map<string, string>();
  const normSha = (s: string | null | undefined): string | null =>
    s ? s.trim().toLowerCase() || null : null;
  const registerHashes = (b: BackupPersonalBook, id: string) => {
    if (b.file_hash) byHash.set(`fnv:${b.file_hash}`, id);
    const sha = normSha(b.content_sha256);
    if (sha) byHash.set(`sha:${sha}`, id);
    // Also cross-match older backups where file_hash was overwritten with 64-char sha256
    if (b.file_hash && /^[0-9a-f]{64}$/i.test(b.file_hash)) {
      byHash.set(`sha:${b.file_hash.toLowerCase()}`, id);
    }
  };
  for (let i = 0; i < local.length; i++) {
    const b = local[i];
    const normalized = { ...b, content_sha256: normSha(b.content_sha256) };
    byId.set(b.book_id, normalized);
    registerHashes(normalized, b.book_id);
  }

  const addedBookIds: string[] = [];
  for (let i = 0; i < remote.length; i++) {
    const rb = remote[i];
    const rSha = normSha(rb.content_sha256);
    const existingId = byId.has(rb.book_id)
      ? rb.book_id
      : (rSha ? byHash.get(`sha:${rSha}`) : undefined) ??
        (rb.file_hash ? byHash.get(`fnv:${rb.file_hash}`) : undefined) ??
        (rb.file_hash && /^[0-9a-f]{64}$/i.test(rb.file_hash)
          ? byHash.get(`sha:${rb.file_hash.toLowerCase()}`)
          : undefined);
    if (!existingId) {
      const normalized = { ...rb, content_sha256: rSha };
      byId.set(rb.book_id, normalized);
      registerHashes(normalized, rb.book_id);
      addedBookIds.push(rb.book_id);
    } else {
      const cur = byId.get(existingId)!;
      const mergedSha = rSha ?? normSha(cur.content_sha256);
      const mergedOrigin = rb.source_origin ?? cur.source_origin ?? null;
      if (rb.updated_at > cur.updated_at) {
        const next: BackupPersonalBook = {
          ...rb,
          book_id: existingId,
          file_hash: cur.file_hash || rb.file_hash,
          content_sha256: mergedSha,
          source_origin: mergedOrigin,
          // Preserve OCR passages if either side has them
          ocr_passages: rb.ocr_passages ?? cur.ocr_passages,
        };
        byId.set(existingId, next);
        registerHashes(next, existingId);
      } else {
        if (!cur.ocr_passages && rb.ocr_passages) cur.ocr_passages = rb.ocr_passages;
        if (!cur.content_sha256 && mergedSha) cur.content_sha256 = mergedSha;
        if (!cur.source_origin && mergedOrigin) cur.source_origin = mergedOrigin;
        registerHashes(cur, existingId);
      }
    }
  }

  const books: BackupPersonalBook[] = [];
  for (const b of byId.values()) {
    const deletedAt = tombMap.get(b.book_id);
    if (deletedAt === undefined || b.updated_at > deletedAt) books.push(b);
  }

  return { books, addedBookIds };
}

export interface FullStateMergeResult {
  merged: BackupDurableState;
  journalAdded: number;
  journalUpdated: number;
  conflicts: MergeConflict[];
  personalBooksAdded: string[];
}

/** Merge two complete `BackupDurableState` snapshots deterministically. */
export function mergeDurableState(
  local: BackupDurableState,
  remote: BackupDurableState,
  options: RestoreOptions,
  now = Date.now()
): FullStateMergeResult {
  assertSupportedBackupFormat(remote.formatVersion);

  const tombstones = mergeTombstones(local.tombstones, remote.tombstones, now);
  const groupedTombs = options.honorTombstones
    ? buildGroupedTombstoneMap(tombstones)
    : null;
  const journalsRes = mergeJournals(
    local.journals ?? [],
    remote.journals ?? [],
    tombstones,
    options.honorTombstones
  );
  const sectionsRes = mergeJournalSections(
    local.journalSections ?? [],
    remote.journalSections ?? [],
    tombstones,
    options.honorTombstones,
    journalsRes.validJournalIds
  );
  const pagesRes = mergeJournalPages(
    local.journalPages ?? [],
    remote.journalPages ?? [],
    tombstones,
    options.honorTombstones,
    journalsRes.validJournalIds,
    sectionsRes.sectionJournalMap
  );
  const journalRes = mergeJournalSegments(local.journalSegments, remote.journalSegments, {
    tombstones,
    precomputedTombMap: groupedTombs?.get('journal_segment') ?? EMPTY_TOMB_MAP,
    honorTombstones: options.honorTombstones,
    lastSyncedAt: options.lastSyncedAt,
    validJournalIds: journalsRes.validJournalIds,
    pageJournalMap: pagesRes.pageJournalMap,
  });

  const highlights = mergeHighlights(
    local.highlights,
    remote.highlights,
    tombstones,
    options.honorTombstones
  );
  const annotations = mergeAnnotations(
    local.annotations,
    remote.annotations,
    tombstones,
    options.honorTombstones
  );
  const bookmarks = mergeBookmarks(
    local.bookmarks,
    remote.bookmarks,
    tombstones,
    options.honorTombstones
  );
  const readingProgress = mergeReadingProgress(
    local.readingProgress,
    remote.readingProgress
  );
  const readingEvents = mergeReadingEvents(local.readingEvents, remote.readingEvents);
  const resonanceEvents = mergeResonanceEvents(
    local.resonanceEvents,
    remote.resonanceEvents
  );
  const diary = mergeDiaryPeopleAndMedia({
    localPeople: local.diaryPeople,
    remotePeople: remote.diaryPeople,
    localMedia: local.diaryMedia,
    remoteMedia: remote.diaryMedia,
    localMediaPeople: local.diaryMediaPeople,
    remoteMediaPeople: remote.diaryMediaPeople,
    localSegmentPeople: local.journalSegmentPeople,
    remoteSegmentPeople: remote.journalSegmentPeople,
    tombstones,
    honorTombstones: options.honorTombstones,
  });

  // Drop media/segment links whose parent segment no longer exists
  const validSegIds = new Set(journalRes.segments.map((s) => s.id));
  const filteredMedia = diary.media.filter((m) => validSegIds.has(m.segment_id));
  const validMediaIds = new Set(filteredMedia.map((m) => m.id));
  const filteredMediaPeople = diary.mediaPeople.filter((mp) =>
    validMediaIds.has(mp.media_id)
  );
  const filteredSegPeople = diary.segmentPeople.filter((sp) =>
    validSegIds.has(sp.segment_id)
  );

  const personalRes = mergePersonalBooks(
    local.personalBooks,
    remote.personalBooks,
    tombstones,
    options.honorTombstones
  );

  const pinnedEchoes = mergePinnedEchoes(
    local.pinnedEchoes ?? [],
    remote.pinnedEchoes ?? [],
    tombstones,
    options.honorTombstones
  );

  const localPortable = filterPortableSettings(local.portableSettings);
  const remotePortable = filterPortableSettings(remote.portableSettings);
  const portableSettings = options.applySettings
    ? { ...localPortable, ...remotePortable }
    : localPortable;

  return {
    merged: {
      formatVersion: Math.max(local.formatVersion, remote.formatVersion),
      schemaVersion: Math.max(local.schemaVersion, remote.schemaVersion),
      exportedAt: now,
      deviceId: local.deviceId,
      journals: journalsRes.journals,
      journalSections: sectionsRes.sections,
      journalPages: pagesRes.pages,
      journalSegments: journalRes.segments,
      highlights,
      annotations,
      bookmarks,
      readingProgress,
      readingEvents,
      resonanceEvents,
      diaryPeople: diary.people,
      diaryMedia: filteredMedia,
      diaryMediaPeople: filteredMediaPeople,
      journalSegmentPeople: filteredSegPeople,
      personalBooks: personalRes.books,
      pinnedEchoes,
      portableSettings,
      tombstones,
    },
    journalAdded: journalRes.added,
    journalUpdated: journalRes.updated,
    conflicts: journalRes.conflicts,
    personalBooksAdded: personalRes.addedBookIds,
  };
}

function yieldMergeTurn(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Cooperative async wrapper for `mergeDurableState` that yields between heavy
 * entity-table merges so multi-year syncs/restores keep event-loop stalls low.
 */
export async function mergeDurableStateAsync(
  local: BackupDurableState,
  remote: BackupDurableState,
  options: RestoreOptions,
  now = Date.now()
): Promise<FullStateMergeResult> {
  assertSupportedBackupFormat(remote.formatVersion);

  const tombstones = mergeTombstones(local.tombstones, remote.tombstones, now);
  const groupedTombs = options.honorTombstones
    ? buildGroupedTombstoneMap(tombstones)
    : null;
  const journalsRes = mergeJournals(
    local.journals ?? [],
    remote.journals ?? [],
    tombstones,
    options.honorTombstones
  );
  const sectionsRes = mergeJournalSections(
    local.journalSections ?? [],
    remote.journalSections ?? [],
    tombstones,
    options.honorTombstones,
    journalsRes.validJournalIds
  );
  const pagesRes = mergeJournalPages(
    local.journalPages ?? [],
    remote.journalPages ?? [],
    tombstones,
    options.honorTombstones,
    journalsRes.validJournalIds,
    sectionsRes.sectionJournalMap
  );
  await yieldMergeTurn();

  const journalRes = mergeJournalSegments(local.journalSegments, remote.journalSegments, {
    tombstones,
    precomputedTombMap: groupedTombs?.get('journal_segment') ?? EMPTY_TOMB_MAP,
    honorTombstones: options.honorTombstones,
    lastSyncedAt: options.lastSyncedAt,
    validJournalIds: journalsRes.validJournalIds,
    pageJournalMap: pagesRes.pageJournalMap,
  });
  await yieldMergeTurn();

  const highlights = mergeHighlights(
    local.highlights,
    remote.highlights,
    tombstones,
    options.honorTombstones
  );
  const annotations = mergeAnnotations(
    local.annotations,
    remote.annotations,
    tombstones,
    options.honorTombstones
  );
  const bookmarks = mergeBookmarks(
    local.bookmarks,
    remote.bookmarks,
    tombstones,
    options.honorTombstones
  );
  const readingProgress = mergeReadingProgress(
    local.readingProgress,
    remote.readingProgress
  );
  const readingEvents = mergeReadingEvents(local.readingEvents, remote.readingEvents);
  const resonanceEvents = mergeResonanceEvents(
    local.resonanceEvents,
    remote.resonanceEvents
  );
  await yieldMergeTurn();

  const diary = mergeDiaryPeopleAndMedia({
    localPeople: local.diaryPeople,
    remotePeople: remote.diaryPeople,
    localMedia: local.diaryMedia,
    remoteMedia: remote.diaryMedia,
    localMediaPeople: local.diaryMediaPeople,
    remoteMediaPeople: remote.diaryMediaPeople,
    localSegmentPeople: local.journalSegmentPeople,
    remoteSegmentPeople: remote.journalSegmentPeople,
    tombstones,
    honorTombstones: options.honorTombstones,
  });
  const validSegIds = new Set(journalRes.segments.map((s) => s.id));
  const filteredMedia = diary.media.filter((m) => validSegIds.has(m.segment_id));
  const validMediaIds = new Set(filteredMedia.map((m) => m.id));
  const filteredMediaPeople = diary.mediaPeople.filter((mp) =>
    validMediaIds.has(mp.media_id)
  );
  const filteredSegPeople = diary.segmentPeople.filter((sp) =>
    validSegIds.has(sp.segment_id)
  );

  const personalRes = mergePersonalBooks(
    local.personalBooks,
    remote.personalBooks,
    tombstones,
    options.honorTombstones
  );
  const pinnedEchoes = mergePinnedEchoes(
    local.pinnedEchoes ?? [],
    remote.pinnedEchoes ?? [],
    tombstones,
    options.honorTombstones
  );
  const localPortable = filterPortableSettings(local.portableSettings);
  const remotePortable = filterPortableSettings(remote.portableSettings);
  const portableSettings = options.applySettings
    ? { ...localPortable, ...remotePortable }
    : localPortable;

  return {
    merged: {
      formatVersion: Math.max(local.formatVersion, remote.formatVersion),
      schemaVersion: Math.max(local.schemaVersion, remote.schemaVersion),
      exportedAt: now,
      deviceId: local.deviceId,
      journals: journalsRes.journals,
      journalSections: sectionsRes.sections,
      journalPages: pagesRes.pages,
      journalSegments: journalRes.segments,
      highlights,
      annotations,
      bookmarks,
      readingProgress,
      readingEvents,
      resonanceEvents,
      diaryPeople: diary.people,
      diaryMedia: filteredMedia,
      diaryMediaPeople: filteredMediaPeople,
      journalSegmentPeople: filteredSegPeople,
      personalBooks: personalRes.books,
      pinnedEchoes,
      portableSettings,
      tombstones,
    },
    journalAdded: journalRes.added,
    journalUpdated: journalRes.updated,
    conflicts: journalRes.conflicts,
    personalBooksAdded: personalRes.addedBookIds,
  };
}
