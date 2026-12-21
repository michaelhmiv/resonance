/**
 * Web / default no-op haptics shim.
 * Native implementation lives in `haptics.native.ts` (resolved by Metro).
 */

export function hapticSelection(): void {}
export function hapticLight(): void {}
export function hapticMedium(): void {}
export function hapticSuccess(): void {}
export function hapticWarning(): void {}
