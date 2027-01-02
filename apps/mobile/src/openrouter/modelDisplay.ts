/**
 * Tiny leaf helper for compact model display names so UI badges and bars do not
 * statically import `indexStatusService.ts` (41 KB).
 */

import { DEFAULT_LOCAL_EMBEDDING_MODEL } from '@resonance/core/embedding';

/** Compact model display name (strips org prefix for tight badges). */
export function formatShortModelName(modelId: string): string {
  if (modelId === DEFAULT_LOCAL_EMBEDDING_MODEL) return 'Voyage-4-Nano (Local)';
  const parts = modelId.split('/');
  return parts.length > 1 ? parts[1] : modelId;
}
