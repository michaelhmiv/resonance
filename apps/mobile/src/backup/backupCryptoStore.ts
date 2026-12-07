/**
 * Local-only E2EE key storage (`expo-secure-store`) for Resonance Backup & Sync.
 *
 * Strictly device-local (Q4): secrets stored here are NEVER serialized into
 * backups. Storing the configured passphrase & wrapped header locally allows
 * unattended automatic Google Drive backups and lets manual `.resbackup`
 * exports default to the user's existing backup passphrase (Q10).
 */

import * as SecureStore from 'expo-secure-store';
import {
  base64ToBytes,
  bytesToBase64,
  createEncryptionEnvelope,
  unlockEncryptionEnvelope,
  type BackupCryptoHeader,
} from '@resonance/core';

const KEY_BACKUP_DATA_KEY = 'resonance_backup_data_key_v1';
const KEY_BACKUP_CRYPTO_HEADER = 'resonance_backup_crypto_header_v1';

export interface ConfiguredEncryptionMaterial {
  dataKey: Uint8Array;
  header: BackupCryptoHeader;
}

/** Configure E2EE from a user passphrase; returns the printable Recovery Key (Q9). */
export async function setupBackupEncryption(passphrase: string): Promise<{
  recoveryKey: string;
  header: BackupCryptoHeader;
}> {
  const { dataKey, header, recoveryKey } = createEncryptionEnvelope(passphrase);
  await SecureStore.setItemAsync(KEY_BACKUP_DATA_KEY, bytesToBase64(dataKey));
  await SecureStore.setItemAsync(KEY_BACKUP_CRYPTO_HEADER, JSON.stringify(header));
  return { recoveryKey, header };
}

/** Persist an already-unlocked encryption envelope (e.g. after restoring on a new device). */
export async function saveUnlockedEncryption(
  header: BackupCryptoHeader,
  secret: string
): Promise<Uint8Array> {
  const dataKey = unlockEncryptionEnvelope(header, secret);
  await SecureStore.setItemAsync(KEY_BACKUP_DATA_KEY, bytesToBase64(dataKey));
  await SecureStore.setItemAsync(KEY_BACKUP_CRYPTO_HEADER, JSON.stringify(header));
  return dataKey;
}

/** Load the device's configured E2EE dataKey + header, or null if E2EE is not configured. */
export async function loadConfiguredEncryption(): Promise<ConfiguredEncryptionMaterial | null> {
  try {
    const [keyB64, headerJson] = await Promise.all([
      SecureStore.getItemAsync(KEY_BACKUP_DATA_KEY),
      SecureStore.getItemAsync(KEY_BACKUP_CRYPTO_HEADER),
    ]);
    if (!keyB64 || !headerJson) return null;
    const dataKey = base64ToBytes(keyB64);
    const header = JSON.parse(headerJson) as BackupCryptoHeader;
    if (dataKey.length !== 32 || header?.mode !== 'passphrase-v1') return null;
    return { dataKey, header };
  } catch {
    return null;
  }
}

/** Remove local E2EE key material (disables encryption for future backups). */
export async function clearConfiguredEncryption(): Promise<void> {
  await Promise.all([
    SecureStore.deleteItemAsync(KEY_BACKUP_DATA_KEY).catch(() => {}),
    SecureStore.deleteItemAsync(KEY_BACKUP_CRYPTO_HEADER).catch(() => {}),
  ]);
}
