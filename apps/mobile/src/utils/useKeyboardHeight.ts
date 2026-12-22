/**
 * Unified cross-platform keyboard height hook.
 *
 * On Android 14–16 edge-to-edge layouts, `softwareKeyboardLayoutMode: "resize"`
 * and `<KeyboardAvoidingView behavior="height">` are unreliable (and collapse
 * translucent modals). Listening directly to Keyboard events gives a
 * deterministic bottom inset on both Android and iOS.
 *
 * On Android edge-to-edge, `e.endCoordinates.height` reports the IME height
 * above the system navigation bar (`insets.bottom`), while the root view
 * extends behind the navigation bar—so adding `insets.bottom` when the
 * keyboard is open keeps docked toolbars (e.g. JournalKeyboardBar) cleanly
 * above the soft keyboard without occlusion.
 */

import { useEffect, useState } from 'react';
import { Keyboard, Platform } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export function useKeyboardHeight(enabled = true): number {
  const [height, setHeight] = useState(0);
  const insets = useSafeAreaInsets();

  useEffect(() => {
    if (!enabled) {
      setHeight(0);
      return;
    }

    const onShow = (e: { endCoordinates?: { height?: number } }) => {
      const h = Math.round(e.endCoordinates?.height ?? 0);
      setHeight(h > 0 ? h : 0);
    };
    const onHide = () => setHeight(0);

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
      for (const sub of subs) sub.remove();
    };
  }, [enabled]);

  if (!enabled || height <= 0) return 0;
  return Platform.OS === 'android' ? height + Math.round(insets.bottom) : height;
}
