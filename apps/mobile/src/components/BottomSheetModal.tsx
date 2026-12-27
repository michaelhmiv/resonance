/**
 * Reusable BottomSheetModal for mobile sheets (PersonalLibraryImportModal,
 * LibraryCatalogModal, OfflineEngineSheet, JournalSwitcherSheet, MoveToJournalSheet).
 *
 * Guarantees single-owner animation, live Reduced Motion compliance, and
 * reliable dismissal/keyboard behavior across Android & iOS:
 *   1. Unmounts completely when `visible={false}`.
 *   2. Uses `<Modal animationType="none">` so this component's single
 *      `Animated.Value` owns both open & dismiss across drag, backdrop,
 *      close button, and Android hardware Back (`onRequestClose`).
 *   3. Uses `useWindowDimensions().height` instead of module-load Dimensions.
 *   4. Respects `useReducedMotion()` via a live ref inside `PanResponder`.
 *   5. Dismisses keyboard on every close trigger and guards against double-close
 *      via `dismissingRef`.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Animated,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
  type DimensionValue,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  layout,
  spacing,
  useReducedMotion,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';

const DISMISS_DISTANCE = 80;
const DISMISS_VELOCITY = 0.45;

export interface BottomSheetModalProps {
  visible: boolean;
  onClose: () => void;
  /** Sheet height (e.g. '92%' or undefined for auto-height with maxHeight). */
  height?: DimensionValue;
  maxHeight?: DimensionValue;
  /** Header content placed inside the swipe-down drag zone (under the handle). */
  header?: ReactNode;
  /** Body content below the header (e.g. ScrollView, FlatList, pinned banners). */
  children: ReactNode;
  /** Optional footer pinned to the bottom of the sheet above system nav bar. */
  footer?: ReactNode;
  /** Whether to adjust sheet position when the soft keyboard opens. Defaults to true. */
  avoidKeyboard?: boolean;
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

export function BottomSheetModal(props: BottomSheetModalProps): ReactNode {
  if (!props.visible) return null;
  return <BottomSheetModalInner {...props} />;
}

function BottomSheetModalInner({
  visible,
  onClose,
  height,
  maxHeight,
  header,
  children,
  footer,
  avoidKeyboard = true,
}: BottomSheetModalProps): ReactNode {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const reducedMotion = useReducedMotion();

  const translateY = useRef(new Animated.Value(windowHeight)).current;
  const backdropOpacity = useRef(new Animated.Value(0)).current;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;
  const windowHeightRef = useRef(windowHeight);
  windowHeightRef.current = windowHeight;
  const dismissingRef = useRef(false);

  const [androidKeyboardHeight, setAndroidKeyboardHeight] = useState(0);

  // Preserve auto-height when callers pass `height={undefined}` alongside `maxHeight`.
  const resolvedHeight: DimensionValue | undefined =
    height !== undefined ? height : maxHeight === undefined ? '92%' : undefined;

  // Single-owner entrance animation when opening
  useEffect(() => {
    if (visible) {
      dismissingRef.current = false;
      if (reducedMotionRef.current) {
        translateY.setValue(0);
        backdropOpacity.setValue(1);
      } else {
        translateY.setValue(windowHeightRef.current);
        backdropOpacity.setValue(0);
        Animated.parallel([
          Animated.timing(translateY, {
            toValue: 0,
            duration: 210,
            useNativeDriver: true,
          }),
          Animated.timing(backdropOpacity, {
            toValue: 1,
            duration: 180,
            useNativeDriver: true,
          }),
        ]).start();
      }
    } else {
      dismissingRef.current = false;
      setAndroidKeyboardHeight(0);
    }
  }, [visible, translateY, backdropOpacity]);

  // On Android edge-to-edge translucent modals, KeyboardAvoidingView behavior="height"
  // fights adjustResize and can collapse auto-height sheets. Track keyboard height directly.
  useEffect(() => {
    if (!visible || !avoidKeyboard || Platform.OS !== 'android') {
      setAndroidKeyboardHeight(0);
      return;
    }
    const showSub = Keyboard.addListener('keyboardDidShow', (e) => {
      const h = e.endCoordinates?.height ?? 0;
      setAndroidKeyboardHeight(h > 0 ? h : 0);
    });
    const hideSub = Keyboard.addListener('keyboardDidHide', () => {
      setAndroidKeyboardHeight(0);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [visible, avoidKeyboard]);

  const animateDismiss = useCallback(
    (duration = 175) => {
      if (dismissingRef.current) return;
      dismissingRef.current = true;
      Keyboard.dismiss();
      if (reducedMotionRef.current) {
        translateY.setValue(windowHeightRef.current);
        backdropOpacity.setValue(0);
        onCloseRef.current();
        return;
      }
      Animated.parallel([
        Animated.timing(translateY, {
          toValue: windowHeightRef.current,
          duration,
          useNativeDriver: true,
        }),
        Animated.timing(backdropOpacity, {
          toValue: 0,
          duration: Math.max(120, duration - 25),
          useNativeDriver: true,
        }),
      ]).start(() => {
        onCloseRef.current();
      });
    },
    [translateY, backdropOpacity]
  );

  const animateDismissRef = useRef(animateDismiss);
  animateDismissRef.current = animateDismiss;

  const panResponder = useRef(
    PanResponder.create({
      // Never steal single taps from header buttons (Close X, Back arrow, Refresh)
      onStartShouldSetPanResponder: () => false,
      onStartShouldSetPanResponderCapture: () => false,
      // Only claim the gesture once the user clearly drags downward
      onMoveShouldSetPanResponder: (_evt, gestureState) =>
        gestureState.dy > 8 && Math.abs(gestureState.dy) > Math.abs(gestureState.dx) * 1.2,
      onMoveShouldSetPanResponderCapture: (_evt, gestureState) =>
        gestureState.dy > 14 && Math.abs(gestureState.dy) > Math.abs(gestureState.dx) * 1.3,
      onPanResponderMove: (_evt, gestureState) => {
        if (dismissingRef.current) return;
        if (gestureState.dy > 0) {
          translateY.setValue(gestureState.dy);
        }
      },
      onPanResponderRelease: (_evt, gestureState) => {
        if (dismissingRef.current) return;
        if (
          gestureState.dy > DISMISS_DISTANCE ||
          gestureState.vy > DISMISS_VELOCITY
        ) {
          animateDismissRef.current(165);
        } else if (reducedMotionRef.current) {
          translateY.setValue(0);
        } else {
          Animated.spring(translateY, {
            toValue: 0,
            useNativeDriver: true,
            bounciness: 4,
          }).start();
        }
      },
      onPanResponderTerminate: () => {
        if (dismissingRef.current) return;
        if (reducedMotionRef.current) {
          translateY.setValue(0);
        } else {
          Animated.spring(translateY, {
            toValue: 0,
            useNativeDriver: true,
            bounciness: 4,
          }).start();
        }
      },
    })
  ).current;

  if (!visible) return null;

  const androidBottomLift =
    Platform.OS === 'android' && avoidKeyboard ? androidKeyboardHeight : 0;

  const sheetContent = (
    <View
      style={[
        styles.overlay,
        {
          paddingTop: insets.top + spacing.xs,
          paddingBottom: androidBottomLift,
        },
      ]}
    >
      <Animated.View style={[styles.backdrop, { opacity: backdropOpacity }]}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={() => animateDismiss(180)}
          accessibilityRole="button"
          accessibilityLabel="Dismiss sheet"
        />
      </Animated.View>
      <Animated.View
        style={[
          styles.sheet,
          resolvedHeight !== undefined ? { height: resolvedHeight } : null,
          maxHeight !== undefined ? { maxHeight } : null,
          {
            paddingBottom:
              androidBottomLift > 0
                ? spacing.sm
                : Math.max(insets.bottom, spacing.sm),
            transform: [{ translateY }],
          },
        ]}
      >
        {/* Dedicated swipe-down drag zone: handle pill + header bar */}
        <View {...panResponder.panHandlers} style={styles.dragZone}>
          <View style={styles.handleHitArea}>
            <View style={styles.handle} />
          </View>
          {header}
        </View>

        <View style={resolvedHeight !== undefined ? styles.body : styles.bodyAuto}>
          {children}
        </View>

        {footer}
      </Animated.View>
    </View>
  );

  return (
    <Modal
      visible={visible}
      transparent
      statusBarTranslucent
      animationType="none"
      onRequestClose={() => animateDismiss(170)}
    >
      {avoidKeyboard && Platform.OS === 'ios' ? (
        <KeyboardAvoidingView behavior="padding" style={styles.flexOne}>
          {sheetContent}
        </KeyboardAvoidingView>
      ) : (
        sheetContent
      )}
    </Modal>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    flexOne: {
      flex: 1,
    },
    overlay: {
      flex: 1,
      justifyContent: 'flex-end',
    },
    backdrop: {
      position: 'absolute',
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      backgroundColor: 'rgba(18, 16, 13, 0.45)',
    },
    sheet: {
      backgroundColor: colors.background,
      borderTopLeftRadius: 20,
      borderTopRightRadius: 20,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      overflow: 'hidden',
    },
    dragZone: {
      paddingTop: spacing.xs,
    },
    handleHitArea: {
      alignItems: 'center',
      paddingVertical: 8,
    },
    handle: {
      width: 38,
      height: 4,
      borderRadius: 2,
      backgroundColor: colors.border,
    },
    body: {
      flex: 1,
      paddingHorizontal: layout.screenPaddingX,
    },
    bodyAuto: {
      flexShrink: 1,
      paddingHorizontal: layout.screenPaddingX,
    },
  });
}
