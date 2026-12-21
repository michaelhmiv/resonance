/**
 * JournalDateScrubber — quiet right-edge vertical date rail for fast scrubbing
 * through journal months/years with a floating paper pill (#18).
 */

import { useMemo, useRef, useState, type ReactNode } from 'react';
import { PanResponder, StyleSheet, Text, View } from 'react-native';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  radii,
  spacing,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';
import { hapticSelection } from '@resonance/ui';

export interface JournalDateScrubberProps {
  /** Chronologically ascending unique ISO dates (`YYYY-MM-DD`). */
  dates: string[];
  activeDate: string | null;
  onSelectDate: (isoDate: string) => void;
}

const MONTH_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];
const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function formatPillDate(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(y, (m ?? 1) - 1, d ?? 1);
  return `${MONTH_SHORT[dt.getMonth()]} ${dt.getFullYear()} · ${DAY_SHORT[dt.getDay()]} ${dt.getDate()}`;
}

const stylesCache = new WeakMap<ThemeColors, ReturnType<typeof createStyles>>();
function getStyles(colors: ThemeColors) {
  let cached = stylesCache.get(colors);
  if (!cached) {
    cached = createStyles(colors);
    stylesCache.set(colors, cached);
  }
  return cached;
}

export function JournalDateScrubber({
  dates,
  activeDate,
  onSelectDate,
}: JournalDateScrubberProps): ReactNode {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const railHeightRef = useRef(1);
  const datesRef = useRef(dates);
  datesRef.current = dates;
  const onSelectRef = useRef(onSelectDate);
  onSelectRef.current = onSelectDate;
  const lastMonthRef = useRef<string | null>(null);
  const scrubDateRef = useRef<string | null>(null);

  const [dragging, setDragging] = useState(false);
  const [ratio, setRatio] = useState(1);
  const [pillLabel, setPillLabel] = useState('');

  const activeRatio = useMemo(() => {
    if (dates.length <= 1 || !activeDate) return 1;
    const idx = dates.indexOf(activeDate);
    if (idx < 0) return 1;
    return idx / (dates.length - 1);
  }, [dates, activeDate]);

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (evt) => {
        const list = datesRef.current;
        if (list.length === 0) return;
        const h = Math.max(1, railHeightRef.current);
        const r = Math.max(0, Math.min(1, evt.nativeEvent.locationY / h));
        const idx = Math.round(r * (list.length - 1));
        const d = list[idx];
        scrubDateRef.current = d;
        lastMonthRef.current = d.slice(0, 7);
        setDragging(true);
        setRatio(r);
        setPillLabel(formatPillDate(d));
        hapticSelection();
      },
      onPanResponderMove: (evt) => {
        const list = datesRef.current;
        if (list.length === 0) return;
        const h = Math.max(1, railHeightRef.current);
        const r = Math.max(0, Math.min(1, evt.nativeEvent.locationY / h));
        const idx = Math.round(r * (list.length - 1));
        const d = list[idx];
        if (d !== scrubDateRef.current) {
          scrubDateRef.current = d;
          const monthKey = d.slice(0, 7);
          if (monthKey !== lastMonthRef.current) {
            lastMonthRef.current = monthKey;
            hapticSelection();
          }
          setPillLabel(formatPillDate(d));
        }
        setRatio(r);
      },
      onPanResponderRelease: () => {
        const chosen = scrubDateRef.current;
        setDragging(false);
        if (chosen) {
          onSelectRef.current(chosen);
        }
      },
      onPanResponderTerminate: () => {
        setDragging(false);
      },
    })
  ).current;

  if (dates.length < 3) return null;

  const displayRatio = dragging ? ratio : activeRatio;

  return (
    <View style={styles.container} pointerEvents="box-none">
      {dragging && pillLabel ? (
        <View
          style={[
            styles.pill,
            { top: `${Math.max(4, Math.min(88, displayRatio * 100 - 4))}%` },
          ]}
          pointerEvents="none"
        >
          <Text
            style={styles.pillText}
            maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
            numberOfLines={1}
          >
            {pillLabel}
          </Text>
        </View>
      ) : null}
      <View
        style={styles.rail}
        onLayout={(e) => {
          const h = e.nativeEvent.layout.height;
          if (h > 0) railHeightRef.current = h;
        }}
        {...panResponder.panHandlers}
      >
        <View style={[styles.track, dragging && styles.trackActive]} />
        <View
          style={[
            styles.thumb,
            dragging && styles.thumbActive,
            { top: `${Math.max(0, Math.min(92, displayRatio * 92))}%` },
          ]}
        />
      </View>
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    container: {
      position: 'absolute',
      right: 2,
      top: 56,
      bottom: 84,
      width: 26,
      zIndex: 18,
      alignItems: 'center',
      justifyContent: 'center',
    },
    rail: {
      flex: 1,
      width: 26,
      alignItems: 'center',
    },
    track: {
      position: 'absolute',
      top: 0,
      bottom: 0,
      width: 2,
      borderRadius: 1,
      backgroundColor: 'transparent',
    },
    trackActive: {
      backgroundColor: colors.border,
    },
    thumb: {
      position: 'absolute',
      width: 4,
      height: 28,
      borderRadius: 2,
      backgroundColor: colors.accentMuted,
      opacity: 0.4,
    },
    thumbActive: {
      width: 6,
      opacity: 1,
      backgroundColor: colors.accent,
    },
    pill: {
      position: 'absolute',
      right: 32,
      paddingHorizontal: spacing.sm + 2,
      paddingVertical: 6,
      borderRadius: radii.pill,
      backgroundColor: colors.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      shadowColor: '#000000',
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.1,
      shadowRadius: 6,
      elevation: 4,
    },
    pillText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.textPrimary,
      fontVariant: ['tabular-nums'],
    },
  });
}
