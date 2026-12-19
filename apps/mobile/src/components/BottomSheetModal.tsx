/**
 * Reusable BottomSheetModal for mobile sheets (PersonalLibraryImportModal,
 * LibraryCatalogModal, OfflineEngineSheet, JournalSwitcherSheet, MoveToJournalSheet).
 *
 * Guarantees reliable dismissal and keyboard responsiveness on Android
 * (including API 35/36 edge-to-edge) & iOS:
 *   1. Unmounts completely when `visible={false}` (zero background renders/subscriptions).
 *   2. Tappable dimmed backdrop closes immediately.
 *   3. Interactive swipe-down gesture on the handle + header bar smoothly drags
 *      the sheet down and dismisses when pulled > 80px or flicked (vy > 0.45).
 *   4. Generous 44×44 Close button + Android hardware Back (`onRequestClose`).
 *   5. Uses `KeyboardAvoidingView behavior="padding"` on iOS and explicit
 *      `Keyboard.addListener` bottom offset on Android so translucent modals
 *      never collapse auto-height sheets when the soft keyboard opens.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Animated,
  Dimensions,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  View,
  type DimensionValue,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { layout, spacing, useTheme, type ThemeColors } from '@resonance/theme';

const SCREEN_HEIGHT = Dimensions.get('window').height;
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

export function BottomSheetModal({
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
  const translateY = useRef(new Animated.Value(0)).current;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const [androidKeyboardHeight, setAndroidKeyboardHeight] = useState(0);

  // Preserve auto-height when callers pass `height={undefined}` alongside `maxHeight`.
  const resolvedHeight: DimensionValue | undefined =
    height !== undefined ? height : maxHeight === undefined ? '92%' : undefined;

  // Reset sheet position whenever it opens
  useEffect(() => {
    if (visible) {
      translateY.setValue(0);
    } else {
      setAndroidKeyboardHeight(0);
    }
  }, [visible, translateY]);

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

  const animateDismiss = useCallback(() => {
    Keyboard.dismiss();
    Animated.timing(translateY, {
      toValue: SCREEN_HEIGHT,
      duration: 180,
      useNativeDriver: true,
    }).start(() => {
      onCloseRef.current();
    });
  }, [translateY]);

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
        if (gestureState.dy > 0) {
          translateY.setValue(gestureState.dy);
        }
      },
      onPanResponderRelease: (_evt, gestureState) => {
        if (
          gestureState.dy > DISMISS_DISTANCE ||
          gestureState.vy > DISMISS_VELOCITY
        ) {
          Keyboard.dismiss();
          Animated.timing(translateY, {
            toValue: SCREEN_HEIGHT,
            duration: 170,
            useNativeDriver: true,
          }).start(() => {
            onCloseRef.current();
          });
        } else {
          Animated.spring(translateY, {
            toValue: 0,
            useNativeDriver: true,
            bounciness: 4,
          }).start();
        }
      },
      onPanResponderTerminate: () => {
        Animated.spring(translateY, {
          toValue: 0,
          useNativeDriver: true,
          bounciness: 4,
        }).start();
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
      <Pressable
        style={styles.backdrop}
        onPress={animateDismiss}
        accessibilityRole="button"
        accessibilityLabel="Dismiss sheet"
      />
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
      animationType="slide"
      onRequestClose={onClose}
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
      backgroundColor: colors.overlayBackdrop,
    },
    backdrop: {
      flex: 1,
    },
    sheet: {
      backgroundColor: colors.background,
      borderTopLeftRadius: 22,
      borderTopRightRadius: 22,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      paddingHorizontal: layout.screenPaddingX,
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
      width: 40,
      height: 4,
      borderRadius: 2,
      backgroundColor: colors.border,
    },
    body: {
      flex: 1,
    },
    bodyAuto: {
      flexShrink: 1,
    },
  });
}
