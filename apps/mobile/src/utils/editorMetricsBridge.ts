/**
 * Safe JS wrapper for the optional native Android `ResonanceEditorMetrics`
 * module (`plugins/withEditorMetricsBridge.js`).
 *
 * Gracefully falls back to `null` / no-op on iOS, web, Node verification
 * harnesses, and older dev builds created before running `expo prebuild`.
 */

import { NativeEventEmitter, NativeModules, Platform } from 'react-native';

export interface NativeCaretRect {
  top: number;
  bottom: number;
  x: number;
  lineIndex: number;
}

export interface NativeImeFrameEvent {
  heightDp: number;
  navBarDp: number;
  effectiveOverlapDp: number;
  progress: number;
  animating: boolean;
}

interface NativeEditorMetricsModule {
  measureCaretInView: (viewTag: number, selectionStart: number) => Promise<NativeCaretRect | null>;
  hitTestTextView: (viewTag: number, xDp: number, yDp: number) => Promise<number | null>;
  startImeInsetsListener: () => void;
  stopImeInsetsListener: () => void;
  addListener?: (eventName: string) => void;
  removeListeners?: (count: number) => void;
}

const nativeMod: NativeEditorMetricsModule | null =
  Platform.OS === 'android'
    ? ((NativeModules as Record<string, NativeEditorMetricsModule | undefined>)
        ?.ResonanceEditorMetrics ?? null)
    : null;

let imeListenerRefCount = 0;
let sharedEmitter: NativeEventEmitter | null = null;

function getEmitter(): NativeEventEmitter | null {
  if (!nativeMod) return null;
  if (!sharedEmitter) {
    sharedEmitter = new NativeEventEmitter(
      nativeMod as unknown as ConstructorParameters<typeof NativeEventEmitter>[0]
    );
  }
  return sharedEmitter;
}

export function isNativeEditorMetricsAvailable(): boolean {
  return Boolean(
    nativeMod &&
      typeof nativeMod.measureCaretInView === 'function' &&
      typeof nativeMod.hitTestTextView === 'function'
  );
}

export function isNativeImeInsetsAvailable(): boolean {
  return Boolean(
    nativeMod &&
      typeof nativeMod.startImeInsetsListener === 'function' &&
      typeof nativeMod.stopImeInsetsListener === 'function'
  );
}

export async function measureCaretInView(
  viewTag: number | null,
  selectionStart: number
): Promise<NativeCaretRect | null> {
  if (!nativeMod || viewTag == null || viewTag <= 0) return null;
  try {
    return await nativeMod.measureCaretInView(viewTag, selectionStart);
  } catch {
    return null;
  }
}

export async function hitTestTextView(
  viewTag: number | null,
  xDp: number,
  yDp: number
): Promise<number | null> {
  if (!nativeMod || viewTag == null || viewTag <= 0) return null;
  try {
    const res = await nativeMod.hitTestTextView(viewTag, xDp, yDp);
    return typeof res === 'number' && Number.isFinite(res) ? res : null;
  } catch {
    return null;
  }
}

export function subscribeImeFrame(
  listener: (event: NativeImeFrameEvent) => void
): () => void {
  const emitter = getEmitter();
  if (!nativeMod || !emitter) {
    return () => {};
  }
  if (imeListenerRefCount === 0) {
    nativeMod.startImeInsetsListener();
  }
  imeListenerRefCount += 1;
  const sub = emitter.addListener('ResonanceImeFrame', listener);

  let unsubscribed = false;
  return () => {
    if (unsubscribed) return;
    unsubscribed = true;
    sub.remove();
    imeListenerRefCount = Math.max(0, imeListenerRefCount - 1);
    if (imeListenerRefCount === 0) {
      nativeMod.stopImeInsetsListener();
    }
  };
}
