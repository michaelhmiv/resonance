/**
 * SwipeableRow — reusable RNGH + RN Animated swipe-to-act container (#20).
 * Works without Reanimated by running Gesture.Pan callbacks via `.runOnJS(true)`
 * and driving a native-driver Animated.Value respecting `useReducedMotion()`.
 */

import { useMemo, useRef, type ReactNode } from 'react';
import { Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { Feather } from '@expo/vector-icons';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  useReducedMotion,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';
import { hapticSelection } from '@resonance/ui';

export interface SwipeAction {
  label: string;
  icon: keyof typeof Feather.glyphMap;
  color: string;
  onPress: () => void;
}

export interface SwipeableRowProps {
  enabled?: boolean;
  leftAction?: SwipeAction;
  rightActions?: SwipeAction[];
  children: ReactNode;
}

const LEFT_MAX = 84;
const RIGHT_ACTION_W = 74;
const OPEN_THRESHOLD = 44;
const QUICK_TRIGGER_THRESHOLD = 72;

const stylesCache = new WeakMap<ThemeColors, ReturnType<typeof createStyles>>();
function getStyles(colors: ThemeColors) {
  let cached = stylesCache.get(colors);
  if (!cached) {
    cached = createStyles(colors);
    stylesCache.set(colors, cached);
  }
  return cached;
}

export function SwipeableRow({
  enabled = true,
  leftAction,
  rightActions = [],
  children,
}: SwipeableRowProps): ReactNode {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const reducedMotion = useReducedMotion();
  const translateX = useRef(new Animated.Value(0)).current;
  const openSideRef = useRef<'none' | 'left' | 'right'>('none');
  const startOffsetRef = useRef(0);

  const rightMax = rightActions.length * RIGHT_ACTION_W;

  const animateTo = (toValue: number, side: 'none' | 'left' | 'right') => {
    openSideRef.current = side;
    if (reducedMotion) {
      translateX.setValue(toValue);
      return;
    }
    Animated.spring(translateX, {
      toValue,
      useNativeDriver: true,
      bounciness: 3,
      speed: 20,
    }).start();
  };

  const panGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(enabled && (Boolean(leftAction) || rightActions.length > 0))
        .activeOffsetX([-24, 24])
        .failOffsetY([-12, 12])
        .runOnJS(true)
        .onStart(() => {
          startOffsetRef.current =
            openSideRef.current === 'left'
              ? LEFT_MAX
              : openSideRef.current === 'right'
                ? -rightMax
                : 0;
        })
        .onUpdate((evt) => {
          let next = startOffsetRef.current + evt.translationX;
          if (!leftAction && next > 0) next = 0;
          if (rightActions.length === 0 && next < 0) next = 0;
          if (next > LEFT_MAX) next = LEFT_MAX;
          if (next < -rightMax) next = -rightMax;
          translateX.setValue(next);
        })
        .onEnd((evt) => {
          const finalX = startOffsetRef.current + evt.translationX;
          if (leftAction && finalX >= QUICK_TRIGGER_THRESHOLD && openSideRef.current === 'none') {
            hapticSelection();
            animateTo(0, 'none');
            leftAction.onPress();
            return;
          }
          if (leftAction && finalX >= OPEN_THRESHOLD) {
            animateTo(LEFT_MAX, 'left');
            return;
          }
          if (rightActions.length > 0 && finalX <= -OPEN_THRESHOLD) {
            animateTo(-rightMax, 'right');
            return;
          }
          animateTo(0, 'none');
        }),
    [enabled, leftAction, rightActions.length, rightMax]
  );

  if (!enabled || (!leftAction && rightActions.length === 0)) {
    return <>{children}</>;
  }

  return (
    <View style={styles.container}>
      {/* Background actions revealed by horizontal swipe */}
      <View style={styles.actionsBg} pointerEvents="box-none">
        {leftAction ? (
          <Pressable
            onPress={() => {
              hapticSelection();
              animateTo(0, 'none');
              leftAction.onPress();
            }}
            style={[styles.leftActionBtn, { backgroundColor: leftAction.color }]}
            accessibilityRole="button"
            accessibilityLabel={leftAction.label}
          >
            <Feather name={leftAction.icon} size={17} color="#FFFFFF" />
            <Text style={styles.actionText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
              {leftAction.label}
            </Text>
          </Pressable>
        ) : (
          <View />
        )}
        {rightActions.length > 0 ? (
          <View style={styles.rightActionsRow}>
            {rightActions.map((act) => (
              <Pressable
                key={act.label}
                onPress={() => {
                  hapticSelection();
                  animateTo(0, 'none');
                  act.onPress();
                }}
                style={[styles.rightActionBtn, { backgroundColor: act.color }]}
                accessibilityRole="button"
                accessibilityLabel={act.label}
              >
                <Feather name={act.icon} size={17} color="#FFFFFF" />
                <Text style={styles.actionText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
                  {act.label}
                </Text>
              </Pressable>
            ))}
          </View>
        ) : null}
      </View>

      <GestureDetector gesture={panGesture}>
        <Animated.View style={[styles.foreground, { transform: [{ translateX }] }]}>
          {children}
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    container: {
      position: 'relative',
      overflow: 'hidden',
      backgroundColor: colors.background,
    },
    actionsBg: {
      ...StyleSheet.absoluteFill,
      flexDirection: 'row',
      alignItems: 'stretch',
      justifyContent: 'space-between',
    },
    leftActionBtn: {
      width: LEFT_MAX,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 3,
    },
    rightActionsRow: {
      flexDirection: 'row',
      alignItems: 'stretch',
    },
    rightActionBtn: {
      width: RIGHT_ACTION_W,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 3,
    },
    actionText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 11.5,
      color: '#FFFFFF',
    },
    foreground: {
      backgroundColor: colors.background,
    },
  });
}
