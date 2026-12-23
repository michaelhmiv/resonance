/**
 * Journal segment model — typed domain layer over the `journal_segments` table.
 *
 * A journal document is an ordered list of segments. Most are editable `text`
 * blocks; a few are non-editable structural markers (date dividers, verse-of-day
 * cards, footnotes, resonance cards) that sit in the same flow. Ordering is
 * purely by `position_index` (oldest first, newest last) — the list reads top
 * to bottom like a continuous living document.
 *
 * (design spec §3.1, §5.2 — segment types & positioning)
 */

import {
  MAIN_JOURNAL_ID,
  type Journal,
  type JournalLayoutMode,
  type JournalPage,
  type JournalSection,
  type JournalSegment,
  type SegmentType,
} from './types';

/** Raw SQLite row — `segment_type` is a plain string until narrowed. */
export interface SegmentRow {
  id: string;
  journal_id?: string | null;
  page_id?: string | null;
  created_at: number;
  updated_at: number;
  segment_type: string;
  text: string | null;
  position_index: number;
  parent_date: string | null;
  starred?: number | boolean | null;
  deleted_at?: number | null;
}

/** Narrow a raw DB row into a typed segment (validates `segment_type`). */
export function rowToSegment(row: SegmentRow): JournalSegment {
  return {
    id: row.id,
    journal_id: row.journal_id || MAIN_JOURNAL_ID,
    page_id: row.page_id ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    segment_type: row.segment_type as SegmentType,
    text: row.text,
    position_index: row.position_index,
    parent_date: row.parent_date,
    starred: Boolean(row.starred),
    deleted_at: row.deleted_at ?? null,
  };
}

/** Normalize a segment's `journal_id`, defaulting to `MAIN_JOURNAL_ID`. */
export function getSegmentJournalId(
  s: Pick<JournalSegment, 'journal_id'>
): string {
  return s.journal_id || MAIN_JOURNAL_ID;
}

/** Normalize a segment's `page_id` (`null` for stream journals). */
export function getSegmentPageId(
  s: Pick<JournalSegment, 'page_id'>
): string | null {
  return s.page_id ?? null;
}

/** Normalize a journal's `layout_mode`. Main Journal is always `'stream'`. */
export function getJournalLayoutMode(
  j?: Pick<Journal, 'is_main' | 'layout_mode'> | null
): JournalLayoutMode {
  if (!j || j.is_main) return 'stream';
  return j.layout_mode === 'binder' ? 'binder' : 'stream';
}

// ── Type guards / predicates ──────────────────────────────────────────────────

export function isTextSegment(s: JournalSegment): boolean {
  return s.segment_type === 'text';
}

export function isMediaSegment(s: JournalSegment): boolean {
  return (
    s.segment_type === 'voice' ||
    s.segment_type === 'photo' ||
    s.segment_type === 'video'
  );
}

export function isNonTextSegment(s: JournalSegment): boolean {
  return s.segment_type !== 'text';
}

// ── Ordering ──────────────────────────────────────────────────────────────────

/** Return a new array sorted ascending by `position_index` (oldest → newest). */
export function sortSegments(segments: JournalSegment[]): JournalSegment[] {
  return [...segments].sort((a, b) => a.position_index - b.position_index);
}

/**
 * Re-stamp `position_index` so the array is contiguous 0..n-1 in its current
 * order. Returns shallow copies; never mutates inputs.
 */
export function reindexPositions(segments: JournalSegment[]): JournalSegment[] {
  return segments.map((s, i) => ({ ...s, position_index: i }));
}

/**
 * Re-stamp `position_index` so each journal's segments are contiguous `0..n-1`
 * in their current relative order. Returns shallow copies; never mutates inputs.
 */
export function reindexPositionsByJournal(
  segments: JournalSegment[]
): JournalSegment[] {
  const counters = new Map<string, number>();
  return segments.map((s) => {
    const jid = getSegmentJournalId(s);
    const pos = counters.get(jid) ?? 0;
    counters.set(jid, pos + 1);
    return { ...s, journal_id: jid, position_index: pos };
  });
}

function segmentChronoDate(s: JournalSegment): string {
  if (s.parent_date && /^\d{4}-\d{2}-\d{2}$/.test(s.parent_date)) {
    return s.parent_date;
  }
  return parentDateFromTimestamp(s.created_at || 0);
}

/**
 * Merge `movedSegments` into `targetSegments` in strict chronological order
 * `(parent_date ASC, created_at ASC, position_index ASC, id ASC)`, preserving
 * original `parent_date` and `created_at` verbatim, stamping `journal_id` to
 * `targetJournalId` and `updated_at` to `now` on moved segments, and reindexing
 * `position_index` `0..n-1`.
 */
export function insertChronologically(
  targetSegments: JournalSegment[],
  movedSegments: JournalSegment[],
  targetJournalId: string,
  now = Date.now(),
  targetPageId: string | null = null
): JournalSegment[] {
  const movedIds = new Set(movedSegments.map((s) => s.id));
  const kept = targetSegments.filter((s) => !movedIds.has(s.id));
  const stampedMoved = movedSegments.map((s) => ({
    ...s,
    journal_id: targetJournalId,
    page_id: targetPageId ?? null,
    updated_at: now,
  }));

  const combined = [...kept, ...stampedMoved].sort((a, b) => {
    const dayA = segmentChronoDate(a);
    const dayB = segmentChronoDate(b);
    if (dayA !== dayB) return dayA.localeCompare(dayB);
    if (a.created_at !== b.created_at) return a.created_at - b.created_at;
    if (a.position_index !== b.position_index) {
      return a.position_index - b.position_index;
    }
    return a.id.localeCompare(b.id);
  });

  return combined.map((s, idx) => ({
    ...s,
    journal_id: targetJournalId,
    position_index: idx,
  }));
}

/**
 * True for segments that count as a real journal entry: non-empty text blocks
 * and media items (voice, photo, video). Excludes structural markers and empty
 * placeholder stubs.
 */
export function isCountableEntrySegment(s: JournalSegment): boolean {
  if (s.deleted_at != null) return false;
  if (isMediaSegment(s)) return true;
  if (isTextSegment(s)) return (s.text ?? '').trim().length > 0;
  return false;
}

/** Count real entries in a specific journal. */
export function countJournalEntries(
  segments: JournalSegment[],
  journalId: string
): number {
  let count = 0;
  for (const s of segments) {
    if (getSegmentJournalId(s) === journalId && isCountableEntrySegment(s)) {
      count += 1;
    }
  }
  return count;
}

/**
 * Sort active journals for the switcher sheet: Main Journal pinned first,
 * followed by journals with an explicit custom `sort_order > 0` ascending,
 * then remaining user journals ordered by most-recently-written descending
 * (falling back to the journal's `created_at` when empty).
 */
export function sortJournalsForSwitcher(
  journals: Journal[],
  segments: JournalSegment[],
  useCustomOrder = false
): Journal[] {
  const lastWritten = new Map<string, number>();
  for (const s of segments) {
    if (!isCountableEntrySegment(s)) continue;
    const jid = getSegmentJournalId(s);
    const ts = Math.max(s.updated_at || 0, s.created_at || 0);
    const prev = lastWritten.get(jid) ?? 0;
    if (ts > prev) lastWritten.set(jid, ts);
  }

  return [...journals].sort((a, b) => {
    if (a.is_main !== b.is_main) return a.is_main ? -1 : 1;
    if (a.id === MAIN_JOURNAL_ID && b.id !== MAIN_JOURNAL_ID) return -1;
    if (b.id === MAIN_JOURNAL_ID && a.id !== MAIN_JOURNAL_ID) return 1;
    if (useCustomOrder) {
      const orderA = a.sort_order ?? 0;
      const orderB = b.sort_order ?? 0;
      if (orderA !== orderB) return orderA - orderB;
    }
    const tsA = lastWritten.get(a.id) ?? a.created_at;
    const tsB = lastWritten.get(b.id) ?? b.created_at;
    if (tsA !== tsB) return tsB - tsA;
    if (a.created_at !== b.created_at) return b.created_at - a.created_at;
    return a.id.localeCompare(b.id);
  });
}

// ── Construction ──────────────────────────────────────────────────────────────

/**
 * Generate a locally-unique segment id. Combines time + randomness — good
 * enough for a single-device journal (no server coordination needed).
 */
export function generateSegmentId(): string {
  return `seg_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 12)}`;
}

/** Build a new segment object (not yet persisted). */
export function createSegment(
  type: SegmentType,
  text: string | null,
  position_index: number,
  parent_date: string | null,
  overrides?: Partial<JournalSegment>
): JournalSegment {
  const now = Date.now();
  return {
    id: overrides?.id ?? generateSegmentId(),
    journal_id: overrides?.journal_id ?? MAIN_JOURNAL_ID,
    page_id: overrides?.page_id ?? null,
    created_at: overrides?.created_at ?? now,
    updated_at: overrides?.updated_at ?? now,
    segment_type: type,
    text,
    position_index,
    parent_date,
    ...overrides,
  };
}

// ── Date helpers (local calendar day, no UTC drift) ───────────────────────────

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** `YYYY-MM-DD` for the local calendar day of `d` (defaults to now). */
export function toParentDate(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** Derive the `YYYY-MM-DD` parent date from a unix-ms timestamp. */
export function parentDateFromTimestamp(ts: number): string {
  return toParentDate(new Date(ts));
}

/** Day-of-year (1..366) for the local calendar day, used to index verse data. */
export function dayOfYear(d: Date = new Date()): number {
  const start = Date.UTC(d.getFullYear(), 0, 0);
  const diff = d.getTime() - start;
  return Math.floor(diff / 86_400_000);
}

/** Parse a `YYYY-MM-DD` string into a local Date at midnight. */
export function parentDateToDate(parentDate: string): Date {
  const [y, m, d] = parentDate.split('-').map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1);
}

/**
 * Format a date for the soft inline divider, e.g. "Wednesday, June 24".
 * Uses `Intl` when available (Hermes ships it); falls back to manual names.
 */
export function formatDateLong(d: Date = new Date()): string {
  const weekdays = [
    'Sunday',
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
  ];
  const months = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ];
  try {
    const weekday = d.toLocaleDateString('en-US', { weekday: 'long' });
    const month = d.toLocaleDateString('en-US', { month: 'long' });
    return `${weekday}, ${month} ${d.getDate()}`;
  } catch {
    return `${weekdays[d.getDay()]}, ${months[d.getMonth()]} ${d.getDate()}`;
  }
}

/**
 * True when `ts` falls on a different local calendar day than `prevParentDate`.
 * Used to decide whether a new date divider should be auto-inserted.
 */
export function isNewDay(
  ts: number,
  prevParentDate: string | null
): boolean {
  if (!prevParentDate) return true;
  return parentDateFromTimestamp(ts) !== prevParentDate;
}

// ── Daily Stream Today-Rollover Helper ───────────────────────────────────────

export interface StreamTodayState {
  /** True if the journal already has at least one segment dated `todayDate`. */
  hasToday: boolean;
  /** The trailing segment ID if it is a text segment dated `todayDate` (safe to focus on quick-tap). */
  todayTailTextSegmentId: string | null;
  /** Trailing untouched empty text segment IDs from earlier dates to prune before rolling over. */
  staleEmptyStubIds: string[];
}

/**
 * Inspects a single Daily Stream journal's ordered segments for `todayDate`
 * (`YYYY-MM-DD`). Used on app open, foreground resume, journal switch, and
 * empty-area quick-tap so writing always lands in today's section without
 * accumulating ghost blank date dividers from untouched past days.
 */
export function resolveStreamTodayState(
  journalSegments: JournalSegment[],
  todayDate: string
): StreamTodayState {
  const active = journalSegments.filter((s) => s.deleted_at == null);
  const hasToday = active.some((s) => s.parent_date === todayDate);

  const staleEmptyStubIds: string[] = [];
  for (let i = active.length - 1; i >= 0; i--) {
    const s = active[i];
    if (
      isTextSegment(s) &&
      (s.text ?? '').trim().length === 0 &&
      s.parent_date !== todayDate
    ) {
      staleEmptyStubIds.push(s.id);
    } else {
      break;
    }
  }

  const last = active[active.length - 1];
  const todayTailTextSegmentId =
    last && isTextSegment(last) && last.parent_date === todayDate ? last.id : null;

  return { hasToday, todayTailTextSegmentId, staleEmptyStubIds };
}

// ── Journal Layout Mode Conversion Helper ────────────────────────────────────

export interface JournalLayoutConversionPlan {
  targetMode: JournalLayoutMode;
  /** Newly created Loose Pages when converting stream -> binder (one per calendar day with entries). */
  createdPages: JournalPage[];
  /** Reindexed segments for this journal with page_id assigned (binder) or cleared (stream). */
  updatedSegments: JournalSegment[];
  /** Empty placeholder stub segment IDs in this journal to delete. */
  droppedEmptyStubIds: string[];
  /** Existing binder page IDs in this journal to delete & tombstone (binder -> stream). */
  deletedPageIds: string[];
  /** Existing binder section IDs in this journal to delete & tombstone (binder -> stream). */
  deletedSectionIds: string[];
}

function deriveDayPageTitle(daySegments: JournalSegment[], fallbackDate: string): string {
  for (const s of daySegments) {
    const raw = (s.text ?? '').trim();
    if (raw.length > 0) {
      const firstLine = raw.split(/\r?\n/)[0].trim();
      if (firstLine.length > 0) {
        return firstLine.length > 48 ? `${firstLine.slice(0, 47).trimEnd()}…` : firstLine;
      }
    }
  }
  return fallbackDate || 'Untitled page';
}

/**
 * Pure, deterministic conversion planner for switching an existing non-main
 * journal between `'stream'` (Daily Stream) and `'binder'` (Quiet Binder):
 *
 * - `stream -> binder`: Groups countable entries by calendar day into Loose Pages
 *   (titled from the day's first line, falling back to `YYYY-MM-DD`), assigns
 *   `page_id` to every kept segment, and drops untouched empty stubs.
 * - `binder -> stream`: Flattens all countable entries chronologically with
 *   `page_id = null`, drops empty stubs, and marks existing binder pages and
 *   sections for deletion + sync tombstoning.
 *
 * Never mutates input arrays and refuses to convert the built-in Main Journal.
 */
export function planJournalLayoutConversion(params: {
  journalId: string;
  targetMode: JournalLayoutMode;
  segments: JournalSegment[];
  pages: JournalPage[];
  sections: JournalSection[];
  generatePageId: () => string;
  now?: number;
}): JournalLayoutConversionPlan {
  const {
    journalId,
    targetMode,
    segments,
    pages,
    sections,
    generatePageId,
    now = Date.now(),
  } = params;

  if (journalId === MAIN_JOURNAL_ID) {
    throw new Error('Cannot change layout mode of the built-in Main Journal.');
  }

  const journalSegs = segments.filter(
    (s) => getSegmentJournalId(s) === journalId && s.deleted_at == null
  );
  const countable = journalSegs.filter(isCountableEntrySegment);
  const droppedEmptyStubIds = journalSegs
    .filter((s) => !isCountableEntrySegment(s))
    .map((s) => s.id);

  if (targetMode === 'binder') {
    const sorted = [...countable].sort((a, b) => {
      const dayA = segmentChronoDate(a);
      const dayB = segmentChronoDate(b);
      if (dayA !== dayB) return dayA.localeCompare(dayB);
      if (a.created_at !== b.created_at) return a.created_at - b.created_at;
      if (a.position_index !== b.position_index) return a.position_index - b.position_index;
      return a.id.localeCompare(b.id);
    });

    const byDay = new Map<string, JournalSegment[]>();
    for (const seg of sorted) {
      const day = segmentChronoDate(seg);
      const bucket = byDay.get(day);
      if (bucket) {
        bucket.push(seg);
      } else {
        byDay.set(day, [seg]);
      }
    }

    const createdPages: JournalPage[] = [];
    const updatedSegments: JournalSegment[] = [];
    let posIndex = 0;
    let pageSort = 0;

    for (const [day, daySegs] of byDay.entries()) {
      const pageId = generatePageId();
      const firstCreated = daySegs[0]?.created_at ?? now;
      createdPages.push({
        id: pageId,
        journal_id: journalId,
        section_id: null,
        title: deriveDayPageTitle(daySegs, day),
        sort_order: pageSort++,
        pinned: false,
        deleted_at: null,
        created_at: firstCreated,
        updated_at: now,
      });

      for (const seg of daySegs) {
        updatedSegments.push({
          ...seg,
          journal_id: journalId,
          page_id: pageId,
          position_index: posIndex++,
          updated_at: now,
        });
      }
    }

    return {
      targetMode: 'binder',
      createdPages,
      updatedSegments,
      droppedEmptyStubIds,
      deletedPageIds: [],
      deletedSectionIds: [],
    };
  }

  // targetMode === 'stream'
  const updatedSegments = insertChronologically([], countable, journalId, now, null);
  const deletedPageIds = pages
    .filter((p) => p.journal_id === journalId)
    .map((p) => p.id);
  const deletedSectionIds = sections
    .filter((s) => s.journal_id === journalId)
    .map((s) => s.id);

  return {
    targetMode: 'stream',
    createdPages: [],
    updatedSegments,
    droppedEmptyStubIds,
    deletedPageIds,
    deletedSectionIds,
  };
}
