/**
 * Shared constants, types, WeakMap style cache, and cached date/text helpers
 * for the modular Journal screen.
 */

import type { DiaryMediaItem, JournalPage, JournalSection, JournalSegment } from '@resonance/core/types';
import { formatDateLong } from '@resonance/core/segmentModel';
import type { ThemeColors } from '@resonance/theme';
import {
  createJournalScreenStyles,
  type JournalStyles,
} from './journalScreenStyles';

export type ListItem =
  | { kind: 'segment'; segment: JournalSegment }
  | { kind: 'verse_day'; ref: string; text: string; parentDate: string }
  | { kind: 'date_divider'; label: string; parentDate: string };

export interface CollageEntry {
  seg: JournalSegment;
  media: DiaryMediaItem;
}

export interface ScrollMemoryEntry {
  segmentId?: string;
  offsetWithinSegment?: number;
  scrollY: number;
  updatedAt: number;
}

export interface JournalEchoRequest {
  nonce: number;
  queryText: string;
  segmentId?: string;
  segmentType?: 'text' | 'voice' | 'photo' | 'video';
}

export const STREAM_WINDOW_STEP = 48;
export const JOURNAL_WINDOW_OVERSCAN = 18;
export const ESTIMATED_ITEM_HEIGHT = 96;
export const SCROLL_MEMORY_MAX = 30;
export const RECENT_SEARCHES_MAX = 8;
export const SEARCH_RESULT_INITIAL_CAP = 60;

export const EMPTY_SEGMENTS: JournalSegment[] = [];
export const EMPTY_SECTIONS: JournalSection[] = [];
export const EMPTY_PAGES: JournalPage[] = [];
export const EMPTY_TAGS: string[] = [];
export const EMPTY_DATES: string[] = [];
export const EMPTY_STRING_MAP = new Map<string, string>();
export const EMPTY_COLLAGE_RUNS = new Map<string, CollageEntry[]>();
export const EMPTY_STRING_SET = new Set<string>();

const stylesCache = new WeakMap<ThemeColors, JournalStyles>();
export function getJournalStyles(colors: ThemeColors): JournalStyles {
  let cached = stylesCache.get(colors);
  if (!cached) {
    cached = createJournalScreenStyles(colors);
    stylesCache.set(colors, cached);
  }
  return cached;
}

const DATE_LABEL_CACHE_MAX = 800;
const dateLabelCache = new Map<string, string>();

export function formatDateLabel(parentDate: string): string {
  const cached = dateLabelCache.get(parentDate);
  if (cached !== undefined) return cached;
  const [y, m, d] = parentDate.split('-').map(Number);
  const date = new Date(y, (m ?? 1) - 1, d ?? 1);
  const label = formatDateLong(date);
  if (dateLabelCache.size >= DATE_LABEL_CACHE_MAX) {
    const oldest = dateLabelCache.keys().next().value;
    if (oldest !== undefined) dateLabelCache.delete(oldest);
  }
  dateLabelCache.set(parentDate, label);
  return label;
}

export function addDaysToIso(baseIso: string, delta: number): string {
  const [y, m, d] = baseIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m ?? 1) - 1, (d ?? 1) + delta));
  return dt.toISOString().slice(0, 10);
}

export function formatDayMediaSummary(counts: {
  photos: number;
  voice: number;
  videos: number;
}): string {
  const parts: string[] = [];
  if (counts.photos > 0) parts.push(`${counts.photos} ${counts.photos === 1 ? 'photo' : 'photos'}`);
  if (counts.voice > 0) parts.push(`${counts.voice} voice`);
  if (counts.videos > 0) parts.push(`${counts.videos} ${counts.videos === 1 ? 'video' : 'videos'}`);
  return parts.join(' · ');
}

export function formatTimeShort(ts: number): string {
  return new Date(ts).toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function deriveAutoTitle(text: string): string | null {
  const lines = text.split(/\r?\n/);
  for (const raw of lines) {
    const cleaned = raw.replace(/^#+\s*/, '').replace(/^[-*•]\s+/, '').trim();
    if (cleaned.length >= 2) {
      return cleaned.length > 52 ? `${cleaned.slice(0, 51).trimEnd()}…` : cleaned;
    }
  }
  return null;
}
