/**
 * Unified cross-platform keyboard metrics hook.
 *
 * On Android:
 *  - When `ResonanceEditorMetrics` (`withEditorMetricsBridge.js`) is present,
 *    subscribes to live `WindowInsetsCompat` / `WindowInsetsAnimationCompat`
 *    events, which track exact IME overlap across Android 14–16 AND emoji
 *    panel height changes where `keyboardDidShow` does not re-fire.
 *  - Fallback when running on older builds / Node tests: listens to
 *    `keyboardDidShow` / `keyboardDidHide` AND detects whether `adjustResize`
 *    already shrank the window height (Android ≤ 14) so we never double-pad
 *    when the OS already resized the root container, while still padding
 *    `height + insets.bottom` on edge-to-edge Android 15–16.
 */

import { useEffect, useRef, useState } from 'react';
import { Dimensions, Keyboard, Platform } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  isNativeImeInsetsAvailable,
  subscribeImeFrame,
} from './editorMetricsBridge';

export interface KeyboardMetrics {
  keyboardHeight: number;
  isVisible: boolean;
  progress: number;
  isResizedByOs: boolean;
}

export function useKeyboardMetrics(enabled = true): KeyboardMetrics {
  const [height, setHeight] = useState(0);
  const [progress, setProgress] = useState(0);
  const [isResizedByOs, setIsResizedByOs] = useState(false);
  const insets = useSafeAreaInsets();
  const baselineWindowHeightRef = useRef<number>(Dimensions.get('window').height);

  useEffect(() => {
    if (!enabled) {
      setHeight(0);
      setProgress(0);
      setIsResizedByOs(false);
      return;
    }

    if (Platform.OS === 'android' && isNativeImeInsetsAvailable()) {
      return subscribeImeFrame((evt) => {
        if (evt.animating) return;
        const rawOverlap = Math.max(0, Math.round(evt.heightDp));
        if (rawOverlap <= 0) {
          setHeight((prev) => (prev === 0 ? prev : 0));
          setProgress((prev) => (prev === 0 ? prev : 0));
          return;
        }
        setHeight((prev) => (prev === rawOverlap ? prev : rawOverlap));
        setProgress((prev) => (prev === evt.progress ? prev : evt.progress));
      });
    }

    // Track resting window height whenever keyboard is hidden so we can detect
    // OS-driven adjustResize shrink on Android <= 14.
    const dimSub = Dimensions.addEventListener('change', ({ window }) => {
      setHeight((curr) => {
        if (curr <= 0) {
          baselineWindowHeightRef.current = window.height;
        }
        return curr;
      });
    });

    const onShow = (e: { endCoordinates?: { height?: number } }) => {
      const h = Math.round(e.endCoordinates?.height ?? 0);
      if (Platform.OS === 'android' && h > 0) {
        const currentWindowH = Dimensions.get('window').height;
        const shrink = baselineWindowHeightRef.current - currentWindowH;
        // If the window already shrank by >= 60% of the reported keyboard height,
        // the OS adjustResize already handled avoidance — avoid double padding.
        setIsResizedByOs(shrink >= h * 0.6);
      } else {
        setIsResizedByOs(false);
      }
      setHeight(h > 0 ? h : 0);
      setProgress(h > 0 ? 1 : 0);
    };
    const onHide = () => {
      setHeight(0);
      setProgress(0);
      setIsResizedByOs(false);
      baselineWindowHeightRef.current = Dimensions.get('window').height;
    };

    const subs =
      Platform.OS === 'ios'
        ? [
            Keyboard.addListener('keyboardWillShow', onShow),
            Keyboard.addListener('keyboardDidShow', onShow),
            Keyboard.addListener('keyboardWillHide', onHide),
            Keyboard.addListener('keyboardDidHide', onHide),
          ]
        : [
            Keyboard.addListener('keyboardDidShow', onShow),
            Keyboard.addListener('keyboardDidHide', onHide),
          ];

    return () => {
      dimSub?.remove?.();
      for (const sub of subs) sub.remove();
    };
  }, [enabled]);

  if (!enabled || height <= 0) {
    return {
      keyboardHeight: 0,
      isVisible: false,
      progress: 0,
      isResizedByOs: false,
    };
  }

  let effectiveHeight: number;
  if (Platform.OS === 'android') {
    if (isNativeImeInsetsAvailable()) {
      // Native WindowInsetsCompat.Type.ime().bottom already includes nav bar height.
      effectiveHeight = height;
    } else if (isResizedByOs) {
      effectiveHeight = 0;
    } else {
      effectiveHeight = height + Math.round(insets.bottom);
    }
  } else {
    effectiveHeight = height;
  }

  return {
    keyboardHeight: effectiveHeight,
    isVisible: height > 0,
    progress,
    isResizedByOs,
  };
}

export function useKeyboardHeight(enabled = true): number {
  return useKeyboardMetrics(enabled).keyboardHeight;
}
