/**
 * JournalCalendarModal — month calendar grid for 1-tap date jumping (#17) plus
 * a quiet 12-week Writing Rhythm streak & activity heatmap (#46).
 */

import { useMemo, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import {
  computeWritingStreaksAndHeatmap,
  isCountableEntrySegment,
  type JournalSegment,
} from '@resonance/core';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  radii,
  spacing,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';
import { hapticSelection } from '@resonance/ui';
import { BottomSheetModal } from './BottomSheetModal';

export interface JournalCalendarModalProps {
  visible: boolean;
  onClose: () => void;
  segments: JournalSegment[];
  todayDate: string;
  activeDate: string | null;
  onJumpToDate: (isoDate: string) => void;
}

const WEEKDAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const stylesCache = new WeakMap<ThemeColors, ReturnType<typeof createStyles>>();
function getStyles(colors: ThemeColors) {
  let cached = stylesCache.get(colors);
  if (!cached) {
    cached = createStyles(colors);
    stylesCache.set(colors, cached);
  }
  return cached;
}

function toIsoDate(year: number, month0: number, day: number): string {
  return `${year}-${String(month0 + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function JournalCalendarModal(props: JournalCalendarModalProps): ReactNode {
  if (!props.visible) return null;
  return <JournalCalendarModalInner {...props} />;
}

function JournalCalendarModalInner({
  visible,
  onClose,
  segments,
  todayDate,
  activeDate,
  onJumpToDate,
}: JournalCalendarModalProps): ReactNode {
  const { colors } = useTheme();
  const styles = getStyles(colors);

  const initialAnchor = activeDate || todayDate;
  const [viewYear, setViewYear] = useState(() => Number(initialAnchor.slice(0, 4)) || 2026);
  const [viewMonth0, setViewMonth0] = useState(
    () => Math.max(0, (Number(initialAnchor.slice(5, 7)) || 1) - 1)
  );

  const { dateInfo, stats, heatmapColumns } = useMemo(() => {
    const info = new Map<string, { count: number; hasStarred: boolean }>();
    const entryDates: string[] = [];
    for (const s of segments) {
      if (!s.parent_date || !isCountableEntrySegment(s)) continue;
      entryDates.push(s.parent_date);
      const prev = info.get(s.parent_date);
      if (prev) {
        prev.count += 1;
        if (s.starred) prev.hasStarred = true;
      } else {
        info.set(s.parent_date, { count: 1, hasStarred: Boolean(s.starred) });
      }
    }
    const activity = computeWritingStreaksAndHeatmap(entryDates, todayDate, 12);
    const cols: Array<typeof activity.cells> = [];
    for (let i = 0; i < activity.cells.length; i += 7) {
      cols.push(activity.cells.slice(i, i + 7));
    }
    return { dateInfo: info, stats: activity, heatmapColumns: cols };
  }, [segments, todayDate]);

  const monthCells = useMemo(() => {
    const firstDay = new Date(viewYear, viewMonth0, 1).getDay();
    const daysInMonth = new Date(viewYear, viewMonth0 + 1, 0).getDate();
    const cells: Array<{ iso: string | null; day: number | null }> = [];
    for (let i = 0; i < firstDay; i++) cells.push({ iso: null, day: null });
    for (let d = 1; d <= daysInMonth; d++) {
      cells.push({ iso: toIsoDate(viewYear, viewMonth0, d), day: d });
    }
    while (cells.length % 7 !== 0) cells.push({ iso: null, day: null });
    return cells;
  }, [viewYear, viewMonth0]);

  const shiftMonth = (delta: number) => {
    hapticSelection();
    const dt = new Date(viewYear, viewMonth0 + delta, 1);
    setViewYear(dt.getFullYear());
    setViewMonth0(dt.getMonth());
  };

  const handlePickDate = (iso: string) => {
    hapticSelection();
    onJumpToDate(iso);
    onClose();
  };

  return (
    <BottomSheetModal
      visible={visible}
      onClose={onClose}
      height={undefined}
      maxHeight="86%"
      header={
        <View style={styles.header}>
          <Text style={styles.headerTitle} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
            Jump to date
          </Text>
          <View style={styles.headerRight}>
            <Pressable
              onPress={() => handlePickDate(todayDate)}
              style={({ pressed }) => [styles.todayBtn, pressed && styles.pressed]}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Jump to today"
            >
              <Text style={styles.todayBtnText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
                Today
              </Text>
            </Pressable>
            <Pressable
              onPress={onClose}
              hitSlop={10}
              style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Close calendar"
            >
              <Feather name="x" size={20} color={colors.textSecondary} />
            </Pressable>
          </View>
        </View>
      }
    >
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.scrollContent}
      >
        {/* Month navigation */}
        <View style={styles.monthNav}>
          <Pressable
            onPress={() => shiftMonth(-1)}
            hitSlop={10}
            style={({ pressed }) => [styles.navArrow, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Previous month"
          >
            <Feather name="chevron-left" size={20} color={colors.textPrimary} />
          </Pressable>
          <Text style={styles.monthLabel} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
            {MONTH_NAMES[viewMonth0]} {viewYear}
          </Text>
          <Pressable
            onPress={() => shiftMonth(1)}
            hitSlop={10}
            style={({ pressed }) => [styles.navArrow, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Next month"
          >
            <Feather name="chevron-right" size={20} color={colors.textPrimary} />
          </Pressable>
        </View>

        {/* Weekday header */}
        <View style={styles.weekRow}>
          {WEEKDAYS.map((wd, idx) => (
            <Text
              key={`${wd}-${idx}`}
              style={styles.weekdayText}
              maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
            >
              {wd}
            </Text>
          ))}
        </View>

        {/* Calendar grid */}
        <View style={styles.grid}>
          {monthCells.map((cell, idx) => {
            if (!cell.iso || cell.day === null) {
              return <View key={`blank-${idx}`} style={styles.dayCell} />;
            }
            const info = dateInfo.get(cell.iso);
            const hasEntries = Boolean(info && info.count > 0);
            const isToday = cell.iso === todayDate;
            const isActive = cell.iso === activeDate;
            const isStarred = Boolean(info?.hasStarred);

            return (
              <Pressable
                key={cell.iso}
                disabled={!hasEntries && !isToday}
                onPress={() => handlePickDate(cell.iso!)}
                style={({ pressed }) => [
                  styles.dayCell,
                  isToday && styles.dayCellToday,
                  isActive && styles.dayCellActive,
                  pressed && styles.pressed,
                ]}
                accessibilityRole="button"
                accessibilityLabel={
                  hasEntries
                    ? `${cell.iso}, ${info!.count} ${info!.count === 1 ? 'entry' : 'entries'}`
                    : cell.iso
                }
              >
                <Text
                  style={[
                    styles.dayNum,
                    !hasEntries && !isToday && styles.dayNumMuted,
                    isToday && styles.dayNumToday,
                  ]}
                  maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                >
                  {cell.day}
                </Text>
                <View
                  style={[
                    styles.dayDot,
                    hasEntries && (isStarred ? styles.dayDotStarred : styles.dayDotEntry),
                  ]}
                />
              </Pressable>
            );
          })}
        </View>

        {/* Quiet Writing Rhythm streak + 12-week heatmap */}
        <View style={styles.rhythmCard}>
          <Text style={styles.rhythmTitle} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
            Writing Rhythm
          </Text>
          <View style={styles.statsRow}>
            <View style={styles.statBlock}>
              <Text style={styles.statValue} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
                {stats.currentStreak}
              </Text>
              <Text style={styles.statLabel} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
                Current streak
              </Text>
            </View>
            <View style={styles.statDivider} />
            <View style={styles.statBlock}>
              <Text style={styles.statValue} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
                {stats.longestStreak}
              </Text>
              <Text style={styles.statLabel} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
                Longest
              </Text>
            </View>
            <View style={styles.statDivider} />
            <View style={styles.statBlock}>
              <Text style={styles.statValue} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
                {stats.totalDays}
              </Text>
              <Text style={styles.statLabel} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
                Days written
              </Text>
            </View>
          </View>

          <View style={styles.heatmapRow}>
            {heatmapColumns.map((col, cIdx) => (
              <View key={`col-${cIdx}`} style={styles.heatmapCol}>
                {col.map((cell) => {
                  const bg =
                    cell.level === 0
                      ? colors.surfaceElevated
                      : cell.level === 1
                        ? colors.accentSoft
                        : cell.level === 2
                          ? colors.accentMuted
                          : colors.accent;
                  return (
                    <Pressable
                      key={cell.date}
                      disabled={cell.count === 0}
                      onPress={() => handlePickDate(cell.date)}
                      style={[styles.heatDot, { backgroundColor: bg }]}
                      accessibilityRole="button"
                      accessibilityLabel={`${cell.date}: ${cell.count} entries`}
                    />
                  );
                })}
              </View>
            ))}
          </View>
          <Text style={styles.heatmapHint} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
            Last 12 weeks · Tap any shaded day to jump
          </Text>
        </View>
      </ScrollView>
    </BottomSheetModal>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingBottom: spacing.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    headerTitle: {
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 21,
      color: colors.textPrimary,
    },
    headerRight: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
    },
    todayBtn: {
      minHeight: 34,
      paddingHorizontal: 12,
      borderRadius: 999,
      backgroundColor: colors.accentSoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.accent,
      justifyContent: 'center',
    },
    todayBtnText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12.5,
      color: colors.accent,
    },
    closeBtn: {
      width: 44,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
    },
    pressed: {
      opacity: 0.6,
    },
    scrollContent: {
      paddingTop: spacing.md,
      paddingBottom: spacing.lg,
      gap: spacing.md,
    },
    monthNav: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    navArrow: {
      width: 40,
      height: 40,
      borderRadius: 20,
      alignItems: 'center',
      justifyContent: 'center',
    },
    monthLabel: {
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 19,
      color: colors.textPrimary,
    },
    weekRow: {
      flexDirection: 'row',
    },
    weekdayText: {
      flex: 1,
      textAlign: 'center',
      fontFamily: fontFamilies.sansMedium,
      fontSize: 11.5,
      color: colors.textTertiary,
    },
    grid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
    },
    dayCell: {
      width: '14.285%',
      height: 46,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radii.sm,
      gap: 3,
    },
    dayCellToday: {
      backgroundColor: colors.accentSoft,
    },
    dayCellActive: {
      borderWidth: 1,
      borderColor: colors.accent,
    },
    dayNum: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 14,
      color: colors.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    dayNumMuted: {
      color: colors.textTertiary,
      opacity: 0.55,
    },
    dayNumToday: {
      color: colors.accent,
    },
    dayDot: {
      width: 5,
      height: 5,
      borderRadius: 2.5,
      backgroundColor: 'transparent',
    },
    dayDotEntry: {
      backgroundColor: colors.accent,
    },
    dayDotStarred: {
      backgroundColor: colors.resonance,
    },
    rhythmCard: {
      backgroundColor: colors.surface,
      borderRadius: radii.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      padding: spacing.md,
      gap: spacing.sm,
    },
    rhythmTitle: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      letterSpacing: 0.5,
      textTransform: 'uppercase',
      color: colors.textTertiary,
    },
    statsRow: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    statBlock: {
      flex: 1,
      alignItems: 'center',
      gap: 2,
    },
    statValue: {
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 22,
      color: colors.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    statLabel: {
      fontFamily: fontFamilies.sans,
      fontSize: 11.5,
      color: colors.textSecondary,
    },
    statDivider: {
      width: StyleSheet.hairlineWidth,
      height: 28,
      backgroundColor: colors.border,
    },
    heatmapRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      paddingTop: spacing.xs,
    },
    heatmapCol: {
      gap: 5,
      alignItems: 'center',
    },
    heatDot: {
      width: 14,
      height: 14,
      borderRadius: 4,
    },
    heatmapHint: {
      fontFamily: fontFamilies.sans,
      fontSize: 11,
      color: colors.textTertiary,
      textAlign: 'center',
    },
  });
}
