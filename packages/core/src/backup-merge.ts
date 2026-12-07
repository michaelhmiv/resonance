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
  type BackupJournalSegment,
  type BackupJournalSegmentPerson,
  type BackupPersonalBook,
  type BackupReadingEvent,
  type BackupReadingProgress,
  type BackupResonanceEvent,
  type BackupTombstone,
  type MergeConflict,
  type RestoreOptions,
  type TombstoneEntityType,
} from './backup-types';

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

/** Merge tombstone lists by (entity_type, entity_id), keeping latest deleted_at. */
export function mergeTombstones(
  local: BackupTombstone[],
  remote: BackupTombstone[],
  now = Date.now()
): BackupTombstone[] {
  const map = new Map<string, BackupTombstone>();
  for (const t of [...local, ...remote]) {
    const k = `${t.entity_type}:${t.entity_id}`;
    const prev = map.get(k);
    if (!prev || t.deleted_at > prev.deleted_at) {
      map.set(k, t);
    }
  }
  return pruneExpiredTombstones(Array.from(map.values()), now);
}

function buildTombstoneMap(
  tombstones: BackupTombstone[],
  entityType: TombstoneEntityType
): Map<string, number> {
  const map = new Map<string, number>();
  for (const t of tombstones) {
    if (t.entity_type === entityType) {
      const prev = map.get(t.entity_id);
      if (prev === undefined || t.deleted_at > prev) {
        map.set(t.entity_id, t.deleted_at);
      }
    }
  }
  return map;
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

export interface JournalMergeResult {
  segments: BackupJournalSegment[];
  added: number;
  updated: number;
  conflicts: MergeConflict[];
}

/**
 * Deterministic merge of `journal_segments` (Q6, Q7):
 *  1. Merge by `id`.
 *  2. If both sides modified the same text segment with different non-empty text
 *     (and both changed since `lastSyncedAt`, or `lastSyncedAt` is unknown with
 *     different text on both sides), keep newer in place and preserve older text
 *     as an adjacent segment with a deterministic conflict ID (zero lost prose).
 *  3. Honor `journal_segment` tombstones when `honorTombstones` is true.
 *  4. Deduplicate `date_divider` and `verse_day` by `parent_date` (keep earliest).
 *  5. Sort chronologically and re-stamp contiguous `position_index` `0..n-1`.
 */
export function mergeJournalSegments(
  local: BackupJournalSegment[],
  remote: BackupJournalSegment[],
  options: {
    tombstones?: BackupTombstone[];
    honorTombstones?: boolean;
    lastSyncedAt?: number | null;
  } = {}
): JournalMergeResult {
  const honorTombstones = options.honorTombstones ?? false;
  const tombMap = honorTombstones
    ? buildTombstoneMap(options.tombstones ?? [], 'journal_segment')
    : new Map<string, number>();

  const byId = new Map<string, BackupJournalSegment>();
  for (const seg of local) {
    byId.set(seg.id, { ...seg });
  }

  let added = 0;
  let updated = 0;
  const conflicts: MergeConflict[] = [];
  const conflictCopies: BackupJournalSegment[] = [];

  for (const r of remote) {
    const existing = byId.get(r.id);
    if (!existing) {
      byId.set(r.id, { ...r });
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

    const sinceSync = options.lastSyncedAt ?? 0;
    const bothModifiedSinceSync =
      sinceSync > 0
        ? existing.updated_at > sinceSync && r.updated_at > sinceSync
        : existing.updated_at !== r.updated_at || localText !== remoteText;

    if (textDiffers && bothModifiedSinceSync) {
      // Q6: Never silently discard prose. Keep newer in place, preserve older adjacent.
      const remoteIsNewer = r.updated_at >= existing.updated_at;
      const winner = remoteIsNewer ? { ...r } : { ...existing };
      const loser = remoteIsNewer ? existing : r;
      const conflictId = `${r.id}_conflict_${loser.updated_at}`;

      byId.set(r.id, winner);
      if (!byId.has(conflictId)) {
        conflictCopies.push({
          ...loser,
          id: conflictId,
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
      byId.set(r.id, { ...r });
      updated += 1;
    }
  }

  for (const copy of conflictCopies) {
    if (!byId.has(copy.id)) {
      byId.set(copy.id, copy);
    }
  }

  // Filter tombstoned entries when two-way sync tombstones are active
  let merged = Array.from(byId.values());
  if (honorTombstones && tombMap.size > 0) {
    merged = merged.filter((seg) => {
      const deletedAt = tombMap.get(seg.id);
      return deletedAt === undefined || seg.updated_at > deletedAt;
    });
  }

  // Deduplicate structural singletons (`date_divider`, `verse_day`) per `parent_date`
  const seenDateDividers = new Set<string>();
  const seenVerseDays = new Set<string>();
  // Pre-sort so earliest created_at (then deterministic id) wins deduplication
  merged.sort((a, b) => {
    const dayA = deriveParentDate(a);
    const dayB = deriveParentDate(b);
    if (dayA !== dayB) return dayA.localeCompare(dayB);
    const ordA = segmentTypeOrder(a.segment_type);
    const ordB = segmentTypeOrder(b.segment_type);
    if (ordA !== ordB) return ordA - ordB;
    if (a.created_at !== b.created_at) return a.created_at - b.created_at;
    if (a.position_index !== b.position_index) return a.position_index - b.position_index;
    return a.id.localeCompare(b.id);
  });

  const deduped: BackupJournalSegment[] = [];
  for (const seg of merged) {
    const day = deriveParentDate(seg);
    if (seg.segment_type === 'date_divider') {
      if (seenDateDividers.has(day)) continue;
      seenDateDividers.add(day);
    } else if (seg.segment_type === 'verse_day') {
      if (seenVerseDays.has(day)) continue;
      seenVerseDays.add(day);
    }
    deduped.push(seg);
  }

  // Re-stamp contiguous position_index 0..n-1
  const reindexed = deduped.map((seg, idx) => ({
    ...seg,
    position_index: idx,
  }));

  return { segments: reindexed, added, updated, conflicts };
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
  const map = new Map<string, BackupReadingEvent>();
  for (const e of [...local, ...remote]) {
    if (!map.has(e.id)) map.set(e.id, { ...e });
  }
  return Array.from(map.values());
}

export function mergeResonanceEvents(
  local: BackupResonanceEvent[],
  remote: BackupResonanceEvent[]
): BackupResonanceEvent[] {
  const map = new Map<string, BackupResonanceEvent>();
  for (const e of [...local, ...remote]) {
    if (!map.has(e.id)) map.set(e.id, { ...e });
  }
  return Array.from(map.values());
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
    : new Map<string, number>();
  const personTomb = honor
    ? buildTombstoneMap(params.tombstones ?? [], 'diary_person')
    : new Map<string, number>();

  // Merge people by case-insensitive name (since SQLite enforces UNIQUE COLLATE NOCASE)
  const personByLowerName = new Map<string, BackupDiaryPerson>();
  const idRemap = new Map<string, string>();
  for (const p of params.localPeople) {
    const key = p.name.trim().toLowerCase();
    personByLowerName.set(key, { ...p });
    idRemap.set(p.id, p.id);
  }
  for (const rp of params.remotePeople) {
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
  const people = Array.from(personByLowerName.values()).filter((p) => {
    const deletedAt = personTomb.get(p.id);
    return deletedAt === undefined || p.created_at > deletedAt;
  });
  const validPersonIds = new Set(people.map((p) => p.id));

  // Merge media by id (LWW updated_at)
  const mediaMap = new Map<string, BackupDiaryMedia>();
  for (const m of params.localMedia) mediaMap.set(m.id, { ...m });
  for (const rm of params.remoteMedia) {
    const cur = mediaMap.get(rm.id);
    if (!cur || rm.updated_at > cur.updated_at) {
      mediaMap.set(rm.id, { ...rm });
    }
  }
  const media = Array.from(mediaMap.values()).filter((m) => {
    const deletedAt = mediaTomb.get(m.id);
    return deletedAt === undefined || m.updated_at > deletedAt;
  });
  const validMediaIds = new Set(media.map((m) => m.id));

  // Merge join tables with remapped person IDs
  const mpSet = new Set<string>();
  const mediaPeople: BackupDiaryMediaPerson[] = [];
  for (const link of [...params.localMediaPeople, ...params.remoteMediaPeople]) {
    const pid = idRemap.get(link.person_id) ?? link.person_id;
    if (!validPersonIds.has(pid) || !validMediaIds.has(link.media_id)) continue;
    const k = `${link.media_id}::${pid}`;
    if (!mpSet.has(k)) {
      mpSet.add(k);
      mediaPeople.push({ media_id: link.media_id, person_id: pid });
    }
  }

  const spSet = new Set<string>();
  const segmentPeople: BackupJournalSegmentPerson[] = [];
  for (const link of [...params.localSegmentPeople, ...params.remoteSegmentPeople]) {
    const pid = idRemap.get(link.person_id) ?? link.person_id;
    if (!validPersonIds.has(pid)) continue;
    const k = `${link.segment_id}::${pid}`;
    if (!spSet.has(k)) {
      spSet.add(k);
      segmentPeople.push({ segment_id: link.segment_id, person_id: pid });
    }
  }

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
    : new Map<string, number>();

  const byId = new Map<string, BackupPersonalBook>();
  const byHash = new Map<string, string>();
  for (const b of local) {
    byId.set(b.book_id, { ...b });
    if (b.file_hash) byHash.set(b.file_hash, b.book_id);
  }

  const addedBookIds: string[] = [];
  for (const rb of remote) {
    const existingId = byId.has(rb.book_id)
      ? rb.book_id
      : rb.file_hash
        ? byHash.get(rb.file_hash)
        : undefined;
    if (!existingId) {
      byId.set(rb.book_id, { ...rb });
      if (rb.file_hash) byHash.set(rb.file_hash, rb.book_id);
      addedBookIds.push(rb.book_id);
    } else {
      const cur = byId.get(existingId)!;
      if (rb.updated_at > cur.updated_at) {
        byId.set(existingId, {
          ...rb,
          book_id: existingId,
          // Preserve OCR passages if either side has them
          ocr_passages: rb.ocr_passages ?? cur.ocr_passages,
        });
      } else if (!cur.ocr_passages && rb.ocr_passages) {
        cur.ocr_passages = rb.ocr_passages;
      }
    }
  }

  const books = Array.from(byId.values()).filter((b) => {
    const deletedAt = tombMap.get(b.book_id);
    return deletedAt === undefined || b.updated_at > deletedAt;
  });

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
  const journalRes = mergeJournalSegments(local.journalSegments, remote.journalSegments, {
    tombstones,
    honorTombstones: options.honorTombstones,
    lastSyncedAt: options.lastSyncedAt,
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

  const localPortable = filterPortableSettings(local.portableSettings);
  const remotePortable = filterPortableSettings(remote.portableSettings);
  const portableSettings = options.applySettings
    ? { ...localPortable, ...remotePortable }
    : localPortable;

  return {
    merged: {
      formatVersion: local.formatVersion,
      schemaVersion: Math.max(local.schemaVersion, remote.schemaVersion),
      exportedAt: now,
      deviceId: local.deviceId,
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
      portableSettings,
      tombstones,
    },
    journalAdded: journalRes.added,
    journalUpdated: journalRes.updated,
    conflicts: journalRes.conflicts,
    personalBooksAdded: personalRes.addedBookIds,
  };
}
