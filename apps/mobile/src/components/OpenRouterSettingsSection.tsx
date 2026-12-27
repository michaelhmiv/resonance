/**
 * Settings → OpenRouter section — encrypted BYOK key management, routing modes,
 * per-feature toggles, live searchable OpenRouter model pickers (Embedding,
 * Reranker, Transcription, Vision/Video), non-destructive Re-embed Library
 * sheet with upfront cost estimator, Zero Data Retention toggle, monthly spend
 * warning, and Storage Manager (Diary Media + Multi-Model Vectors).
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  CLOUD_QUALITY_PRESETS,
  CREDIT_PACK_CATALOG,
  estimateCreditsFromRawUsd,
  formatCredits,
  isVoyage4SharedSpace,
  modelSupportsMultimodalEmbeddings,
  rawUsdToCredits,
  type CloudPresetId,
  type OpenRouterModelCatalogEntry,
  type OpenRouterRoutingMode,
} from '@resonance/core';
import {
  fontFamilies,
  radii,
  spacing,
  useReducedMotion,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';
import {
  isMonthlyBudgetExceeded,
  useOpenRouterStore,
} from '../openrouter/openrouterStore';
import { useSettingsStore } from '../settings/settingsStore';
import {
  fetchOpenRouterCatalog,
  verifyOpenRouterKey,
} from '../openrouter/openrouterClient';
import {
  deleteVectorsForModel,
  estimateReembedPlan,
  listStoredVectorModels,
  useReembedStore,
  type ReembedPlanEstimate,
  type ReembedScopeKey,
  type StoredVectorModelStats,
} from '../openrouter/reembedService';
import {
  getDiaryStorageStats,
  useDiaryMediaStore,
  type DiaryStorageStats,
} from '../diary/diaryMediaService';
import { clearHighlightVectors, clearLibraryVectors } from '../embedding/resonanceService';
import { formatShortModelName } from '../openrouter/indexStatusService';
import type { PurchaseRedemptionResult } from '../openrouter/creditsService';
import { CreditPacksModal } from './CreditPacksModal';
import { RecoveryPassModal } from './RecoveryPassModal';

type ModelSlot = 'embedding' | 'reranker' | 'canonical' | 'transcription' | 'vision';

const BUDGET_PRESETS: Array<{ label: string; value: number | null }> = [
  { label: 'Off', value: null },
  { label: '$2', value: 2 },
  { label: '$5', value: 5 },
  { label: '$10', value: 10 },
  { label: '$25', value: 25 },
];

function formatUsd(usd: number): string {
  if (usd <= 0) return '$0.00';
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const EMPTY_CATALOG: OpenRouterModelCatalogEntry[] = [];

const stylesCache = new WeakMap<ThemeColors, ReturnType<typeof createStyles>>();
function getStyles(colors: ThemeColors) {
  let cached = stylesCache.get(colors);
  if (!cached) {
    cached = createStyles(colors);
    stylesCache.set(colors, cached);
  }
  return cached;
}

export function OpenRouterSettingsSection({
  reembedTrigger,
}: {
  reembedTrigger?: { modelId: string; nonce: number } | null;
} = {}): ReactNode {
  const { colors } = useTheme();
  const reducedMotion = useReducedMotion();
  const styles = getStyles(colors);
  const insets = useSafeAreaInsets();
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const fundingSource = useOpenRouterStore((s) => s.fundingSource);
  const qualityTier = useOpenRouterStore((s) => s.qualityTier);
  const hasKey = useOpenRouterStore((s) => s.hasKey);
  const hasByokKey = useOpenRouterStore((s) => s.hasByokKey);
  const hasCreditKey = useOpenRouterStore((s) => s.hasCreditKey);
  const walletMeta = useOpenRouterStore((s) => s.walletMeta);
  const keyStatus = useOpenRouterStore((s) => s.keyStatus);
  const routingMode = useOpenRouterStore((s) => s.routingMode);
  const features = useOpenRouterStore((s) => s.features);
  const embeddingModel = useOpenRouterStore((s) => s.embeddingModel);
  const rerankerModel = useOpenRouterStore((s) => s.rerankerModel);
  const canonicalModel = useOpenRouterStore((s) => s.canonicalModel);
  const transcriptionModel = useOpenRouterStore((s) => s.transcriptionModel);
  const visionModel = useOpenRouterStore((s) => s.visionModel);
  const zeroDataRetention = useOpenRouterStore((s) => s.zeroDataRetention);
  const monthlyBudgetUsd = useOpenRouterStore((s) => s.monthlyBudgetUsd);
  const creditsExhausted = useOpenRouterStore((s) => s.creditsExhausted);
  const lastError = useOpenRouterStore((s) => s.lastError);
  const usage = useOpenRouterStore((s) => s.usage);
  const saveApiKey = useOpenRouterStore((s) => s.saveApiKey);
  const clearApiKey = useOpenRouterStore((s) => s.clearApiKey);
  const clearProvisionedWallet = useOpenRouterStore((s) => s.clearProvisionedWallet);
  const setFundingSource = useOpenRouterStore((s) => s.setFundingSource);
  const applyQualityTier = useOpenRouterStore((s) => s.applyQualityTier);
  const setRoutingMode = useOpenRouterStore((s) => s.setRoutingMode);
  const setFeature = useOpenRouterStore((s) => s.setFeature);
  const setEmbeddingModel = useOpenRouterStore((s) => s.setEmbeddingModel);
  const setRerankerModel = useOpenRouterStore((s) => s.setRerankerModel);
  const setCanonicalModel = useOpenRouterStore((s) => s.setCanonicalModel);
  const setTranscriptionModel = useOpenRouterStore((s) => s.setTranscriptionModel);
  const setVisionModel = useOpenRouterStore((s) => s.setVisionModel);
  const setZeroDataRetention = useOpenRouterStore((s) => s.setZeroDataRetention);
  const setMonthlyBudgetUsd = useOpenRouterStore((s) => s.setMonthlyBudgetUsd);
  const resetUsageLog = useOpenRouterStore((s) => s.resetUsageLog);

  const reembedRunning = useReembedStore((s) => s.running);
  const reembedCompleted = useReembedStore((s) => s.completed);
  const reembedTotal = useReembedStore((s) => s.total);
  const reembedPaused = useReembedStore((s) => s.paused);
  const reembedScopeLabel = useReembedStore((s) => s.currentScopeLabel);
  const reembedError = useReembedStore((s) => s.error);
  const pauseReembed = useReembedStore((s) => s.pauseReembed);
  const startReembed = useReembedStore((s) => s.startReembed);
  const reembed = useMemo(
    () => ({
      running: reembedRunning,
      completed: reembedCompleted,
      total: reembedTotal,
      paused: reembedPaused,
      currentScopeLabel: reembedScopeLabel,
      error: reembedError,
      pauseReembed,
      startReembed,
    }),
    [
      reembedRunning,
      reembedCompleted,
      reembedTotal,
      reembedPaused,
      reembedScopeLabel,
      reembedError,
      pauseReembed,
      startReembed,
    ]
  );
  const developerOptionsEnabled = useSettingsStore((s) => s.developerOptionsEnabled);

  const [keyDraft, setKeyDraft] = useState('');
  const [editingKey, setEditingKey] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupTab, setSetupTab] = useState<'credits' | 'byok'>('credits');
  const [keyManageOpen, setKeyManageOpen] = useState(false);
  const [modelsCustomizeOpen, setModelsCustomizeOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [creditsModalVisible, setCreditsModalVisible] = useState(false);
  const [recoveryModal, setRecoveryModal] = useState<{
    visible: boolean;
    mode: 'save' | 'restore';
    recoveryPass?: string | null;
    creditsSummary?: number | null;
  }>({ visible: false, mode: 'restore' });

  const isCreditsMode = fundingSource === 'resonance_credits';
  const remainingCredits =
    isCreditsMode && keyStatus?.limitRemainingUsd != null
      ? rawUsdToCredits(keyStatus.limitRemainingUsd)
      : null;

  const formatCostDisplay = useCallback(
    (rawUsd: number): string => {
      if (isCreditsMode) {
        if (rawUsd <= 0) return '0 credits';
        return `~${formatCredits(estimateCreditsFromRawUsd(rawUsd))}`;
      }
      return formatUsd(rawUsd);
    },
    [isCreditsMode]
  );

  // Live Model Picker modal state
  const [pickerSlot, setPickerSlot] = useState<ModelSlot | null>(null);
  const [catalog, setCatalog] = useState<OpenRouterModelCatalogEntry[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogSearch, setCatalogSearch] = useState('');
  const [customModelDraft, setCustomModelDraft] = useState('');

  // Re-embed Library modal state
  const [reembedVisible, setReembedVisible] = useState(false);
  const [reembedPlan, setReembedPlan] = useState<ReembedPlanEstimate | null>(null);
  const [reembedPlanLoading, setReembedPlanLoading] = useState(false);
  const [selectedScopes, setSelectedScopes] = useState<ReembedScopeKey[]>([
    'bible',
    'church',
    'personal',
    'journal',
    'highlights',
  ]);

  // Storage Manager modal state
  const [storageVisible, setStorageVisible] = useState(false);
  const [vectorStats, setVectorStats] = useState<StoredVectorModelStats[]>([]);
  const [diaryStats, setDiaryStats] = useState<DiaryStorageStats | null>(null);

  const isVoyage4 = isVoyage4SharedSpace(embeddingModel);
  const budgetWarn = isMonthlyBudgetExceeded();

  const handleSaveKey = useCallback(async () => {
    const trimmed = keyDraft.trim();
    if (!trimmed) return;
    setVerifying(true);
    try {
      await saveApiKey(trimmed);
      const status = await verifyOpenRouterKey(trimmed);
      if (status.valid) {
        setKeyDraft('');
        setEditingKey(false);
        clearLibraryVectors();
        clearHighlightVectors();
        void useDiaryMediaStore.getState().processPendingMediaQueue();
      }
    } finally {
      setVerifying(false);
    }
  }, [keyDraft, saveApiKey]);

  const handleRefreshKey = useCallback(async () => {
    setVerifying(true);
    try {
      await verifyOpenRouterKey();
    } finally {
      setVerifying(false);
    }
  }, []);

  const handleRemoveKey = useCallback(() => {
    Alert.alert(
      'Remove OpenRouter key?',
      'Resonance will return to 100% on-device mode. Your local diary media, transcripts, and embeddings stay safely on your phone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove key',
          style: 'destructive',
          onPress: () => {
            void clearApiKey().then(() => {
              clearLibraryVectors();
              clearHighlightVectors();
            });
          },
        },
      ]
    );
  }, [clearApiKey]);

  const openModelPicker = useCallback(async (slot: ModelSlot) => {
    setPickerSlot(slot);
    setCatalogSearch('');
    setCustomModelDraft('');
    setCatalogLoading(true);
    try {
      const list = await fetchOpenRouterCatalog(slot);
      setCatalog(list);
    } finally {
      setCatalogLoading(false);
    }
  }, []);

  const openReembedSheet = useCallback(async (modelId: string) => {
    setReembedVisible(true);
    setReembedPlanLoading(true);
    try {
      const plan = await estimateReembedPlan(modelId);
      if (mountedRef.current) setReembedPlan(plan);
    } finally {
      if (mountedRef.current) setReembedPlanLoading(false);
    }
  }, []);

  useEffect(() => {
    if (reembedTrigger?.nonce) {
      void openReembedSheet(reembedTrigger.modelId || embeddingModel);
    }
  }, [reembedTrigger, embeddingModel, openReembedSheet]);

  const handlePickModel = useCallback(
    (modelId: string) => {
      const slot = pickerSlot;
      if (!slot) return;
      const cleaned = modelId.trim();
      if (!cleaned) return;
      setPickerSlot(null);

      if (slot === 'embedding') {
        setEmbeddingModel(cleaned);
        clearLibraryVectors();
        clearHighlightVectors();
        if (!isVoyage4SharedSpace(cleaned)) {
          void openReembedSheet(cleaned);
        }
      } else if (slot === 'reranker') {
        setRerankerModel(cleaned);
      } else if (slot === 'canonical') {
        setCanonicalModel(cleaned);
      } else if (slot === 'transcription') {
        setTranscriptionModel(cleaned);
      } else if (slot === 'vision') {
        setVisionModel(cleaned);
      }
    },
    [
      pickerSlot,
      setEmbeddingModel,
      setRerankerModel,
      setCanonicalModel,
      setTranscriptionModel,
      setVisionModel,
      openReembedSheet,
    ]
  );

  const handleSelectPreset = useCallback(
    (tierId: CloudPresetId) => {
      const preset = CLOUD_QUALITY_PRESETS.find((p) => p.id === tierId);
      if (!preset) return;
      applyQualityTier(tierId);
      clearLibraryVectors();
      clearHighlightVectors();
      if (preset.requiresLibraryReembed) {
        void openReembedSheet(preset.models.embedding);
      }
    },
    [applyQualityTier, openReembedSheet]
  );

  const handleDisconnectCredits = useCallback(() => {
    Alert.alert(
      'Disconnect Resonance Credits?',
      'Make sure you have saved your Recovery Pass before disconnecting. Your local journal, highlights, and media stay safely on your phone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Disconnect',
          style: 'destructive',
          onPress: () => {
            void clearProvisionedWallet().then(() => {
              clearLibraryVectors();
              clearHighlightVectors();
            });
          },
        },
      ]
    );
  }, [clearProvisionedWallet]);

  const openStorageManager = useCallback(async () => {
    setStorageVisible(true);
    const [vecs, diary] = await Promise.all([
      listStoredVectorModels(),
      getDiaryStorageStats(),
    ]);
    setVectorStats(vecs);
    setDiaryStats(diary);
  }, []);

  const handleDeleteModelVectors = useCallback(
    (modelId: string) => {
      Alert.alert(
        'Clear stored vectors?',
        `Delete all cached SQLite vectors for "${modelId}"? Default .rvec files on disk are untouched and you can re-embed anytime.`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Delete',
            style: 'destructive',
            onPress: () => {
              void deleteVectorsForModel(modelId).then(async () => {
                setVectorStats(await listStoredVectorModels());
              });
            },
          },
        ]
      );
    },
    []
  );

  const filteredCatalog = useMemo(() => {
    if (pickerSlot === null) return EMPTY_CATALOG;
    const q = catalogSearch.trim().toLowerCase();
    if (!q) return catalog.slice(0, 60);
    return catalog
      .filter(
        (m) =>
          m.id.toLowerCase().includes(q) ||
          m.name.toLowerCase().includes(q) ||
          (m.description ?? '').toLowerCase().includes(q)
      )
      .slice(0, 60);
  }, [pickerSlot, catalog, catalogSearch]);

  const toggleScope = useCallback((scope: ReembedScopeKey) => {
    setSelectedScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]
    );
  }, []);

  // Refresh re-embed plan counts after completion
  useEffect(() => {
    if (!reembedVisible || reembed.running) return;
    let cancelled = false;
    void estimateReembedPlan(embeddingModel).then((plan) => {
      if (!cancelled) setReembedPlan(plan);
    });
    return () => {
      cancelled = true;
    };
  }, [reembedVisible, reembed.running, embeddingModel]);

  const selectedPlanSummary = useMemo(() => {
    if (!reembedVisible || !reembedPlan) return { items: 0, tokens: 0, cost: 0 };
    const chosen = reembedPlan.scopes.filter((s) => selectedScopes.includes(s.scope));
    return {
      items: chosen.reduce((a, b) => a + b.remainingItems, 0),
      tokens: chosen.reduce((a, b) => a + b.estimatedTokens, 0),
      cost: chosen.reduce((a, b) => a + b.estimatedCostUsd, 0),
    };
  }, [reembedVisible, reembedPlan, selectedScopes]);

  const enabledFeaturesCount = Object.values(features).filter(Boolean).length;

  return (
    <View style={styles.wrapper}>
      <Text style={styles.sectionTitle}>Resonance Cloud</Text>

      <View style={styles.card}>
        {/* A. No cloud source active yet -> quiet expandable row */}
        {!hasKey && !setupOpen ? (
          <Pressable
            onPress={() => setSetupOpen(true)}
            style={styles.actionRow}
            accessibilityRole="button"
          >
            <View style={{ flex: 1, paddingRight: spacing.sm }}>
              <Text style={styles.label}>Resonance Cloud (optional)</Text>
              <Text style={styles.hint}>
                {developerOptionsEnabled
                  ? 'Prepaid credit packs or OpenRouter key · Voice, photos, OCR & deeper echoes'
                  : 'Prepaid credit packs · Deeper echoes, voice notes, photos & videos'}
              </Text>
            </View>
            <Feather name="chevron-down" size={16} color={colors.textTertiary} />
          </Pressable>
        ) : !hasKey || editingKey ? (
          <View style={styles.block}>
            <View style={styles.keyHeaderRow}>
              <Text style={styles.label}>
                {editingKey
                  ? 'Update OpenRouter Key'
                  : developerOptionsEnabled
                    ? 'Choose Cloud Option'
                    : 'Resonance Cloud Credits'}
              </Text>
              {!hasKey ? (
                <Pressable onPress={() => setSetupOpen(false)} hitSlop={8}>
                  <Feather name="chevron-up" size={16} color={colors.textTertiary} />
                </Pressable>
              ) : null}
            </View>

            {!editingKey ? (
              <>
                <Text style={styles.hint}>
                  Local-first by default. Zero ads, no account required, and zero journal data
                  stored on Resonance servers.
                </Text>
                {developerOptionsEnabled ? (
                  <View style={styles.pillGroup}>
                    <Pressable
                      onPress={() => setSetupTab('credits')}
                      style={[
                        styles.modePill,
                        setupTab === 'credits' && styles.modePillActive,
                      ]}
                    >
                      <Text
                        style={[
                          styles.modePillText,
                          setupTab === 'credits' && styles.modePillTextActive,
                        ]}
                      >
                        Resonance Credits
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => setSetupTab('byok')}
                      style={[
                        styles.modePill,
                        setupTab === 'byok' && styles.modePillActive,
                      ]}
                    >
                      <Text
                        style={[
                          styles.modePillText,
                          setupTab === 'byok' && styles.modePillTextActive,
                        ]}
                      >
                        Bring Your Own Key
                      </Text>
                    </Pressable>
                  </View>
                ) : null}
              </>
            ) : null}

            {!editingKey && (!developerOptionsEnabled || setupTab === 'credits') ? (
              <View style={styles.creditsPreviewWrap}>
                <Text style={styles.hint}>
                  Prepaid credit packs — no subscription, no API keys to configure. Your writing
                  and media go directly from your phone to zero-data-retention providers.
                </Text>
                <View style={styles.packList}>
                  {CREDIT_PACK_CATALOG.map((pack) => (
                    <Pressable
                      key={pack.id}
                      onPress={() => setCreditsModalVisible(true)}
                      style={styles.packCard}
                    >
                      <View style={styles.packTopRow}>
                        <View style={{ flex: 1 }}>
                          <View style={styles.packTitleRow}>
                            <Text style={styles.label}>
                              {pack.credits.toLocaleString()} Credits
                            </Text>
                            {pack.badge ? (
                              <View style={styles.badge}>
                                <Text style={styles.badgeText}>{pack.badge}</Text>
                              </View>
                            ) : null}
                          </View>
                          <Text style={styles.hint}>{pack.approxUsageSummary}</Text>
                        </View>
                        <Text style={styles.packPrice}>{pack.fallbackDisplayPrice}</Text>
                      </View>
                    </Pressable>
                  ))}
                </View>
                <View style={[styles.btnRow, { flexWrap: 'wrap' }]}>
                  <Pressable
                    onPress={() => setCreditsModalVisible(true)}
                    style={styles.primaryBtn}
                  >
                    <Text style={styles.primaryBtnText}>Buy Credit Pack</Text>
                  </Pressable>
                  <Pressable
                    onPress={() =>
                      setRecoveryModal({ visible: true, mode: 'restore' })
                    }
                    style={styles.ghostBtn}
                  >
                    <Text style={styles.ghostBtnText}>Restore Pass</Text>
                  </Pressable>
                </View>
              </View>
            ) : (
              <>
                <Text style={styles.hint}>
                  Encrypted in Android Keystore / iOS Keychain. Zero Data Retention is on by
                  default.
                </Text>
                <TextInput
                  value={keyDraft}
                  onChangeText={setKeyDraft}
                  placeholder="sk-or-v1-..."
                  placeholderTextColor={colors.textTertiary}
                  autoCapitalize="none"
                  autoCorrect={false}
                  secureTextEntry
                  style={styles.input}
                />
                <View style={styles.btnRow}>
                  <Pressable
                    onPress={() => void handleSaveKey()}
                    disabled={verifying || !keyDraft.trim()}
                    style={[
                      styles.primaryBtn,
                      (!keyDraft.trim() || verifying) && styles.btnDisabled,
                    ]}
                  >
                    {verifying ? (
                      <ActivityIndicator size="small" color="#fff" />
                    ) : (
                      <Text style={styles.primaryBtnText}>Save &amp; Verify Key</Text>
                    )}
                  </Pressable>
                  {editingKey ? (
                    <Pressable
                      onPress={() => {
                        setEditingKey(false);
                        setKeyDraft('');
                      }}
                      style={styles.ghostBtn}
                    >
                      <Text style={styles.ghostBtnText}>Cancel</Text>
                    </Pressable>
                  ) : (
                    <Pressable
                      onPress={() => void Linking.openURL('https://openrouter.ai/keys')}
                      style={styles.ghostBtn}
                    >
                      <Text style={styles.ghostBtnText}>Get a key ↗</Text>
                    </Pressable>
                  )}
                </View>
              </>
            )}
          </View>
        ) : (
          <>
            {/* 1. Funding & Balance Status Row (expandable for management) */}
            <Pressable
              onPress={() => setKeyManageOpen((v) => !v)}
              style={styles.actionRow}
            >
              <View style={styles.keyStatusLeft}>
                <View
                  style={[
                    styles.statusDot,
                    {
                      backgroundColor: creditsExhausted
                        ? '#a85c5c'
                        : routingMode === 'local_only'
                          ? '#b7afa1'
                          : keyStatus?.valid === false
                            ? '#a85c5c'
                            : '#4a7c59',
                    },
                  ]}
                />
                <View style={{ flex: 1 }}>
                  <Text style={styles.label} numberOfLines={1}>
                    {creditsExhausted
                      ? isCreditsMode
                        ? 'Resonance Credits empty'
                        : 'Credits exhausted (HTTP 402)'
                      : isCreditsMode
                        ? 'Resonance Cloud Credits'
                        : keyStatus?.valid
                          ? 'OpenRouter Connected (BYOK)'
                          : 'OpenRouter Key Saved (BYOK)'}
                  </Text>
                  <Text style={styles.hint} numberOfLines={1}>
                    {isCreditsMode
                      ? remainingCredits != null
                        ? `${formatCredits(remainingCredits)} remaining${
                            walletMeta?.recoveryPassSaved ? '' : ' · Save Recovery Pass'
                          }`
                        : 'Tap to check remaining credits'
                      : keyStatus?.limitRemainingUsd != null
                        ? `${formatUsd(keyStatus.limitRemainingUsd)} remaining`
                        : routingMode === 'local_only'
                          ? 'Cloud paused · running on-device'
                          : 'Direct device to OpenRouter · Strict ZDR'}
                  </Text>
                </View>
              </View>
              <Feather
                name={keyManageOpen ? 'chevron-up' : 'chevron-down'}
                size={16}
                color={colors.textTertiary}
              />
            </Pressable>

            {keyStatus?.error || lastError ? (
              <View style={{ paddingHorizontal: spacing.md, paddingBottom: spacing.sm }}>
                <Text style={styles.errorText}>{keyStatus?.error ?? lastError}</Text>
              </View>
            ) : null}

            {keyManageOpen ? (
              <View style={[styles.block, { paddingTop: 0 }]}>
                <View style={[styles.btnRow, { flexWrap: 'wrap' }]}>
                  {isCreditsMode ? (
                    <Pressable
                      onPress={() => setCreditsModalVisible(true)}
                      style={styles.primaryBtn}
                    >
                      <Text style={styles.primaryBtnText}>Top Up</Text>
                    </Pressable>
                  ) : null}
                  <Pressable
                    onPress={() => void handleRefreshKey()}
                    style={styles.ghostBtn}
                  >
                    <Text style={styles.ghostBtnText}>
                      {verifying ? 'Checking…' : 'Check balance'}
                    </Text>
                  </Pressable>
                  {isCreditsMode ? (
                    <>
                      <Pressable
                        onPress={() =>
                          setRecoveryModal({ visible: true, mode: 'restore' })
                        }
                        style={styles.ghostBtn}
                      >
                        <Text style={styles.ghostBtnText}>Restore Pass</Text>
                      </Pressable>
                      {hasByokKey ? (
                        <Pressable
                          onPress={() => {
                            setFundingSource('byok');
                            clearLibraryVectors();
                            clearHighlightVectors();
                          }}
                          style={styles.ghostBtn}
                        >
                          <Text style={styles.ghostBtnText}>Switch to BYOK</Text>
                        </Pressable>
                      ) : null}
                      <Pressable
                        onPress={handleDisconnectCredits}
                        style={styles.dangerGhostBtn}
                      >
                        <Text style={styles.dangerGhostText}>Disconnect</Text>
                      </Pressable>
                    </>
                  ) : (
                    <>
                      {hasCreditKey ? (
                        <Pressable
                          onPress={() => {
                            setFundingSource('resonance_credits');
                            clearLibraryVectors();
                            clearHighlightVectors();
                          }}
                          style={styles.ghostBtn}
                        >
                          <Text style={styles.ghostBtnText}>Use Credits</Text>
                        </Pressable>
                      ) : (
                        <Pressable
                          onPress={() => setCreditsModalVisible(true)}
                          style={styles.ghostBtn}
                        >
                          <Text style={styles.ghostBtnText}>Buy Credits</Text>
                        </Pressable>
                      )}
                      <Pressable
                        onPress={() => {
                          setKeyDraft('');
                          setEditingKey(true);
                        }}
                        style={styles.ghostBtn}
                      >
                        <Text style={styles.ghostBtnText}>Change key</Text>
                      </Pressable>
                      <Pressable onPress={handleRemoveKey} style={styles.dangerGhostBtn}>
                        <Text style={styles.dangerGhostText}>Remove</Text>
                      </Pressable>
                    </>
                  )}
                </View>
              </View>
            ) : null}

            <View style={styles.divider} />

            {/* 2. Simple Offline vs. Cloud Switch & Quality Tier (Light / Balanced / Deep) */}
            <View style={styles.block}>
              <View style={styles.keyHeaderRow}>
                <Text style={styles.label}>Mode</Text>
                {routingMode === 'local_only' ? (
                  <View style={styles.badge}>
                    <Text style={styles.badgeText}>Offline</Text>
                  </View>
                ) : qualityTier === 'custom' && developerOptionsEnabled ? (
                  <View style={styles.badge}>
                    <Text style={styles.badgeText}>Custom</Text>
                  </View>
                ) : null}
              </View>
              <View style={styles.pillGroup}>
                <Pressable
                  onPress={() => {
                    if (routingMode !== 'local_only') {
                      setRoutingMode('local_only');
                      clearLibraryVectors();
                      clearHighlightVectors();
                    }
                  }}
                  style={[
                    styles.modePill,
                    routingMode === 'local_only' && styles.modePillActive,
                  ]}
                  accessibilityRole="button"
                >
                  <Text
                    style={[
                      styles.modePillText,
                      routingMode === 'local_only' && styles.modePillTextActive,
                    ]}
                  >
                    Offline (On-Device)
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    if (routingMode === 'local_only') {
                      setRoutingMode('cloud_with_fallback');
                      clearLibraryVectors();
                      clearHighlightVectors();
                    }
                  }}
                  style={[
                    styles.modePill,
                    routingMode !== 'local_only' && styles.modePillActive,
                  ]}
                  accessibilityRole="button"
                >
                  <Text
                    style={[
                      styles.modePillText,
                      routingMode !== 'local_only' && styles.modePillTextActive,
                    ]}
                  >
                    Resonance Cloud
                  </Text>
                </Pressable>
              </View>

              {routingMode !== 'local_only' ? (
                <>
                  <Text style={[styles.label, { marginTop: spacing.xs }]}>
                    Cloud Quality &amp; Spend
                  </Text>
                  <Text style={styles.hint}>
                    Choose how deeply Resonance searches when online. Automatically falls back to
                    your device when offline.
                  </Text>

                  <View style={styles.presetList}>
                    {CLOUD_QUALITY_PRESETS.map((preset) => {
                      const selected =
                        routingMode === 'cloud_with_fallback' && qualityTier === preset.id;
                      return (
                        <Pressable
                          key={preset.id}
                          onPress={() => handleSelectPreset(preset.id)}
                          style={[
                            styles.presetCard,
                            selected && styles.presetCardSelected,
                          ]}
                          accessibilityRole="button"
                        >
                          <View style={styles.presetTopRow}>
                            <View style={styles.presetTitleWrap}>
                              <View
                                style={[
                                  styles.presetRadio,
                                  selected && styles.presetRadioSelected,
                                ]}
                              >
                                {selected ? <View style={styles.presetRadioDot} /> : null}
                              </View>
                              <Text style={styles.presetTitle}>{preset.label}</Text>
                              {preset.badge ? (
                                <View style={styles.badge}>
                                  <Text style={styles.badgeText}>{preset.badge}</Text>
                                </View>
                              ) : null}
                            </View>
                          </View>
                          <Text style={styles.presetDesc}>{preset.tagline}</Text>
                          <View style={styles.presetMetaRow}>
                            <Text style={styles.presetMetaText}>
                              {preset.approxCreditsPerEntry}
                            </Text>
                            <Text style={styles.presetMetaDivider}>·</Text>
                            <Text style={styles.presetMetaText}>Instant · no re-index</Text>
                          </View>
                        </Pressable>
                      );
                    })}
                  </View>
                </>
              ) : (
                <Text style={styles.hint}>
                  Cloud is paused. Echoes run strictly on your device until you switch back to
                  Resonance Cloud.
                </Text>
              )}
            </View>

            {/* 3. Developer Options Drawers: Individual Models, Routing & Internal Flags */}
            {developerOptionsEnabled && routingMode !== 'local_only' ? (
              <>
                <View style={styles.divider} />

                <Pressable
                  onPress={() => setModelsCustomizeOpen((v) => !v)}
                  style={styles.actionRow}
                >
                  <View style={{ flex: 1, paddingRight: spacing.sm }}>
                    <Text style={styles.label}>Customize individual models &amp; routing</Text>
                    <Text style={styles.hint} numberOfLines={1}>
                      {formatShortModelName(embeddingModel)} ·{' '}
                      {formatShortModelName(rerankerModel)}
                      {routingMode === 'hybrid_books_only' ? ' · Hybrid (Books)' : ''}
                    </Text>
                  </View>
                  <Feather
                    name={modelsCustomizeOpen ? 'chevron-up' : 'chevron-down'}
                    size={16}
                    color={colors.textTertiary}
                  />
                </Pressable>

                {modelsCustomizeOpen ? (
                  <View style={styles.advancedDrawer}>
                    <View style={styles.divider} />
                    <View style={styles.block}>
                      <Text style={styles.label}>Routing Mode</Text>
                      <View style={styles.pillGroup}>
                        {(
                          [
                            { id: 'local_only', label: 'On-Device' },
                            { id: 'cloud_with_fallback', label: 'Full Cloud' },
                            { id: 'hybrid_books_only', label: 'Hybrid (Books)' },
                          ] as Array<{ id: OpenRouterRoutingMode; label: string }>
                        ).map((opt) => {
                          const disabled = opt.id === 'hybrid_books_only' && !isVoyage4;
                          const active = routingMode === opt.id;
                          return (
                            <Pressable
                              key={opt.id}
                              disabled={disabled}
                              onPress={() => {
                                setRoutingMode(opt.id);
                                clearLibraryVectors();
                                clearHighlightVectors();
                              }}
                              style={[
                                styles.modePill,
                                active && styles.modePillActive,
                                disabled && styles.btnDisabled,
                              ]}
                            >
                              <Text
                                style={[
                                  styles.modePillText,
                                  active && styles.modePillTextActive,
                                ]}
                              >
                                {opt.label}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                      <Text style={styles.hint}>
                        {routingMode === 'hybrid_books_only'
                          ? 'Books & PDF OCR run in the cloud; Journal stays strictly local.'
                          : 'Everything runs in the cloud with automatic on-device fallback if offline.'}
                      </Text>
                    </View>

                    <View style={styles.divider} />
                    <View style={styles.block}>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: spacing.xs }}>
                        <Text style={styles.label}>Vector space</Text>
                        <Text style={[styles.hint, { flexShrink: 1 }]}>Single space · Zero re-embed</Text>
                      </View>
                      <Text style={styles.hint}>
                        Local Voyage-4-Nano 512d for all Scripture, library &amp; diary candidate recall.
                        Text echoes route via DeepSeek Flash F3; photos, videos &amp; voice route via Gemini Decision 2.
                      </Text>
                    </View>

                    <View style={styles.divider} />
                    <ModelPickerRow
                      label="Canonical Echoes model"
                      value={canonicalModel}
                      onPress={() => void openModelPicker('canonical')}
                    />
                    <View style={styles.divider} />
                    <ModelPickerRow
                      label="Reranker model"
                      value={rerankerModel}
                      onPress={() => void openModelPicker('reranker')}
                    />
                    {routingMode === 'cloud_with_fallback' ? (
                      <>
                        <View style={styles.divider} />
                        <ModelPickerRow
                          label="Voice transcription"
                          value={transcriptionModel}
                          onPress={() => void openModelPicker('transcription')}
                        />
                        <View style={styles.divider} />
                        <ModelPickerRow
                          label="Vision / Video / OCR"
                          value={visionModel}
                          onPress={() => void openModelPicker('vision')}
                        />
                      </>
                    ) : null}
                  </View>
                ) : null}

                <View style={styles.divider} />

                {/* 4. Collapsible Features, Privacy & Spend Drawer */}
                <Pressable
                  onPress={() => setAdvancedOpen((v) => !v)}
                  style={styles.actionRow}
                >
                  <View style={{ flex: 1, minWidth: 0, paddingRight: spacing.sm }}>
                    <Text style={styles.label}>Features, Privacy &amp; Spend</Text>
                    <Text style={[styles.hint, budgetWarn && styles.errorText]}>
                      {enabledFeaturesCount}/{Object.keys(features).length} features · ZDR{' '}
                      {zeroDataRetention ? 'strict' : 'off'} ·{' '}
                      {isCreditsMode
                        ? `${formatCredits(rawUsdToCredits(usage.monthCostUsd), { compact: true })}/mo`
                        : `${formatUsd(usage.monthCostUsd)}/mo`}
                    </Text>
                  </View>
                  <Feather
                    name={advancedOpen ? 'chevron-up' : 'chevron-down'}
                    size={16}
                    color={colors.textTertiary}
                  />
                </Pressable>

                {advancedOpen ? (
                  <View style={styles.advancedDrawer}>
                    <View style={styles.divider} />
                    <ToggleLine
                      label="Direct Canonical Recall"
                      hint="One fast ZDR call resolves conceptually resonant Scripture & installed classic works verbatim against your local library (zero AI prose)."
                      value={features.canonicalRecall}
                      onChange={(v) => setFeature('canonicalRecall', v)}
                    />
                    <View style={styles.divider} />
                    <ToggleLine
                      label="Cloud Embeddings"
                      hint="Use cloud embeddings for books, journal, highlights & search."
                      value={features.embeddings}
                      onChange={(v) => {
                        setFeature('embeddings', v);
                        clearLibraryVectors();
                        clearHighlightVectors();
                      }}
                    />
                    <View style={styles.divider} />
                    <ToggleLine
                      label="Cloud Neural Reranking"
                      hint="Rerank top echoes in the cloud without the 583 MB local model."
                      value={features.reranking}
                      onChange={(v) => setFeature('reranking', v)}
                    />
                    <View style={styles.divider} />
                    <ToggleLine
                      label="Essence Query Translation"
                      hint="Fallback query distillation when Canonical Recall is off — distills hidden timeless themes (never shown as text)."
                      value={features.essenceSearch}
                      onChange={(v) => setFeature('essenceSearch', v)}
                    />
                    <View style={styles.divider} />
                    <ToggleLine
                      label="ID-Only Librarian Selection"
                      hint="Fallback candidate selector when Canonical Recall is off — returns only real passage IDs (zero generated prose)."
                      value={features.librarianSelection}
                      onChange={(v) => setFeature('librarianSelection', v)}
                    />
                    <View style={styles.divider} />
                    <ToggleLine
                      label="Voice Diary & Transcription"
                      hint={
                        routingMode === 'cloud_with_fallback'
                          ? 'Show Voice capture in Journal with cloud speech-to-text.'
                          : 'Switch to Full Cloud to unlock in Journal.'
                      }
                      value={features.voice}
                      onChange={(v) => setFeature('voice', v)}
                    />
                    <View style={styles.divider} />
                    <ToggleLine
                      label="Photos & Videos (Life Diary)"
                      hint={
                        routingMode === 'cloud_with_fallback'
                          ? 'Show Photo & Video capture, People tags, OCR & Memories.'
                          : 'Switch to Full Cloud to unlock in Journal.'
                      }
                      value={features.photosAndVideos}
                      onChange={(v) => setFeature('photosAndVideos', v)}
                    />
                    <View style={styles.divider} />
                    <ToggleLine
                      label="Scanned PDF OCR"
                      hint="Transcribe image-only PDFs in your Personal Library."
                      value={features.scannedPdfOcr}
                      onChange={(v) => setFeature('scannedPdfOcr', v)}
                    />
                    <View style={styles.divider} />
                    <ToggleLine
                      label="Strict Zero Data Retention (ZDR)"
                      hint="Sends provider.zdr = true & data_collection = 'deny' on every request so prompts are never retained or trained on."
                      value={zeroDataRetention}
                      onChange={setZeroDataRetention}
                    />
                    <View style={styles.divider} />
                    <View style={styles.block}>
                      <Text style={styles.label}>
                        {isCreditsMode ? 'Usage log' : 'Monthly spend alert'}
                      </Text>
                      {!isCreditsMode ? (
                        <View style={styles.pillGroup}>
                          {BUDGET_PRESETS.map((p) => {
                            const active = monthlyBudgetUsd === p.value;
                            return (
                              <Pressable
                                key={p.label}
                                onPress={() => setMonthlyBudgetUsd(p.value)}
                                style={[styles.budgetPill, active && styles.modePillActive]}
                              >
                                <Text
                                  style={[
                                    styles.modePillText,
                                    active && styles.modePillTextActive,
                                  ]}
                                >
                                  {p.label}
                                </Text>
                              </Pressable>
                            );
                          })}
                        </View>
                      ) : null}
                      <View style={styles.usageRow}>
                        <Text
                          style={[
                            styles.hint,
                            { flex: 1, minWidth: 0 },
                            budgetWarn && styles.errorText,
                          ]}
                        >
                          {isCreditsMode
                            ? `Month: ~${formatCredits(rawUsdToCredits(usage.monthCostUsd), { compact: true })} · Lifetime: ~${formatCredits(rawUsdToCredits(usage.totalCostUsd), { compact: true })} (${usage.requestCount} calls)`
                            : `Month: ${formatUsd(usage.monthCostUsd)} · Lifetime: ${formatUsd(usage.totalCostUsd)} (${usage.requestCount} calls)`}
                        </Text>
                        {usage.requestCount > 0 ? (
                          <Pressable
                            onPress={() => void resetUsageLog()}
                            hitSlop={8}
                            style={{ flexShrink: 0 }}
                          >
                            <Text style={styles.linkText}>Reset</Text>
                          </Pressable>
                        ) : null}
                      </View>
                    </View>
                    <View style={styles.divider} />
                    <Pressable
                      onPress={() => void openStorageManager()}
                      style={styles.actionRow}
                    >
                      <Text style={styles.actionLabel}>Manage diary media &amp; vector storage</Text>
                      <Feather name="chevron-right" size={16} color={colors.textTertiary} />
                    </Pressable>
                  </View>
                ) : null}
              </>
            ) : null}
          </>
        )}
      </View>

      {/* ── Live Model Picker Modal ─────────────────────────────────────── */}
      {pickerSlot !== null ? (
        <Modal
          visible
          animationType={reducedMotion ? 'none' : 'slide'}
          presentationStyle="pageSheet"
          onRequestClose={() => setPickerSlot(null)}
        >
          <View
            style={[
              styles.modalScreen,
              { paddingTop: Platform.OS === 'android' ? insets.top : 0 },
            ]}
          >
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle} numberOfLines={2}>
                Choose{' '}
                {pickerSlot === 'embedding'
                  ? 'Embedding'
                  : pickerSlot === 'canonical'
                    ? 'Canonical Echoes'
                    : pickerSlot === 'reranker'
                      ? 'Reranker'
                      : pickerSlot === 'transcription'
                        ? 'Transcription'
                        : 'Vision & Video'}{' '}
                Model
              </Text>
              <Pressable
                onPress={() => setPickerSlot(null)}
                hitSlop={8}
                style={({ pressed }) => [styles.modalCloseBtn, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel="Close model picker"
              >
                <Feather name="x" size={20} color={colors.textPrimary} />
              </Pressable>
            </View>

            <View style={styles.modalSearchWrap}>
              {pickerSlot === 'embedding' ? (
                <Text style={styles.pickerGuideNote}>
                  Gemini Embedding 2 (Default · 1024d) unifies journal entries, raw photos, voice
                  notes, highlights, Scripture, and books in one top-performing space — while keeping
                  your on-device Voyage-4-Nano vectors as automatic offline redundancy. Choose Voyage
                  4 Large for zero re-embedding, or Qwen3 Embedding 8B for ultra-low-cost re-embed.
                </Text>
              ) : null}
              <TextInput
                value={catalogSearch}
                onChangeText={setCatalogSearch}
                placeholder="Search live OpenRouter models…"
                placeholderTextColor={colors.placeholder}
                style={styles.input}
                autoCapitalize="none"
                autoCorrect={false}
              />
              <View style={styles.customIdRow}>
                <TextInput
                  value={customModelDraft}
                  onChangeText={setCustomModelDraft}
                  placeholder="Or enter any model ID (e.g. org/model)"
                  placeholderTextColor={colors.placeholder}
                  style={[styles.input, { flex: 1, marginTop: 0 }]}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                <Pressable
                  disabled={!customModelDraft.trim()}
                  onPress={() => handlePickModel(customModelDraft)}
                  style={({ pressed }) => [
                    styles.primaryBtn,
                    !customModelDraft.trim() && styles.btnDisabled,
                    pressed && Boolean(customModelDraft.trim()) && styles.pressed,
                  ]}
                  accessibilityRole="button"
                >
                  <Text style={styles.primaryBtnText}>Use</Text>
                </Pressable>
              </View>
            </View>

            {catalogLoading ? (
              <View style={styles.centerLoader}>
                <ActivityIndicator color={colors.accent} />
                <Text style={styles.hint}>Loading live OpenRouter catalog…</Text>
              </View>
            ) : (
              <ScrollView
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={[
                  styles.modalList,
                  { paddingBottom: Math.max(insets.bottom, spacing.lg) + spacing.md },
                ]}
              >
                {filteredCatalog.map((m) => {
                  const currentId =
                    pickerSlot === 'embedding'
                      ? embeddingModel
                      : pickerSlot === 'canonical'
                        ? canonicalModel
                        : pickerSlot === 'reranker'
                          ? rerankerModel
                          : pickerSlot === 'transcription'
                            ? transcriptionModel
                            : visionModel;
                  const selected = currentId === m.id;
                  return (
                    <Pressable
                      key={m.id}
                      onPress={() => handlePickModel(m.id)}
                      style={({ pressed }) => [
                        styles.modelCard,
                        selected && styles.modelCardSelected,
                        pressed && styles.pressed,
                      ]}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                    >
                      <View style={styles.modelCardTop}>
                        <Text style={styles.modelName} numberOfLines={1}>
                          {m.name}
                        </Text>
                        {m.badge ? (
                          <View style={styles.badge}>
                            <Text style={styles.badgeText}>{m.badge}</Text>
                          </View>
                        ) : null}
                      </View>
                      <Text style={styles.modelId}>{m.id}</Text>
                      {m.description ? (
                        <Text style={styles.modelDesc} numberOfLines={2}>
                          {m.description}
                        </Text>
                      ) : null}
                      <Text style={styles.modelPrice}>
                        {m.promptPricePerMillion > 0
                          ? `$${m.promptPricePerMillion}/M tokens`
                          : 'See OpenRouter pricing'}
                        {m.supportsImageInput ? ' · Image' : ''}
                        {m.supportsVideoInput ? ' · Video' : ''}
                        {m.supportsContextualEmbeddings ? ' · Contextual' : ''}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            )}
          </View>
        </Modal>
      ) : null}

      {/* ── Non-Destructive Re-Embed Library Sheet ─────────────────────── */}
      {reembedVisible ? (
        <Modal
          visible
          animationType={reducedMotion ? 'none' : 'slide'}
          presentationStyle="pageSheet"
          onRequestClose={() => setReembedVisible(false)}
        >
          <View
            style={[
              styles.modalScreen,
              { paddingTop: Platform.OS === 'android' ? insets.top : 0 },
            ]}
          >
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Re-embed Libraries</Text>
              <Pressable
                onPress={() => setReembedVisible(false)}
                hitSlop={8}
                style={({ pressed }) => [styles.modalCloseBtn, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel="Close re-embed modal"
              >
                <Feather name="x" size={20} color={colors.textPrimary} />
              </Pressable>
            </View>

            <ScrollView
              contentContainerStyle={[
                styles.modalList,
                { paddingBottom: Math.max(insets.bottom, spacing.lg) + spacing.md },
              ]}
            >
              <Text style={styles.sectionDesc}>
                Model: <Text style={styles.monoStrong}>{embeddingModel}</Text>
                {'\n'}
                Your on-device Voyage-4-Nano vectors stay intact as automatic offline redundancy
                whenever you are without internet, and you can switch models anytime.
              </Text>

              {reembedPlanLoading || !reembedPlan ? (
                <View style={styles.centerLoader}>
                  <ActivityIndicator color={colors.accent} />
                  <Text style={styles.hint}>Estimating chunks & cost…</Text>
                </View>
              ) : (
                <>
                  {reembedPlan.scopes.map((s) => {
                    const checked = selectedScopes.includes(s.scope);
                    return (
                      <Pressable
                        key={s.scope}
                        onPress={() => toggleScope(s.scope)}
                        disabled={reembed.running}
                        style={({ pressed }) => [
                          styles.scopeRow,
                          checked && styles.scopeRowChecked,
                          pressed && !reembed.running && styles.pressed,
                        ]}
                        accessibilityRole="checkbox"
                        accessibilityState={{ checked }}
                      >
                        <Feather
                          name={checked ? 'check-square' : 'square'}
                          size={18}
                          color={checked ? colors.accent : colors.textTertiary}
                        />
                        <View style={{ flex: 1 }}>
                          <Text style={styles.label}>{s.label}</Text>
                          <Text style={styles.hint}>
                            {s.alreadyEmbedded}/{s.totalItems} done · {s.remainingItems} remaining
                          </Text>
                        </View>
                        <Text style={styles.costCol}>
                          {s.estimatedCostUsd > 0
                            ? `~${formatCredits(estimateCreditsFromRawUsd(s.estimatedCostUsd))} (${formatUsd(s.estimatedCostUsd)})`
                            : '0 cr'}
                        </Text>
                      </Pressable>
                    );
                  })}

                  <View style={styles.estimateBox}>
                    <Text style={styles.label}>
                      Estimated remaining: {selectedPlanSummary.items.toLocaleString()} chunks across{' '}
                      {selectedScopes.length} {selectedScopes.length === 1 ? 'library' : 'libraries'}
                    </Text>
                    <Text style={styles.hint}>
                      ~{Math.round(selectedPlanSummary.tokens / 1000).toLocaleString()}k tokens ·{' '}
                      {selectedPlanSummary.cost > 0
                        ? `~${formatCredits(estimateCreditsFromRawUsd(selectedPlanSummary.cost))} (${formatUsd(selectedPlanSummary.cost)})`
                        : '0 credits ($0.00)'}
                    </Text>
                  </View>

                  {reembed.running || reembed.completed > 0 ? (
                    <View style={styles.progressBox}>
                      <Text style={styles.label}>
                        {reembed.running
                          ? `Embedding ${reembed.currentScopeLabel ?? 'library'}…`
                          : reembed.paused
                            ? 'Paused — resume anytime'
                            : 'Re-embedding complete'}
                      </Text>
                      <View style={styles.progressTrack}>
                        <View
                          style={[
                            styles.progressFill,
                            {
                              width: `${
                                reembed.total > 0
                                  ? Math.min(100, Math.round((reembed.completed / reembed.total) * 100))
                                  : 100
                              }%`,
                            },
                          ]}
                        />
                      </View>
                      <Text style={styles.hint}>
                        {reembed.completed.toLocaleString()} / {reembed.total.toLocaleString()}{' '}
                        chunks
                      </Text>
                    </View>
                  ) : null}

                  {reembed.error ? (
                    <Text style={styles.errorText}>{reembed.error}</Text>
                  ) : null}

                  <View style={styles.btnRow}>
                    {reembed.running ? (
                      <Pressable
                        onPress={() => reembed.pauseReembed()}
                        style={({ pressed }) => [styles.ghostBtn, pressed && styles.pressed]}
                        accessibilityRole="button"
                      >
                        <Text style={styles.ghostBtnText}>Pause</Text>
                      </Pressable>
                    ) : (
                      <Pressable
                        disabled={selectedPlanSummary.items === 0}
                        onPress={() =>
                          void reembed.startReembed(embeddingModel, selectedScopes)
                        }
                        style={({ pressed }) => [
                          styles.primaryBtn,
                          selectedPlanSummary.items === 0 && styles.btnDisabled,
                          pressed && selectedPlanSummary.items > 0 && styles.pressed,
                        ]}
                        accessibilityRole="button"
                      >
                        <Text style={styles.primaryBtnText}>
                          {selectedPlanSummary.items === 0
                            ? 'All selected libraries embedded'
                            : `Start Re-embed (${formatCostDisplay(selectedPlanSummary.cost)})`}
                        </Text>
                      </Pressable>
                    )}
                  </View>
                </>
              )}
            </ScrollView>
          </View>
        </Modal>
      ) : null}

      {/* ── Storage Manager Modal ──────────────────────────────────────── */}
      {storageVisible ? (
        <Modal
          visible
          animationType={reducedMotion ? 'none' : 'slide'}
          presentationStyle="pageSheet"
          onRequestClose={() => setStorageVisible(false)}
        >
          <View
            style={[
              styles.modalScreen,
              { paddingTop: Platform.OS === 'android' ? insets.top : 0 },
            ]}
          >
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Diary & Vector Storage</Text>
              <Pressable
                onPress={() => setStorageVisible(false)}
                hitSlop={8}
                style={({ pressed }) => [styles.modalCloseBtn, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel="Close storage manager"
              >
                <Feather name="x" size={20} color={colors.textPrimary} />
              </Pressable>
            </View>
            <ScrollView
              contentContainerStyle={[
                styles.modalList,
                { paddingBottom: Math.max(insets.bottom, spacing.lg) + spacing.md },
              ]}
            >
              <Text style={styles.sectionTitle}>Local Diary Media</Text>
              <View style={styles.estimateBox}>
                <Text style={styles.label}>
                  {diaryStats ? formatBytes(diaryStats.totalBytes) : '0 KB'} across{' '}
                  {diaryStats?.totalFiles ?? 0} files
                </Text>
                <Text style={styles.hint}>
                  Voice: {diaryStats?.voiceCount ?? 0} · Photos: {diaryStats?.photoCount ?? 0} ·
                  Videos: {diaryStats?.videoCount ?? 0}
                </Text>
              </View>

              <Text style={[styles.sectionTitle, { marginTop: spacing.md }]}>
                Stored Embedding Vector Indexes
              </Text>
              {vectorStats.length === 0 ? (
                <Text style={styles.hint}>No custom SQLite vectors stored yet.</Text>
              ) : (
                vectorStats.map((st) => (
                  <View key={st.modelId} style={styles.storageRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.label}>{st.modelId}</Text>
                      <Text style={styles.hint}>
                        {st.passageVectors} library · {st.journalVectors} diary ·{' '}
                        {st.highlightVectors} highlights ({formatBytes(st.estimatedBytes)})
                      </Text>
                    </View>
                    <Pressable
                      onPress={() => handleDeleteModelVectors(st.modelId)}
                      style={({ pressed }) => [styles.dangerGhostBtn, pressed && styles.pressed]}
                      accessibilityRole="button"
                    >
                      <Text style={styles.dangerGhostText}>Clear</Text>
                    </Pressable>
                  </View>
                ))
              )}
            </ScrollView>
          </View>
        </Modal>
      ) : null}
      <CreditPacksModal
        visible={creditsModalVisible}
        isTopUp={hasCreditKey}
        onClose={() => setCreditsModalVisible(false)}
        onPurchased={(result: PurchaseRedemptionResult) => {
          setCreditsModalVisible(false);
          setSetupOpen(false);
          if (result.recoveryPass) {
            setRecoveryModal({
              visible: true,
              mode: 'save',
              recoveryPass: result.recoveryPass,
              creditsSummary: result.remainingCredits ?? result.creditsGranted,
            });
          } else {
            Alert.alert(
              'Credits added',
              `${formatCredits(result.creditsGranted)} added to your Resonance Cloud balance.`
            );
          }
        }}
        onOpenRecoveryRestore={() =>
          setRecoveryModal({ visible: true, mode: 'restore' })
        }
      />

      <RecoveryPassModal
        visible={recoveryModal.visible}
        mode={recoveryModal.mode}
        recoveryPass={recoveryModal.recoveryPass}
        creditsSummary={recoveryModal.creditsSummary}
        onClose={() => setRecoveryModal((prev) => ({ ...prev, visible: false }))}
      />
    </View>
  );
}

function ToggleLine({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint: string;
  value: boolean;
  onChange: (v: boolean) => void;
}): ReactNode {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  return (
    <Pressable
      onPress={() => onChange(!value)}
      style={({ pressed }) => [styles.toggleRow, pressed && styles.pressed]}
      accessibilityRole="switch"
      accessibilityState={{ checked: value }}
      accessibilityLabel={label}
    >
      <View style={{ flex: 1, paddingRight: spacing.sm }}>
        <Text style={styles.label}>{label}</Text>
        <Text style={styles.hint}>{hint}</Text>
      </View>
      <Switch
        value={value}
        onValueChange={onChange}
        trackColor={{ false: colors.border, true: colors.accent }}
        thumbColor={colors.surface}
      />
    </Pressable>
  );
}

function ModelPickerRow({
  label,
  value,
  badge,
  onPress,
}: {
  label: string;
  value: string;
  badge?: string;
  onPress: () => void;
}): ReactNode {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.actionRow, pressed && styles.pressed]}
      accessibilityRole="button"
    >
      <View style={{ flex: 1, paddingRight: spacing.sm }}>
        <Text style={styles.label}>{label}</Text>
        <Text style={styles.modelId} numberOfLines={1}>
          {value}
        </Text>
      </View>
      {badge ? (
        <View style={[styles.badge, { marginRight: spacing.xs }]}>
          <Text style={styles.badgeText}>{badge}</Text>
        </View>
      ) : null}
      <Feather name="chevron-right" size={16} color={colors.textTertiary} />
    </Pressable>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    wrapper: {
      marginBottom: spacing.xl,
    },
    pressed: {
      opacity: 0.65,
    },
    sectionTitle: {
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 12,
      letterSpacing: 0.9,
      textTransform: 'uppercase',
      color: colors.textTertiary,
      marginBottom: spacing.xs,
    },
    sectionDesc: {
      fontFamily: fontFamilies.sans,
      fontSize: 13,
      lineHeight: 19,
      color: colors.textSecondary,
      marginBottom: spacing.sm,
    },
    card: {
      backgroundColor: colors.surface,
      borderRadius: radii.md,
      borderWidth: 1,
      borderColor: colors.border,
      overflow: 'hidden',
    },
    block: {
      padding: spacing.md,
    },
    divider: {
      height: 1,
      backgroundColor: colors.border,
    },
    label: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 14,
      color: colors.textPrimary,
    },
    hint: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      lineHeight: 17,
      color: colors.textSecondary,
      marginTop: 2,
    },
    errorText: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      color: colors.danger,
      marginTop: 4,
    },
    input: {
      marginTop: spacing.sm,
      backgroundColor: colors.background,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: radii.sm,
      paddingHorizontal: spacing.sm,
      paddingVertical: 10,
      fontFamily: fontFamilies.sans,
      fontSize: 14,
      color: colors.textPrimary,
    },
    btnRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: spacing.sm,
      marginTop: spacing.sm,
    },
    primaryBtn: {
      minHeight: 40,
      backgroundColor: colors.accent,
      paddingHorizontal: spacing.md,
      paddingVertical: 10,
      borderRadius: radii.sm,
      alignItems: 'center',
      justifyContent: 'center',
      maxWidth: '100%',
    },
    primaryBtnText: {
      flexShrink: 1,
      textAlign: 'center',
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13,
      color: colors.surface,
    },
    ghostBtn: {
      minHeight: 38,
      paddingHorizontal: spacing.sm,
      paddingVertical: 9,
      borderRadius: radii.sm,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.background,
      justifyContent: 'center',
    },
    ghostBtnText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13,
      color: colors.textPrimary,
    },
    dangerGhostBtn: {
      minHeight: 38,
      paddingHorizontal: spacing.sm,
      paddingVertical: 9,
      borderRadius: radii.sm,
      borderWidth: 1,
      borderColor: colors.dangerBorder,
      backgroundColor: colors.dangerSoft,
      justifyContent: 'center',
    },
    dangerGhostText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13,
      color: colors.danger,
    },
    btnDisabled: {
      opacity: 0.45,
    },
    keyHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    keyStatusLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      flex: 1,
      minWidth: 0,
    },
    statusDot: {
      width: 8,
      height: 8,
      borderRadius: 4,
    },
    pillGroup: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
      marginTop: spacing.xs,
      marginBottom: 4,
    },
    modePill: {
      minHeight: 34,
      paddingHorizontal: 11,
      paddingVertical: 7,
      borderRadius: radii.sm,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.background,
      justifyContent: 'center',
    },
    budgetPill: {
      minHeight: 34,
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: radii.sm,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.background,
      justifyContent: 'center',
    },
    modePillActive: {
      backgroundColor: colors.accent,
      borderColor: colors.accent,
    },
    modePillText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.textPrimary,
    },
    modePillTextActive: {
      color: colors.surface,
    },
    diaryStatusPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
      marginTop: spacing.xs,
      paddingHorizontal: 10,
      paddingVertical: 8,
      borderRadius: radii.sm,
      borderWidth: 1,
      overflow: 'hidden',
    },
    diaryStatusPillActive: {
      backgroundColor: colors.successSoft,
      borderColor: colors.successBorder,
    },
    diaryStatusPillPaused: {
      backgroundColor: colors.surfaceElevated,
      borderColor: colors.border,
    },
    diaryStatusText: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      lineHeight: 17,
      color: colors.textPrimary,
    },
    toggleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      padding: spacing.md,
    },
    actionRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      minHeight: 48,
      padding: spacing.md,
      gap: spacing.sm,
    },
    actionLabel: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.sansMedium,
      fontSize: 14,
      color: colors.accent,
    },
    advancedDrawer: {
      backgroundColor: colors.background,
    },
    reembedCallout: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginHorizontal: spacing.md,
      marginBottom: spacing.md,
      padding: spacing.sm,
      borderRadius: radii.sm,
      backgroundColor: colors.accentSoft,
      borderWidth: 1,
      borderColor: colors.border,
      overflow: 'hidden',
    },
    reembedCalloutText: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.accent,
    },
    usageRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      marginTop: 6,
    },
    linkText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.accent,
    },
    modalScreen: {
      flex: 1,
      backgroundColor: colors.background,
    },
    modalHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.md,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    modalCloseBtn: {
      width: 40,
      height: 40,
      borderRadius: 20,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    modalTitle: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 20,
      lineHeight: 26,
      color: colors.textPrimary,
    },
    modalSearchWrap: {
      paddingHorizontal: spacing.lg,
      paddingBottom: spacing.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    pickerGuideNote: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      lineHeight: 17,
      color: colors.textSecondary,
      backgroundColor: colors.surfaceElevated,
      borderRadius: radii.sm,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      padding: spacing.sm,
      marginTop: spacing.sm,
    },
    customIdRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      marginTop: spacing.xs,
    },
    centerLoader: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.sm,
      padding: spacing.xl,
    },
    modalList: {
      padding: spacing.lg,
      gap: spacing.sm,
    },
    modelCard: {
      backgroundColor: colors.surface,
      borderRadius: radii.md,
      borderWidth: 1,
      borderColor: colors.border,
      padding: spacing.md,
    },
    modelCardSelected: {
      borderColor: colors.accent,
      backgroundColor: colors.accentSoft,
    },
    modelCardTop: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.xs,
    },
    modelName: {
      flex: 1,
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 14,
      color: colors.textPrimary,
    },
    modelId: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      color: colors.textTertiary,
      marginTop: 2,
    },
    modelDesc: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      color: colors.textSecondary,
      marginTop: 4,
      lineHeight: 17,
    },
    modelPrice: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 11,
      color: colors.accent,
      marginTop: 6,
    },
    badge: {
      backgroundColor: colors.accentSoft,
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: radii.sm,
    },
    badgeText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 11,
      color: colors.accent,
    },
    monoStrong: {
      fontFamily: fontFamilies.sansSemibold,
      color: colors.textPrimary,
    },
    scopeRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      padding: spacing.md,
      borderRadius: radii.md,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    scopeRowChecked: {
      borderColor: colors.accent,
    },
    costCol: {
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 13,
      color: colors.textPrimary,
    },
    estimateBox: {
      padding: spacing.md,
      borderRadius: radii.md,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    progressBox: {
      padding: spacing.md,
      borderRadius: radii.md,
      backgroundColor: colors.accentSoft,
      borderWidth: 1,
      borderColor: colors.border,
      gap: 6,
    },
    progressTrack: {
      height: 6,
      borderRadius: 3,
      backgroundColor: colors.border,
      overflow: 'hidden',
    },
    progressFill: {
      height: 6,
      backgroundColor: colors.accent,
    },
    storageRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      padding: spacing.md,
      borderRadius: radii.md,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    creditsPreviewWrap: {
      marginTop: spacing.xs,
      gap: spacing.sm,
    },
    packList: {
      gap: spacing.xs,
      marginTop: 2,
    },
    packCard: {
      backgroundColor: colors.background,
      borderRadius: radii.sm,
      borderWidth: 1,
      borderColor: colors.border,
      padding: spacing.sm,
    },
    packTopRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    packTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 6,
    },
    packPrice: {
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 14,
      color: colors.textPrimary,
    },
    comingSoonBox: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 8,
      padding: spacing.sm,
      borderRadius: radii.sm,
      backgroundColor: colors.accentSoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    comingSoonText: {
      flex: 1,
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      lineHeight: 17,
      color: colors.textSecondary,
    },
    presetList: {
      gap: spacing.xs,
      marginTop: spacing.sm,
    },
    presetCard: {
      backgroundColor: colors.background,
      borderRadius: radii.sm,
      borderWidth: 1,
      borderColor: colors.border,
      padding: spacing.sm,
      gap: 4,
    },
    presetCardSelected: {
      borderColor: colors.accent,
      backgroundColor: colors.accentSoft,
    },
    presetTopRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.xs,
    },
    presetTitleWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 8,
      flex: 1,
    },
    presetRadio: {
      width: 16,
      height: 16,
      borderRadius: 8,
      borderWidth: 1.5,
      borderColor: colors.textTertiary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    presetRadioSelected: {
      borderColor: colors.accent,
    },
    presetRadioDot: {
      width: 8,
      height: 8,
      borderRadius: 4,
      backgroundColor: colors.accent,
    },
    presetTitle: {
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 14,
      color: colors.textPrimary,
    },
    presetDesc: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      lineHeight: 17,
      color: colors.textSecondary,
      paddingLeft: 24,
    },
    presetMetaRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 6,
      paddingLeft: 24,
      marginTop: 2,
    },
    presetMetaText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 11,
      color: colors.accent,
    },
    presetMetaDivider: {
      fontFamily: fontFamilies.sans,
      fontSize: 11,
      color: colors.textTertiary,
    },
    pauseRow: {
      marginTop: spacing.sm,
      alignItems: 'flex-start',
    },
    pauseBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingVertical: 4,
    },
  });
}
