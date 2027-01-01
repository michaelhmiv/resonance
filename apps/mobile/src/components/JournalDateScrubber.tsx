/**
 * JournalDateScrubber — quiet right-edge vertical date rail for fast scrubbing
 * through journal months/years with a floating paper pill (#18).
 *
 * Hardened against nested-child `locationY` jumps (`measureInWindow` + `pageY`),
 * sets `pointerEvents="none"` on decorative track/thumb, allows normal vertical
 * swipes beside the rail unless grabbing the thumb or holding briefly, drives
 * thumb position via native-driver `Animated.Value`, and commits on release.
 */

import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, PanResponder, StyleSheet, Text, View } from 'react-native';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  radii,
  spacing,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';
import { hapticSelection } from '@resonance/ui/haptics';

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
const THUMB_HEIGHT = 28;
const HOLD_TO_SCRUB_MS = 120;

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

export const JournalDateScrubber = memo(function JournalDateScrubber({
  dates,
  activeDate,
  onSelectDate,
}: JournalDateScrubberProps): ReactNode {
  const { colors } = useTheme();
  const styles = getStyles(colors);

  const railRef = useRef<View | null>(null);
  const railHeightRef = useRef(1);
  const railTopPageYRef = useRef(0);
  const datesRef = useRef(dates);
  datesRef.current = dates;
  const onSelectRef = useRef(onSelectDate);
  onSelectRef.current = onSelectDate;

  const lastMonthRef = useRef<string | null>(null);
  const scrubDateRef = useRef<string | null>(null);
  const draggingRef = useRef(false);
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeRatioRef = useRef(0);

  const thumbY = useRef(new Animated.Value(0)).current;
  const [dragging, setDragging] = useState(false);
  const [pillLabel, setPillLabel] = useState('');

  // O(1) date -> index lookup
  const dateIndexMap = useMemo(() => {
    const m = new Map<string, number>();
    for (let i = 0; i < dates.length; i++) {
      m.set(dates[i], i);
    }
    return m;
  }, [dates]);

  const activeRatio = useMemo(() => {
    if (dates.length <= 1) return 0;
    if (!activeDate) return 0; // Derive from first visible day rather than jumping to newest.
    const idx = dateIndexMap.get(activeDate);
    if (idx === undefined) return 0;
    return idx / (dates.length - 1);
  }, [dates.length, activeDate, dateIndexMap]);

  activeRatioRef.current = activeRatio;

  useEffect(() => {
    if (draggingRef.current) return;
    const travel = Math.max(0, railHeightRef.current - THUMB_HEIGHT);
    thumbY.setValue(activeRatio * travel);
  }, [activeRatio, thumbY]);

  useEffect(() => {
    return () => {
      if (holdTimerRef.current) {
        clearTimeout(holdTimerRef.current);
        holdTimerRef.current = null;
      }
    };
  }, []);

  const updateFromPageY = (pageY: number, isInitial: boolean) => {
    const list = datesRef.current;
    if (list.length === 0) return;
    const h = Math.max(1, railHeightRef.current);
    const travel = Math.max(0, h - THUMB_HEIGHT);
    const localY = pageY - railTopPageYRef.current;
    const r = Math.max(0, Math.min(1, localY / h));
    thumbY.setValue(r * travel);
    const idx = Math.round(r * (list.length - 1));
    const d = list[idx];
    if (isInitial || d !== scrubDateRef.current) {
      scrubDateRef.current = d;
      const monthKey = d.slice(0, 7);
      if (isInitial || monthKey !== lastMonthRef.current) {
        lastMonthRef.current = monthKey;
        hapticSelection();
      }
      setPillLabel(formatPillDate(d));
    }
  };

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: (evt) => {
        const list = datesRef.current;
        if (list.length < 3) return false;
        const pageY = evt.nativeEvent.pageY;
        const h = Math.max(1, railHeightRef.current);
        const travel = Math.max(0, h - THUMB_HEIGHT);
        const thumbCenter = railTopPageYRef.current + activeRatioRef.current * travel + THUMB_HEIGHT * 0.5;
        // Claim immediately only when touching near the thumb; otherwise allow vertical swipes.
        return Math.abs(pageY - thumbCenter) <= 34;
      },
      onMoveShouldSetPanResponder: (_evt, gs) => {
        if (draggingRef.current) return true;
        return Math.abs(gs.dy) > 4 && Math.abs(gs.dx) < 20;
      },
      onPanResponderGrant: (evt) => {
        const pageY = evt.nativeEvent.pageY;
        const measureAndStart = () => {
          draggingRef.current = true;
          setDragging(true);
          updateFromPageY(pageY, true);
        };
        if (railRef.current?.measureInWindow) {
          railRef.current.measureInWindow((_x, y, _w, h) => {
            railTopPageYRef.current = y;
            if (h > 0) railHeightRef.current = h;
            measureAndStart();
          });
        } else {
          measureAndStart();
        }
      },
      onPanResponderMove: (evt) => {
        if (!draggingRef.current) return;
        updateFromPageY(evt.nativeEvent.pageY, false);
      },
      onPanResponderRelease: () => {
        if (holdTimerRef.current) {
          clearTimeout(holdTimerRef.current);
          holdTimerRef.current = null;
        }
        const chosen = scrubDateRef.current;
        const wasDragging = draggingRef.current;
        draggingRef.current = false;
        scrubDateRef.current = null;
        setDragging(false);
        if (wasDragging && chosen) {
          onSelectRef.current(chosen);
        }
      },
      onPanResponderTerminate: () => {
        if (holdTimerRef.current) {
          clearTimeout(holdTimerRef.current);
          holdTimerRef.current = null;
        }
        draggingRef.current = false;
        scrubDateRef.current = null;
        setDragging(false);
      },
    })
  ).current;

  if (dates.length < 3) return null;

  const activeIdx = activeDate ? (dateIndexMap.get(activeDate) ?? 0) : 0;

  return (
    <View style={styles.container} pointerEvents="box-none">
      {dragging && pillLabel ? (
        <Animated.View
          style={[
            styles.pill,
            { transform: [{ translateY: thumbY }] },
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
        </Animated.View>
      ) : null}
      <View
        ref={railRef}
        collapsable={false}
        style={styles.rail}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel="Journal date scrubber"
        accessibilityValue={{
          min: 1,
          max: dates.length,
          now: activeIdx + 1,
          text: activeDate ? formatPillDate(activeDate) : undefined,
        }}
        onLayout={(e) => {
          const h = e.nativeEvent.layout.height;
          if (h > 0) {
            railHeightRef.current = h;
            if (!draggingRef.current) {
              thumbY.setValue(activeRatioRef.current * Math.max(0, h - THUMB_HEIGHT));
            }
          }
          railRef.current?.measureInWindow?.((_x, y) => {
            if (Number.isFinite(y)) railTopPageYRef.current = y;
          });
        }}
        onTouchStart={(evt) => {
          if (draggingRef.current) return;
          const pageY = evt.nativeEvent.pageY;
          if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
          holdTimerRef.current = setTimeout(() => {
            holdTimerRef.current = null;
            if (draggingRef.current) return;
            railRef.current?.measureInWindow?.((_x, y, _w, h) => {
              railTopPageYRef.current = y;
              if (h > 0) railHeightRef.current = h;
              draggingRef.current = true;
              setDragging(true);
              updateFromPageY(pageY, true);
            });
          }, HOLD_TO_SCRUB_MS);
        }}
        onTouchEnd={() => {
          if (holdTimerRef.current) {
            clearTimeout(holdTimerRef.current);
            holdTimerRef.current = null;
          }
        }}
        {...panResponder.panHandlers}
      >
        <View pointerEvents="none" style={[styles.track, dragging && styles.trackActive]} />
        <Animated.View
          pointerEvents="none"
          style={[
            styles.thumb,
            dragging && styles.thumbActive,
            { transform: [{ translateY: thumbY }] },
          ]}
        />
      </View>
    </View>
  );
});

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
      top: 0,
      width: 4,
      height: THUMB_HEIGHT,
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
      top: 0,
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
