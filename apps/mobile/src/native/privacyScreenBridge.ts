/**
 * Safe JS bridge to `ResonancePrivacyModule` (Android FLAG_SECURE).
 * Gracefully no-ops in Expo Go, iOS, or when the native module is absent.
 */

import { NativeModules, Platform } from 'react-native';

interface PrivacyModuleShape {
  setSecureFlag: (enabled: boolean) => Promise<boolean>;
}

const nativePrivacy: PrivacyModuleShape | undefined =
  Platform.OS === 'android'
    ? (NativeModules as { ResonancePrivacyModule?: PrivacyModuleShape }).ResonancePrivacyModule
    : undefined;

export async function setPrivacyScreenNative(enabled: boolean): Promise<boolean> {
  if (!nativePrivacy || typeof nativePrivacy.setSecureFlag !== 'function') {
    return false;
  }
  try {
    return await nativePrivacy.setSecureFlag(Boolean(enabled));
  } catch {
    return false;
  }
}
