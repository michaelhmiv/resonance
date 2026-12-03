/**
 * Resonance Cloud Credits & Packaged Quality Presets — pure data + math.
 *
 * Single source of truth shared between the mobile app and the future Railway
 * provisioning API (`apps/credits-api`):
 *   - 3 packaged 100%-cloud quality tiers (`light`, `balanced`, `deep`)
 *   - 3 consumable credit pack definitions (`pack_500`, `pack_1000`, `pack_2500`)
 *   - Raw OpenRouter USD <-> Resonance Credits conversion & formatting helpers
 *   - Preset detection (flips cleanly to `custom` whenever a user tweaks a slot)
 */

import { isVoyage4SharedSpace } from './embedding';
import type {
  CloudModelSlotSelection,
  CloudPresetId,
  CloudQualityPreset,
  CloudQualityTier,
  CreditPackProduct,
  OpenRouterFeatureFlags,
  OpenRouterRoutingMode,
} from './types';

/**
 * Raw OpenRouter API spend backing each Resonance Credit ($0.0055/credit).
 *
 * Unit economics at $9.99 / 1,000 credits ($5.50 raw OpenRouter cap + ~5.5%
 * OpenRouter card funding fee = ~$5.80 out of pocket):
 *   - 15% App Store / Play Small Business fee ($8.49 net): +$2.69 (~27% net)
 *   - 30% standard Store fee ($6.99 net):                 +$1.19 (~12% net)
 */
export const RAW_USD_PER_CREDIT = 0.0055;

/** Default quality preset applied when a user activates Cloud Credits or first connects. */
export const DEFAULT_CLOUD_QUALITY_PRESET: CloudPresetId = 'balanced';

/**
 * Packaged 100%-cloud quality tiers.
 *
 * Every preset runs 100% in the cloud when online (no on-device ONNX model
 * download required). Offline fallback only kicks in if the user has no
 * internet connection and already installed the local engine.
 *
 * `light` and `balanced` stay inside the shared 512d Voyage-4 vector space,
 * so switching between On-Device, Light, and Balanced is instant with zero
 * library re-embedding. `deep` unlocks unified 1024d multimodal search via
 * `google/gemini-embedding-2` (one-time library re-index previewed upfront).
 */
export const CLOUD_QUALITY_PRESETS: readonly CloudQualityPreset[] = [
  {
    id: 'light',
    label: 'Light',
    badge: 'Stretches furthest',
    tagline:
      '100% cloud-driven speed at the lowest credit burn. Instant switch with no library re-indexing.',
    approxCreditsPerEntry: '~0.2–0.5 credits / entry',
    requiresLibraryReembed: false,
    models: {
      embedding: 'mongodb/voyage-4-lite',
      reranker: 'mongodb/rerank-2.5-lite',
      canonical: '~deepseek/deepseek-flash-latest',
      transcription: 'openai/whisper-large-v3-turbo',
      vision: 'google/gemini-2.5-flash-lite',
    },
  },
  {
    id: 'balanced',
    label: 'Balanced',
    badge: 'Recommended',
    tagline:
      'Frontier text echoes, sharper pastoral reranking, and crisp photo & voice capture — instant, no re-indexing.',
    approxCreditsPerEntry: '~0.5–1.5 credits / entry',
    requiresLibraryReembed: false,
    models: {
      embedding: 'mongodb/voyage-4-large',
      reranker: 'qwen/qwen3-reranker-8b',
      canonical: '~deepseek/deepseek-flash-latest',
      transcription: 'openai/gpt-4o-mini-transcribe',
      vision: 'google/gemini-2.5-flash-lite',
    },
  },
  {
    id: 'deep',
    label: 'Deep',
    badge: 'Multimodal · Max',
    tagline:
      'Unified photo, voice & text search in one vector space plus highest-accuracy reranking & transcription.',
    approxCreditsPerEntry: '~1.5–3 credits / entry',
    requiresLibraryReembed: true,
    models: {
      embedding: 'google/gemini-embedding-2',
      reranker: 'cohere/rerank-4-pro',
      canonical: '~deepseek/deepseek-flash-latest',
      transcription: 'openai/gpt-4o-transcribe',
      vision: 'google/gemini-2.5-flash-lite',
    },
  },
] as const;

export const CREDIT_PACK_CATALOG: readonly CreditPackProduct[] = [
  {
    id: 'pack_500',
    storeProductId: 'resonance_credits_500',
    label: 'Starter Pack',
    credits: 500,
    retailPriceUsd: 4.99,
    fallbackDisplayPrice: '$4.99',
    rawOpenRouterUsd: 2.75,
    approxUsageSummary: 'Months of daily echoes, voice notes & photos',
  },
  {
    id: 'pack_1000',
    storeProductId: 'resonance_credits_1000',
    label: 'Standard Pack',
    credits: 1000,
    retailPriceUsd: 9.99,
    fallbackDisplayPrice: '$9.99',
    rawOpenRouterUsd: 5.5,
    approxUsageSummary: '6–12+ months of everyday journaling & Life Diary',
    badge: 'Most Popular',
  },
  {
    id: 'pack_2500',
    storeProductId: 'resonance_credits_2500',
    label: 'Supporter Pack',
    credits: 2500,
    retailPriceUsd: 24.99,
    fallbackDisplayPrice: '$24.99',
    rawOpenRouterUsd: 14.0,
    approxUsageSummary: 'Heavy library re-indexing, OCR & long-term reserve',
    badge: 'Best Reserve',
  },
] as const;

export function getCloudQualityPreset(id: CloudPresetId): CloudQualityPreset {
  const found = CLOUD_QUALITY_PRESETS.find((p) => p.id === id);
  return found ?? CLOUD_QUALITY_PRESETS[1];
}

export function getCreditPackByProductId(
  storeProductId: string
): CreditPackProduct | undefined {
  return CREDIT_PACK_CATALOG.find((p) => p.storeProductId === storeProductId);
}

/** Converts raw OpenRouter USD spend/remaining balance into Resonance Credits. */
export function rawUsdToCredits(rawUsd: number): number {
  if (!Number.isFinite(rawUsd) || rawUsd <= 0) return 0;
  return rawUsd / RAW_USD_PER_CREDIT;
}

/** Converts Resonance Credits into raw OpenRouter USD cap. */
export function creditsToRawUsd(credits: number): number {
  if (!Number.isFinite(credits) || credits <= 0) return 0;
  return Number((credits * RAW_USD_PER_CREDIT).toFixed(4));
}

/**
 * Conservative upfront credit estimate for a raw USD cost (e.g., Re-embed sheet).
 * Rounds up to at least 1 credit when rawUsd > 0 so users are never surprised.
 */
export function estimateCreditsFromRawUsd(rawUsd: number): number {
  if (!Number.isFinite(rawUsd) || rawUsd <= 0) return 0;
  return Math.max(1, Math.ceil(rawUsd / RAW_USD_PER_CREDIT));
}

/** Formats a credit balance cleanly without arcade-game noise. */
export function formatCredits(credits: number, options?: { compact?: boolean }): string {
  if (!Number.isFinite(credits) || credits <= 0) return '0 credits';
  const rounded = credits >= 10 ? Math.round(credits) : Math.round(credits * 10) / 10;
  if (options?.compact) {
    return `${rounded.toLocaleString()} cr`;
  }
  const unit = rounded === 1 ? 'credit' : 'credits';
  return `${rounded.toLocaleString()} ${unit}`;
}

/**
 * Detects whether the active 5 model slots + full-cloud routing match one of the
 * packaged quality tiers (`light` / `balanced` / `deep`), or `'custom'` if the
 * user customized individual models, toggled off cloud features, or chose hybrid mode.
 */
export function detectQualityTier(
  models: CloudModelSlotSelection,
  routingMode: OpenRouterRoutingMode,
  features: OpenRouterFeatureFlags
): CloudQualityTier {
  if (routingMode === 'hybrid_books_only') {
    return 'custom';
  }
  const allCoreFeaturesOn =
    features.embeddings &&
    features.reranking &&
    features.canonicalRecall &&
    features.voice &&
    features.photosAndVideos &&
    features.scannedPdfOcr;
  if (!allCoreFeaturesOn) {
    return 'custom';
  }

  for (const preset of CLOUD_QUALITY_PRESETS) {
    if (
      models.embedding.trim() === preset.models.embedding &&
      models.reranker.trim() === preset.models.reranker &&
      models.canonical.trim() === preset.models.canonical &&
      models.transcription.trim() === preset.models.transcription &&
      models.vision.trim() === preset.models.vision
    ) {
      return preset.id;
    }
  }
  return 'custom';
}

/** True if switching to `presetId` stays in the shared Voyage-4 512d vector space. */
export function isPresetZeroReembed(presetId: CloudPresetId): boolean {
  const preset = getCloudQualityPreset(presetId);
  return isVoyage4SharedSpace(preset.models.embedding);
}
