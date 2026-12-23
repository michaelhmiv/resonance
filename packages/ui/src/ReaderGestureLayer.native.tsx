/**
 * ReaderGestureLayer (native) — single-finger horizontal chapter swipe +
 * two-finger pinch-to-zoom font sizing powered by react-native-gesture-handler.
 *
 * Uses `.maxPointers(1)` on chapter pan so a two-finger pinch never turns a
 * chapter, previews zoom with a UI-thread native `Animated.Value` scale
 * transform (zero per-frame FlatList reflow), and commits `onCommitFontSize`
 * once on release only when the font size actually changed.
 */

import { useMemo, useRef, type ReactNode } from 'react';
import { Animated, type StyleProp, type ViewStyle } from 'react-native';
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
  const isPinchingRef = useRef(false);
  const previewScale = useRef(new Animated.Value(1)).current;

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
      .maxPointers(1)
      .activeOffsetX([-30, 30])
      .failOffsetY([-18, 18])
      .onEnd((e) => {
        if (isPinchingRef.current) return;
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
        isPinchingRef.current = true;
        baseFontSizeRef.current = callbacksRef.current.fontSize;
        lastPreviewRef.current = callbacksRef.current.fontSize;
      })
      .onUpdate((e) => {
        const {
          minFontSize: min,
          maxFontSize: max,
          onPreviewFontSize: preview,
        } = callbacksRef.current;
        const base = Math.max(1, baseFontSizeRef.current);
        const clamped = Math.max(min, Math.min(max, Math.round(base * e.scale)));
        const visualScale = Math.max(min / base, Math.min(max / base, e.scale));
        previewScale.setValue(visualScale);
        if (clamped !== lastPreviewRef.current) {
          lastPreviewRef.current = clamped;
          preview?.(clamped);
        }
      })
      .onEnd(() => {
        previewScale.setValue(1);
        isPinchingRef.current = false;
        const nextPx = lastPreviewRef.current;
        if (nextPx !== baseFontSizeRef.current) {
          callbacksRef.current.onCommitFontSize?.(nextPx);
        }
      })
      .onFinalize(() => {
        previewScale.setValue(1);
        isPinchingRef.current = false;
      })
      .runOnJS(true);

    return Gesture.Simultaneous(pan, pinch);
  }, [enabled, previewScale]);

  return (
    <GestureDetector gesture={composed}>
      <Animated.View style={[{ flex: 1, transform: [{ scale: previewScale }] }, style]}>
        {children}
      </Animated.View>
    </GestureDetector>
  );
}
