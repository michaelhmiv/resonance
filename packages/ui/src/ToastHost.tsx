/**
 * Paper-toned bottom toast / snackbar host.
 * Supports Undo action buttons, Reduce Motion, and Dynamic Type caps.
 */

import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import {
  Animated,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  radii,
  spacing,
  useTheme,
  webFontWeight,
  type ThemeColors,
} from '@resonance/theme';
import { dismissToast, useToastState } from './toastStore';

export interface ToastHostProps {
  /** Clearance from the bottom of the screen (tab bar / capture bar / keyboard). */
  bottomOffset?: number;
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

export function ToastHost({ bottomOffset = 24 }: ToastHostProps): ReactNode {
  const toast = useToastState();
  const { colors, reducedMotion } = useTheme();
  const styles = useMemo(() => getStyles(colors), [colors]);
  const opacity = useRef(new Animated.Value(0)).current;
  const translateY = useRef(new Animated.Value(12)).current;

  useEffect(() => {
    if (!toast) return;
    if (reducedMotion) {
      opacity.setValue(1);
      translateY.setValue(0);
      return;
    }
    opacity.setValue(0);
    translateY.setValue(12);
    Animated.parallel([
      Animated.timing(opacity, {
        toValue: 1,
        duration: 180,
        useNativeDriver: true,
      }),
      Animated.timing(translateY, {
        toValue: 0,
        duration: 180,
        useNativeDriver: true,
      }),
    ]).start();
  }, [toast, reducedMotion, opacity, translateY]);

  if (!toast) return null;

  const accentBorder =
    toast.tone === 'success'
      ? colors.successBorder
      : toast.tone === 'warning'
        ? colors.dangerBorder
        : colors.border;

  const indicatorColor =
    toast.tone === 'success'
      ? colors.success
      : toast.tone === 'warning'
        ? colors.danger
        : colors.accent;

  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.wrapper,
        Platform.OS === 'web' ? styles.wrapperWeb : null,
        { bottom: bottomOffset },
      ]}
    >
      <Animated.View
        style={[
          styles.pill,
          {
            borderColor: accentBorder,
            opacity,
            transform: [{ translateY }],
          },
        ]}
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
      >
        <View style={[styles.dot, { backgroundColor: indicatorColor }]} />
        <Pressable
          style={styles.messagePress}
          onPress={() => dismissToast(toast.id)}
          accessibilityLabel={`Dismiss notification: ${toast.message}`}
        >
          <Text
            style={styles.message}
            numberOfLines={2}
            maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}
          >
            {toast.message}
          </Text>
        </Pressable>
        {toast.actionLabel && toast.onAction ? (
          <Pressable
            onPress={() => {
              const fn = toast.onAction;
              dismissToast(toast.id);
              fn?.();
            }}
            hitSlop={6}
            style={({ pressed }) => [styles.actionBtn, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel={toast.actionLabel}
          >
            <Text
              style={styles.actionText}
              maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}
            >
              {toast.actionLabel}
            </Text>
          </Pressable>
        ) : null}
      </Animated.View>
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
      zIndex: 900,
    },
    wrapperWeb: {
      position: 'fixed' as never,
    },
    pill: {
      flexDirection: 'row',
      alignItems: 'center',
      maxWidth: 520,
      width: '100%',
      minHeight: 46,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderRadius: radii.pill,
      paddingLeft: spacing.md,
      paddingRight: spacing.sm,
      paddingVertical: 6,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 3 },
      shadowOpacity: 0.12,
      shadowRadius: 8,
      elevation: 6,
    },
    dot: {
      width: 6,
      height: 6,
      borderRadius: 3,
      marginRight: spacing.sm,
      flexShrink: 0,
    },
    messagePress: {
      flex: 1,
      paddingVertical: 4,
      paddingRight: spacing.xs,
    },
    message: {
      fontFamily: fontFamilies.sans,
      fontSize: 13.5,
      lineHeight: 19,
      color: colors.textPrimary,
    },
    actionBtn: {
      minHeight: 36,
      minWidth: 44,
      paddingHorizontal: 12,
      borderRadius: radii.pill,
      backgroundColor: colors.accentSoft,
      alignItems: 'center',
      justifyContent: 'center',
      marginLeft: spacing.xs,
    },
    actionText: {
      fontFamily: fontFamilies.sansSemibold,
      ...webFontWeight('600'),
      fontSize: 13,
      color: colors.accent,
    },
    pressed: {
      opacity: 0.7,
    },
  });
}
