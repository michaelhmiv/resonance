/**
 * Safe JS bridge to `ResonanceShareModule` ("Share to Resonance" Android target).
 * Gracefully no-ops in Expo Go, iOS, or when the native module is absent.
 */

import { NativeEventEmitter, NativeModules, Platform } from 'react-native';

export interface IncomingSharePayload {
  text?: string;
  imageUris?: string[];
}

interface ShareModuleShape {
  consumeInitialShare: () => Promise<IncomingSharePayload | null>;
  addListener?: (eventName: string) => void;
  removeListeners?: (count: number) => void;
}

const EVENT_NAME = 'ResonanceShareReceived';

const nativeShare: ShareModuleShape | undefined =
  Platform.OS === 'android'
    ? (NativeModules as { ResonanceShareModule?: ShareModuleShape }).ResonanceShareModule
    : undefined;

function normalizePayload(raw: unknown): IncomingSharePayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as { text?: unknown; imageUris?: unknown };
  const text = typeof obj.text === 'string' && obj.text.trim() ? obj.text.trim() : undefined;
  const imageUris = Array.isArray(obj.imageUris)
    ? obj.imageUris.filter((u): u is string => typeof u === 'string' && u.length > 0)
    : undefined;
  if (!text && (!imageUris || imageUris.length === 0)) return null;
  return { text, imageUris: imageUris && imageUris.length > 0 ? imageUris : undefined };
}

export async function consumeInitialShare(): Promise<IncomingSharePayload | null> {
  if (!nativeShare || typeof nativeShare.consumeInitialShare !== 'function') {
    return null;
  }
  try {
    const raw = await nativeShare.consumeInitialShare();
    return normalizePayload(raw);
  } catch {
    return null;
  }
}

export function subscribeIncomingShares(
  listener: (payload: IncomingSharePayload) => void
): () => void {
  if (!nativeShare) return () => {};
  try {
    const emitter = new NativeEventEmitter(nativeShare as never);
    const sub = emitter.addListener(EVENT_NAME, (raw: unknown) => {
      const normalized = normalizePayload(raw);
      if (normalized) listener(normalized);
    });
    return () => {
      sub.remove();
    };
  } catch {
    return () => {};
  }
}
