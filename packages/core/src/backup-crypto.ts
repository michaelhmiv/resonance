/**
 * Pure TypeScript E2EE crypto & ZIP container utilities for Resonance backups.
 *
 * Uses audited `@noble/ciphers` (XChaCha20-Poly1305 AEAD) + `@noble/hashes`
 * (PBKDF2-SHA256 & SHA-256) so encryption works identically in Hermes (Android
 * & iOS), Node contract tests, and Web with zero native crypto polyfills.
 *
 * Key-wrapping design (Q8, Q9):
 *  - A random 32-byte `dataKey` encrypts the backup state and blobs.
 *  - `dataKey` is wrapped twice in `BackupCryptoHeader`:
 *      1. `passphraseSlot` — derived from the user's chosen passphrase.
 *      2. `recoverySlot`   — derived from a random human-readable Recovery Key.
 *  - Either secret unlocks the exact same `dataKey`, and changing a passphrase
 *    only re-wraps `passphraseSlot` without re-encrypting every cloud blob.
 */

import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { pbkdf2 } from '@noble/hashes/pbkdf2.js';
import { bytesToHex, hexToBytes, randomBytes } from '@noble/hashes/utils.js';
import { base64ToBytes, bytesToBase64 } from './document-parsers';
import type { BackupCryptoHeader, WrappedKeySlot } from './backup-types';

const NONCE_BYTES = 24;
const KEY_BYTES = 32;
const SALT_BYTES = 16;

/** Default PBKDF2-SHA256 iterations (fast enough on mobile Hermes, strong KDF). */
export const DEFAULT_KDF_ITERATIONS = 100_000;

export type BackupCryptoErrorCode =
  | 'WRONG_PASSPHRASE'
  | 'CORRUPTED_DATA'
  | 'INVALID_HEADER';

export class BackupCryptoError extends Error {
  readonly code: BackupCryptoErrorCode;

  constructor(code: BackupCryptoErrorCode, message: string) {
    super(message);
    this.name = 'BackupCryptoError';
    this.code = code;
  }
}

const utf8Encoder = new TextEncoder();

/** Compute lowercase hex SHA-256 digest of bytes. */
export function sha256Hex(data: Uint8Array): string {
  return bytesToHex(sha256(data));
}

/** Cooperative SHA-256 digest yielding every 512 KB so large books never stall the UI thread. */
export async function sha256HexAsync(data: Uint8Array): Promise<string> {
  const CHUNK = 512 * 1024;
  if (data.byteLength <= CHUNK) {
    return sha256Hex(data);
  }
  const hasher = sha256.create();
  for (let offset = 0; offset < data.byteLength; offset += CHUNK) {
    const end = Math.min(offset + CHUNK, data.byteLength);
    hasher.update(data.subarray(offset, end));
    if (end < data.byteLength) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }
  return bytesToHex(hasher.digest());
}

/** Generate cryptographically secure random bytes. */
export function secureRandomBytes(length: number): Uint8Array {
  return randomBytes(length);
}

const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/**
 * Generate a human-readable, typo-resistant Recovery Key (120 bits of entropy):
 * `RESB-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX` (no 0/O/1/I ambiguity).
 */
export function generateBackupRecoveryKey(): string {
  const raw = randomBytes(24);
  let chars = '';
  for (let i = 0; i < 24; i++) {
    chars += RECOVERY_ALPHABET[raw[i] % RECOVERY_ALPHABET.length];
  }
  const groups = chars.match(/.{1,4}/g) ?? [chars];
  return `RESB-${groups.join('-')}`;
}

/** Normalize user-entered Recovery Key (strip whitespace/dashes, uppercase). */
export function normalizeRecoveryKey(input: string): string {
  return input.trim().toUpperCase().replace(/[\s-]+/g, '');
}

function deriveKek(secretBytes: Uint8Array, salt: Uint8Array, iterations: number): Uint8Array {
  return pbkdf2(sha256, secretBytes, salt, { c: iterations, dkLen: KEY_BYTES });
}

function wrapDataKey(
  dataKey: Uint8Array,
  secretBytes: Uint8Array,
  iterations: number,
  aadLabel: string
): WrappedKeySlot {
  const salt = randomBytes(SALT_BYTES);
  const kek = deriveKek(secretBytes, salt, iterations);
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = xchacha20poly1305(kek, nonce, utf8Encoder.encode(aadLabel));
  const sealed = cipher.encrypt(dataKey);
  const out = new Uint8Array(NONCE_BYTES + sealed.length);
  out.set(nonce, 0);
  out.set(sealed, NONCE_BYTES);
  return {
    saltHex: bytesToHex(salt),
    iterations,
    wrappedKeyB64: bytesToBase64(out),
  };
}

function unwrapDataKey(
  slot: WrappedKeySlot,
  secretBytes: Uint8Array,
  aadLabel: string
): Uint8Array | null {
  try {
    const salt = hexToBytes(slot.saltHex);
    const wrapped = base64ToBytes(slot.wrappedKeyB64);
    if (wrapped.length <= NONCE_BYTES + 16) return null;
    const nonce = wrapped.subarray(0, NONCE_BYTES);
    const ciphertext = wrapped.subarray(NONCE_BYTES);
    const kek = deriveKek(secretBytes, salt, slot.iterations);
    const cipher = xchacha20poly1305(kek, nonce, utf8Encoder.encode(aadLabel));
    const key = cipher.decrypt(ciphertext);
    return key.length === KEY_BYTES ? key : null;
  } catch {
    return null;
  }
}

/**
 * Create a new E2EE key envelope from a user passphrase.
 * Returns the raw 32-byte `dataKey`, the public `BackupCryptoHeader` to store in
 * manifests, and the printable `recoveryKey` (Q9).
 */
export function createEncryptionEnvelope(
  passphrase: string,
  options: { recoveryKey?: string; iterations?: number } = {}
): {
  dataKey: Uint8Array;
  header: BackupCryptoHeader;
  recoveryKey: string;
} {
  const trimmed = passphrase.trim();
  if (trimmed.length < 6) {
    throw new BackupCryptoError(
      'INVALID_HEADER',
      'Passphrase must be at least 6 characters.'
    );
  }
  const iterations = options.iterations ?? DEFAULT_KDF_ITERATIONS;
  const recoveryKey = options.recoveryKey ?? generateBackupRecoveryKey();
  const dataKey = randomBytes(KEY_BYTES);

  const passphraseSlot = wrapDataKey(
    dataKey,
    utf8Encoder.encode(trimmed),
    iterations,
    'resonance-backup-passphrase-v1'
  );
  const recoverySlot = wrapDataKey(
    dataKey,
    utf8Encoder.encode(normalizeRecoveryKey(recoveryKey)),
    iterations,
    'resonance-backup-recovery-v1'
  );

  return {
    dataKey,
    recoveryKey,
    header: {
      mode: 'passphrase-v1',
      cipher: 'xchacha20-poly1305',
      kdf: 'pbkdf2-sha256',
      passphraseSlot,
      recoverySlot,
    },
  };
}

/**
 * Unlock `dataKey` using either the user's passphrase OR their Recovery Key (Q9).
 */
export function unlockEncryptionEnvelope(
  header: BackupCryptoHeader,
  secret: string
): Uint8Array {
  if (
    !header ||
    header.mode !== 'passphrase-v1' ||
    !header.passphraseSlot ||
    !header.recoverySlot
  ) {
    throw new BackupCryptoError('INVALID_HEADER', 'Unsupported encryption header.');
  }
  const trimmed = secret.trim();
  if (!trimmed) {
    throw new BackupCryptoError('WRONG_PASSPHRASE', 'Passphrase or Recovery Key is required.');
  }

  // Try passphrase slot first
  const fromPass = unwrapDataKey(
    header.passphraseSlot,
    utf8Encoder.encode(trimmed),
    'resonance-backup-passphrase-v1'
  );
  if (fromPass) return fromPass;

  // Fall back to Recovery Key slot
  const fromRecovery = unwrapDataKey(
    header.recoverySlot,
    utf8Encoder.encode(normalizeRecoveryKey(trimmed)),
    'resonance-backup-recovery-v1'
  );
  if (fromRecovery) return fromRecovery;

  throw new BackupCryptoError(
    'WRONG_PASSPHRASE',
    'Incorrect passphrase or Recovery Key.'
  );
}

/** Encrypt arbitrary bytes with XChaCha20-Poly1305 (`nonce[24] || ciphertext || tag[16]`). */
export function encryptBackupBytes(
  plaintext: Uint8Array,
  dataKey: Uint8Array,
  aad?: string
): Uint8Array {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = xchacha20poly1305(
    dataKey,
    nonce,
    aad ? utf8Encoder.encode(aad) : undefined
  );
  const sealed = cipher.encrypt(plaintext);
  const out = new Uint8Array(NONCE_BYTES + sealed.length);
  out.set(nonce, 0);
  out.set(sealed, NONCE_BYTES);
  return out;
}

/** Decrypt bytes encrypted by `encryptBackupBytes`. Throws `BackupCryptoError` on tamper. */
export function decryptBackupBytes(
  payload: Uint8Array,
  dataKey: Uint8Array,
  aad?: string
): Uint8Array {
  if (payload.length <= NONCE_BYTES + 16) {
    throw new BackupCryptoError('CORRUPTED_DATA', 'Encrypted backup payload is truncated.');
  }
  const nonce = payload.subarray(0, NONCE_BYTES);
  const ciphertext = payload.subarray(NONCE_BYTES);
  try {
    const cipher = xchacha20poly1305(
      dataKey,
      nonce,
      aad ? utf8Encoder.encode(aad) : undefined
    );
    return cipher.decrypt(ciphertext);
  } catch {
    throw new BackupCryptoError(
      'CORRUPTED_DATA',
      'Backup authentication failed — file may be corrupted or tampered with.'
    );
  }
}

// ── Minimal Pure-TS ZIP Writer (Store mode, RFC-compliant, CRC32) ───────────
// Paired with `openZipArchive` in `./document-parsers.ts` for portable `.resbackup`
// archives in Node tests and mobile snapshots.

let crcTable: Uint32Array | null = null;

function getCrc32Table(): Uint32Array {
  if (crcTable) return crcTable;
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  crcTable = table;
  return table;
}

export function crc32(bytes: Uint8Array): number {
  const table = getCrc32Table();
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = table[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export interface ZipWriteEntry {
  name: string;
  data: Uint8Array;
}

/**
 * Create a standard store-mode (method 0) ZIP archive readable by any unzip tool
 * and by `openZipArchive()` in `@resonance/core`.
 */
export function createZipArchive(entries: ZipWriteEntry[]): Uint8Array {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = utf8Encoder.encode(entry.name);
    const data = entry.data;
    const checksum = crc32(data);
    const size = data.length;

    // Local file header (30 bytes + name)
    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true); // signature
    lv.setUint16(4, 20, true); // version needed
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // compression: STORE
    lv.setUint16(10, 0, true); // mod time
    lv.setUint16(12, 0, true); // mod date
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);

    localParts.push(lh, data);

    // Central directory header (46 bytes + name)
    const ch = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true); // signature
    cv.setUint16(4, 20, true); // version made by
    cv.setUint16(6, 20, true); // version needed
    cv.setUint16(8, 0x0800, true); // UTF-8 flag
    cv.setUint16(10, 0, true); // STORE
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true); // relative offset of local header
    ch.set(nameBytes, 46);
    centralParts.push(ch);

    offset += lh.length + size;
  }

  let centralSize = 0;
  for (const part of centralParts) centralSize += part.length;

  // End of central directory record (22 bytes)
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalLen = offset + centralSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of localParts) {
    out.set(p, pos);
    pos += p.length;
  }
  for (const p of centralParts) {
    out.set(p, pos);
    pos += p.length;
  }
  out.set(eocd, pos);
  return out;
}

/**
 * Cooperative async ZIP writer yielding every ~4 MB or ~16ms while computing
 * CRC32 and assembling entry payloads so large archives keep the UI responsive.
 */
export async function createZipArchiveAsync(entries: ZipWriteEntry[]): Promise<Uint8Array> {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;
  let bytesSinceYield = 0;
  let lastYieldAt = Date.now();
  const YIELD_BYTES = 4 * 1024 * 1024;

  for (const entry of entries) {
    const nameBytes = utf8Encoder.encode(entry.name);
    const data = entry.data;
    const checksum = crc32(data);
    const size = data.length;

    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);
    localParts.push(lh, data);

    const ch = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);
    centralParts.push(ch);

    offset += lh.length + size;
    bytesSinceYield += size;
    if (bytesSinceYield >= YIELD_BYTES || Date.now() - lastYieldAt >= 16) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      bytesSinceYield = 0;
      lastYieldAt = Date.now();
    }
  }

  let centralSize = 0;
  for (const part of centralParts) centralSize += part.length;

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalLen = offset + centralSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  bytesSinceYield = 0;
  for (const p of localParts) {
    out.set(p, pos);
    pos += p.length;
    bytesSinceYield += p.length;
    if (bytesSinceYield >= YIELD_BYTES || Date.now() - lastYieldAt >= 16) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      bytesSinceYield = 0;
      lastYieldAt = Date.now();
    }
  }
  for (const p of centralParts) {
    out.set(p, pos);
    pos += p.length;
  }
  out.set(eocd, pos);
  return out;
}
