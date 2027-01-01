/**
 * SwipeableRow — reusable RNGH + RN Animated swipe-to-act container (#20).
 * Works without Reanimated by running Gesture.Pan callbacks via `.runOnJS(true)`
 * and driving a native-driver Animated.Value respecting `useReducedMotion()`.
 */

import { useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react';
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
import { hapticSelection } from '@resonance/ui/haptics';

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

// Single-open-row coordinator so scrolling or swiping another row closes any open row.
let activeCloseFn: (() => void) | null = null;
export function closeActiveSwipeableRow(): void {
  if (activeCloseFn) {
    const fn = activeCloseFn;
    activeCloseFn = null;
    fn();
  }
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
  const gestureEndedRef = useRef(false);

  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;
  const leftActionRef = useRef(leftAction);
  leftActionRef.current = leftAction;
  const rightActionsRef = useRef(rightActions);
  rightActionsRef.current = rightActions;

  const hasLeftAction = Boolean(leftAction);
  const rightActionsCount = rightActions.length;
  const rightMax = rightActionsCount * RIGHT_ACTION_W;
  const rightMaxRef = useRef(rightMax);
  rightMaxRef.current = rightMax;

  const animateTo = useCallback(
    (toValue: number, side: 'none' | 'left' | 'right') => {
      openSideRef.current = side;
      if (reducedMotionRef.current) {
        translateX.setValue(toValue);
        return;
      }
      Animated.spring(translateX, {
        toValue,
        useNativeDriver: true,
        bounciness: 3,
        speed: 20,
      }).start();
    },
    [translateX]
  );

  const closeSelf = useCallback(() => {
    if (openSideRef.current !== 'none') {
      animateTo(0, 'none');
    }
  }, [animateTo]);

  useEffect(() => {
    return () => {
      if (activeCloseFn === closeSelf) {
        activeCloseFn = null;
      }
    };
  }, [closeSelf]);

  const panGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(enabled && (hasLeftAction || rightActionsCount > 0))
        .activeOffsetX([-24, 24])
        .failOffsetY([-12, 12])
        .runOnJS(true)
        .onStart(() => {
          gestureEndedRef.current = false;
          if (activeCloseFn && activeCloseFn !== closeSelf) {
            activeCloseFn();
          }
          startOffsetRef.current =
            openSideRef.current === 'left'
              ? LEFT_MAX
              : openSideRef.current === 'right'
                ? -rightMaxRef.current
                : 0;
        })
        .onUpdate((evt) => {
          let next = startOffsetRef.current + evt.translationX;
          if (!leftActionRef.current && next > 0) next = 0;
          if (rightActionsRef.current.length === 0 && next < 0) next = 0;
          if (next > LEFT_MAX) next = LEFT_MAX;
          if (next < -rightMaxRef.current) next = -rightMaxRef.current;
          translateX.setValue(next);
        })
        .onEnd((evt) => {
          gestureEndedRef.current = true;
          const finalX = startOffsetRef.current + evt.translationX;
          const left = leftActionRef.current;
          const rights = rightActionsRef.current;
          if (left && finalX >= QUICK_TRIGGER_THRESHOLD && openSideRef.current === 'none') {
            hapticSelection();
            if (activeCloseFn === closeSelf) activeCloseFn = null;
            animateTo(0, 'none');
            left.onPress();
            return;
          }
          if (left && finalX >= OPEN_THRESHOLD) {
            activeCloseFn = closeSelf;
            animateTo(LEFT_MAX, 'left');
            return;
          }
          if (rights.length > 0 && finalX <= -OPEN_THRESHOLD) {
            activeCloseFn = closeSelf;
            animateTo(-rightMaxRef.current, 'right');
            return;
          }
          if (activeCloseFn === closeSelf) activeCloseFn = null;
          animateTo(0, 'none');
        })
        .onFinalize((_evt, success) => {
          if (!success && !gestureEndedRef.current) {
            if (openSideRef.current === 'left') {
              animateTo(LEFT_MAX, 'left');
            } else if (openSideRef.current === 'right') {
              animateTo(-rightMaxRef.current, 'right');
            } else {
              animateTo(0, 'none');
            }
          }
        }),
    [enabled, hasLeftAction, rightActionsCount, animateTo, closeSelf, translateX]
  );

  if (!enabled || (!leftAction && rightActionsCount === 0)) {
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
