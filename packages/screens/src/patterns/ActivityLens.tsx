/**
 * ActivityLens — calm monthly calendar + inline day detail with cross-day
 * connections attached directly to each trace.
 */

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useDataLayer } from '@resonance/core/data-layer-context';
import {
  computeWritingStreaksAndHeatmap,
  emptyActivityCounts,
  parseVerseRefParts,
  toParentDate,
  type PatternActivityCounts,
  type PatternActivityType,
  type PatternConnection,
  type PatternConnectionKind,
  type PatternDayDetail,
  type PatternDaySummary,
  type PatternFeedbackInput,
  type PatternsSummary,
  type HeatmapCell,
} from '@resonance/core';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  useThemeColors,
  webFontWeight,
  type ThemeColors,
} from '@resonance/theme';

interface ActivityLensProps {
  currentMonth: Date;
  onPrevMonth: () => void;
  onNextMonth: () => void;
  summary: PatternsSummary | null;
  selectedDate: string | null;
  dayDetail: PatternDayDetail | null;
  loadingDay: boolean;
  onSelectDay: (day: PatternDaySummary) => void;
  onFeedback: (input: PatternFeedbackInput) => Promise<void>;
  onNavigateToBook?: (bookId: string, chapter?: number, verse?: number) => void;
  onNavigateToJournal?: (segmentId?: string) => void;
}

const ACTIVITY_LABELS: Record<PatternActivityType, string> = {
  journal: 'Journal',
  reading: 'Reading',
  highlight: 'Highlight',
  note: 'Note',
  bookmark: 'Bookmark',
  echo: 'Echo',
};

const ACTIVITY_COLORS: Record<PatternActivityType, string> = {
  journal: '#8b7355',
  reading: '#6b9e6b',
  highlight: '#c9a25a',
  note: '#7d79a8',
  bookmark: '#b86f52',
  echo: '#6f8fb8',
};

const CONNECTION_KIND_COLORS: Record<PatternConnectionKind, string> = {
  echo: '#c9a25a',
  returned_to: '#8b7355',
  theme: '#7d79a8',
  trail: '#6b9e6b',
};

const CONNECTION_KIND_LABELS: Record<PatternConnectionKind, string> = {
  echo: 'Cross-day echo',
  returned_to: 'Returned to',
  theme: 'Thread',
  trail: 'Trail',
};

export function ActivityLens({
  currentMonth,
  onPrevMonth,
  onNextMonth,
  summary,
  selectedDate,
  dayDetail,
  loadingDay,
  onSelectDay,
  onFeedback,
  onNavigateToBook,
  onNavigateToJournal,
}: ActivityLensProps): ReactNode {
  const colors = useThemeColors();
  const dataLayer = useDataLayer();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const calStyles = useMemo(() => createCalStyles(colors), [colors]);
  const [entryDates, setEntryDates] = useState<string[]>([]);

  useEffect(() => {
    let active = true;
    dataLayer
      .loadSegments()
      .then((segs) => {
        if (!active) return;
        const dates: string[] = [];
        for (const s of segs) {
          if (s.deleted_at) continue;
          if (s.segment_type === 'text' && (!s.text || !s.text.trim())) continue;
          if (s.parent_date) dates.push(s.parent_date);
        }
        setEntryDates(dates);
      })
      .catch(() => {
        // Non-fatal
      });
    return () => {
      active = false;
    };
  }, [dataLayer]);

  const rhythm = useMemo(
    () => computeWritingStreaksAndHeatmap(entryDates, toParentDate(), 12),
    [entryDates],
  );

  const heatmapWeeks = useMemo(() => {
    const weeks: HeatmapCell[][] = [];
    for (let i = 0; i < rhythm.cells.length; i += 7) {
      weeks.push(rhythm.cells.slice(i, i + 7));
    }
    return weeks;
  }, [rhythm.cells]);

  return (
    <View style={styles.root}>
      {/* Compact 12-week Writing Rhythm Heatmap (#46) */}
      <View style={styles.card}>
        <View style={styles.rhythmHeader}>
          <Text style={styles.sectionLabel} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
            Writing Rhythm
          </Text>
          <Text style={styles.hint} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
            {rhythm.currentStreak > 0 ? `${rhythm.currentStreak}d streak · ` : ''}
            best {rhythm.longestStreak}d · {rhythm.totalDays} days
          </Text>
        </View>
        <View style={styles.heatmapRow}>
          {heatmapWeeks.map((week, wi) => (
            <View key={wi} style={styles.heatmapCol}>
              {week.map((cell) => {
                const bg =
                  cell.level === 0
                    ? colors.background
                    : cell.level === 1
                      ? colors.accentSoft
                      : cell.level === 2
                        ? '#c9a25a80'
                        : colors.accent;
                return (
                  <Pressable
                    key={cell.date}
                    onPress={() =>
                      onSelectDay({
                        date: cell.date,
                        counts: emptyActivityCounts(),
                        dotTypes: cell.count > 0 ? ['journal'] : [],
                      })
                    }
                    hitSlop={2}
                    style={[
                      styles.heatmapCell,
                      { backgroundColor: bg },
                      selectedDate === cell.date && { borderColor: colors.textPrimary, borderWidth: 1.2 },
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel={`${cell.date}: ${cell.count} entries`}
                  />
                );
              })}
            </View>
          ))}
        </View>
      </View>

      <View style={styles.sectionHeaderRow}>
        <Text style={styles.sectionLabel} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
          Activity
        </Text>
        <Legend styles={styles} />
      </View>

      <View style={styles.card}>
        <CalendarGrid
          currentMonth={currentMonth}
          onPrev={onPrevMonth}
          onNext={onNextMonth}
          days={summary?.days ?? []}
          selectedDate={selectedDate}
          onSelectDay={onSelectDay}
          calStyles={calStyles}
        />

        {selectedDate ? (
          <>
            <View style={styles.dateLine} />
            <DayDetailInline
              detail={dayDetail}
              date={selectedDate}
              loading={loadingDay}
              onFeedback={onFeedback}
              onNavigateToBook={onNavigateToBook}
              onNavigateToJournal={onNavigateToJournal}
              styles={styles}
              accentColor={colors.accent}
            />
          </>
        ) : (
          <Text style={styles.selectHint}>Tap any day to inspect its traces & cross-day echoes.</Text>
        )}
      </View>
    </View>
  );
}

function Legend({ styles }: { styles: ReturnType<typeof createStyles> }): ReactNode {
  return (
    <View style={styles.legendRow}>
      {(['journal', 'reading', 'highlight', 'note', 'echo'] as PatternActivityType[]).map((type) => (
        <View key={type} style={styles.legendItem}>
          <View style={[styles.legendDot, { backgroundColor: ACTIVITY_COLORS[type] }]} />
          <Text style={styles.legendText}>{ACTIVITY_LABELS[type]}</Text>
        </View>
      ))}
    </View>
  );
}

function DayDetailInline({
  detail,
  date,
  loading,
  onFeedback,
  onNavigateToBook,
  onNavigateToJournal,
  styles,
  accentColor,
}: {
  detail: PatternDayDetail | null;
  date: string;
  loading: boolean;
  onFeedback: (input: PatternFeedbackInput) => Promise<void>;
  onNavigateToBook?: (bookId: string, chapter?: number, verse?: number) => void;
  onNavigateToJournal?: (segmentId?: string) => void;
  styles: ReturnType<typeof createStyles>;
  accentColor: string;
}): ReactNode {
  const displayDate = new Date(`${date}T00:00:00`).toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
  });

  if (loading) {
    return (
      <View style={styles.dayDetailWrap}>
        <Text style={styles.dateStamp}>{displayDate}</Text>
        <ActivityIndicator size="small" color={accentColor} />
      </View>
    );
  }

  if (!detail) return null;

  return (
    <View style={styles.dayDetailWrap}>
      <View style={styles.dayDetailHeader}>
        <Text style={styles.dateStamp}>{displayDate}</Text>
        <CountLine counts={detail.counts} styles={styles} />
      </View>

      <DetailSection
        title="Journal"
        items={detail.journal}
        onFeedback={onFeedback}
        onNavigateToBook={onNavigateToBook}
        styles={styles}
        renderBody={(item) =>
          onNavigateToJournal ? (
            <Pressable
              onPress={() => onNavigateToJournal(item.id)}
              style={({ pressed }) => [pressed && styles.pressed, { gap: 2 }]}
              accessibilityRole="button"
              accessibilityLabel="Open entry in Journal"
            >
              <Text style={styles.detailBody}>{item.excerpt}</Text>
              <Text style={styles.connOpen}>Open in Journal →</Text>
            </Pressable>
          ) : (
            <Text style={styles.detailBody}>{item.excerpt}</Text>
          )
        }
      />
      <DetailSection
        title="Reading"
        items={detail.reading}
        onFeedback={onFeedback}
        onNavigateToBook={onNavigateToBook}
        styles={styles}
        renderBody={(item) => <Text style={styles.detailBody}>{item.label}</Text>}
      />
      <DetailSection
        title="Highlights"
        items={detail.highlights}
        onFeedback={onFeedback}
        onNavigateToBook={onNavigateToBook}
        styles={styles}
        renderBody={(item) => (
          <Text style={styles.detailBody}>
            {[item.verseRef, item.selectedText].filter(Boolean).join(' — ')}
          </Text>
        )}
      />
      <DetailSection
        title="Notes"
        items={detail.notes}
        onFeedback={onFeedback}
        onNavigateToBook={onNavigateToBook}
        styles={styles}
        renderBody={(item) => (
          <Text style={styles.detailBody}>
            {[item.verseRef, item.noteExcerpt].filter(Boolean).join(' — ')}
          </Text>
        )}
      />
      <DetailSection
        title="Bookmarks"
        items={detail.bookmarks}
        onFeedback={onFeedback}
        onNavigateToBook={onNavigateToBook}
        styles={styles}
        renderBody={(item) => (
          <Text style={styles.detailBody}>
            {[item.verseRef, item.label].filter(Boolean).join(' — ')}
          </Text>
        )}
      />
    </View>
  );
}

function CountLine({
  counts,
  styles,
}: {
  counts: PatternActivityCounts;
  styles: ReturnType<typeof createStyles>;
}): ReactNode {
  const parts = (Object.keys(counts) as PatternActivityType[])
    .filter((type) => counts[type] > 0)
    .map((type) => `${counts[type]} ${ACTIVITY_LABELS[type]}`);
  return <Text style={styles.hint}>{parts.length ? parts.join(' · ') : 'No traces recorded on this day.'}</Text>;
}

function DetailSection<T extends { id: string; connections: PatternConnection[] }>({
  title,
  items,
  renderBody,
  onFeedback,
  onNavigateToBook,
  styles,
}: {
  title: string;
  items: T[];
  renderBody: (item: T) => ReactNode;
  onFeedback: (input: PatternFeedbackInput) => Promise<void>;
  onNavigateToBook?: (bookId: string, chapter?: number, verse?: number) => void;
  styles: ReturnType<typeof createStyles>;
}): ReactNode {
  if (items.length === 0) return null;
  return (
    <View style={styles.detailSection}>
      <Text style={styles.detailSectionTitle}>{title}</Text>
      {items.map((item) => (
        <ActivityItemRow
          key={item.id}
          item={item}
          renderBody={() => renderBody(item)}
          onFeedback={onFeedback}
          onNavigateToBook={onNavigateToBook}
          styles={styles}
        />
      ))}
    </View>
  );
}

function ActivityItemRow<T extends { id: string; connections: PatternConnection[] }>({
  item,
  renderBody,
  onFeedback,
  onNavigateToBook,
  styles,
}: {
  item: T;
  renderBody: () => ReactNode;
  onFeedback: (input: PatternFeedbackInput) => Promise<void>;
  onNavigateToBook?: (bookId: string, chapter?: number, verse?: number) => void;
  styles: ReturnType<typeof createStyles>;
}): ReactNode {
  const [expanded, setExpanded] = useState(item.connections.length > 0);
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());

  const visibleConnections = useMemo(
    () => item.connections.filter((c) => !dismissed.has(`${c.kind}-${c.id}`)),
    [item.connections, dismissed],
  );

  const handleJumpConnection = (conn: PatternConnection) => {
    if (!onNavigateToBook) return;
    const ref = conn.ref ?? conn.evidence.find((e) => e.ref)?.ref;
    const parsed = parseVerseRefParts(ref);
    const targetBookId =
      conn.bookId ??
      conn.evidence.find((e) => e.bookId)?.bookId ??
      (parsed.book ? `web_${parsed.book.replace(/\s+/g, '_')}` : null);
    if (!targetBookId) return;
    onNavigateToBook(targetBookId, parsed.chapter ?? undefined, parsed.verse ?? undefined);
  };

  return (
    <View style={styles.activityItem}>
      <Pressable
        onPress={() => visibleConnections.length > 0 && setExpanded((prev) => !prev)}
        disabled={visibleConnections.length === 0}
        style={({ pressed }) =>
          visibleConnections.length > 0 && pressed ? styles.pressed : undefined
        }
        accessibilityRole={visibleConnections.length > 0 ? 'button' : 'text'}
      >
        <View style={styles.activityItemHeader}>
          <View style={styles.activityItemBody}>{renderBody()}</View>
          {visibleConnections.length > 0 ? (
            <View style={styles.expandChip}>
              <Text style={styles.expandChipText}>
                {expanded ? 'Hide' : `${visibleConnections.length} related`}
              </Text>
            </View>
          ) : null}
        </View>
      </Pressable>

      {expanded && visibleConnections.length > 0 ? (
        <View style={styles.connectionThread}>
          {visibleConnections.slice(0, 3).map((connection) => {
            const key = `${connection.kind}-${connection.id}`;
            const canOpen = Boolean(onNavigateToBook && (connection.ref || connection.bookId));
            return (
              <View key={key} style={styles.connectionThreadItem}>
                <View
                  style={[
                    styles.threadLine,
                    { borderLeftColor: CONNECTION_KIND_COLORS[connection.kind] },
                  ]}
                />
                <View style={styles.connectionThreadContent}>
                  <View style={styles.connectionThreadHeader}>
                    <View
                      style={[
                        styles.threadKindDot,
                        { backgroundColor: CONNECTION_KIND_COLORS[connection.kind] },
                      ]}
                    />
                    <Text style={styles.threadKindText}>
                      {CONNECTION_KIND_LABELS[connection.kind]}
                    </Text>
                  </View>
                  <Text style={styles.threadLabel}>{connection.label}</Text>
                  <Text style={styles.threadSummary}>{connection.summary}</Text>
                  {connection.evidence.length > 0 ? (
                    <View style={styles.threadEvidenceList}>
                      {connection.evidence.slice(0, 2).map((ev, evIndex) => (
                        <Text key={evIndex} style={styles.threadEvidenceText} numberOfLines={2}>
                          {ev.date ? `${ev.date} · ` : ''}
                          {ev.ref ? `${ev.ref} · ` : ''}
                          {ev.excerpt || ev.title || 'Evidence'}
                        </Text>
                      ))}
                    </View>
                  ) : null}
                  <View style={styles.connActions}>
                    {canOpen ? (
                      <Pressable
                        onPress={() => handleJumpConnection(connection)}
                        hitSlop={6}
                        style={({ pressed }) => [styles.connActionBtn, pressed && styles.pressed]}
                        accessibilityRole="button"
                      >
                        <Text style={styles.connOpen}>Open →</Text>
                      </Pressable>
                    ) : null}
                    <Pressable
                      onPress={() => {
                        setDismissed((prev) => new Set(prev).add(key));
                        void onFeedback({
                          action: 'dismissed',
                          surface: connection.kind,
                          itemId: connection.id,
                          edgeId: connection.edgeId ?? undefined,
                        });
                      }}
                      hitSlop={6}
                      style={({ pressed }) => [styles.connActionBtn, pressed && styles.pressed]}
                      accessibilityRole="button"
                    >
                      <Text style={styles.connDismiss}>Not quite</Text>
                    </Pressable>
                  </View>
                </View>
              </View>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

function CalendarGrid({
  currentMonth,
  onPrev,
  onNext,
  days,
  selectedDate,
  onSelectDay,
  calStyles,
}: {
  currentMonth: Date;
  onPrev: () => void;
  onNext: () => void;
  days: PatternDaySummary[];
  selectedDate: string | null;
  onSelectDay: (day: PatternDaySummary) => void;
  calStyles: ReturnType<typeof createCalStyles>;
}): ReactNode {
  const year = currentMonth.getFullYear();
  const month = currentMonth.getMonth();
  const monthName = currentMonth.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const today = new Date();
  const isCurrentMonth = today.getFullYear() === year && today.getMonth() === month;
  const byDate = new Map(days.map((day) => [day.date, day]));

  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();

  const cells: Array<number | null> = [];
  for (let i = 0; i < firstDay; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);
  const trailing = (7 - (cells.length % 7)) % 7;
  for (let i = 0; i < trailing; i++) cells.push(null);

  const weekdays = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

  return (
    <View style={calStyles.calendar}>
      <View style={calStyles.header}>
        <Pressable
          onPress={onPrev}
          hitSlop={8}
          style={({ pressed }) => [calStyles.arrowBtn, pressed && calStyles.pressed]}
          accessibilityRole="button"
          accessibilityLabel="Previous month"
        >
          <Text style={calStyles.arrow}>{'‹'}</Text>
        </Pressable>
        <Text style={calStyles.monthLabel}>{monthName}</Text>
        <Pressable
          onPress={onNext}
          hitSlop={8}
          style={({ pressed }) => [calStyles.arrowBtn, pressed && calStyles.pressed]}
          accessibilityRole="button"
          accessibilityLabel="Next month"
        >
          <Text style={calStyles.arrow}>{'›'}</Text>
        </Pressable>
      </View>
      <View style={calStyles.weekdayRow}>
        {weekdays.map((wd, i) => (
          <Text key={i} style={calStyles.weekdayText}>{wd}</Text>
        ))}
      </View>
      <View style={calStyles.grid}>
        {cells.map((day, i) => {
          if (day === null) return <View key={i} style={calStyles.cell} />;
          const key = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
          const summary = byDate.get(key) ?? { date: key, counts: emptyActivityCounts(), dotTypes: [] };
          const isToday = isCurrentMonth && day === today.getDate();
          const isSelected = selectedDate === key;
          const hasActivity = summary.dotTypes.length > 0;
          const activityDesc = hasActivity
            ? `, ${summary.dotTypes.map((t) => ACTIVITY_LABELS[t]).join(', ')}`
            : '';
          return (
            <Pressable
              key={i}
              style={({ pressed }) => [calStyles.cell, pressed && calStyles.pressed]}
              onPress={() => onSelectDay(summary)}
              accessibilityRole="button"
              accessibilityState={{ selected: isSelected }}
              accessibilityLabel={`${monthName} ${day}${isToday ? ' (Today)' : ''}${activityDesc}`}
            >
              <View style={[calStyles.day, isToday && calStyles.dayToday, isSelected && calStyles.daySelected]}>
                <Text style={[calStyles.dayNum, hasActivity && calStyles.dayHasEntries]}>{day}</Text>
                <View style={calStyles.dotRow}>
                  {summary.dotTypes.slice(0, 3).map((type) => (
                    <View key={type} style={[calStyles.dot, { backgroundColor: ACTIVITY_COLORS[type] }]} />
                  ))}
                  {summary.dotTypes.length > 3 ? <Text style={calStyles.moreText}>+</Text> : null}
                </View>
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const createCalStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    pressed: { opacity: 0.6 },
    calendar: { paddingVertical: 6 },
    header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingBottom: 12 },
    arrowBtn: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
    arrow: { fontFamily: fontFamilies.sansMedium, fontSize: 20, color: colors.accent },
    monthLabel: {
      flex: 1,
      minWidth: 0,
      textAlign: 'center',
      fontFamily: fontFamilies.serifSemibold,
      ...webFontWeight('600'),
      fontSize: 19,
      color: colors.textPrimary,
    },
    weekdayRow: { flexDirection: 'row', paddingBottom: 8 },
    weekdayText: {
      flex: 1,
      textAlign: 'center',
      fontFamily: fontFamilies.sansSemibold,
      ...webFontWeight('600'),
      fontSize: 11,
      color: colors.textTertiary,
    },
    grid: { flexDirection: 'row', flexWrap: 'wrap' },
    cell: { width: '14.28%', aspectRatio: 1, justifyContent: 'center', alignItems: 'center', padding: 2 },
    day: {
      width: '100%',
      maxWidth: 38,
      aspectRatio: 1,
      borderRadius: 999,
      justifyContent: 'center',
      alignItems: 'center',
      overflow: 'hidden',
    },
    dayToday: { borderWidth: 1.5, borderColor: colors.accent },
    daySelected: { backgroundColor: colors.accentSoft },
    dayNum: { fontFamily: fontFamilies.sans, fontSize: 13, color: colors.textSecondary, paddingBottom: 3 },
    dayHasEntries: {
      fontFamily: fontFamilies.sansSemibold,
      ...webFontWeight('600'),
      color: colors.textPrimary,
    },
    dot: { width: 4.5, height: 4.5, borderRadius: 2.25 },
    dotRow: { flexDirection: 'row', gap: 2.5, position: 'absolute', bottom: 3, alignItems: 'center' },
    moreText: { fontFamily: fontFamilies.sans, fontSize: 8, color: colors.textSecondary, lineHeight: 8 },
  });

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    pressed: { opacity: 0.6 },
    root: { gap: 14 },
    sectionHeaderRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      gap: 8,
    },
    sectionLabel: {
      flexShrink: 0,
      fontFamily: fontFamilies.sansSemibold,
      ...webFontWeight('600'),
      fontSize: 11,
      letterSpacing: 0.7,
      textTransform: 'uppercase',
      color: colors.textTertiary,
      paddingTop: 1,
    },
    card: {
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
      borderRadius: 12,
      padding: 15,
      gap: 10,
      overflow: 'hidden',
    },
    hint: {
      flexShrink: 1,
      fontFamily: fontFamilies.sans,
      fontSize: 11.5,
      color: colors.textTertiary,
      lineHeight: 17,
    },
    selectHint: {
      fontFamily: fontFamilies.serifItalic,
      fontStyle: 'italic',
      fontSize: 15,
      color: colors.textTertiary,
      textAlign: 'center',
      paddingTop: 4,
    },
    legendRow: {
      flex: 1,
      minWidth: 0,
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'flex-end',
      gap: 8,
    },
    legendItem: { flexDirection: 'row', alignItems: 'center', gap: 4 },
    legendDot: { width: 6, height: 6, borderRadius: 3 },
    legendText: { fontFamily: fontFamilies.sans, fontSize: 10, color: colors.textTertiary },
    dateLine: { height: 1, backgroundColor: colors.border, marginVertical: 4 },
    dayDetailWrap: { gap: 10 },
    dayDetailHeader: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      gap: 6,
    },
    dateStamp: {
      flexShrink: 0,
      fontFamily: fontFamilies.sansMedium,
      ...webFontWeight('500'),
      fontSize: 12,
      color: colors.textTertiary,
      letterSpacing: 0.4,
    },
    detailSection: { gap: 6 },
    detailSectionTitle: {
      fontFamily: fontFamilies.sansSemibold,
      ...webFontWeight('600'),
      fontSize: 10.5,
      letterSpacing: 0.5,
      textTransform: 'uppercase',
      color: colors.textTertiary,
    },
    activityItem: { gap: 6, paddingVertical: 4 },
    activityItemHeader: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 },
    activityItemBody: { flex: 1, minWidth: 0 },
    detailBody: { fontFamily: fontFamilies.serif, fontSize: 16, lineHeight: 22, color: colors.textPrimary },
    expandChip: {
      flexShrink: 0,
      minHeight: 28,
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 999,
      paddingHorizontal: 10,
      paddingVertical: 4,
      backgroundColor: colors.background,
    },
    expandChipText: {
      fontFamily: fontFamilies.sansMedium,
      ...webFontWeight('500'),
      fontSize: 10.5,
      color: colors.accent,
    },
    connectionThread: { gap: 8, paddingTop: 4, paddingLeft: 10 },
    connectionThreadItem: { flexDirection: 'row' },
    threadLine: { width: 0, borderLeftWidth: 1.5, marginRight: 10 },
    connectionThreadContent: { flex: 1, minWidth: 0, gap: 3 },
    connectionThreadHeader: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    threadKindDot: { width: 5, height: 5, borderRadius: 2.5, flexShrink: 0 },
    threadKindText: {
      flexShrink: 1,
      fontFamily: fontFamilies.sansSemibold,
      ...webFontWeight('600'),
      fontSize: 10,
      letterSpacing: 0.4,
      textTransform: 'uppercase',
      color: colors.textTertiary,
    },
    threadLabel: {
      fontFamily: fontFamilies.serifSemibold,
      ...webFontWeight('600'),
      fontSize: 16,
      color: colors.textPrimary,
    },
    threadSummary: { fontFamily: fontFamilies.serif, fontSize: 14.5, lineHeight: 20, color: colors.textSecondary },
    threadEvidenceList: { gap: 2, paddingTop: 2 },
    threadEvidenceText: { fontFamily: fontFamilies.sans, fontSize: 11, color: colors.textTertiary, lineHeight: 16 },
    connActions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 14, paddingTop: 2 },
    connActionBtn: { minHeight: 32, justifyContent: 'center', paddingVertical: 4 },
    connOpen: {
      fontFamily: fontFamilies.sansSemibold,
      ...webFontWeight('600'),
      fontSize: 11.5,
      color: colors.accent,
    },
    connDismiss: { fontFamily: fontFamilies.sans, fontSize: 11.5, color: colors.textTertiary },
    rhythmHeader: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      gap: 8,
    },
    heatmapRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      gap: 4,
      paddingTop: 2,
    },
    heatmapCol: {
      flex: 1,
      gap: 4,
      alignItems: 'center',
    },
    heatmapCell: {
      width: '100%',
      maxWidth: 18,
      aspectRatio: 1,
      borderRadius: 3,
      borderWidth: 0.5,
      borderColor: colors.border,
    },
  });
