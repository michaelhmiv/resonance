/**
 * ReaderGestureLayer (native) — simultaneous horizontal chapter swipe +
 * two-finger pinch-to-zoom font sizing powered by react-native-gesture-handler.
 *
 * Uses `.runOnJS(true)` callbacks and no Reanimated dependency.
 */

import { useMemo, useRef, type ReactNode } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';

export interface ReaderGestureLayerProps {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  enabled?: boolean;
  onSwipePrevChapter?: () => void;
  onSwipeNextChapter?: () => void;
  fontSize: number;
  minFontSize?: number;
  maxFontSize?: number;
  onPreviewFontSize?: (px: number) => void;
  onCommitFontSize?: (px: number) => void;
}

const SWIPE_DISTANCE = 64;
const SWIPE_VELOCITY = 650;

export function ReaderGestureLayer({
  children,
  style,
  enabled = true,
  onSwipePrevChapter,
  onSwipeNextChapter,
  fontSize,
  minFontSize = 14,
  maxFontSize = 28,
  onPreviewFontSize,
  onCommitFontSize,
}: ReaderGestureLayerProps): ReactNode {
  const baseFontSizeRef = useRef(fontSize);
  const lastPreviewRef = useRef(fontSize);
  const callbacksRef = useRef({
    fontSize,
    minFontSize,
    maxFontSize,
    onSwipePrevChapter,
    onSwipeNextChapter,
    onPreviewFontSize,
    onCommitFontSize,
  });
  callbacksRef.current = {
    fontSize,
    minFontSize,
    maxFontSize,
    onSwipePrevChapter,
    onSwipeNextChapter,
    onPreviewFontSize,
    onCommitFontSize,
  };

  const composed = useMemo(() => {
    const pan = Gesture.Pan()
      .enabled(enabled)
      .activeOffsetX([-30, 30])
      .failOffsetY([-18, 18])
      .onEnd((e) => {
        const { onSwipeNextChapter: next, onSwipePrevChapter: prev } = callbacksRef.current;
        if (e.translationX <= -SWIPE_DISTANCE || e.velocityX <= -SWIPE_VELOCITY) {
          next?.();
        } else if (e.translationX >= SWIPE_DISTANCE || e.velocityX >= SWIPE_VELOCITY) {
          prev?.();
        }
      })
      .runOnJS(true);

    const pinch = Gesture.Pinch()
      .enabled(enabled)
      .onStart(() => {
        baseFontSizeRef.current = callbacksRef.current.fontSize;
        lastPreviewRef.current = callbacksRef.current.fontSize;
      })
      .onUpdate((e) => {
        const { minFontSize: min, maxFontSize: max, onPreviewFontSize: preview } =
          callbacksRef.current;
        const clamped = Math.max(
          min,
          Math.min(max, Math.round(baseFontSizeRef.current * e.scale))
        );
        if (clamped !== lastPreviewRef.current) {
          lastPreviewRef.current = clamped;
          preview?.(clamped);
        }
      })
      .onEnd(() => {
        callbacksRef.current.onCommitFontSize?.(lastPreviewRef.current);
      })
      .runOnJS(true);

    return Gesture.Simultaneous(pan, pinch);
  }, [enabled]);

  return (
    <GestureDetector gesture={composed}>
      <View style={[{ flex: 1 }, style]}>{children}</View>
    </GestureDetector>
  );
}
