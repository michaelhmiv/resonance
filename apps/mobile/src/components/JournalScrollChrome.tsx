/**
 * Isolated scroll-overlay chrome for the Journal canvas.
 *
 * Moving pinned date state, Today button visibility, and the quiet Saved badge
 * into a tiny Zustand store + memoized leaf components guarantees that crossing
 * a date divider, toggling the Today pill, or completing a SQLite flush causes
 * ZERO re-renders of `JournalScreen`'s row list.
 */

import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Animated,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { create } from 'zustand';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  layout,
  radii,
  spacing,
  useReducedMotion,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';
import { hapticSelection } from '@resonance/ui/haptics';
import { useJournalStore } from '../journal/journalStore';
import { JournalDateScrubber } from './JournalDateScrubber';
import type { JournalSegment } from '@resonance/core/types';

export interface JournalChromeState {
  pinnedDate: string | null;
  nextPinnedDate: string | null;
  nextDividerY: number | null;
  pinnedSummary: string | null;
  headerHeight: number;
  showJumpToToday: boolean;
  updatePinned: (patch: {
    pinnedDate: string | null;
    nextPinnedDate?: string | null;
    nextDividerY?: number | null;
    pinnedSummary?: string | null;
  }) => void;
  setHeaderHeight: (h: number) => void;
  setShowJumpToToday: (show: boolean) => void;
  reset: () => void;
}

export const useJournalChromeStore = create<JournalChromeState>((set) => ({
  pinnedDate: null,
  nextPinnedDate: null,
  nextDividerY: null,
  pinnedSummary: null,
  headerHeight: 34,
  showJumpToToday: false,

  updatePinned: (patch) =>
    set((s) => {
      const nextDate = patch.nextPinnedDate ?? null;
      const nextY = patch.nextDividerY ?? null;
      const summary = patch.pinnedSummary ?? null;
      if (
        s.pinnedDate === patch.pinnedDate &&
        s.nextPinnedDate === nextDate &&
        s.nextDividerY === nextY &&
        s.pinnedSummary === summary
      ) {
        return s;
      }
      return {
        pinnedDate: patch.pinnedDate,
        nextPinnedDate: nextDate,
        nextDividerY: nextY,
        pinnedSummary: summary,
      };
    }),

  setHeaderHeight: (h) =>
    set((s) => (Math.abs(s.headerHeight - h) < 1 ? s : { headerHeight: h })),

  setShowJumpToToday: (show) =>
    set((s) => (s.showJumpToToday === show ? s : { showJumpToToday: show })),

  reset: () =>
    set({
      pinnedDate: null,
      nextPinnedDate: null,
      nextDividerY: null,
      pinnedSummary: null,
      showJumpToToday: false,
    }),
}));

const stylesCache = new WeakMap<ThemeColors, ReturnType<typeof createStyles>>();
function getStyles(colors: ThemeColors) {
  let cached = stylesCache.get(colors);
  if (!cached) {
    cached = createStyles(colors);
    stylesCache.set(colors, cached);
  }
  return cached;
}

export const JournalPinnedHeader = memo(function JournalPinnedHeader({
  visible,
  scrollYAnim,
  formatDateLabel,
  onPressCalendar,
}: {
  visible: boolean;
  scrollYAnim: Animated.Value;
  formatDateLabel: (isoDate: string) => string;
  onPressCalendar: () => void;
}): ReactNode {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const reducedMotion = useReducedMotion();

  const pinnedDate = useJournalChromeStore((s) => s.pinnedDate);
  const nextPinnedDate = useJournalChromeStore((s) => s.nextPinnedDate);
  const nextDividerY = useJournalChromeStore((s) => s.nextDividerY);
  const pinnedSummary = useJournalChromeStore((s) => s.pinnedSummary);
  const headerHeight = useJournalChromeStore((s) => s.headerHeight);
  const setHeaderHeight = useJournalChromeStore((s) => s.setHeaderHeight);

  if (!visible || !pinnedDate) return null;

  const canPush =
    !reducedMotion &&
    nextPinnedDate != null &&
    nextPinnedDate !== pinnedDate &&
    nextDividerY != null &&
    headerHeight > 0;

  const pushStart = canPush ? Math.max(0, (nextDividerY as number) - headerHeight) : 0;
  const pushEnd = canPush ? Math.max(pushStart + 1, nextDividerY as number) : 1;
  const travel = 18;

  const outgoingTranslateY = canPush
    ? scrollYAnim.interpolate({
        inputRange: [pushStart, pushEnd],
        outputRange: [0, -travel],
        extrapolate: 'clamp',
      })
    : 0;
  const outgoingOpacity = canPush
    ? scrollYAnim.interpolate({
        inputRange: [pushStart, pushEnd],
        outputRange: [1, 0],
        extrapolate: 'clamp',
      })
    : 1;
  const incomingTranslateY = canPush
    ? scrollYAnim.interpolate({
        inputRange: [pushStart, pushEnd],
        outputRange: [travel, 0],
        extrapolate: 'clamp',
      })
    : travel;
  const incomingOpacity = canPush
    ? scrollYAnim.interpolate({
        inputRange: [pushStart, pushEnd],
        outputRange: [0, 1],
        extrapolate: 'clamp',
      })
    : 0;

  return (
    <Pressable
      onLayout={(e) => {
        const h = Math.round(e.nativeEvent.layout.height);
        if (h > 0) setHeaderHeight(h);
      }}
      onPress={() => {
        hapticSelection();
        onPressCalendar();
      }}
      style={styles.pinnedHeaderBar}
      accessibilityRole="button"
      accessibilityLabel={`Pinned date ${formatDateLabel(pinnedDate)}. Tap to jump to date.`}
    >
      <View style={styles.labelClip} importantForAccessibility="no-hide-descendants">
        <Animated.View
          style={[
            styles.labelRow,
            canPush
              ? {
                  transform: [{ translateY: outgoingTranslateY }],
                  opacity: outgoingOpacity,
                }
              : null,
          ]}
        >
          <Text
            style={styles.pinnedHeaderText}
            maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
            numberOfLines={1}
          >
            {formatDateLabel(pinnedDate)}
          </Text>
          {pinnedSummary ? (
            <Text
              style={styles.pinnedSummaryText}
              maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}
              numberOfLines={1}
            >
              {pinnedSummary}
            </Text>
          ) : null}
        </Animated.View>
        {canPush && nextPinnedDate ? (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.labelRow,
              styles.incomingLabelRow,
              {
                transform: [{ translateY: incomingTranslateY }],
                opacity: incomingOpacity,
              },
            ]}
          >
            <Text
              style={styles.pinnedHeaderText}
              maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
              numberOfLines={1}
            >
              {formatDateLabel(nextPinnedDate)}
            </Text>
          </Animated.View>
        ) : null}
      </View>
      <Feather
        name="calendar"
        size={12}
        color={colors.textTertiary}
        style={styles.calendarIcon}
      />
    </Pressable>
  );
});

export const JournalTodayPill = memo(function JournalTodayPill({
  allowed,
  onPressToday,
}: {
  allowed: boolean;
  onPressToday: () => void;
}): ReactNode {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const reducedMotion = useReducedMotion();
  const showJumpToToday = useJournalChromeStore((s) => s.showJumpToToday);
  const isVisible = allowed && showJumpToToday;

  const anim = useRef(new Animated.Value(isVisible ? 1 : 0)).current;
  const [mounted, setMounted] = useState(isVisible);

  useEffect(() => {
    if (isVisible) {
      setMounted(true);
      if (reducedMotion) {
        anim.setValue(1);
        return;
      }
      Animated.timing(anim, {
        toValue: 1,
        duration: 140,
        useNativeDriver: true,
      }).start();
    } else {
      if (reducedMotion) {
        anim.setValue(0);
        setMounted(false);
        return;
      }
      Animated.timing(anim, {
        toValue: 0,
        duration: 130,
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (finished) setMounted(false);
      });
    }
  }, [isVisible, reducedMotion, anim]);

  if (!mounted) return null;

  const translateY = reducedMotion
    ? 0
    : anim.interpolate({
        inputRange: [0, 1],
        outputRange: [4, 0],
      });

  return (
    <Animated.View
      pointerEvents={isVisible ? 'auto' : 'none'}
      style={[
        styles.jumpTodayWrap,
        { opacity: anim, transform: [{ translateY }] },
      ]}
    >
      <Pressable
        onPress={() => {
          hapticSelection();
          onPressToday();
        }}
        style={({ pressed }) => [styles.jumpTodayPill, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityLabel="Jump to today"
      >
        <Feather name="arrow-down" size={14} color={colors.accent} />
        <Text
          style={styles.jumpTodayText}
          maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
        >
          Today
        </Text>
      </Pressable>
    </Animated.View>
  );
});

export const JournalSaveBadge = memo(function JournalSaveBadge(): ReactNode {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const reducedMotion = useReducedMotion();
  const lastSavedAt = useJournalStore((s) => s.lastSavedAt);
  const [visible, setVisible] = useState(false);
  const opacity = useRef(new Animated.Value(0)).current;
  const lastSeenRef = useRef<number | null>(lastSavedAt);

  useEffect(() => {
    if (!lastSavedAt || lastSavedAt === lastSeenRef.current) return;
    lastSeenRef.current = lastSavedAt;
    setVisible(true);
    if (reducedMotion) {
      opacity.setValue(1);
      const t = setTimeout(() => setVisible(false), 1200);
      return () => clearTimeout(t);
    }
    opacity.setValue(0);
    const anim = Animated.sequence([
      Animated.timing(opacity, { toValue: 1, duration: 160, useNativeDriver: true }),
      Animated.delay(900),
      Animated.timing(opacity, { toValue: 0, duration: 240, useNativeDriver: true }),
    ]);
    anim.start(({ finished }) => {
      if (finished) setVisible(false);
    });
    return () => anim.stop();
  }, [lastSavedAt, opacity, reducedMotion]);

  if (!visible) return null;

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.savedPulseWrap,
        { opacity: reducedMotion ? 1 : opacity },
      ]}
    >
      <Feather name="check" size={11} color={colors.accent} />
      <Text style={styles.savedPulseText} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
        Saved
      </Text>
    </Animated.View>
  );
});

export const ConnectedJournalDateScrubber = memo(function ConnectedJournalDateScrubber({
  dates,
  fallbackDate,
  onSelectDate,
}: {
  dates: string[];
  fallbackDate: string | null;
  onSelectDate: (isoDate: string) => void;
}): ReactNode {
  const pinnedDate = useJournalChromeStore((s) => s.pinnedDate);
  return (
    <JournalDateScrubber
      dates={dates}
      activeDate={pinnedDate ?? fallbackDate}
      onSelectDate={onSelectDate}
    />
  );
});

export const ConnectedJournalCalendarModal = memo(function ConnectedJournalCalendarModal(props: {
  visible: boolean;
  onClose: () => void;
  segments: JournalSegment[];
  todayDate: string;
  onJumpToDate: (isoDate: string) => void;
}): ReactNode {
  if (!props.visible) return null;
  return <ConnectedJournalCalendarModalInner {...props} />;
});

function ConnectedJournalCalendarModalInner({
  visible,
  onClose,
  segments,
  todayDate,
  onJumpToDate,
}: {
  visible: boolean;
  onClose: () => void;
  segments: JournalSegment[];
  todayDate: string;
  onJumpToDate: (isoDate: string) => void;
}): ReactNode {
  const pinnedDate = useJournalChromeStore((s) => s.pinnedDate);
  const JournalCalendarModal = require('./JournalCalendarModal').JournalCalendarModal;
  return (
    <JournalCalendarModal
      visible={visible}
      onClose={onClose}
      segments={segments}
      todayDate={todayDate}
      activeDate={pinnedDate ?? todayDate}
      onJumpToDate={onJumpToDate}
    />
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    pinnedHeaderBar: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      zIndex: 15,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 7,
      paddingHorizontal: layout.screenPaddingX,
      backgroundColor: colors.background,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
    },
    labelClip: {
      overflow: 'hidden',
      justifyContent: 'center',
      alignItems: 'center',
      minHeight: 20,
      flexShrink: 1,
    },
    labelRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    incomingLabelRow: {
      position: 'absolute',
      left: 0,
      right: 0,
      justifyContent: 'center',
    },
    pinnedHeaderText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12.5,
      color: colors.textSecondary,
    },
    pinnedSummaryText: {
      fontFamily: fontFamilies.sans,
      fontSize: 11.5,
      color: colors.textTertiary,
    },
    calendarIcon: {
      marginLeft: 5,
    },
    jumpTodayWrap: {
      position: 'absolute',
      left: layout.screenPaddingX,
      bottom: 18,
      zIndex: 20,
    },
    jumpTodayPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: radii.pill,
      backgroundColor: colors.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      minHeight: 36,
    },
    jumpTodayText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12.5,
      color: colors.accent,
    },
    pressed: {
      opacity: 0.72,
    },
    savedPulseWrap: {
      position: 'absolute',
      top: 6,
      right: layout.screenPaddingX,
      zIndex: 25,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: radii.pill,
      backgroundColor: colors.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    savedPulseText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 11,
      color: colors.textSecondary,
    },
  });
}
