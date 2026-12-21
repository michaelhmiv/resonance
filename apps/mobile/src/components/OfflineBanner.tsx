/**
 * Quiet, dismissible offline / airplane mode banner confirming local writing,
 * reading, and offline Echoes stay available.
 */

import { useMemo, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  radii,
  spacing,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';
import { useNetworkStore } from '../utils/networkStore';

const stylesCache = new WeakMap<ThemeColors, ReturnType<typeof createStyles>>();

function getStyles(colors: ThemeColors) {
  let cached = stylesCache.get(colors);
  if (!cached) {
    cached = createStyles(colors);
    stylesCache.set(colors, cached);
  }
  return cached;
}

export interface OfflineBannerProps {
  bottomOffset?: number;
}

export function OfflineBanner({ bottomOffset = 66 }: OfflineBannerProps): ReactNode {
  const isOffline = useNetworkStore((s) => s.isOffline);
  const dismissed = useNetworkStore((s) => s.dismissedOfflineEpisode);
  const initialized = useNetworkStore((s) => s.initialized);
  const dismiss = useNetworkStore((s) => s.dismissForCurrentEpisode);
  const { colors } = useTheme();
  const styles = useMemo(() => getStyles(colors), [colors]);

  if (!initialized || !isOffline || dismissed) return null;

  return (
    <View
      pointerEvents="box-none"
      style={[styles.wrapper, { bottom: bottomOffset }]}
    >
      <View
        style={styles.pill}
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
      >
        <Feather name="wifi-off" size={13} color={colors.accent} style={styles.icon} />
        <Text
          style={styles.text}
          numberOfLines={1}
          maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}
        >
          Offline · Writing, reading &amp; offline Echoes available
        </Text>
        <Pressable
          onPress={dismiss}
          hitSlop={8}
          style={({ pressed }) => [styles.dismissBtn, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel="Dismiss offline banner"
        >
          <Feather name="x" size={14} color={colors.textTertiary} />
        </Pressable>
      </View>
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    wrapper: {
      position: 'absolute',
      left: spacing.md,
      right: spacing.md,
      alignItems: 'center',
      zIndex: 820,
    },
    pill: {
      flexDirection: 'row',
      alignItems: 'center',
      maxWidth: 520,
      width: '100%',
      backgroundColor: colors.surfaceElevated,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: radii.pill,
      paddingLeft: spacing.sm + 4,
      paddingRight: spacing.xs,
      paddingVertical: 5,
    },
    icon: {
      marginRight: spacing.xs + 2,
      flexShrink: 0,
    },
    text: {
      flex: 1,
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.textSecondary,
    },
    dismissBtn: {
      width: 28,
      height: 28,
      borderRadius: 14,
      alignItems: 'center',
      justifyContent: 'center',
      marginLeft: spacing.xs,
    },
    pressed: {
      opacity: 0.65,
    },
  });
}
