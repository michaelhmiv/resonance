/**
 * Reactive system Reduce Motion hook.
 * Works cleanly on iOS, Android, and react-native-web.
 */

import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

export function useSystemReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (mounted) setReduced(Boolean(enabled));
      })
      .catch(() => {});

    const subscription = AccessibilityInfo.addEventListener(
      'reduceMotionChanged',
      (enabled) => {
        if (mounted) setReduced(Boolean(enabled));
      }
    );

    return () => {
      mounted = false;
      subscription?.remove();
    };
  }, []);

  return reduced;
}
