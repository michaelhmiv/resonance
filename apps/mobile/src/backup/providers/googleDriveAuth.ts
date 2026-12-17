/**
 * Google Sign-In & Drive `appDataFolder` OAuth helper (Q15, Q21).
 *
 * Uses `@react-native-google-signin/google-signin` requesting ONLY the
 * non-sensitive `https://www.googleapis.com/auth/drive.appdata` scope
 * (plus basic email for local "Signed in as…" display).
 *
 * Zero tokens or user identifiers ever leave the device for Resonance servers.
 */

import * as SecureStore from 'expo-secure-store';
import Constants from 'expo-constants';
import { GoogleSignin } from '@react-native-google-signin/google-signin';
import type { BackupProviderAccount } from '@resonance/core';

export const DRIVE_APPDATA_SCOPE =
  'https://www.googleapis.com/auth/drive.appdata';

/**
 * Non-sensitive per-app file scope: grants access ONLY to the visible `Resonance/`
 * Markdown folder & files created by Resonance itself (zero access to other Drive files).
 */
export const DRIVE_FILE_SCOPE =
  'https://www.googleapis.com/auth/drive.file';

const KEY_DRIVE_ACCOUNT_EMAIL = 'resonance_drive_account_email_v1';

let configured = false;

function ensureConfigured(): void {
  if (configured) return;
  const extra = (Constants.expoConfig?.extra ?? {}) as Record<string, unknown>;
  const iosClientId =
    typeof extra.googleIosClientId === 'string' && extra.googleIosClientId.trim()
      ? extra.googleIosClientId.trim()
      : undefined;
  const webClientId =
    typeof extra.googleWebClientId === 'string' && extra.googleWebClientId.trim()
      ? extra.googleWebClientId.trim()
      : undefined;

  GoogleSignin.configure({
    scopes: [DRIVE_APPDATA_SCOPE],
    iosClientId,
    webClientId,
    offlineAccess: false,
  });
  configured = true;
}

export async function signInToGoogleDrive(): Promise<BackupProviderAccount> {
  ensureConfigured();
  await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
  const response = await GoogleSignin.signIn();

  // Ensure the drive.appdata scope is granted
  await GoogleSignin.addScopes({ scopes: [DRIVE_APPDATA_SCOPE] }).catch(() => {});

  const user =
    response && typeof response === 'object' && 'data' in response
      ? (response as { data?: { user?: { email?: string | null; name?: string | null } } }).data?.user
      : undefined;

  const email = user?.email ?? null;
  const displayName = user?.name ?? null;
  if (email) {
    await SecureStore.setItemAsync(KEY_DRIVE_ACCOUNT_EMAIL, email).catch(() => {});
  }
  return { email, displayName };
}

/**
 * Request the non-sensitive `drive.file` scope so Resonance can maintain a
 * visible, human-readable `Resonance/` Markdown mirror folder in Google Drive.
 */
export async function requestGoogleDriveFileMirrorScope(): Promise<void> {
  ensureConfigured();
  await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
  const current = GoogleSignin.getCurrentUser();
  if (!current) {
    await signInToGoogleDrive();
  }
  await GoogleSignin.addScopes({
    scopes: [DRIVE_APPDATA_SCOPE, DRIVE_FILE_SCOPE],
  });
}

export async function signOutFromGoogleDrive(): Promise<void> {
  try {
    ensureConfigured();
    await GoogleSignin.signOut();
  } catch {
    // non-fatal if already signed out
  }
  await SecureStore.deleteItemAsync(KEY_DRIVE_ACCOUNT_EMAIL).catch(() => {});
}

export async function getConnectedGoogleDriveAccount(): Promise<BackupProviderAccount | null> {
  try {
    ensureConfigured();
    const current = GoogleSignin.getCurrentUser();
    if (current?.user?.email) {
      return { email: current.user.email, displayName: current.user.name ?? null };
    }
    const storedEmail = await SecureStore.getItemAsync(KEY_DRIVE_ACCOUNT_EMAIL);
    if (storedEmail) {
      return { email: storedEmail };
    }
    return null;
  } catch {
    const storedEmail = await SecureStore.getItemAsync(KEY_DRIVE_ACCOUNT_EMAIL).catch(
      () => null
    );
    return storedEmail ? { email: storedEmail } : null;
  }
}

export async function getGoogleDriveAccessToken(): Promise<string> {
  ensureConfigured();
  try {
    const tokens = await GoogleSignin.getTokens();
    if (tokens?.accessToken) return tokens.accessToken;
  } catch {
    // Try silent sign-in once before failing
    await GoogleSignin.signInSilently();
    const tokens = await GoogleSignin.getTokens();
    if (tokens?.accessToken) return tokens.accessToken;
  }
  throw new Error('Google Drive authorization expired. Please reconnect your Google account.');
}
