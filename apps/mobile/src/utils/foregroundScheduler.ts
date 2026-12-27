/**
 * Foreground quiet-window scheduler.
 *
 * Coordinates non-urgent background work (auto-backup, live Markdown mirror,
 * media queue retries, embedding backfills, catalog auto-scans) around live
 * typing and scrolling so background SQLite/SAF work never competes with an
 * active user gesture.
 */

import { InteractionManager } from 'react-native';

export const DEFAULT_QUIET_WINDOW_MS = 800;

let lastUserInteractionAt = 0;
const activeTimers = new Set<ReturnType<typeof setTimeout>>();
const activeInteractionHandles = new Set<{ cancel: () => void }>();

export function markUserInteraction(): void {
  lastUserInteractionAt = Date.now();
}

export function getQuietWindowRemainingMs(windowMs = DEFAULT_QUIET_WINDOW_MS): number {
  if (lastUserInteractionAt === 0) return 0;
  const elapsed = Date.now() - lastUserInteractionAt;
  return Math.max(0, windowMs - elapsed);
}

/**
 * Schedules `fn` to run after both `delayMs` AND the post-interaction quiet
 * window have elapsed, once active RN interactions settle.
 * Returns a cancellation function that clears both timer and interaction handle.
 */
export function scheduleQuietWork(
  fn: () => void,
  delayMs = 0,
  opts?: {
    quietWindowMs?: number;
    shouldDefer?: () => boolean;
    maxDeferMs?: number;
  }
): () => void {
  const quietWindowMs = opts?.quietWindowMs ?? DEFAULT_QUIET_WINDOW_MS;
  const maxDeferMs = opts?.maxDeferMs ?? 6000;
  const startedAt = Date.now();
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let handle: { cancel: () => void } | null = null;

  const cleanup = () => {
    if (timer) {
      clearTimeout(timer);
      activeTimers.delete(timer);
      timer = null;
    }
    if (handle) {
      activeInteractionHandles.delete(handle);
      handle.cancel();
      handle = null;
    }
  };

  const arm = (waitMs: number) => {
    if (cancelled) return;
    timer = setTimeout(() => {
      if (timer) activeTimers.delete(timer);
      timer = null;
      if (cancelled) return;

      const remaining = getQuietWindowRemainingMs(quietWindowMs);
      const deferredByCaller = opts?.shouldDefer?.() ?? false;
      const elapsedTotal = Date.now() - startedAt;

      if ((remaining > 0 || deferredByCaller) && elapsedTotal < maxDeferMs) {
        arm(Math.max(remaining, deferredByCaller ? 500 : 120));
        return;
      }

      let ran = false;
      handle = InteractionManager.runAfterInteractions(() => {
        ran = true;
        if (handle) activeInteractionHandles.delete(handle);
        handle = null;
        if (cancelled) return;
        fn();
      });
      if (!ran) {
        activeInteractionHandles.add(handle);
      }
    }, Math.max(0, waitMs));
    activeTimers.add(timer);
  };

  arm(delayMs);

  return () => {
    cancelled = true;
    cleanup();
  };
}

/** Immediately cancels all tracked quiet-window timers and interaction handles. */
export function cancelAllQuietWork(): void {
  for (const t of activeTimers) {
    clearTimeout(t);
  }
  activeTimers.clear();
  for (const h of activeInteractionHandles) {
    h.cancel();
  }
  activeInteractionHandles.clear();
}
