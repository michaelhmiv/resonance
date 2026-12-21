/**
 * Unified cross-platform keyboard height hook.
 *
 * On Android 15/16 (API 35/36) edge-to-edge layouts, `softwareKeyboardLayoutMode: "resize"`
 * and `<KeyboardAvoidingView behavior="height">` are unreliable (and collapse translucent
 * modals). Listening directly to Keyboard events gives a deterministic bottom inset on
 * both Android and iOS.
 */

import { useEffect, useState } from 'react';
import { Keyboard, Platform } from 'react-native';

export function useKeyboardHeight(enabled = true): number {
  const [height, setHeight] = useState(0);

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

  return enabled ? height : 0;
}
