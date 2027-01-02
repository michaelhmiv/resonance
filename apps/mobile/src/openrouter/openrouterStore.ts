/**
 * Resonance Cloud & OpenRouter Store — encrypted key storage (`expo-secure-store`)
 * for both Resonance Cloud Credits (provisioned sub-key) and BYOK OpenRouter keys,
 * packaged 100%-cloud quality presets (`light` / `balanced` / `deep` / `custom`),
 * routing mode, per-feature toggles, Zero Data Retention, and local usage tracking.
 *
 * Zero-cloud default: until a user activates Resonance Cloud Credits or saves
 * their own OpenRouter API key, nothing leaves the device.
 */

import { create } from 'zustand';
import * as SecureStore from 'expo-secure-store';
import {
  DEFAULT_CLOUD_QUALITY_PRESET,
  detectQualityTier,
  getCloudQualityPreset,
  rawUsdToCredits,
} from '@resonance/core/cloud-credits';
import {
  DEFAULT_LOCAL_EMBEDDING_MODEL,
  DEFAULT_OPENROUTER_CANONICAL_RECALL_MODEL,
  DEFAULT_OPENROUTER_EMBEDDING_MODEL,
  DEFAULT_OPENROUTER_RERANKER_MODEL,
  DEFAULT_OPENROUTER_TRANSCRIPTION_MODEL,
  DEFAULT_OPENROUTER_VISION_MODEL,
  getVectorSpaceId,
  isVoyage4SharedSpace,
} from '@resonance/core/embedding';
import type {
  CloudFundingSource,
  CloudPresetId,
  CloudQualityTier,
  CreditWalletMeta,
  OpenRouterFeatureFlags,
  OpenRouterKeyStatus,
  OpenRouterRoutingMode,
  OpenRouterTaskKind,
  OpenRouterUsageSummary,
} from '@resonance/core/types';
import { getDatabase } from '../db/database';

const SECURE_BYOK_KEY_NAME = 'resonance_openrouter_api_key_v1';
const SECURE_CREDIT_KEY_NAME = 'resonance_credit_key_v1';
const SECURE_WALLET_AUTH_NAME = 'resonance_wallet_auth_token_v1';

const SETTINGS_KEYS = {
  fundingSource: 'or_funding_source',
  qualityTier: 'or_quality_tier',
  walletMeta: 'or_wallet_meta_json',
  routingMode: 'or_routing_mode',
  features: 'or_features_json',
  embeddingModel: 'or_embedding_model',
  rerankerModel: 'or_reranker_model',
  canonicalModel: 'or_canonical_model',
  transcriptionModel: 'or_transcription_model',
  visionModel: 'or_vision_model',
  zeroDataRetention: 'or_zdr_deny',
  monthlyBudgetUsd: 'or_monthly_budget_usd',
} as const;

export const DEFAULT_OPENROUTER_FEATURES: OpenRouterFeatureFlags = {
  embeddings: false,
  reranking: true,
  canonicalRecall: true,
  essenceSearch: true,
  librarianSelection: true,
  voice: true,
  photosAndVideos: true,
  scannedPdfOcr: true,
};

/**
 * Online Echo Architecture v2 runs on a single local Voyage-4-Nano 512d vector
 * space (media captions/transcripts stored locally for candidate recall, raw
 * media judged by Gemini Decision 2). Retire legacy `google/gemini-embedding-2`
 * secondary cloud re-embedding selections transparently.
 */
function normalizeSingleSpaceEmbeddingModel(modelId: string): string {
  const cleaned = modelId.trim();
  if (!cleaned || cleaned.toLowerCase().includes('gemini-embedding-2')) {
    return DEFAULT_LOCAL_EMBEDDING_MODEL;
  }
  return cleaned;
}

const EMPTY_USAGE: OpenRouterUsageSummary = {
  totalPromptTokens: 0,
  totalCompletionTokens: 0,
  totalCostUsd: 0,
  monthCostUsd: 0,
  requestCount: 0,
};

function persistSetting(key: string, value: string): void {
  const db = getDatabase();
  if (!db) return;
  db.runAsync(
    `INSERT INTO app_settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value;`,
    [key, value]
  ).catch(() => {});
}

function deleteSetting(key: string): void {
  const db = getDatabase();
  if (!db) return;
  db.runAsync(`DELETE FROM app_settings WHERE key = ?;`, [key]).catch(() => {});
}

async function readSecureItem(name: string): Promise<string | null> {
  try {
    return (await SecureStore.getItemAsync(name))?.trim() || null;
  } catch {
    return null;
  }
}

function resolveActiveKey(
  fundingSource: CloudFundingSource,
  creditKey: string | null,
  byokKey: string | null
): string | null {
  if (fundingSource === 'resonance_credits') return creditKey;
  if (fundingSource === 'byok') return byokKey;
  return null;
}

export interface OpenRouterStoreState {
  loaded: boolean;
  /** Which funding source is currently active (`none` = 100% on-device). */
  fundingSource: CloudFundingSource;
  /** Packaged 100%-cloud preset (`light` | `balanced` | `deep`) or `custom` if tweaked. */
  qualityTier: CloudQualityTier;
  /** Active OpenRouter key (derived from `fundingSource`, cached in memory). */
  apiKey: string | null;
  hasKey: boolean;
  /** Separate encrypted keys so users can switch between Credits and BYOK safely. */
  byokKey: string | null;
  hasByokKey: boolean;
  creditKey: string | null;
  hasCreditKey: boolean;
  /** Anonymous wallet metadata for Resonance Cloud Credits (zero PII). */
  walletMeta: CreditWalletMeta | null;
  keyStatus: OpenRouterKeyStatus | null;
  routingMode: OpenRouterRoutingMode;
  features: OpenRouterFeatureFlags;
  embeddingModel: string;
  rerankerModel: string;
  canonicalModel: string;
  transcriptionModel: string;
  visionModel: string;
  zeroDataRetention: boolean;
  monthlyBudgetUsd: number | null;
  creditsExhausted: boolean;
  lastError: string | null;
  usage: OpenRouterUsageSummary;

  load: () => Promise<void>;
  /** Saves a BYOK OpenRouter key and activates `byok` funding source. */
  saveApiKey: (rawKey: string) => Promise<void>;
  /** Clears the BYOK OpenRouter key (falls back to Credits if present, else On-Device). */
  clearApiKey: () => Promise<void>;
  /** Saves a provisioned Resonance Credits key + wallet auth token from Railway API. */
  saveProvisionedWallet: (params: {
    apiKey: string;
    walletAuthToken: string;
    walletMeta: CreditWalletMeta;
    applyDefaultPreset?: boolean;
  }) => Promise<void>;
  /** Updates wallet metadata (e.g., after top-up or saving Recovery Pass). */
  updateWalletMeta: (patch: Partial<CreditWalletMeta>) => void;
  /** Reads the stored opaque wallet auth token for top-up requests. */
  getWalletAuthToken: () => Promise<string | null>;
  /** Clears provisioned Resonance Credits credentials from this device. */
  clearProvisionedWallet: () => Promise<void>;
  /** Switches active funding source between `none`, `resonance_credits`, and `byok`. */
  setFundingSource: (source: CloudFundingSource) => void;
  /** Applies a packaged 100%-cloud quality tier (`light` | `balanced` | `deep`). */
  applyQualityTier: (tier: CloudPresetId) => void;
  setKeyStatus: (status: OpenRouterKeyStatus | null) => void;
  setRoutingMode: (mode: OpenRouterRoutingMode) => void;
  setFeature: <K extends keyof OpenRouterFeatureFlags>(
    key: K,
    enabled: boolean
  ) => void;
  setEmbeddingModel: (modelId: string) => void;
  setRerankerModel: (modelId: string) => void;
  setCanonicalModel: (modelId: string) => void;
  setTranscriptionModel: (modelId: string) => void;
  setVisionModel: (modelId: string) => void;
  setZeroDataRetention: (deny: boolean) => void;
  setMonthlyBudgetUsd: (usd: number | null) => void;
  setCreditsExhausted: (exhausted: boolean, message?: string | null) => void;
  setLastError: (err: string | null) => void;
  recordUsage: (entry: {
    taskKind: OpenRouterTaskKind;
    modelId: string;
    promptTokens: number;
    completionTokens: number;
    estimatedCostUsd: number;
  }) => Promise<void>;
  refreshUsageSummary: () => Promise<void>;
  resetUsageLog: () => Promise<void>;
}

const DEFAULT_PRESET = getCloudQualityPreset(DEFAULT_CLOUD_QUALITY_PRESET);

export const useOpenRouterStore = create<OpenRouterStoreState>((set, get) => ({
  loaded: false,
  fundingSource: 'none',
  qualityTier: DEFAULT_CLOUD_QUALITY_PRESET,
  apiKey: null,
  hasKey: false,
  byokKey: null,
  hasByokKey: false,
  creditKey: null,
  hasCreditKey: false,
  walletMeta: null,
  keyStatus: null,
  routingMode: 'local_only',
  features: { ...DEFAULT_OPENROUTER_FEATURES },
  embeddingModel: DEFAULT_PRESET.models.embedding,
  rerankerModel: DEFAULT_PRESET.models.reranker,
  canonicalModel: DEFAULT_PRESET.models.canonical,
  transcriptionModel: DEFAULT_PRESET.models.transcription,
  visionModel: DEFAULT_PRESET.models.vision,
  zeroDataRetention: true,
  monthlyBudgetUsd: null,
  creditsExhausted: false,
  lastError: null,
  usage: { ...EMPTY_USAGE },

  async load() {
    const [storedByokKey, storedCreditKey] = await Promise.all([
      readSecureItem(SECURE_BYOK_KEY_NAME),
      readSecureItem(SECURE_CREDIT_KEY_NAME),
    ]);

    const db = getDatabase();
    let fundingSource: CloudFundingSource = 'none';
    let walletMeta: CreditWalletMeta | null = null;
    let routingMode: OpenRouterRoutingMode = 'local_only';
    let features: OpenRouterFeatureFlags = { ...DEFAULT_OPENROUTER_FEATURES };

    // Preserve legacy defaults for existing pre-preset BYOK installs; use
    // zero-reembed Balanced defaults for brand-new installs.
    const isLegacyByokUpgrade = Boolean(storedByokKey && !storedCreditKey);
    let embeddingModel = isLegacyByokUpgrade
      ? DEFAULT_OPENROUTER_EMBEDDING_MODEL
      : DEFAULT_PRESET.models.embedding;
    let rerankerModel = isLegacyByokUpgrade
      ? DEFAULT_OPENROUTER_RERANKER_MODEL
      : DEFAULT_PRESET.models.reranker;
    let canonicalModel = isLegacyByokUpgrade
      ? DEFAULT_OPENROUTER_CANONICAL_RECALL_MODEL
      : DEFAULT_PRESET.models.canonical;
    let transcriptionModel = isLegacyByokUpgrade
      ? DEFAULT_OPENROUTER_TRANSCRIPTION_MODEL
      : DEFAULT_PRESET.models.transcription;
    let visionModel = isLegacyByokUpgrade
      ? DEFAULT_OPENROUTER_VISION_MODEL
      : DEFAULT_PRESET.models.vision;
    let zeroDataRetention = true;
    let monthlyBudgetUsd: number | null = null;

    if (db) {
      try {
        const rows = await db.getAllAsync<{ key: string; value: string }>(
          `SELECT key, value FROM app_settings WHERE key LIKE 'or_%';`
        );
        const map = new Map<string, string>();
        for (const r of rows) map.set(r.key, r.value);

        const rawSource = map.get(SETTINGS_KEYS.fundingSource);
        if (
          rawSource === 'none' ||
          rawSource === 'resonance_credits' ||
          rawSource === 'byok'
        ) {
          fundingSource = rawSource;
        } else if (storedCreditKey) {
          fundingSource = 'resonance_credits';
        } else if (storedByokKey) {
          fundingSource = 'byok';
        }

        // Reconcile fundingSource if stored key is missing
        if (fundingSource === 'resonance_credits' && !storedCreditKey) {
          fundingSource = storedByokKey ? 'byok' : 'none';
        } else if (fundingSource === 'byok' && !storedByokKey) {
          fundingSource = storedCreditKey ? 'resonance_credits' : 'none';
        }

        const rawWalletMeta = map.get(SETTINGS_KEYS.walletMeta);
        if (rawWalletMeta) {
          try {
            const parsed = JSON.parse(rawWalletMeta) as CreditWalletMeta;
            if (parsed && typeof parsed.walletId === 'string') {
              walletMeta = parsed;
            }
          } catch {
            // ignore malformed JSON
          }
        }

        const activeKeyNow = resolveActiveKey(
          fundingSource,
          storedCreditKey,
          storedByokKey
        );

        const rawMode = map.get(SETTINGS_KEYS.routingMode);
        if (
          rawMode === 'local_only' ||
          rawMode === 'cloud_with_fallback' ||
          rawMode === 'hybrid_books_only'
        ) {
          routingMode = rawMode;
        } else if (activeKeyNow) {
          routingMode = 'cloud_with_fallback';
        }

        const rawFeatures = map.get(SETTINGS_KEYS.features);
        if (rawFeatures) {
          try {
            const parsed = JSON.parse(rawFeatures) as Partial<OpenRouterFeatureFlags>;
            features = { ...DEFAULT_OPENROUTER_FEATURES, ...parsed };
          } catch {
            // ignore malformed JSON
          }
        }

        if (map.get(SETTINGS_KEYS.embeddingModel)) {
          embeddingModel = normalizeSingleSpaceEmbeddingModel(
            map.get(SETTINGS_KEYS.embeddingModel)!
          );
        }
        if (map.get(SETTINGS_KEYS.rerankerModel)) {
          rerankerModel = map.get(SETTINGS_KEYS.rerankerModel)!.trim();
        }
        if (map.get(SETTINGS_KEYS.canonicalModel)) {
          canonicalModel = map.get(SETTINGS_KEYS.canonicalModel)!.trim();
        }
        if (map.get(SETTINGS_KEYS.transcriptionModel)) {
          transcriptionModel = map.get(SETTINGS_KEYS.transcriptionModel)!.trim();
        }
        if (map.get(SETTINGS_KEYS.visionModel)) {
          visionModel = map.get(SETTINGS_KEYS.visionModel)!.trim();
        }
        if (map.has(SETTINGS_KEYS.zeroDataRetention)) {
          zeroDataRetention = map.get(SETTINGS_KEYS.zeroDataRetention) !== 'false';
        }
        const rawBudget = map.get(SETTINGS_KEYS.monthlyBudgetUsd);
        if (rawBudget && rawBudget !== 'null') {
          const parsed = Number(rawBudget);
          if (Number.isFinite(parsed) && parsed > 0) {
            monthlyBudgetUsd = parsed;
          }
        }
      } catch {
        // ignore pre-init read issues
      }
    } else {
      if (storedCreditKey) fundingSource = 'resonance_credits';
      else if (storedByokKey) fundingSource = 'byok';
    }

    embeddingModel = normalizeSingleSpaceEmbeddingModel(embeddingModel);

    // Never leave hybrid_books_only active if user moved to a non-Voyage space
    if (routingMode === 'hybrid_books_only' && !isVoyage4SharedSpace(embeddingModel)) {
      routingMode = 'cloud_with_fallback';
    }

    const activeKey = resolveActiveKey(fundingSource, storedCreditKey, storedByokKey);
    const effectiveRoutingMode: OpenRouterRoutingMode = activeKey
      ? routingMode
      : 'local_only';
    const qualityTier = detectQualityTier(
      {
        embedding: embeddingModel,
        reranker: rerankerModel,
        canonical: canonicalModel,
        transcription: transcriptionModel,
        vision: visionModel,
      },
      effectiveRoutingMode,
      features
    );

    set({
      loaded: true,
      fundingSource: activeKey ? fundingSource : 'none',
      qualityTier,
      apiKey: activeKey,
      hasKey: Boolean(activeKey),
      byokKey: storedByokKey,
      hasByokKey: Boolean(storedByokKey),
      creditKey: storedCreditKey,
      hasCreditKey: Boolean(storedCreditKey),
      walletMeta,
      routingMode: effectiveRoutingMode,
      features,
      embeddingModel,
      rerankerModel,
      canonicalModel,
      transcriptionModel,
      visionModel,
      zeroDataRetention,
      monthlyBudgetUsd,
    });

    await get().refreshUsageSummary();
  },

  async saveApiKey(rawKey: string) {
    const cleaned = rawKey.trim();
    if (!cleaned) {
      await get().clearApiKey();
      return;
    }
    let secureErr: string | null = null;
    try {
      await SecureStore.setItemAsync(SECURE_BYOK_KEY_NAME, cleaned);
    } catch (err) {
      secureErr = `Warning: keychain save failed (${err instanceof Error ? err.message : String(err)}). Key is active for this session only.`;
      console.warn('[openrouterStore] SecureStore save failed:', err);
    }
    const nextMode: OpenRouterRoutingMode =
      get().routingMode === 'local_only' ? 'cloud_with_fallback' : get().routingMode;
    persistSetting(SETTINGS_KEYS.fundingSource, 'byok');
    persistSetting(SETTINGS_KEYS.routingMode, nextMode);
    set({
      fundingSource: 'byok',
      byokKey: cleaned,
      hasByokKey: true,
      apiKey: cleaned,
      hasKey: true,
      keyStatus: null,
      routingMode: nextMode,
      creditsExhausted: false,
      lastError: secureErr,
    });
  },

  async clearApiKey() {
    try {
      await SecureStore.deleteItemAsync(SECURE_BYOK_KEY_NAME);
    } catch {
      // ignore
    }
    const { creditKey } = get();
    const nextSource: CloudFundingSource = creditKey ? 'resonance_credits' : 'none';
    const nextKey = creditKey ?? null;
    const nextMode: OpenRouterRoutingMode = nextKey ? 'cloud_with_fallback' : 'local_only';
    persistSetting(SETTINGS_KEYS.fundingSource, nextSource);
    persistSetting(SETTINGS_KEYS.routingMode, nextMode);
    set({
      fundingSource: nextSource,
      byokKey: null,
      hasByokKey: false,
      apiKey: nextKey,
      hasKey: Boolean(nextKey),
      keyStatus: null,
      routingMode: nextMode,
      creditsExhausted: false,
      lastError: null,
    });
  },

  async saveProvisionedWallet({
    apiKey,
    walletAuthToken,
    walletMeta,
    applyDefaultPreset = true,
  }) {
    const cleanedKey = apiKey.trim();
    const cleanedAuth = walletAuthToken.trim();
    let secureErr: string | null = null;
    try {
      await SecureStore.setItemAsync(SECURE_CREDIT_KEY_NAME, cleanedKey);
      if (cleanedAuth) {
        await SecureStore.setItemAsync(SECURE_WALLET_AUTH_NAME, cleanedAuth);
      }
    } catch (err) {
      secureErr = `Warning: keychain save failed (${err instanceof Error ? err.message : String(err)}).`;
      console.warn('[openrouterStore] Provisioned wallet SecureStore save failed:', err);
    }

    persistSetting(SETTINGS_KEYS.fundingSource, 'resonance_credits');
    persistSetting(SETTINGS_KEYS.walletMeta, JSON.stringify(walletMeta));
    persistSetting(SETTINGS_KEYS.routingMode, 'cloud_with_fallback');

    set({
      fundingSource: 'resonance_credits',
      creditKey: cleanedKey,
      hasCreditKey: true,
      apiKey: cleanedKey,
      hasKey: true,
      walletMeta,
      keyStatus: null,
      routingMode: 'cloud_with_fallback',
      creditsExhausted: false,
      lastError: secureErr,
    });

    if (applyDefaultPreset && !get().hasByokKey) {
      get().applyQualityTier(DEFAULT_CLOUD_QUALITY_PRESET);
    }
  },

  updateWalletMeta(patch) {
    const cur = get().walletMeta;
    if (!cur) return;
    const next: CreditWalletMeta = { ...cur, ...patch };
    persistSetting(SETTINGS_KEYS.walletMeta, JSON.stringify(next));
    set({ walletMeta: next });
  },

  async getWalletAuthToken() {
    return readSecureItem(SECURE_WALLET_AUTH_NAME);
  },

  async clearProvisionedWallet() {
    try {
      await SecureStore.deleteItemAsync(SECURE_CREDIT_KEY_NAME);
      await SecureStore.deleteItemAsync(SECURE_WALLET_AUTH_NAME);
    } catch {
      // ignore
    }
    deleteSetting(SETTINGS_KEYS.walletMeta);
    const { byokKey } = get();
    const nextSource: CloudFundingSource = byokKey ? 'byok' : 'none';
    const nextKey = byokKey ?? null;
    const nextMode: OpenRouterRoutingMode = nextKey ? 'cloud_with_fallback' : 'local_only';
    persistSetting(SETTINGS_KEYS.fundingSource, nextSource);
    persistSetting(SETTINGS_KEYS.routingMode, nextMode);
    set({
      fundingSource: nextSource,
      creditKey: null,
      hasCreditKey: false,
      walletMeta: null,
      apiKey: nextKey,
      hasKey: Boolean(nextKey),
      keyStatus: null,
      routingMode: nextMode,
      creditsExhausted: false,
      lastError: null,
    });
  },

  setFundingSource(source) {
    const { creditKey, byokKey } = get();
    const activeKey = resolveActiveKey(source, creditKey, byokKey);
    const effectiveSource: CloudFundingSource = activeKey ? source : 'none';
    const nextMode: OpenRouterRoutingMode = activeKey
      ? get().routingMode === 'local_only'
        ? 'cloud_with_fallback'
        : get().routingMode
      : 'local_only';
    persistSetting(SETTINGS_KEYS.fundingSource, effectiveSource);
    persistSetting(SETTINGS_KEYS.routingMode, nextMode);
    set({
      fundingSource: effectiveSource,
      apiKey: activeKey,
      hasKey: Boolean(activeKey),
      keyStatus: null,
      routingMode: nextMode,
      creditsExhausted: false,
      lastError: null,
    });
  },

  applyQualityTier(tier) {
    const preset = getCloudQualityPreset(tier);
    const nextFeatures: OpenRouterFeatureFlags = { ...DEFAULT_OPENROUTER_FEATURES };
    const nextMode: OpenRouterRoutingMode = get().hasKey
      ? 'cloud_with_fallback'
      : 'local_only';
    const nextEmbeddingModel = normalizeSingleSpaceEmbeddingModel(preset.models.embedding);

    persistSetting(SETTINGS_KEYS.qualityTier, preset.id);
    persistSetting(SETTINGS_KEYS.routingMode, nextMode);
    persistSetting(SETTINGS_KEYS.features, JSON.stringify(nextFeatures));
    persistSetting(SETTINGS_KEYS.embeddingModel, nextEmbeddingModel);
    persistSetting(SETTINGS_KEYS.rerankerModel, preset.models.reranker);
    persistSetting(SETTINGS_KEYS.canonicalModel, preset.models.canonical);
    persistSetting(SETTINGS_KEYS.transcriptionModel, preset.models.transcription);
    persistSetting(SETTINGS_KEYS.visionModel, preset.models.vision);

    set({
      qualityTier: preset.id,
      routingMode: nextMode,
      features: nextFeatures,
      embeddingModel: nextEmbeddingModel,
      rerankerModel: preset.models.reranker,
      canonicalModel: preset.models.canonical,
      transcriptionModel: preset.models.transcription,
      visionModel: preset.models.vision,
      creditsExhausted: false,
      lastError: null,
    });
  },

  setKeyStatus(status) {
    const isProvisionedExhausted =
      get().fundingSource === 'resonance_credits' &&
      status?.valid === true &&
      status.limitRemainingUsd != null &&
      status.limitRemainingUsd <= 0.0005;
    set({
      keyStatus: status,
      creditsExhausted: isProvisionedExhausted
        ? true
        : status?.valid
          ? false
          : get().creditsExhausted,
    });
  },

  setRoutingMode(mode) {
    // Hybrid mode requires shared Voyage-4 space so books + local journal match
    const s = get();
    const effectiveMode: OpenRouterRoutingMode =
      mode === 'hybrid_books_only' && !isVoyage4SharedSpace(s.embeddingModel)
        ? 'cloud_with_fallback'
        : mode;
    const nextTier = detectQualityTier(
      {
        embedding: s.embeddingModel,
        reranker: s.rerankerModel,
        canonical: s.canonicalModel,
        transcription: s.transcriptionModel,
        vision: s.visionModel,
      },
      effectiveMode,
      s.features
    );
    persistSetting(SETTINGS_KEYS.routingMode, effectiveMode);
    persistSetting(SETTINGS_KEYS.qualityTier, nextTier);
    set({
      routingMode: effectiveMode,
      qualityTier: nextTier,
      creditsExhausted: false,
      lastError: null,
    });
  },

  setFeature(key, enabled) {
    const s = get();
    const next = { ...s.features, [key]: enabled };
    const nextTier = detectQualityTier(
      {
        embedding: s.embeddingModel,
        reranker: s.rerankerModel,
        canonical: s.canonicalModel,
        transcription: s.transcriptionModel,
        vision: s.visionModel,
      },
      s.routingMode,
      next
    );
    persistSetting(SETTINGS_KEYS.features, JSON.stringify(next));
    persistSetting(SETTINGS_KEYS.qualityTier, nextTier);
    set({ features: next, qualityTier: nextTier });
  },

  setEmbeddingModel(modelId) {
    const s = get();
    const cleaned = normalizeSingleSpaceEmbeddingModel(
      modelId.trim() || DEFAULT_LOCAL_EMBEDDING_MODEL
    );
    persistSetting(SETTINGS_KEYS.embeddingModel, cleaned);
    const currentMode = s.routingMode;
    const nextMode: OpenRouterRoutingMode =
      currentMode === 'hybrid_books_only' && !isVoyage4SharedSpace(cleaned)
        ? 'cloud_with_fallback'
        : currentMode;
    if (nextMode !== currentMode) {
      persistSetting(SETTINGS_KEYS.routingMode, nextMode);
    }
    const nextTier = detectQualityTier(
      {
        embedding: cleaned,
        reranker: s.rerankerModel,
        canonical: s.canonicalModel,
        transcription: s.transcriptionModel,
        vision: s.visionModel,
      },
      nextMode,
      s.features
    );
    persistSetting(SETTINGS_KEYS.qualityTier, nextTier);
    set({ embeddingModel: cleaned, routingMode: nextMode, qualityTier: nextTier });
  },

  setRerankerModel(modelId) {
    const s = get();
    const cleaned = modelId.trim() || DEFAULT_OPENROUTER_RERANKER_MODEL;
    const nextTier = detectQualityTier(
      {
        embedding: s.embeddingModel,
        reranker: cleaned,
        canonical: s.canonicalModel,
        transcription: s.transcriptionModel,
        vision: s.visionModel,
      },
      s.routingMode,
      s.features
    );
    persistSetting(SETTINGS_KEYS.rerankerModel, cleaned);
    persistSetting(SETTINGS_KEYS.qualityTier, nextTier);
    set({ rerankerModel: cleaned, qualityTier: nextTier });
  },

  setCanonicalModel(modelId) {
    const s = get();
    const cleaned = modelId.trim() || DEFAULT_OPENROUTER_CANONICAL_RECALL_MODEL;
    const nextTier = detectQualityTier(
      {
        embedding: s.embeddingModel,
        reranker: s.rerankerModel,
        canonical: cleaned,
        transcription: s.transcriptionModel,
        vision: s.visionModel,
      },
      s.routingMode,
      s.features
    );
    persistSetting(SETTINGS_KEYS.canonicalModel, cleaned);
    persistSetting(SETTINGS_KEYS.qualityTier, nextTier);
    set({ canonicalModel: cleaned, qualityTier: nextTier });
  },

  setTranscriptionModel(modelId) {
    const s = get();
    const cleaned = modelId.trim() || DEFAULT_OPENROUTER_TRANSCRIPTION_MODEL;
    const nextTier = detectQualityTier(
      {
        embedding: s.embeddingModel,
        reranker: s.rerankerModel,
        canonical: s.canonicalModel,
        transcription: cleaned,
        vision: s.visionModel,
      },
      s.routingMode,
      s.features
    );
    persistSetting(SETTINGS_KEYS.transcriptionModel, cleaned);
    persistSetting(SETTINGS_KEYS.qualityTier, nextTier);
    set({ transcriptionModel: cleaned, qualityTier: nextTier });
  },

  setVisionModel(modelId) {
    const s = get();
    const cleaned = modelId.trim() || DEFAULT_OPENROUTER_VISION_MODEL;
    const nextTier = detectQualityTier(
      {
        embedding: s.embeddingModel,
        reranker: s.rerankerModel,
        canonical: s.canonicalModel,
        transcription: s.transcriptionModel,
        vision: cleaned,
      },
      s.routingMode,
      s.features
    );
    persistSetting(SETTINGS_KEYS.visionModel, cleaned);
    persistSetting(SETTINGS_KEYS.qualityTier, nextTier);
    set({ visionModel: cleaned, qualityTier: nextTier });
  },

  setZeroDataRetention(deny) {
    persistSetting(SETTINGS_KEYS.zeroDataRetention, String(deny));
    set({ zeroDataRetention: deny });
  },

  setMonthlyBudgetUsd(usd) {
    const valid = usd != null && Number.isFinite(usd) && usd > 0 ? usd : null;
    persistSetting(SETTINGS_KEYS.monthlyBudgetUsd, valid === null ? 'null' : String(valid));
    set({ monthlyBudgetUsd: valid });
  },

  setCreditsExhausted(exhausted, message = null) {
    set({ creditsExhausted: exhausted, lastError: message ?? get().lastError });
  },

  setLastError(err) {
    set({ lastError: err });
  },

  async recordUsage(entry) {
    const db = getDatabase();
    if (!db) return;
    const id = `oru_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    try {
      await db.runAsync(
        `INSERT INTO openrouter_usage_log
           (id, task_kind, model_id, prompt_tokens, completion_tokens, estimated_cost_usd, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?);`,
        [
          id,
          entry.taskKind,
          entry.modelId,
          Math.max(0, Math.round(entry.promptTokens)),
          Math.max(0, Math.round(entry.completionTokens)),
          Math.max(0, entry.estimatedCostUsd),
          Date.now(),
        ]
      );
      await get().refreshUsageSummary();
    } catch {
      // non-fatal
    }
  },

  async refreshUsageSummary() {
    const db = getDatabase();
    if (!db) return;
    try {
      const now = new Date();
      const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
      const totals = await db.getFirstAsync<{
        pt: number | null;
        ct: number | null;
        cost: number | null;
        cnt: number | null;
      }>(
        `SELECT SUM(prompt_tokens) AS pt, SUM(completion_tokens) AS ct,
                SUM(estimated_cost_usd) AS cost, COUNT(*) AS cnt
         FROM openrouter_usage_log;`
      );
      const monthly = await db.getFirstAsync<{ cost: number | null }>(
        `SELECT SUM(estimated_cost_usd) AS cost
         FROM openrouter_usage_log
         WHERE created_at >= ?;`,
        [monthStart]
      );
      set({
        usage: {
          totalPromptTokens: totals?.pt ?? 0,
          totalCompletionTokens: totals?.ct ?? 0,
          totalCostUsd: totals?.cost ?? 0,
          monthCostUsd: monthly?.cost ?? 0,
          requestCount: totals?.cnt ?? 0,
        },
      });
    } catch {
      // Table may not exist yet before v5 migration
    }
  },

  async resetUsageLog() {
    const db = getDatabase();
    if (!db) return;
    try {
      await db.runAsync(`DELETE FROM openrouter_usage_log;`);
      set({ usage: { ...EMPTY_USAGE } });
    } catch {
      // non-fatal
    }
  },
}));

// ── Synchronous routing selectors ──────────────────────────────────────────

export function isOpenRouterEnabledForFeature(
  feature: keyof OpenRouterFeatureFlags,
  scope: 'books' | 'journal' | 'general' = 'general'
): boolean {
  const s = useOpenRouterStore.getState();
  if (!s.hasKey || !s.apiKey || s.routingMode === 'local_only' || s.creditsExhausted) {
    return false;
  }
  if (!s.features[feature]) return false;
  if (s.routingMode === 'hybrid_books_only') {
    // Hybrid mode only routes books/PDF OCR to OpenRouter; journal/voice/photos stay local
    return scope === 'books' && (feature === 'embeddings' || feature === 'scannedPdfOcr');
  }
  return true;
}

/** True when the user has unlocked the OpenRouter-gated Multimodal Life Diary. */
export function isLifeDiaryMediaEnabled(): boolean {
  const s = useOpenRouterStore.getState();
  return (
    s.hasKey &&
    s.routingMode === 'cloud_with_fallback' &&
    (s.features.voice || s.features.photosAndVideos)
  );
}

/**
 * Returns the active embedding model ID for the requested scope.
 * When OpenRouter embeddings are active, returns the configured OpenRouter model;
 * otherwise returns the local `voyage-4-nano` model.
 */
export function getActiveEmbeddingModelId(
  scope: 'books' | 'journal' | 'search' = 'search'
): string {
  const s = useOpenRouterStore.getState();
  if (s.hasKey && s.routingMode !== 'local_only' && s.features.embeddings) {
    const normalized = normalizeSingleSpaceEmbeddingModel(s.embeddingModel);
    if (s.routingMode === 'hybrid_books_only') {
      return scope === 'books' ? normalized : DEFAULT_LOCAL_EMBEDDING_MODEL;
    }
    return normalized;
  }
  return DEFAULT_LOCAL_EMBEDDING_MODEL;
}

/** Canonical vector-space ID currently active for retrieval & storage. */
export function getActiveVectorSpaceId(): string {
  return getVectorSpaceId(getActiveEmbeddingModelId('search'));
}

/** True if the active retrieval space is compatible with shipped 512d Voyage-4 `.rvec` packs. */
export function isActiveSpaceVoyage4(): boolean {
  return isVoyage4SharedSpace(getActiveEmbeddingModelId('search'));
}

/** True when the user's monthly OpenRouter spend exceeded their optional warning threshold. */
export function isMonthlyBudgetExceeded(): boolean {
  const s = useOpenRouterStore.getState();
  return s.monthlyBudgetUsd != null && s.usage.monthCostUsd >= s.monthlyBudgetUsd;
}

/**
 * Remaining Resonance Credits derived from the active provisioned key's
 * OpenRouter `limit_remaining` USD balance (returns null when not on Credits
 * or balance has not been synced yet).
 */
export function getRemainingCredits(): number | null {
  const s = useOpenRouterStore.getState();
  if (
    s.fundingSource !== 'resonance_credits' ||
    s.keyStatus?.limitRemainingUsd == null
  ) {
    return null;
  }
  return rawUsdToCredits(s.keyStatus.limitRemainingUsd);
}

