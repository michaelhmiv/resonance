/**
 * Warm paper-toned skeleton loaders replacing jarring spinners on heavy views.
 * Respects Reduce Motion by holding a calm static opacity instead of pulsing.
 */

import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import {
  Animated,
  StyleSheet,
  View,
  type DimensionValue,
  type ViewStyle,
} from 'react-native';
import { radii, spacing, useTheme, type ThemeColors } from '@resonance/theme';

const stylesCache = new WeakMap<ThemeColors, ReturnType<typeof createStyles>>();

function getStyles(colors: ThemeColors) {
  let cached = stylesCache.get(colors);
  if (!cached) {
    cached = createStyles(colors);
    stylesCache.set(colors, cached);
  }
  return cached;
}

function usePulseOpacity(): Animated.Value | number {
  const { reducedMotion } = useTheme();
  const anim = useRef(new Animated.Value(0.62)).current;

  useEffect(() => {
    if (reducedMotion) {
      anim.setValue(0.7);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(anim, {
          toValue: 0.95,
          duration: 850,
          useNativeDriver: true,
        }),
        Animated.timing(anim, {
          toValue: 0.45,
          duration: 850,
          useNativeDriver: true,
        }),
      ])
    );
    loop.start();
    return () => {
      loop.stop();
    };
  }, [anim, reducedMotion]);

  return reducedMotion ? 0.7 : anim;
}

export interface PaperSkeletonBoxProps {
  width?: DimensionValue;
  height: number;
  borderRadius?: number;
  style?: ViewStyle;
}

export function PaperSkeletonBox({
  width = '100%',
  height,
  borderRadius = radii.sm,
  style,
}: PaperSkeletonBoxProps): ReactNode {
  const { colors } = useTheme();
  const styles = useMemo(() => getStyles(colors), [colors]);
  const opacity = usePulseOpacity();

  return (
    <Animated.View
      style={[
        styles.block,
        { width, height, borderRadius, opacity },
        style,
      ]}
    />
  );
}

export interface PaperSkeletonLinesProps {
  lines?: number;
  lineHeight?: number;
  gap?: number;
  lastLineWidth?: DimensionValue;
}

export function PaperSkeletonLines({
  lines = 3,
  lineHeight = 13,
  gap = 10,
  lastLineWidth = '64%',
}: PaperSkeletonLinesProps): ReactNode {
  return (
    <View style={{ gap }}>
      {Array.from({ length: lines }).map((_, idx) => (
        <PaperSkeletonBox
          key={idx}
          height={lineHeight}
          width={idx === lines - 1 ? lastLineWidth : idx % 2 === 1 ? '92%' : '100%'}
        />
      ))}
    </View>
  );
}

export function JournalSkeleton(): ReactNode {
  const { colors } = useTheme();
  const styles = useMemo(() => getStyles(colors), [colors]);
  return (
    <View style={styles.container}>
      <PaperSkeletonBox width="38%" height={12} borderRadius={radii.pill} style={styles.mbMd} />
      <PaperSkeletonLines lines={4} lineHeight={14} gap={11} lastLineWidth="55%" />
      <View style={styles.spacerLg} />
      <PaperSkeletonBox width="44%" height={12} borderRadius={radii.pill} style={styles.mbMd} />
      <PaperSkeletonLines lines={3} lineHeight={14} gap={11} lastLineWidth="72%" />
    </View>
  );
}

export function ReaderSkeleton(): ReactNode {
  const { colors } = useTheme();
  const styles = useMemo(() => getStyles(colors), [colors]);
  return (
    <View style={styles.container}>
      <PaperSkeletonBox width="52%" height={22} borderRadius={radii.sm} style={styles.mbLg} />
      <PaperSkeletonLines lines={5} lineHeight={14} gap={12} lastLineWidth="68%" />
      <View style={styles.spacerLg} />
      <PaperSkeletonLines lines={4} lineHeight={14} gap={12} lastLineWidth="48%" />
    </View>
  );
}

export function PatternsSkeleton(): ReactNode {
  const { colors } = useTheme();
  const styles = useMemo(() => getStyles(colors), [colors]);
  return (
    <View style={styles.patternsWrap}>
      <View style={styles.card}>
        <PaperSkeletonBox width="46%" height={14} style={styles.mbSm} />
        <PaperSkeletonLines lines={2} lineHeight={12} gap={8} lastLineWidth="70%" />
      </View>
      <View style={styles.card}>
        <PaperSkeletonBox width="36%" height={14} style={styles.mbMd} />
        <View style={styles.shelfRow}>
          {Array.from({ length: 6 }).map((_, idx) => (
            <PaperSkeletonBox key={idx} width={44} height={68} borderRadius={4} />
          ))}
        </View>
      </View>
      <View style={styles.card}>
        <PaperSkeletonBox width="55%" height={14} style={styles.mbSm} />
        <PaperSkeletonLines lines={3} lineHeight={12} gap={9} lastLineWidth="62%" />
      </View>
    </View>
  );
}

export function EchoCardsSkeleton({ count = 3 }: { count?: number }): ReactNode {
  const { colors } = useTheme();
  const styles = useMemo(() => getStyles(colors), [colors]);
  return (
    <View style={styles.echoWrap}>
      {Array.from({ length: count }).map((_, idx) => (
        <View key={idx} style={styles.card}>
          <PaperSkeletonBox width="32%" height={11} borderRadius={radii.pill} style={styles.mbSm} />
          <PaperSkeletonLines lines={3} lineHeight={13} gap={8} lastLineWidth="58%" />
          <PaperSkeletonBox width="26%" height={11} style={styles.mtSm} />
        </View>
      ))}
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    block: {
      backgroundColor: colors.surfaceElevated,
      borderWidth: 1,
      borderColor: colors.border,
    },
    container: {
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.lg,
    },
    patternsWrap: {
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.md,
      gap: spacing.md,
    },
    echoWrap: {
      gap: spacing.sm,
      paddingVertical: spacing.sm,
    },
    card: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: radii.md,
      padding: spacing.md,
    },
    shelfRow: {
      flexDirection: 'row',
      gap: spacing.sm,
      overflow: 'hidden',
    },
    mbSm: { marginBottom: spacing.xs + 2 },
    mbMd: { marginBottom: spacing.sm + 2 },
    mbLg: { marginBottom: spacing.md + 4 },
    mtSm: { marginTop: spacing.sm },
    spacerLg: { height: spacing.lg + 8 },
  });
}
