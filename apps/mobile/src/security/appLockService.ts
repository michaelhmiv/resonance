/**
 * App Lock service — native biometric / device-credential unlock via
 * `expo-local-authentication` with an optional 4-digit in-app passcode
 * stored as a salted SHA-256 digest in `expo-secure-store`.
 *
 * Uses `@resonance/core`'s pure-TS `@noble/hashes` helpers (`sha256Hex`,
 * `secureRandomBytes`) so hashing works identically on Hermes with zero
 * native crypto polyfills.
 */

import { Platform } from 'react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';
import { secureRandomBytes, sha256Hex } from '@resonance/core';

const PASSCODE_STORAGE_KEY = 'resonance_app_lock_pin_v1';
const utf8Encoder = new TextEncoder();

interface StoredPasscodeRecord {
  saltHex: string;
  hashHex: string;
}

export interface AppLockCapabilities {
  hasHardware: boolean;
  isEnrolled: boolean;
  biometricLabel: string;
  hasPasscode: boolean;
}

export interface BiometricAuthOutcome {
  success: boolean;
  error?: string;
}

// ── Lock UI state store ────────────────────────────────────────────────────

interface AppLockStoreState {
  locked: boolean;
  /** True while an OS biometric sheet is open so AppState transitions don't re-lock. */
  promptInFlight: boolean;
  /** Monotonic bump so Settings -> "Lock app now" re-triggers prompt cleanly. */
  lockNonce: number;
  lockNow: () => void;
  unlock: () => void;
  setPromptInFlight: (inFlight: boolean) => void;
}

export const useAppLockStore = create<AppLockStoreState>((set) => ({
  locked: false,
  promptInFlight: false,
  lockNonce: 0,
  lockNow: () =>
    set((s) => ({
      locked: true,
      lockNonce: s.lockNonce + 1,
    })),
  unlock: () => set({ locked: false }),
  setPromptInFlight: (inFlight) => set({ promptInFlight: inFlight }),
}));

// ── Helpers ────────────────────────────────────────────────────────────────

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function hashPin(pin: string, saltHex: string): string {
  // Iterated SHA-256 stretching over domain-separated salt + PIN
  let current = utf8Encoder.encode(`resonance-pin-v1:${saltHex}:${pin}`);
  let hex = sha256Hex(current);
  for (let i = 0; i < 64; i++) {
    current = utf8Encoder.encode(`${saltHex}:${hex}`);
    hex = sha256Hex(current);
  }
  return hex;
}

// ── Public API ─────────────────────────────────────────────────────────────

export async function hasPasscode(): Promise<boolean> {
  try {
    const raw = await SecureStore.getItemAsync(PASSCODE_STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as Partial<StoredPasscodeRecord>;
    return Boolean(parsed.saltHex && parsed.hashHex);
  } catch {
    return false;
  }
}

export async function setPasscode(pin: string): Promise<void> {
  const normalized = pin.replace(/\D/g, '');
  if (normalized.length !== 4) {
    throw new Error('Passcode must be 4 digits.');
  }
  const saltHex = bytesToHex(secureRandomBytes(16));
  const hashHex = hashPin(normalized, saltHex);
  const record: StoredPasscodeRecord = { saltHex, hashHex };
  await SecureStore.setItemAsync(PASSCODE_STORAGE_KEY, JSON.stringify(record));
}

export async function verifyPasscode(pin: string): Promise<boolean> {
  const normalized = pin.replace(/\D/g, '');
  if (normalized.length !== 4) return false;
  try {
    const raw = await SecureStore.getItemAsync(PASSCODE_STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as Partial<StoredPasscodeRecord>;
    if (!parsed.saltHex || !parsed.hashHex) return false;
    const candidate = hashPin(normalized, parsed.saltHex);
    return constantTimeEquals(candidate, parsed.hashHex);
  } catch {
    return false;
  }
}

export async function clearPasscode(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(PASSCODE_STORAGE_KEY);
  } catch {
    // Ignore if already absent
  }
}

export async function getAppLockCapabilities(): Promise<AppLockCapabilities> {
  const [hasHardware, isEnrolled, types, pinSet] = await Promise.all([
    LocalAuthentication.hasHardwareAsync().catch(() => false),
    LocalAuthentication.isEnrolledAsync().catch(() => false),
    LocalAuthentication.supportedAuthenticationTypesAsync().catch(
      (): LocalAuthentication.AuthenticationType[] => []
    ),
    hasPasscode(),
  ]);

  let biometricLabel = 'Biometrics';
  if (Platform.OS === 'ios') {
    if (types.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION)) {
      biometricLabel = 'Face ID';
    } else if (types.includes(LocalAuthentication.AuthenticationType.FINGERPRINT)) {
      biometricLabel = 'Touch ID';
    }
  } else {
    const hasFp = types.includes(LocalAuthentication.AuthenticationType.FINGERPRINT);
    const hasFace = types.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION);
    if (hasFp && !hasFace) biometricLabel = 'Fingerprint';
    else if (hasFace && !hasFp) biometricLabel = 'Face Unlock';
    else biometricLabel = 'Biometrics';
  }

  return {
    hasHardware,
    isEnrolled,
    biometricLabel,
    hasPasscode: pinSet,
  };
}

export async function authenticateWithBiometrics(
  promptMessage = 'Unlock Resonance'
): Promise<BiometricAuthOutcome> {
  const store = useAppLockStore.getState();
  store.setPromptInFlight(true);
  try {
    const res = await LocalAuthentication.authenticateAsync({
      promptMessage,
      cancelLabel: 'Cancel',
      fallbackLabel: 'Use Device Passcode',
      disableDeviceFallback: false,
    });
    if (res.success) {
      return { success: true };
    }
    return { success: false, error: res.error };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'unknown',
    };
  } finally {
    // Small delay before clearing promptInFlight so the Android/iOS AppState
    // transition back to 'active' right as the biometric dialog closes does
    // not get mistaken for returning from background.
    setTimeout(() => {
      useAppLockStore.getState().setPromptInFlight(false);
    }, 400);
  }
}
