/**
 * Clean, quiet empty state with a single prominent primary action.
 */

import { useMemo, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  radii,
  spacing,
  useTheme,
  webFontWeight,
  type ThemeColors,
} from '@resonance/theme';

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  subtitle?: string;
  primaryActionLabel?: string;
  onPrimaryAction?: () => void;
  secondaryActionLabel?: string;
  onSecondaryAction?: () => void;
  compact?: boolean;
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

export function EmptyState({
  icon,
  title,
  subtitle,
  primaryActionLabel,
  onPrimaryAction,
  secondaryActionLabel,
  onSecondaryAction,
  compact = false,
}: EmptyStateProps): ReactNode {
  const { colors } = useTheme();
  const styles = useMemo(() => getStyles(colors), [colors]);

  return (
    <View style={[styles.container, compact && styles.containerCompact]}>
      {icon ? <View style={styles.iconWrap}>{icon}</View> : null}
      <Text
        style={[styles.title, compact && styles.titleCompact]}
        maxFontSizeMultiplier={FONT_SCALE_CAPS.body}
      >
        {title}
      </Text>
      {subtitle ? (
        <Text
          style={styles.subtitle}
          maxFontSizeMultiplier={FONT_SCALE_CAPS.body}
        >
          {subtitle}
        </Text>
      ) : null}
      {primaryActionLabel && onPrimaryAction ? (
        <Pressable
          onPress={onPrimaryAction}
          style={({ pressed }) => [styles.primaryBtn, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel={primaryActionLabel}
        >
          <Text
            style={styles.primaryBtnText}
            maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}
          >
            {primaryActionLabel}
          </Text>
        </Pressable>
      ) : null}
      {secondaryActionLabel && onSecondaryAction ? (
        <Pressable
          onPress={onSecondaryAction}
          style={({ pressed }) => [styles.secondaryBtn, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel={secondaryActionLabel}
        >
          <Text
            style={styles.secondaryBtnText}
            maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}
          >
            {secondaryActionLabel}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    container: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: spacing.xl,
      paddingVertical: spacing.xl + spacing.md,
    },
    containerCompact: {
      paddingVertical: spacing.lg,
      paddingHorizontal: spacing.md,
    },
    iconWrap: {
      width: 48,
      height: 48,
      borderRadius: 24,
      backgroundColor: colors.surfaceElevated,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: spacing.md,
    },
    title: {
      fontFamily: fontFamilies.serifSemibold,
      ...webFontWeight('600'),
      fontSize: 20,
      lineHeight: 26,
      color: colors.textPrimary,
      textAlign: 'center',
      marginBottom: spacing.xs + 2,
    },
    titleCompact: {
      fontSize: 18,
      lineHeight: 24,
    },
    subtitle: {
      fontFamily: fontFamilies.sans,
      fontSize: 14,
      lineHeight: 20,
      color: colors.textSecondary,
      textAlign: 'center',
      maxWidth: 320,
      marginBottom: spacing.md,
    },
    primaryBtn: {
      minHeight: 44,
      paddingHorizontal: spacing.lg,
      borderRadius: radii.pill,
      backgroundColor: colors.accent,
      alignItems: 'center',
      justifyContent: 'center',
    },
    primaryBtnText: {
      fontFamily: fontFamilies.sansSemibold,
      ...webFontWeight('600'),
      fontSize: 14,
      color: colors.surface,
    },
    secondaryBtn: {
      minHeight: 40,
      paddingHorizontal: spacing.md,
      marginTop: spacing.xs,
      alignItems: 'center',
      justifyContent: 'center',
    },
    secondaryBtnText: {
      fontFamily: fontFamilies.sansMedium,
      ...webFontWeight('500'),
      fontSize: 13.5,
      color: colors.accent,
    },
    pressed: {
      opacity: 0.72,
    },
  });
}
