/**
 * Cryptographic helpers for Resonance Credits API:
 *   - SHA-256 hex hashing for credentials (plaintext tokens/keys NEVER persisted)
 *   - Constant-time hash verification
 *   - High-entropy opaque wallet auth tokens (256-bit)
 *   - Unambiguous human-readable Recovery Passes (`RES-XXXX-XXXX-XXXX-XXXX`, 80-bit)
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

// Crockford-style unambiguous uppercase alphabet (32 symbols = 5 bits/char)
const RECOVERY_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

export function timingSafeHashEquals(hashA: string, hashB: string): boolean {
  const a = Buffer.from(hashA, 'utf8');
  const b = Buffer.from(hashB, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Generates a 256-bit URL-safe opaque token for wallet top-up authentication. */
export function generateWalletAuthToken(): string {
  return `rw_${randomBytes(32).toString('base64url')}`;
}

/**
 * Generates an 80-bit human-readable Recovery Pass:
 *   `RES-XXXX-XXXX-XXXX-XXXX` (16 chars × 5 bits = 80 bits entropy)
 */
export function generateRecoveryPass(): string {
  const bytes = randomBytes(16);
  const chars: string[] = [];
  for (let i = 0; i < 16; i++) {
    chars.push(RECOVERY_ALPHABET[bytes[i] & 31]);
  }
  return `RES-${chars.slice(0, 4).join('')}-${chars.slice(4, 8).join('')}-${chars
    .slice(8, 12)
    .join('')}-${chars.slice(12, 16).join('')}`;
}

/** Normalizes user-entered Recovery Pass (case-insensitive, strips spaces/dashes). */
export function normalizeRecoveryPass(raw: string): string {
  const stripped = raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  const body = stripped.startsWith('RES') ? stripped.slice(3) : stripped;
  if (body.length !== 16) return '';
  return `RES-${body.slice(0, 4)}-${body.slice(4, 8)}-${body.slice(8, 12)}-${body.slice(12, 16)}`;
}

export function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64url');
}

export function base64UrlDecodeToString(segment: string): string {
  return Buffer.from(segment, 'base64url').toString('utf8');
}
