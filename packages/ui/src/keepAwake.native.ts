/**
 * Native screen keep-awake hook backed by `expo-keep-awake` (tagged ref-counting).
 */

import { useEffect } from 'react';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';

export function useKeepScreenAwake(active: boolean, tag: string): void {
  useEffect(() => {
    if (!active) return;
    let mounted = true;
    void activateKeepAwakeAsync(tag).catch(() => {});
    return () => {
      if (mounted) {
        mounted = false;
        try {
          void deactivateKeepAwake(tag);
        } catch {
          // ignore if tag was already released
        }
      }
    };
  }, [active, tag]);
}
