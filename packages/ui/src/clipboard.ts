/**
 * Web / default clipboard & share helper.
 * Native implementation lives in `clipboard.native.ts` (resolved by Metro).
 */

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

export async function shareTextNative(text: string, title?: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      await navigator.share({ text, title });
      return true;
    }
  } catch {
    // user cancelled or unsupported — fall through to clipboard
  }
  return copyTextToClipboard(text);
}
