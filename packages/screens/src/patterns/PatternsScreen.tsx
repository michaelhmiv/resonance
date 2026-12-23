/**
 * PatternsScreen — calm, offline-capable living concordance across three lenses:
 *
 *   - Threads:  "What Kept Finding You" and multi-hop Trails Across Days.
 *   - Explore:  Study Bookshelf (66 Bible books + installed Christian literature)
 *               with uniform cloth-bound spines, a gentle Group toggle, and a
 *               live Book Bridge panel below for both visited and unread books.
 *   - Activity: Monthly multi-dot activity calendar + inline day detail with
 *               cross-day echoes, returns, and trails.
 *
 * Timeframe controls (30d | 90d | All) + a subtle "?" Spine Key button sit at
 * the top bar. All data flows through DataLayer so mobile runs 100% offline
 * against local SQLite while web uses the shared concordance engine via API.
 */

import { useState, useEffect, useCallback, useMemo, useRef, type ReactNode } from 'react';
import {
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useDataLayer } from '@resonance/core/data-layer-context';
import {
  BIBLE_BOOKS,
  BIBLE_BOOK_ABBR,
  SCRIPTURE_SHELF_GROUPS,
  emptyActivityCounts,
  eachDateInRange,
  type BookBridgeResult,
  type BookshelfVolume,
  type JournalSegment,
  type PatternDayDetail,
  type PatternDaySummary,
  type PatternFeedbackInput,
  type PatternTheme,
  type PatternTimeframe,
  type PatternsSummary,
  type PinnedEcho,
} from '@resonance/core';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  useReducedMotion,
  useThemeColors,
  webFontWeight,
  type ThemeColors,
} from '@resonance/theme';
import { PatternsSkeleton, showToast } from '@resonance/ui';
import { ExploreBookshelfLens } from './ExploreBookshelfLens';
import { ThreadsLens } from './ThreadsLens';
import { ActivityLens } from './ActivityLens';
import { SpineKeyModal } from './SpineKeyModal';

export interface PatternsScreenProps {
  onNavigateToBook?: (bookId: string, chapter?: number, verse?: number, passageId?: number) => void;
  onNavigateToJournal?: (segmentId?: string) => void;
  scrollToTopSignal?: number;
  /** Optional mobile banner rendered at the top of the scrollable content. */
  headerBanner?: ReactNode;
}

type PatternsLens = 'threads' | 'explore' | 'activity';

const TIMEFRAMES: readonly { id: PatternTimeframe; label: string }[] = [
  { id: '7d', label: 'Week' },
  { id: '30d', label: 'Month' },
  { id: '1y', label: 'Year' },
  { id: 'all', label: 'All' },
];

const LENSES: readonly { id: PatternsLens; label: string }[] = [
  { id: 'threads', label: 'Threads' },
  { id: 'explore', label: 'Explore' },
  { id: 'activity', label: 'Activity' },
];

export function PatternsScreen({
  onNavigateToBook,
  onNavigateToJournal,
  scrollToTopSignal,
  headerBanner,
}: PatternsScreenProps = {}): ReactNode {
  const colors = useThemeColors();
  const reducedMotion = useReducedMotion();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const dataLayer = useDataLayer();
  const scrollRef = useRef<ScrollView | null>(null);
  const [lens, setLens] = useState<PatternsLens>('explore');
  const [timeframe, setTimeframe] = useState<PatternTimeframe>('30d');
  const [spineKeyOpen, setSpineKeyOpen] = useState(false);

  const [summary, setSummary] = useState<PatternsSummary | null>(null);
  const [pinnedEchoes, setPinnedEchoes] = useState<PinnedEcho[]>([]);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [dayDetail, setDayDetail] = useState<PatternDayDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingDay, setLoadingDay] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [currentMonth, setCurrentMonth] = useState(new Date());
  const summarySeqRef = useRef(0);
  const daySeqRef = useRef(0);
  const pinnedEchoesRef = useRef<PinnedEcho[]>([]);
  pinnedEchoesRef.current = pinnedEchoes;

  const loadPinnedEchoes = useCallback(async () => {
    if (!dataLayer.getPinnedEchoes) return;
    try {
      const rows = await dataLayer.getPinnedEchoes();
      setPinnedEchoes(rows);
    } catch {
      // Non-fatal
    }
  }, [dataLayer]);

  const loadSummary = useCallback(async (opts?: { silent?: boolean }) => {
    const seq = ++summarySeqRef.current;
    const { start, end } = monthWindow(currentMonth);
    if (!opts?.silent) setLoading(true);
    setError(null);

    try {
      let next: PatternsSummary;
      if (dataLayer.getPatternsSummary) {
        next = await dataLayer.getPatternsSummary(start, end, timeframe);
      } else {
        const res = await fetch(
          `/api/patterns/summary?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}&timeframe=${encodeURIComponent(timeframe)}`,
        );
        if (!res.ok) throw new Error(`Patterns API ${res.status}`);
        next = (await res.json()) as PatternsSummary;
      }
      if (summarySeqRef.current !== seq) return;
      setSummary(next);
    } catch (err) {
      if (summarySeqRef.current !== seq) return;
      const message = err instanceof Error ? err.message : 'Patterns unavailable';
      setError(message);
      const fallback = await buildFallbackSummary(dataLayer, currentMonth, timeframe).catch(
        () => null,
      );
      if (summarySeqRef.current !== seq) return;
      if (fallback) setSummary(fallback);
    } finally {
      if (summarySeqRef.current === seq && !opts?.silent) setLoading(false);
    }
  }, [currentMonth, timeframe, dataLayer]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  useEffect(() => {
    void loadPinnedEchoes();
  }, [loadPinnedEchoes]);

  useEffect(() => {
    if (!scrollToTopSignal) return;
    scrollRef.current?.scrollTo({ y: 0, animated: !reducedMotion });
  }, [scrollToTopSignal, reducedMotion]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await Promise.all([loadSummary({ silent: true }), loadPinnedEchoes()]);
    } finally {
      setRefreshing(false);
    }
  }, [loadSummary, loadPinnedEchoes]);

  const handleUnpinEcho = useCallback(
    async (id: string) => {
      let removed: PinnedEcho | null = null;
      setPinnedEchoes((prev) => {
        removed = prev.find((p) => p.id === id) ?? null;
        return prev.filter((p) => p.id !== id);
      });
      if (!removed) {
        removed = pinnedEchoesRef.current.find((p) => p.id === id) ?? null;
      }
      try {
        await dataLayer.unpinEcho?.(id);
        if (removed) {
          const restored = removed;
          showToast({
            message: 'Removed saved echo',
            actionLabel: 'Undo',
            onAction: () => {
              setPinnedEchoes((prev) => [restored, ...prev]);
              void dataLayer.pinEcho?.(restored);
            },
          });
        }
      } catch {
        if (removed) {
          const restored = removed;
          setPinnedEchoes((prev) => [restored, ...prev]);
        }
      }
    },
    [dataLayer],
  );

  const handleSelectDay = useCallback(
    async (day: PatternDaySummary) => {
      const seq = ++daySeqRef.current;
      setSelectedDate(day.date);
      setDayDetail(null);
      setLoadingDay(true);
      try {
        let detail: PatternDayDetail;
        if (dataLayer.getPatternDayDetail) {
          detail = await dataLayer.getPatternDayDetail(day.date);
        } else {
          const res = await fetch(`/api/patterns/day?date=${encodeURIComponent(day.date)}`);
          if (!res.ok) throw new Error(`Day API ${res.status}`);
          detail = (await res.json()) as PatternDayDetail;
        }
        if (daySeqRef.current !== seq) return;
        setDayDetail(detail);
      } catch {
        if (daySeqRef.current !== seq) return;
        setDayDetail({
          date: day.date,
          counts: day.counts,
          journal: [],
          reading: [],
          highlights: [],
          notes: [],
          bookmarks: [],
          connections: [],
        });
      } finally {
        if (daySeqRef.current === seq) setLoadingDay(false);
      }
    },
    [dataLayer],
  );

  const handleLoadBookBridges = useCallback(
    async (kind: 'bible' | 'voice', id: string, bookId?: string): Promise<BookBridgeResult | null> => {
      try {
        if (dataLayer.getBookBridges) {
          return await dataLayer.getBookBridges(kind, id, timeframe, bookId);
        }
        const params = new URLSearchParams({ kind, id, timeframe });
        if (bookId) params.set('bookId', bookId);
        const res = await fetch(`/api/patterns/book-bridge?${params.toString()}`);
        if (!res.ok) return null;
        return (await res.json()) as BookBridgeResult;
      } catch {
        return null;
      }
    },
    [dataLayer, timeframe],
  );

  const handleFeedback = useCallback(
    async (input: PatternFeedbackInput): Promise<void> => {
      try {
        if (dataLayer.recordPatternFeedback) {
          await dataLayer.recordPatternFeedback(input);
        } else {
          await fetch('/api/patterns/feedback', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(input),
          });
        }
      } catch {
        // best-effort feedback
      }
    },
    [dataLayer],
  );

  if (loading && !summary) {
    return (
      <View style={styles.screen}>
        <PatternsSkeleton />
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      {/* Top Controls: Timeframe Pill + "?" Spine Key Button */}
      <View style={styles.controlsBar}>
        <Text
          style={styles.controlsTitle}
          numberOfLines={1}
          maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}
        >
          Patterns
        </Text>
        <View style={styles.controlsRight}>
          <View style={styles.timeframePill}>
            {TIMEFRAMES.map((tf) => {
              const active = timeframe === tf.id;
              return (
                <Pressable
                  key={tf.id}
                  onPress={() => setTimeframe(tf.id)}
                  style={({ pressed }) => [
                    styles.tfBtn,
                    active && styles.tfBtnActive,
                    pressed && !active && styles.pressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                >
                  <Text
                    style={[styles.tfBtnText, active && styles.tfBtnTextActive]}
                    maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                  >
                    {tf.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <Pressable
            onPress={() => setSpineKeyOpen(true)}
            style={({ pressed }) => [styles.helpBtn, pressed && styles.pressed]}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Bookshelf key"
          >
            <Text style={styles.helpBtnText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>?</Text>
          </Pressable>
        </View>
      </View>

      {/* 3-Lens Underline Switcher */}
      <View style={styles.lensBar}>
        {LENSES.map((item) => {
          const active = lens === item.id;
          return (
            <Pressable
              key={item.id}
              onPress={() => setLens(item.id)}
              style={({ pressed }) => [
                styles.lensTab,
                active && styles.lensTabActive,
                pressed && !active && styles.pressed,
              ]}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
            >
              <Text
                style={[styles.lensTabText, active && styles.lensTabTextActive]}
                numberOfLines={1}
                maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}
              >
                {item.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <ScrollView
        ref={scrollRef}
        style={styles.container}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void handleRefresh()}
            tintColor={colors.accent}
            colors={[colors.accent]}
          />
        }
      >
        {headerBanner}
        {lens === 'explore' ? (
          <ExploreBookshelfLens
            bookshelf={summary?.bookshelf}
            timeframe={timeframe}
            onLoadBookBridges={handleLoadBookBridges}
            onNavigateToBook={onNavigateToBook}
          />
        ) : lens === 'threads' ? (
          <ThreadsLens
            summary={summary}
            error={error}
            pinnedEchoes={pinnedEchoes}
            onUnpinEcho={(id) => void handleUnpinEcho(id)}
            onFeedback={handleFeedback}
            onNavigateToBook={onNavigateToBook}
            onNavigateToJournal={onNavigateToJournal}
          />
        ) : (
          <ActivityLens
            currentMonth={currentMonth}
            onPrevMonth={() => {
              setSelectedDate(null);
              setDayDetail(null);
              setCurrentMonth(new Date(currentMonth.getFullYear(), currentMonth.getMonth() - 1, 1));
            }}
            onNextMonth={() => {
              setSelectedDate(null);
              setDayDetail(null);
              setCurrentMonth(new Date(currentMonth.getFullYear(), currentMonth.getMonth() + 1, 1));
            }}
            summary={summary}
            selectedDate={selectedDate}
            dayDetail={dayDetail}
            loadingDay={loadingDay}
            onSelectDay={handleSelectDay}
            onFeedback={handleFeedback}
            onNavigateToBook={onNavigateToBook}
            onNavigateToJournal={onNavigateToJournal}
          />
        )}
      </ScrollView>

      <SpineKeyModal visible={spineKeyOpen} onClose={() => setSpineKeyOpen(false)} />
    </View>
  );
}

// ── Local fallback summary (if DataLayer/API fails) ─────────────────────────

async function buildFallbackSummary(
  dataLayer: ReturnType<typeof useDataLayer>,
  month: Date,
  timeframe: PatternTimeframe,
): Promise<PatternsSummary | null> {
  const { start, end } = monthWindow(month);
  const [segs, readingHistory] = await Promise.allSettled([
    dataLayer.loadSegments().catch(() => [] as JournalSegment[]),
    dataLayer.getReadingHistory(start, end).catch(() => [] as Array<{ date: string; count: number }>),
  ]);

  const entries = segs.status === 'fulfilled' ? segs.value : [];
  const byDate = new Map<string, PatternDaySummary>();
  for (const date of eachDateInRange(start, end)) {
    byDate.set(date, { date, counts: emptyActivityCounts(), dotTypes: [] });
  }

  const calendarDays = await dataLayer
    .getCalendarDays(entries, month.getFullYear(), month.getMonth())
    .catch(() => []);
  for (const cd of calendarDays) {
    const day = byDate.get(cd.date);
    if (day && cd.entryCount > 0) {
      day.counts.journal = cd.entryCount;
      day.dotTypes.push('journal');
    }
  }

  if (readingHistory.status === 'fulfilled') {
    for (const rd of readingHistory.value) {
      const day = byDate.get(rd.date);
      if (day && rd.count > 0) {
        day.counts.reading = rd.count;
        if (!day.dotTypes.includes('reading')) day.dotTypes.push('reading');
      }
    }
  }

  const themes: PatternTheme[] = localCluster(entries).map((item, index) => ({
    id: `local-${index}-${item.word}`,
    label: item.word,
    summary: `Several entries touched on ${item.word}.`,
    confidence: item.score,
    evidenceCount: 0,
    dateRange: { start, end },
    evidence: [],
  }));

  const scriptureVolumes: BookshelfVolume[] = BIBLE_BOOKS.map((b) => {
    const grp = SCRIPTURE_SHELF_GROUPS.find((g) => g.books.includes(b.name));
    return {
      kind: 'bible',
      id: b.name,
      bookId: `web_${b.name.replace(/\s+/g, '_')}`,
      spineLabel: BIBLE_BOOK_ABBR[b.name] ?? b.name.slice(0, 4),
      title: b.name,
      subtitle: `${b.testament === 'OT' ? 'Old Testament' : 'New Testament'} · ${grp?.label ?? 'Scripture'}`,
      groupId: grp?.id ?? 'law',
      testament: b.testament,
      readCount: 0,
      highlightCount: 0,
      noteCount: 0,
      bookmarkCount: 0,
      echoCount: 0,
      clothState: 'unread',
    };
  });

  return {
    window: { start, end },
    timeframe,
    recently: themes.length
      ? `Recently, several entries gathered around ${themes.slice(0, 3).map((t) => t.label).join(', ')}.`
      : 'Patterns need a few traces: journal entries, readings, highlights, or notes.',
    days: Array.from(byDate.values()),
    themes,
    echoes: [],
    findingYou: [],
    returnedTo: [],
    trails: [],
    bookshelf: {
      timeframe,
      scripture: scriptureVolumes,
      literature: [],
    },
    health: {
      journalEntryCount: entries.filter((s) => s.segment_type === 'text' && s.text).length,
      readingEventCount: 0,
      highlightCount: 0,
      noteCount: 0,
      bookmarkCount: 0,
      echoCount: 0,
    },
  };
}

function monthWindow(month: Date): { start: string; end: string } {
  const year = month.getFullYear();
  const idx = month.getMonth();
  return {
    start: `${year}-${String(idx + 1).padStart(2, '0')}-01`,
    end: `${year}-${String(idx + 1).padStart(2, '0')}-${String(new Date(year, idx + 1, 0).getDate()).padStart(2, '0')}`,
  };
}

function localCluster(segments: JournalSegment[]): Array<{ word: string; score: number }> {
  const textSegs = segments.filter((s) => s.segment_type === 'text' && s.text);
  if (textSegs.length === 0) return [];

  const stopWords = new Set([
    'the', 'a', 'an', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for', 'of', 'with', 'by',
    'is', 'was', 'are', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do', 'does',
    'this', 'that', 'these', 'those', 'i', 'me', 'my', 'we', 'us', 'our', 'you', 'your',
    'it', 'its', 'they', 'them', 'their', 'what', 'which', 'who', 'when', 'where', 'why',
    'not', 'no', 'just', 'very', 'really', 'so', 'than', 'too', 'also', 'only', 'about',
    'feel', 'feeling', 'felt', 'am', 'all',
  ]);

  const documents = textSegs.map((s) =>
    s.text!
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2 && !stopWords.has(w)),
  );
  const docFreq = new Map<string, number>();
  const tf = new Map<string, number>();
  for (const doc of documents) {
    const seen = new Set(doc);
    for (const word of seen) docFreq.set(word, (docFreq.get(word) || 0) + 1);
    for (const word of doc) tf.set(word, (tf.get(word) || 0) + 1);
  }

  const N = documents.length;
  const scored: Array<{ word: string; score: number }> = [];
  for (const [word, freq] of tf) {
    const df = docFreq.get(word) || 1;
    const idf = Math.log(N / df) + 1;
    scored.push({ word, score: freq * idf });
  }
  if (scored.length === 0) return [];

  const maxScore = Math.max(...scored.map((t) => t.score));
  return scored
    .map((t) => ({ word: t.word, score: Math.min(1, t.score / maxScore) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 6);
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    pressed: {
      opacity: 0.6,
    },
    screen: {
      flex: 1,
      backgroundColor: colors.background,
    },
    centered: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      paddingVertical: 40,
      backgroundColor: colors.background,
    },
    controlsBar: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingBottom: 10,
      gap: 8,
    },
    controlsTitle: {
      flexShrink: 1,
      minWidth: 0,
      fontFamily: fontFamilies.serifSemibold,
      ...webFontWeight('600'),
      fontSize: 22,
      color: colors.textPrimary,
    },
    controlsRight: {
      flexShrink: 0,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    timeframePill: {
      flexDirection: 'row',
      alignItems: 'center',
      borderRadius: 999,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
      padding: 2,
    },
    tfBtn: {
      minHeight: 32,
      justifyContent: 'center',
      paddingHorizontal: 11,
      paddingVertical: 5,
      borderRadius: 999,
    },
    tfBtnActive: {
      backgroundColor: colors.accent,
    },
    tfBtnText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 11.5,
      color: colors.textSecondary,
    },
    tfBtnTextActive: {
      fontFamily: fontFamilies.sansSemibold,
      ...webFontWeight('600'),
      color: colors.surface,
    },
    helpBtn: {
      width: 34,
      height: 34,
      borderRadius: 17,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
      alignItems: 'center',
      justifyContent: 'center',
    },
    helpBtnText: {
      fontFamily: fontFamilies.sansSemibold,
      ...webFontWeight('600'),
      fontSize: 13,
      color: colors.accent,
    },
    lensBar: {
      flexDirection: 'row',
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
      marginBottom: 14,
    },
    lensTab: {
      flex: 1,
      minWidth: 0,
      minHeight: 40,
      justifyContent: 'center',
      paddingVertical: 10,
      paddingHorizontal: 4,
      alignItems: 'center',
      borderBottomWidth: 2,
      borderBottomColor: 'transparent',
    },
    lensTabActive: {
      borderBottomColor: colors.textPrimary,
    },
    lensTabText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13,
      color: colors.textTertiary,
    },
    lensTabTextActive: {
      fontFamily: fontFamilies.sansSemibold,
      ...webFontWeight('600'),
      color: colors.textPrimary,
    },
    container: {
      flex: 1,
    },
    content: {
      paddingBottom: 40,
    },
  });
