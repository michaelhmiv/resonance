/**
 * Echo dismissal penalties, hub-cooldown history tracking, and "Why this echo?"
 * annotation helpers for Resonance retrieval.
 */

import {
  extractBibleBookKey,
  extractEchoWhyExplanation,
  type ResonanceCard,
  type ResonanceResult,
} from '@resonance/core';
import { getDatabase } from '../db/database';
import {
  normAnchor,
  stripSourceTranslation,
  toCanonicalBookKey,
} from './resonanceVectorStore';

export interface DismissedEchoPenalties {
  passageIds: Set<number>;
  sources: Set<string>;
  bookCounts: Map<string, number>;
}

let dismissedPenaltiesCache: DismissedEchoPenalties | null = null;
let inflightDismissedLoad: Promise<DismissedEchoPenalties> | null = null;

/** Clears cached echo dismissal penalties after user feedback writes. */
export function invalidateDismissedEchoPenalties(): void {
  dismissedPenaltiesCache = null;
  inflightDismissedLoad = null;
}

export async function loadDismissedEchoPenalties(): Promise<DismissedEchoPenalties> {
  if (dismissedPenaltiesCache) return dismissedPenaltiesCache;
  if (inflightDismissedLoad) return inflightDismissedLoad;

  const db = getDatabase();
  if (!db) {
    return {
      passageIds: new Set(),
      sources: new Set(),
      bookCounts: new Map(),
    };
  }

  const loadPromise = (async (): Promise<DismissedEchoPenalties> => {
    const penalties: DismissedEchoPenalties = {
      passageIds: new Set(),
      sources: new Set(),
      bookCounts: new Map(),
    };
    try {
      const rows = await db.getAllAsync<{
        source_id: string | null;
        payload: string | null;
      }>(
        `SELECT source_id, payload
         FROM resonance_events
         WHERE event_type IN ('patterns.echo.dismissed', 'patterns.echo.not_useful', 'patterns.echo.show_less')
         ORDER BY created_at DESC
         LIMIT 300;`
      );
      const bumpBook = (raw: string | null | undefined) => {
        if (!raw) return;
        const key = raw.trim().toLowerCase();
        if (!key) return;
        penalties.bookCounts.set(key, (penalties.bookCounts.get(key) ?? 0) + 1);
      };
      for (const row of rows) {
        const sid = row.source_id?.trim() ?? '';
        if (sid) {
          penalties.sources.add(sid.toLowerCase());
          const colonIdx = sid.indexOf(':');
          if (colonIdx > 0) {
            const tail = sid.slice(colonIdx + 1).trim();
            if (/^\d+$/.test(tail)) {
              const num = Number(tail);
              if (Number.isFinite(num) && num > 0) penalties.passageIds.add(num);
            }
          } else if (/^\d+$/.test(sid)) {
            const num = Number(sid);
            if (Number.isFinite(num) && num > 0) penalties.passageIds.add(num);
          }
        }
        if (!row.payload) continue;
        try {
          const parsed = JSON.parse(row.payload) as Record<string, unknown>;
          if (typeof parsed.passageId === 'number' || typeof parsed.passageId === 'string') {
            const num = Number(parsed.passageId);
            if (Number.isFinite(num) && num > 0) penalties.passageIds.add(num);
          }
          const refStr =
            typeof parsed.ref === 'string'
              ? parsed.ref
              : typeof parsed.source === 'string'
                ? parsed.source
                : null;
          if (refStr) {
            const cleaned = stripSourceTranslation(refStr);
            if (cleaned) {
              penalties.sources.add(cleaned.toLowerCase());
              penalties.sources.add(normAnchor(cleaned));
              bumpBook(extractBibleBookKey(cleaned));
            }
          }
          if (typeof parsed.bookId === 'string' && parsed.bookId.trim()) {
            bumpBook(parsed.bookId);
          }
          if (typeof parsed.bookName === 'string' && parsed.bookName.trim()) {
            bumpBook(parsed.bookName);
          }
        } catch {
          // Ignore malformed payload JSON
        }
      }
    } catch {
      // Non-fatal: table may be empty or pre-init
    }
    dismissedPenaltiesCache = penalties;
    return penalties;
  })();

  inflightDismissedLoad = loadPromise;
  try {
    return await loadPromise;
  } finally {
    if (inflightDismissedLoad === loadPromise) {
      inflightDismissedLoad = null;
    }
  }
}

export function isCandidateDismissed(
  penalties: DismissedEchoPenalties | undefined,
  passageId: number,
  sourceLabel: string,
  precomputedSourceBase?: string
): boolean {
  if (!penalties) return false;
  if (penalties.passageIds.size === 0 && penalties.sources.size === 0) return false;
  if (passageId > 0 && penalties.passageIds.has(passageId)) return true;
  if (penalties.sources.size === 0) return false;
  const sourceBase = precomputedSourceBase ?? stripSourceTranslation(sourceLabel);
  if (penalties.sources.has(sourceLabel.trim().toLowerCase())) return true;
  if (penalties.sources.has(sourceBase.toLowerCase())) return true;
  if (penalties.sources.has(normAnchor(sourceBase))) return true;
  return false;
}

export function getDismissedBookPenalty(
  penalties: DismissedEchoPenalties | undefined,
  bookId: string,
  sourceLabel: string,
  precomputedBookIdLower?: string,
  precomputedCanonicalBook?: string
): number {
  if (!penalties || penalties.bookCounts.size === 0) return 0;
  const bookKey = precomputedBookIdLower ?? bookId.toLowerCase();
  const bibleKey = extractBibleBookKey(sourceLabel)?.toLowerCase() ?? '';
  const canonicalBook = precomputedCanonicalBook ?? toCanonicalBookKey(bookId);
  const count =
    penalties.bookCounts.get(bookKey) ??
    (bibleKey ? penalties.bookCounts.get(bibleKey) : undefined) ??
    penalties.bookCounts.get(canonicalBook) ??
    0;
  return count > 0 ? Math.min(0.12, count * 0.04) : 0;
}

export function annotateEchoResultWhy(
  queryText: string,
  res: ResonanceResult | null
): ResonanceResult | null {
  if (!res) return null;
  const annotate = (card: ResonanceCard): ResonanceCard => {
    if (card.why) return card;
    const exp = extractEchoWhyExplanation(queryText, card.text, card.provenance);
    return {
      ...card,
      why: exp.summary || null,
      sharedTerms: exp.sharedTerms.length > 0 ? exp.sharedTerms : undefined,
    };
  };
  return {
    scripture: res.scripture.map(annotate),
    voices: res.voices.map(annotate),
    pastEntries: res.pastEntries.map(annotate),
    highlights: res.highlights?.map(annotate),
  };
}

/**
 * Loads recent shown passage counts from SQLite `resonance_history` to back the
 * Hard Cap <= 3x local hub cooldown (`mergeAndApplyHubCooldown`).
 */
export async function loadRecentShownPassageCounts(windowDays = 30): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  const db = getDatabase();
  if (!db) return counts;
  const cutoff = Date.now() - windowDays * 86_400_000;
  try {
    const rows = await db.getAllAsync<{ passage_id: number; cnt: number }>(
      `SELECT passage_id, COUNT(*) AS cnt
       FROM resonance_history
       WHERE surfaced_at >= ?
         AND passage_id IS NOT NULL
       GROUP BY passage_id;`,
      [cutoff]
    );
    for (const r of rows) {
      if (r.passage_id > 0 && r.cnt > 0) {
        counts.set(String(r.passage_id), r.cnt);
      }
    }
  } catch {
    // Non-fatal: table may be empty or pre-init
  }
  return counts;
}

/** Records surfaced Scripture & Voice passages in SQLite `resonance_history` for hub cooldown. */
export async function recordShownPassages(
  segmentId: string | null,
  cards: ResonanceCard[]
): Promise<void> {
  const db = getDatabase();
  if (!db || cards.length === 0) return;
  const now = Date.now();
  try {
    for (const card of cards) {
      if (!card.passageId || card.passageId <= 0) continue;
      const id = `rh_${now.toString(36)}_${card.passageId}_${Math.random().toString(36).slice(2, 6)}`;
      await db.runAsync(
        `INSERT INTO resonance_history (id, segment_id, passage_id, surfaced_at)
         VALUES (?, ?, ?, ?);`,
        [id, segmentId, card.passageId, now]
      );
    }
  } catch {
    // Non-fatal history write
  }
}
