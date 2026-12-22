/**
 * Pure TypeScript editor, rich-token, streak/heatmap, and Echo explanation
 * helpers shared across mobile, web, and Node verification suites.
 */

import { detectInlineScriptureSpans } from './reader-utils';

// ── 1. Smart List Continuation on Enter (#11) ───────────────────────────────

export interface TextEditResult {
  nextText: string;
  nextCursor: number;
}

const LIST_LINE_RE =
  /^([ \t]*)(?:(- \[[ xX]\] )|(\[[ xX]\] )|([-*•] )|(\d+)\. )(.*)$/;

/**
 * Compute smart list continuation when a single `'\n'` was just inserted at
 * `newlineInsertIndex` inside `prevText`.
 *
 * Returns `null` when the previous line is not a list item.
 * When the previous line is an EMPTY list item (only its prefix), exits the
 * list by clearing the prefix instead of inserting another marker.
 */
export function computeSmartListEnter(
  prevText: string,
  newlineInsertIndex: number
): TextEditResult | null {
  const safeIdx = Math.max(0, Math.min(prevText.length, newlineInsertIndex));
  const lineStart = prevText.lastIndexOf('\n', safeIdx - 1) + 1;
  const currentLine = prevText.slice(lineStart, safeIdx);
  const match = LIST_LINE_RE.exec(currentLine);
  if (!match) return null;

  const indent = match[1] ?? '';
  const dashedCheckbox = match[2];
  const bareCheckbox = match[3];
  const bullet = match[4];
  const numStr = match[5];
  const content = match[6] ?? '';

  const beforeLine = prevText.slice(0, lineStart);
  const afterCursor = prevText.slice(safeIdx);

  // Empty list item -> exit the list cleanly (remove marker, stay on line)
  if (content.trim().length === 0) {
    return {
      nextText: `${beforeLine}${afterCursor}`,
      nextCursor: beforeLine.length,
    };
  }

  let nextPrefix = '';
  if (dashedCheckbox) {
    nextPrefix = `${indent}- [ ] `;
  } else if (bareCheckbox) {
    nextPrefix = `${indent}[ ] `;
  } else if (bullet) {
    nextPrefix = `${indent}${bullet}`;
  } else if (numStr) {
    const nextNum = parseInt(numStr, 10) + 1;
    nextPrefix = `${indent}${nextNum}. `;
  }

  const inserted = `\n${nextPrefix}`;
  return {
    nextText: `${prevText.slice(0, safeIdx)}${inserted}${afterCursor}`,
    nextCursor: safeIdx + inserted.length,
  };
}

// ── 2. Smart Quotes & Em-Dash Replacement (#34) ─────────────────────────────

function isOpeningQuoteContext(charBefore: string): boolean {
  if (!charBefore) return true;
  return /[\s(\[{—–\-"'“‘]/.test(charBefore);
}

/**
 * Transform a single newly typed `-`, `"`, or `'` into `—` or contextual
 * curly quotes (`“`/`”`, `‘`/`’`). Returns `null` when no transform applies.
 *
 * Intentionally avoids converting `---` horizontal rules or existing `—`.
 */
export function applySmartTypography(
  prevText: string,
  nextText: string,
  cursorPos: number
): TextEditResult | null {
  if (nextText.length !== prevText.length + 1) return null;
  const insertedIdx = cursorPos - 1;
  if (insertedIdx < 0 || insertedIdx >= nextText.length) return null;

  const ch = nextText[insertedIdx];
  const before = insertedIdx > 0 ? nextText[insertedIdx - 1] : '';
  const before2 = insertedIdx > 1 ? nextText[insertedIdx - 2] : '';

  if (ch === '-' && before === '-' && before2 !== '-' && before2 !== '—') {
    const replaced = `${nextText.slice(0, insertedIdx - 1)}—${nextText.slice(insertedIdx + 1)}`;
    return { nextText: replaced, nextCursor: insertedIdx };
  }

  if (ch === '"') {
    const curly = isOpeningQuoteContext(before) ? '“' : '”';
    const replaced = `${nextText.slice(0, insertedIdx)}${curly}${nextText.slice(insertedIdx + 1)}`;
    return { nextText: replaced, nextCursor: cursorPos };
  }

  if (ch === "'") {
    const curly = isOpeningQuoteContext(before) ? '‘' : '’';
    const replaced = `${nextText.slice(0, insertedIdx)}${curly}${nextText.slice(insertedIdx + 1)}`;
    return { nextText: replaced, nextCursor: cursorPos };
  }

  return null;
}

// ── 3. Interactive Markdown Checkbox Toggle (#31) ───────────────────────────

const CHECKBOX_LINE_RE = /^([ \t]*(?:[-*•]\s+)?)\[([ xX])\](\s|$)/;

/** Toggle `[ ]` <-> `[x]` at `lineIndex` (0-based), preserving indent & bullet. */
export function toggleCheckboxAtLine(text: string, lineIndex: number): string {
  const lines = text.split('\n');
  if (lineIndex < 0 || lineIndex >= lines.length) return text;
  const line = lines[lineIndex];
  const m = CHECKBOX_LINE_RE.exec(line);
  if (!m) return text;
  const nextState = m[2].toLowerCase() === 'x' ? ' ' : 'x';
  lines[lineIndex] = `${m[1]}[${nextState}]${m[3]}${line.slice(m[0].length)}`;
  return lines.join('\n');
}

// ── 4. Rich Inline Tokenization (#31, #32, #33, #42, #43) ───────────────────

export type RichInlineTokenKind =
  | 'text'
  | 'url'
  | 'email'
  | 'phone'
  | 'scripture_ref'
  | 'tag'
  | 'mention';

export interface RichInlineToken {
  kind: RichInlineTokenKind;
  text: string;
  start: number;
  end: number;
  target?: string;
}

export interface RichSegmentLine {
  lineIndex: number;
  raw: string;
  checkbox?: {
    checked: boolean;
    prefix: string;
    contentStart: number;
  };
  tokens: RichInlineToken[];
}

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>()]+[^\s<>().,;:!?'"]/gi;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const PHONE_RE = /(?:^|(?<=[\s(]))(?:\+?1[-.\s]?)?(?:\(\d{3}\)|\d{3})[-.\s]\d{3}[-.\s]\d{4}\b/g;
const TAG_RE = /(?:^|(?<=\s))#([A-Za-z][A-Za-z0-9_-]{0,39})\b/g;
const MENTION_RE = /(?:^|(?<=\s))@([A-Za-z][A-Za-z0-9_.-]{0,39})\b/g;

function tokenizeInline(lineText: string): RichInlineToken[] {
  if (!lineText) return [];
  const candidates: RichInlineToken[] = [];

  const pushMatches = (
    regex: RegExp,
    kind: RichInlineTokenKind,
    targetFn: (m: RegExpExecArray) => string
  ) => {
    regex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(lineText)) !== null) {
      const text = m[0];
      candidates.push({
        kind,
        text,
        start: m.index,
        end: m.index + text.length,
        target: targetFn(m),
      });
      if (m.index === regex.lastIndex) regex.lastIndex += 1;
    }
  };

  pushMatches(URL_RE, 'url', (m) =>
    /^https?:\/\//i.test(m[0]) ? m[0] : `https://${m[0]}`
  );
  pushMatches(EMAIL_RE, 'email', (m) => `mailto:${m[0]}`);
  pushMatches(PHONE_RE, 'phone', (m) => `tel:${m[0].replace(/[^\d+]/g, '')}`);

  const scriptureSpans = detectInlineScriptureSpans(lineText);
  for (const sp of scriptureSpans) {
    candidates.push({
      kind: 'scripture_ref',
      text: lineText.slice(sp.start, sp.end),
      start: sp.start,
      end: sp.end,
      target: sp.target ?? lineText.slice(sp.start, sp.end),
    });
  }

  pushMatches(TAG_RE, 'tag', (m) => (m[1] ?? '').toLowerCase());
  pushMatches(MENTION_RE, 'mention', (m) => m[1] ?? '');

  if (candidates.length === 0) {
    return [{ kind: 'text', text: lineText, start: 0, end: lineText.length }];
  }

  // Resolve overlaps deterministically: earlier start wins; on tie, higher priority / longer span wins.
  const priority: Record<RichInlineTokenKind, number> = {
    url: 1,
    email: 2,
    scripture_ref: 3,
    phone: 4,
    tag: 5,
    mention: 6,
    text: 99,
  };
  candidates.sort((a, b) => {
    if (a.start !== b.start) return a.start - b.start;
    if (priority[a.kind] !== priority[b.kind]) return priority[a.kind] - priority[b.kind];
    return b.end - a.end;
  });

  const accepted: RichInlineToken[] = [];
  let cursor = 0;
  for (const cand of candidates) {
    if (cand.start < cursor) continue;
    if (cand.start > cursor) {
      accepted.push({
        kind: 'text',
        text: lineText.slice(cursor, cand.start),
        start: cursor,
        end: cand.start,
      });
    }
    accepted.push(cand);
    cursor = cand.end;
  }
  if (cursor < lineText.length) {
    accepted.push({
      kind: 'text',
      text: lineText.slice(cursor),
      start: cursor,
      end: lineText.length,
    });
  }
  return accepted;
}

/**
 * Parse a journal entry into structured lines with optional checkboxes and
 * non-overlapping inline tokens (URLs, emails, phones, Scripture refs, #tags, @mentions).
 */
export function parseRichSegmentTokens(text: string): RichSegmentLine[] {
  const lines = text.split('\n');
  return lines.map((raw, lineIndex) => {
    const cb = CHECKBOX_LINE_RE.exec(raw);
    if (cb) {
      const contentStart = cb[0].length;
      return {
        lineIndex,
        raw,
        checkbox: {
          checked: cb[2].toLowerCase() === 'x',
          prefix: cb[0],
          contentStart,
        },
        tokens: tokenizeInline(raw.slice(contentStart)),
      };
    }
    return {
      lineIndex,
      raw,
      tokens: tokenizeInline(raw),
    };
  });
}

// ── 5. Hashtags & Autocomplete (#42, #43) ───────────────────────────────────

/** Extract normalized unique lowercase `#tags` (ignoring pure numbers / hex colors). */
export function extractHashtags(text: string): string[] {
  const found = new Set<string>();
  TAG_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TAG_RE.exec(text)) !== null) {
    const tag = (m[1] ?? '').toLowerCase();
    if (!tag) continue;
    if (/^[0-9a-f]{3}([0-9a-f]{3})?$/.test(tag) && /\d/.test(tag)) continue;
    found.add(tag);
  }
  return Array.from(found);
}

export interface AutocompleteToken {
  trigger: '#' | '@';
  query: string;
  start: number;
  end: number;
}

const ACTIVE_TOKEN_RE = /(?:^|[\s(])([#@])([A-Za-z0-9_.-]*)$/;

/** Detect whether the caret sits inside an active `#tag` or `@person` token. */
export function getActiveAutocompleteToken(
  text: string,
  cursorPos: number
): AutocompleteToken | null {
  const safePos = Math.max(0, Math.min(text.length, cursorPos));
  const before = text.slice(0, safePos);
  const m = ACTIVE_TOKEN_RE.exec(before);
  if (!m) return null;
  const trigger = m[1] as '#' | '@';
  const query = m[2] ?? '';
  const start = safePos - query.length - 1;
  if (start < 0) return null;
  return { trigger, query, start, end: safePos };
}

// ── 6. Writing Streak & Activity Heatmap (#46) ──────────────────────────────

export interface HeatmapCell {
  date: string;
  count: number;
  level: 0 | 1 | 2 | 3;
}

export interface WritingActivityStats {
  currentStreak: number;
  longestStreak: number;
  totalDays: number;
  cells: HeatmapCell[];
}

function addDaysIso(isoDate: string, delta: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m ?? 1) - 1, (d ?? 1) + delta));
  return dt.toISOString().slice(0, 10);
}

/**
 * Compute current/longest writing streak and a quiet `weeks`-wide activity
 * heatmap ending at `today` (`YYYY-MM-DD`).
 */
export function computeWritingStreaksAndHeatmap(
  dates: Iterable<string>,
  today: string,
  weeks = 12
): WritingActivityStats {
  const counts = new Map<string, number>();
  for (const raw of dates) {
    if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) continue;
    counts.set(raw, (counts.get(raw) ?? 0) + 1);
  }

  const sortedUnique = Array.from(counts.keys()).sort();
  let longestStreak = 0;
  let running = 0;
  let prevDate: string | null = null;
  for (const d of sortedUnique) {
    if (prevDate && addDaysIso(prevDate, 1) === d) {
      running += 1;
    } else {
      running = 1;
    }
    if (running > longestStreak) longestStreak = running;
    prevDate = d;
  }

  // Current streak allows starting from today OR yesterday if the user hasn't written yet today.
  let currentStreak = 0;
  let probe = counts.has(today) ? today : addDaysIso(today, -1);
  while (counts.has(probe)) {
    currentStreak += 1;
    probe = addDaysIso(probe, -1);
  }

  const totalCells = Math.max(7, weeks * 7);
  const start = addDaysIso(today, -(totalCells - 1));
  const cells: HeatmapCell[] = [];
  for (let i = 0; i < totalCells; i++) {
    const date = addDaysIso(start, i);
    const count = counts.get(date) ?? 0;
    const level: 0 | 1 | 2 | 3 =
      count === 0 ? 0 : count === 1 ? 1 : count <= 3 ? 2 : 3;
    cells.push({ date, count, level });
  }

  return {
    currentStreak,
    longestStreak,
    totalDays: sortedUnique.length,
    cells,
  };
}

// ── 7. Echo Explain-Why Shared Concept Extractor (#79) ──────────────────────

const ECHO_STOPWORDS = new Set([
  'the', 'and', 'for', 'that', 'with', 'this', 'from', 'have', 'been', 'will',
  'your', 'into', 'they', 'their', 'what', 'when', 'where', 'which', 'about',
  'would', 'could', 'should', 'there', 'here', 'were', 'just', 'like', 'more',
  'also', 'very', 'some', 'such', 'than', 'then', 'them', 'these', 'those',
  'upon', 'unto', 'shall', 'hath', 'doth', 'thee', 'thou', 'thy', 'said',
  'came', 'went', 'made', 'much', 'only', 'over', 'even', 'back', 'still',
  'through', 'because', 'before', 'after', 'while', 'today', 'yesterday',
  'feeling', 'think', 'really', 'going', 'things', 'something',
]);

function normalizeWord(word: string): string {
  const w = word.toLowerCase().replace(/[^a-z]/g, '');
  if (w.length < 4 || ECHO_STOPWORDS.has(w)) return '';
  // Light stem normalization for common suffixes so prayer/praying/prayed match
  return w
    .replace(/(?:ing|ness|ment|tion|sion|edly|able|ible|less|ful|ies|ing)$/, '')
    .replace(/(?:ed|es|ly|s)$/, '');
}

/**
 * Extract shared concepts/phrases between a query passage and an echoed passage
 * to power lightweight, zero-LLM "Why this echoed" tooltips.
 */
export function extractEchoWhyExplanation(
  queryText: string,
  targetText: string,
  provenance?: string | null
): { sharedTerms: string[]; summary: string } {
  const qMap = new Map<string, string>();
  for (const tok of queryText.split(/\s+/)) {
    const clean = tok.toLowerCase().replace(/[^a-z]/g, '');
    const stem = normalizeWord(tok);
    if (stem.length >= 3 && !qMap.has(stem)) {
      qMap.set(stem, clean);
    }
  }

  const sharedTerms: string[] = [];
  const seenStems = new Set<string>();
  for (const tok of targetText.split(/\s+/)) {
    const clean = tok.toLowerCase().replace(/[^a-z]/g, '');
    const stem = normalizeWord(tok);
    if (stem.length >= 3 && qMap.has(stem) && !seenStems.has(stem)) {
      seenStems.add(stem);
      sharedTerms.push(clean);
      if (sharedTerms.length >= 4) break;
    }
  }

  if (sharedTerms.length > 0) {
    const termList = sharedTerms.map((t) => `"${t}"`).join(', ');
    const summary = provenance
      ? `${provenance} · Shared concepts: ${termList}`
      : `Shared concepts: ${termList}`;
    return { sharedTerms, summary };
  }

  return {
    sharedTerms: [],
    summary: provenance || 'Connected by semantic theme and meaning.',
  };
}

// ── 8. Audio Waveform & Metering Helpers (#82) ──────────────────────────────

/**
 * Normalize an expo-audio metering reading (typically `-160..0` dBFS) into a
 * calm visual bar amplitude in `[0.08, 1.0]`. Null or non-finite readings fall
 * back to `0.15` so live bars gently breathe on devices without metering.
 */
export function normalizeMeteringDb(db: number | null | undefined): number {
  if (db == null || !Number.isFinite(db)) return 0.15;
  const clamped = Math.max(-60, Math.min(0, db));
  const normalized = 0.08 + ((clamped + 60) / 60) * (1.0 - 0.08);
  return Math.round(normalized * 1000) / 1000;
}

/**
 * Downsample an arbitrary array of amplitude samples into `targetBars` rounded
 * values clamped to `[0.08, 1.0]`. Empty input returns `[]`.
 */
export function downsampleWaveformPeaks(
  samples: number[],
  targetBars = 36
): number[] {
  if (!samples || samples.length === 0) return [];
  const clean = samples.map((v) =>
    Number.isFinite(v) ? Math.max(0.08, Math.min(1.0, v)) : 0.15
  );
  const count = Math.max(1, Math.min(Math.floor(targetBars), clean.length));
  if (count === clean.length) {
    return clean.map((v) => Math.round(v * 100) / 100);
  }
  const out: number[] = [];
  const bucketSize = clean.length / count;
  for (let i = 0; i < count; i++) {
    const start = Math.floor(i * bucketSize);
    const end = Math.min(clean.length, Math.max(start + 1, Math.floor((i + 1) * bucketSize)));
    let maxVal = 0.08;
    let sumSq = 0;
    for (let j = start; j < end; j++) {
      const s = clean[j];
      if (s > maxVal) maxVal = s;
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / (end - start));
    const blended = Math.max(0.08, Math.min(1.0, maxVal * 0.65 + rms * 0.35));
    out.push(Math.round(blended * 100) / 100);
  }
  return out;
}

// ── 9. Theme Schedule Resolution (#95) ──────────────────────────────────────

function parseHourMinute(hhmm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec((hhmm ?? '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isInteger(h) || !Number.isInteger(min) || h < 0 || h > 23 || min < 0 || min > 59) {
    return null;
  }
  return h * 60 + min;
}

/**
 * Resolve the effective theme (`light` | `dark` | `warm_night`) taking into
 * account user preference, OS color scheme, and optional bedtime schedule
 * (supporting both overnight windows like `21:00–06:30` and same-day windows).
 */
export function resolveScheduledTheme(
  preference: 'auto' | 'light' | 'dark' | 'warm_night',
  systemScheme: 'light' | 'dark' | 'unspecified' | null | undefined,
  schedule: {
    enabled: boolean;
    start: string;
    end: string;
    target: 'dark' | 'warm_night';
  },
  now: Date = new Date()
): 'light' | 'dark' | 'warm_night' {
  if (schedule?.enabled) {
    const startMin = parseHourMinute(schedule.start);
    const endMin = parseHourMinute(schedule.end);
    if (startMin != null && endMin != null && startMin !== endMin) {
      const curMin = now.getHours() * 60 + now.getMinutes();
      const inWindow =
        startMin > endMin
          ? curMin >= startMin || curMin < endMin
          : curMin >= startMin && curMin < endMin;
      if (inWindow) {
        return schedule.target;
      }
    }
  }
  if (preference === 'auto') {
    return systemScheme === 'dark' ? 'dark' : 'light';
  }
  return preference;
}

// ── 10. Caret & Scroll Viewport Math ────────────────────────────────────────

export interface ComputeLocalCaretYInput {
  /** Current text inside the text block. */
  text: string;
  /** Caret character index inside `text`. */
  caretOffset: number;
  /** Measured inner width of the text block in logical pixels. */
  blockWidth: number;
  /** Font size in logical pixels. */
  fontSize: number;
  /** Line height in logical pixels. */
  lineHeight: number;
  /** Top padding inside the TextInput before line 0 (default 8). */
  topPadding?: number;
}

/**
 * Compute the block-local Y coordinate of the caret baseline relative to the
 * top of its `JournalTextBlock`.
 *
 * Intentionally excludes any outer row offset (`rowY`): `JournalScreen` adds
 * `rowY` from the ScrollView-level `onLayout` map before comparing against
 * `scrollOffset` and `viewportHeight`.
 */
export function computeLocalCaretY({
  text,
  caretOffset,
  blockWidth,
  fontSize,
  lineHeight,
  topPadding = 8,
}: ComputeLocalCaretYInput): number {
  const safeOffset = Math.max(0, Math.min(text.length, caretOffset));
  const beforeCaret = text.slice(0, safeOffset);
  const explicitLines = beforeCaret.split('\n');
  const usableWidth = Math.max(160, Number.isFinite(blockWidth) ? blockWidth : 320);
  const safeFontSize = Math.max(8, Number.isFinite(fontSize) ? fontSize : 18);
  const safeLineHeight = Math.max(safeFontSize, Number.isFinite(lineHeight) ? lineHeight : 28);
  const approxCharsPerLine = Math.max(16, Math.floor(usableWidth / (safeFontSize * 0.48)));

  let visualLine = 0;
  for (let i = 0; i < explicitLines.length; i++) {
    const len = explicitLines[i].length;
    if (i < explicitLines.length - 1) {
      visualLine += Math.max(1, Math.ceil(Math.max(1, len) / approxCharsPerLine));
    } else {
      visualLine += Math.floor(len / approxCharsPerLine);
    }
  }
  return topPadding + (visualLine + 1) * safeLineHeight;
}

export interface ComputeScrollTargetForCaretInput {
  /** Y offset of the segment's row inside the ScrollView content container. */
  rowY: number;
  /** Block-local Y offset of the caret inside the segment's editor. */
  localCaretY: number;
  /** Current ScrollView vertical scroll offset (`contentOffset.y`). */
  scrollOffset: number;
  /** Current visible ScrollView viewport height. */
  viewportHeight: number;
  /** Minimum clearance from the top of the viewport (default 56). */
  topClearance?: number;
  /** Minimum clearance from the bottom of the viewport above keyboard/bar (default 124). */
  bottomClearance?: number;
}

/**
 * Compute the ScrollView `y` target needed to keep the caret comfortably inside
 * `[scrollOffset + topClearance, scrollOffset + viewportHeight - bottomClearance]`.
 *
 * Returns `null` when the caret is already visible (no `scrollTo` needed) or
 * when viewport/layout measurements are not yet available.
 */
export function computeScrollTargetForCaret({
  rowY,
  localCaretY,
  scrollOffset,
  viewportHeight,
  topClearance = 56,
  bottomClearance = 124,
}: ComputeScrollTargetForCaretInput): number | null {
  if (
    !Number.isFinite(rowY) ||
    !Number.isFinite(localCaretY) ||
    !Number.isFinite(scrollOffset) ||
    !Number.isFinite(viewportHeight) ||
    viewportHeight <= 0
  ) {
    return null;
  }

  const absoluteCaretY = rowY + localCaretY;
  const visibleBottom = scrollOffset + viewportHeight - bottomClearance;
  const visibleTop = scrollOffset + topClearance;

  if (absoluteCaretY > visibleBottom) {
    return Math.max(0, absoluteCaretY - (viewportHeight - bottomClearance));
  }
  if (absoluteCaretY < visibleTop) {
    return Math.max(0, absoluteCaretY - topClearance);
  }
  return null;
}
