/**
 * Settings screen — full-screen, 7 sections.
 *
 * Every preference lives on the device. The language is deliberately quiet
 * and reverent: no "AI assistant" voice, no cleverness, no dark patterns.
 *
 * Sections:
 *   1. Embedding Model      — local math that finds echoes in your Library
 *   2. Reflection Model     — optional, opt-in LLM layer (off by default)
 *   3. Reading Preferences  — translation, reading font size, theme
 *   4. Privacy & Data       — export, erase, lock
 *   5. Storage              — local footprint breakdown
 *   6. Accessibility        — text scale, reduced motion (these are live)
 *   7. Licenses & Acknowledgments — a long, discreet list at the bottom
 *
 * (design spec §8.2, implementation plan Task 7.1)
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  fontFamilies,
  layout,
  spacing,
  useThemeColors,
  type ThemeColors,
} from '@resonance/theme';
import { isVoyage4SharedSpace } from '@resonance/core';
import { useSettingsStore } from '../settings/settingsStore';
import { useOfflineEngineStore } from '../packages/offlineEngineManager';
import { usePersonalLibraryStore } from '../personal/personalLibraryService';
import { PersonalLibraryImportModal } from '../components/PersonalLibraryImportModal';
import { LibraryCatalogModal } from '../components/LibraryCatalogModal';
import { EmbeddingProgressCard } from '../components/EmbeddingProgressCard';
import { OpenRouterSettingsSection } from '../components/OpenRouterSettingsSection';
import { BackupSettingsSection } from '../components/BackupSettingsSection';
import { ResonanceEngineOverviewCard } from '../components/ResonanceEngineOverviewCard';
import { PasscodeSetupModal } from '../components/AppLockGate';
import {
  authenticateWithBiometrics,
  clearPasscode,
  getAppLockCapabilities,
  useAppLockStore,
  type AppLockCapabilities,
} from '../security/appLockService';
import {
  getActiveEmbeddingModelId,
  useOpenRouterStore,
} from '../openrouter/openrouterStore';
import { formatShortModelName } from '../openrouter/indexStatusService';
import {
  getStorageInfo,
  clearAllJournalData,
  clearResonanceVectors,
  exportJournalToFile,
  formatBytes,
  type StorageInfo,
} from '../db/queries/settingsQueries';
import {
  Section,
  ToggleRow,
  SegmentedRow,
  ActionRow,
  InfoRow,
  RowDivider,
  QuietNote,
} from './settings/components';
import { LICENSE_GROUPS } from './settings/licenses';

// ── Screen ────────────────────────────────────────────────────────────────

export function SettingsScreen(): ReactNode {
  const colors = useThemeColors();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const insets = useSafeAreaInsets();

  const loaded = useSettingsStore((s) => s.loaded);
  const load = useSettingsStore((s) => s.load);
  const [reembedTrigger, setReembedTrigger] = useState<{
    modelId: string;
    nonce: number;
  } | null>(null);

  // Load persisted settings once the SQLite connection is live.
  useEffect(() => {
    if (!loaded) {
      void load();
    }
  }, [loaded, load]);

  if (!loaded) {
    return (
      <View style={[styles.container, styles.center]}>
        <ActivityIndicator color={colors.accentMuted} />
      </View>
    );
  }

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={[
        styles.content,
        { paddingBottom: spacing.xxl + insets.bottom },
      ]}
      keyboardShouldPersistTaps="handled"
    >
      <OpenRouterSettingsSection reembedTrigger={reembedTrigger} />
      <OfflineEngineSection />
      <PersonalLibrarySection />
      <ReadingPreferencesSection />
      <BackupSettingsSection />
      <PrivacyDataSection />
      <StorageSection />
      <AccessibilitySection />
      <DeveloperOptionsSection
        onOpenReembedSheet={(modelId) =>
          setReembedTrigger({ modelId, nonce: Date.now() })
        }
      />
      <LicensesSection />

      <Text style={styles.footer}>
        Resonance — local-first, zero data stored, ad-free.{'\n'}
        Everything you read and write stays on this device. Optional cloud features connect
        directly to zero-data-retention providers.
      </Text>
    </ScrollView>
  );
}

// ── 1. Offline Resonance Engine (Voyage-4-Nano 512d + Qwen3-Reranker-0.6B) ──

function OfflineEngineSection(): ReactNode {
  const colors = useThemeColors();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const {
    phase,
    rerankerPhase,
    rerankerError,
    wifiOnly,
    downloadedBytes,
    totalBytes,
    groups,
    corpusManifest,
    installedWorkIds,
    setSheetVisible,
    setWifiOnly,
    startDownload,
    pauseDownload,
    downloadReranker,
    pauseRerankerDownload,
    removeReranker,
    syncCorpusManifest,
    removeOfflineEngine,
    refreshStatus,
  } = useOfflineEngineStore();

  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [catalogVisible, setCatalogVisible] = useState(false);
  const [offlineExpanded, setOfflineExpanded] = useState(false);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const pct =
    totalBytes > 0 ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)) : 0;
  const rerankerPct =
    groups.reranker.totalBytes > 0
      ? Math.min(
          100,
          Math.round((groups.reranker.downloadedBytes / groups.reranker.totalBytes) * 100)
        )
      : 0;

  const coreSizeLabel = formatBytes(totalBytes);
  const rerankerSizeLabel = formatBytes(groups.reranker.totalBytes);

  const phaseLabel =
    phase === 'ready'
      ? 'Ready offline'
      : phase === 'downloading'
        ? `Downloading (${pct}%)`
        : phase === 'paused'
          ? `Paused (${pct}%)`
          : phase === 'error'
            ? 'Interrupted — tap to retry'
            : `Not downloaded (~${coreSizeLabel})`;

  const orHasKey = useOpenRouterStore((s) => s.hasKey);
  const orRoutingMode = useOpenRouterStore((s) => s.routingMode);
  const orFeatures = useOpenRouterStore((s) => s.features);
  const orEmbeddingModel = useOpenRouterStore((s) => s.embeddingModel);
  const orCreditsExhausted = useOpenRouterStore((s) => s.creditsExhausted);
  const developerOptionsEnabled = useSettingsStore((s) => s.developerOptionsEnabled);

  const cloudEmbedActive =
    orHasKey && orRoutingMode !== 'local_only' && orFeatures.embeddings && !orCreditsExhausted;
  const cloudRerankActive =
    orHasKey &&
    orRoutingMode === 'cloud_with_fallback' &&
    orFeatures.reranking &&
    !orCreditsExhausted;
  const cloudIsVoyage4 = isVoyage4SharedSpace(orEmbeddingModel);

  const embedderStatusLabel = groups.embedder.ready
    ? cloudEmbedActive
      ? 'Voyage-4-Nano · Standby'
      : 'Voyage-4-Nano 512d · Active'
    : cloudEmbedActive
      ? `Optional · ${formatBytes(groups.embedder.totalBytes)}`
      : `Not downloaded · ${formatBytes(groups.embedder.totalBytes)}`;

  const rerankerLabel =
    rerankerPhase === 'ready' || groups.reranker.ready
      ? cloudRerankActive
        ? 'Qwen3-0.6B · Standby'
        : 'Qwen3-Reranker-0.6B · Active'
      : rerankerPhase === 'downloading'
        ? `Downloading (${rerankerPct}%)`
        : rerankerPhase === 'paused'
          ? `Paused (${rerankerPct}%)`
          : cloudRerankActive
            ? `Optional · ${rerankerSizeLabel}`
            : `Optional · ${rerankerSizeLabel}`;

  const totalCatalogWorks = corpusManifest.works?.length || 72;

  const handleCheckUpdates = useCallback(async () => {
    setCheckingUpdates(true);
    setStatusNote(null);
    try {
      const m = await syncCorpusManifest();
      const count = m.works?.length ?? 0;
      setStatusNote(
        count > 0
          ? `Synced ${count} catalog works across ${m.collections?.length ?? 4} collections.`
          : 'Catalog manifest checked — packs are still publishing on GitHub Releases.'
      );
    } finally {
      setCheckingUpdates(false);
    }
  }, [syncCorpusManifest]);

  const isDownloadingAnything =
    phase === 'downloading' || rerankerPhase === 'downloading';
  const isCollapsed = cloudEmbedActive && !offlineExpanded && !isDownloadingAnything;

  if (isCollapsed) {
    return (
      <View style={styles.collapsedSectionWrap}>
        <Pressable
          onPress={() => setOfflineExpanded(true)}
          style={({ pressed }) => [
            styles.collapsedCard,
            pressed && styles.collapsedCardPressed,
          ]}
          accessibilityRole="button"
          accessibilityLabel="Expand Offline Library"
        >
          <View style={{ flex: 1, paddingRight: spacing.sm }}>
            <Text style={styles.collapsedTitle}>
              {developerOptionsEnabled ? 'Offline Fallback & Library Packs' : 'Offline Library'}
            </Text>
            <Text style={styles.collapsedSub} numberOfLines={1}>
              {installedWorkIds.length} Church books ·{' '}
              {groups.embedder.ready ? 'Ready offline' : 'Optional while Cloud is active'}
            </Text>
          </View>
          <Text style={styles.collapsedChevron}>▾</Text>
        </Pressable>
        <LibraryCatalogModal
          visible={catalogVisible}
          onClose={() => setCatalogVisible(false)}
        />
      </View>
    );
  }

  return (
    <Section
      title={
        !developerOptionsEnabled
          ? 'Offline Library'
          : cloudEmbedActive
            ? 'Offline Fallback & Library Packs'
            : 'Offline Engine & Library Packs'
      }
      description={
        !developerOptionsEnabled
          ? 'Keep Scripture and classic Christian works ready on your device without an internet connection.'
          : cloudEmbedActive
            ? cloudIsVoyage4
              ? `Cloud (${formatShortModelName(orEmbeddingModel)}) is active. Bible & Church packs ship pre-embedded in Voyage-4 512d; local models are optional for offline fallback.`
              : `Cloud (${formatShortModelName(orEmbeddingModel)}) is active. Local ONNX models are only needed if you switch back to On-Device mode.`
            : 'On-device passage search & pre-embedded Voyage-4 512d library packs.'
      }
    >
      {cloudEmbedActive ? (
        <>
          <ActionRow
            label="Collapse offline section ▴"
            onPress={() => setOfflineExpanded(false)}
          />
          <RowDivider />
        </>
      ) : null}

      {developerOptionsEnabled ? (
        <>
          <InfoRow
            label="Pre-embedded Bible pack"
            value={groups.corpus.ready ? 'Ready (~4 MB · Voyage-4)' : phaseLabel}
          />
          <RowDivider />
          <InfoRow label="Local embedder" value={embedderStatusLabel} />
          <RowDivider />
          <InfoRow label="Local reranker" value={rerankerLabel} />
          <RowDivider />
        </>
      ) : (
        <>
          <InfoRow
            label="Offline echoes"
            value={phaseLabel}
          />
          <RowDivider />
        </>
      )}

      <InfoRow
        label="Church Library"
        value={`${installedWorkIds.length} / ${totalCatalogWorks} books installed`}
      />
      <RowDivider />
      <ToggleRow
        label="Prefer Wi-Fi for downloads"
        hint={`Recommended for the ~${coreSizeLabel} one-time download.`}
        value={wifiOnly}
        onToggle={(v) => void setWifiOnly(v)}
      />

      {phase === 'downloading' ? (
        <>
          <RowDivider />
          <ActionRow
            label={`View download progress (${pct}%)`}
            onPress={() => setSheetVisible(true)}
          />
          <RowDivider />
          <ActionRow label="Pause download" onPress={() => void pauseDownload()} />
        </>
      ) : phase === 'paused' ? (
        <>
          <RowDivider />
          <ActionRow
            label={`Resume offline download (${pct}%)`}
            onPress={() => {
              setSheetVisible(true);
              void startDownload();
            }}
          />
        </>
      ) : phase !== 'ready' ? (
        <>
          <RowDivider />
          <ActionRow
            label={`Download offline library (~${coreSizeLabel})`}
            onPress={() => setSheetVisible(true)}
          />
        </>
      ) : null}

      {developerOptionsEnabled ? (
        <>
          <RowDivider />
          {rerankerPhase === 'downloading' ? (
            <ActionRow
              label={`Pause optional reranker download (${rerankerPct}%)`}
              onPress={() => void pauseRerankerDownload()}
            />
          ) : rerankerPhase === 'paused' ? (
            <ActionRow
              label={`Resume optional reranker (${rerankerPct}%)`}
              onPress={() => void downloadReranker()}
            />
          ) : rerankerPhase === 'ready' || groups.reranker.ready ? (
            <ActionRow
              label={`Remove optional reranker (reclaim ~${rerankerSizeLabel})`}
              destructive
              onPress={() => void removeReranker()}
            />
          ) : (
            <ActionRow
              label={`Download optional reranker (~${rerankerSizeLabel})`}
              onPress={() => void downloadReranker()}
            />
          )}
        </>
      ) : null}

      <RowDivider />
      <ActionRow
        label="Browse Library Catalog (choose books or collections)"
        onPress={() => setCatalogVisible(true)}
      />

      {developerOptionsEnabled ? (
        <>
          <RowDivider />
          <ActionRow
            label={
              checkingUpdates
                ? 'Checking GitHub Releases…'
                : 'Refresh catalog from GitHub Releases'
            }
            onPress={() => void handleCheckUpdates()}
          />
        </>
      ) : null}

      {downloadedBytes > 0 || groups.reranker.downloadedBytes > 0 || installedWorkIds.length > 0 ? (
        <>
          <RowDivider />
          <ActionRow
            label={
              developerOptionsEnabled
                ? 'Remove offline engine & downloaded packs'
                : 'Remove offline downloads'
            }
            destructive
            onPress={() => setConfirmRemove(true)}
          />
        </>
      ) : null}

      {rerankerError ? <QuietNote>{rerankerError}</QuietNote> : null}
      {statusNote ? <QuietNote>{statusNote}</QuietNote> : null}

      <LibraryCatalogModal
        visible={catalogVisible}
        onClose={() => setCatalogVisible(false)}
      />

      <ConfirmModal
        visible={confirmRemove}
        title="Remove offline engine?"
        body="Deletes the downloaded ONNX models and optional Church Library packs to reclaim storage. Your journal entries, Scripture, and Personal Library imports stay intact."
        confirmLabel="Remove"
        destructive
        onConfirm={() => {
          setConfirmRemove(false);
          void removeOfflineEngine();
        }}
        onCancel={() => setConfirmRemove(false)}
      />
    </Section>
  );
}

// ── 2. Personal Library Folder (EPUB, PDF, DOCX, HTML, MD, TXT) ────────────

function PersonalLibrarySection(): ReactNode {
  const colors = useThemeColors();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const {
    connectedFolderLabel,
    works,
    scanning,
    batchImporting,
    batchProgress,
    embeddingActiveBookId,
    initialize,
    scanFolders,
    processEmbeddingQueue,
    pauseEmbeddingQueue,
  } = usePersonalLibraryStore();

  const autoEmbedPersonalFiles = useSettingsStore((s) => s.autoEmbedPersonalFiles);
  const setAutoEmbedPersonalFiles = useSettingsStore((s) => s.setAutoEmbedPersonalFiles);
  const developerOptionsEnabled = useSettingsStore((s) => s.developerOptionsEnabled);
  const localEmbedderReady = useOfflineEngineStore(
    (s) => s.phase === 'ready' || s.groups.embedder.ready
  );
  const openRouterEmbedReady = useOpenRouterStore(
    (s) => s.hasKey && s.routingMode !== 'local_only' && s.features.embeddings && !s.creditsExhausted
  );
  const embedderReady = localEmbedderReady || openRouterEmbedReady;

  const [importVisible, setImportVisible] = useState(false);

  useEffect(() => {
    void initialize();
  }, [initialize]);

  const readyCount = works.filter((w) => w.embeddingStatus === 'ready').length;
  const pendingCount = works.filter(
    (w) =>
      w.totalChunks > 0 &&
      !w.ocrRequired &&
      (w.embeddingStatus === 'pending' || w.embeddingStatus === 'embedding')
  ).length;
  const errorCount = works.filter(
    (w) => w.totalChunks > 0 && !w.ocrRequired && w.embeddingStatus === 'error'
  ).length;

  // If auto-embed is enabled and the embedder is ready, kick off any queued works automatically.
  useEffect(() => {
    if (autoEmbedPersonalFiles && embedderReady && pendingCount > 0 && !embeddingActiveBookId) {
      void processEmbeddingQueue();
    }
  }, [
    autoEmbedPersonalFiles,
    embedderReady,
    pendingCount,
    embeddingActiveBookId,
    processEmbeddingQueue,
  ]);

  const handleToggleAutoEmbed = useCallback(
    (enabled: boolean) => {
      setAutoEmbedPersonalFiles(enabled);
      if (enabled) {
        void processEmbeddingQueue({ force: true, retryErrors: true });
      } else {
        pauseEmbeddingQueue();
      }
    },
    [setAutoEmbedPersonalFiles, processEmbeddingQueue, pauseEmbeddingQueue]
  );

  const manualEmbedCount = pendingCount + errorCount;
  useOpenRouterStore((s) => s.embeddingModel);
  const activeBookModel = getActiveEmbeddingModelId('books');

  return (
    <Section
      title="Personal Library"
      description="Import EPUB, PDF, DOCX, Markdown, or TXT files from your device or cloud folder."
    >
      <InfoRow
        label="Connected folder"
        value={connectedFolderLabel ?? 'Not linked'}
      />
      <RowDivider />
      <InfoRow
        label="Imported works"
        value={
          works.length === 0
            ? 'None yet'
            : `${works.length} (${readyCount} embedded)`
        }
      />
      {batchImporting && batchProgress ? (
        <>
          <RowDivider />
          <InfoRow
            label="Loading book"
            value={
              batchProgress.stage === 'extracting' &&
              batchProgress.stagePct !== undefined &&
              batchProgress.stagePct > 0
                ? `${batchProgress.stagePct}% · ${batchProgress.currentFilename}`
                : batchProgress.currentFilename
            }
          />
        </>
      ) : null}
      <RowDivider />
      <ToggleRow
        label={developerOptionsEnabled ? 'Auto-embed added files' : 'Auto-index added files'}
        hint={
          !developerOptionsEnabled
            ? 'Automatically indexes newly imported books for Echoes.'
            : openRouterEmbedReady
              ? `Embeds newly imported books via OpenRouter (${formatShortModelName(activeBookModel)}).`
              : 'Embeds newly imported books on-device (Voyage-4-Nano).'
        }
        value={autoEmbedPersonalFiles}
        onToggle={handleToggleAutoEmbed}
      />
      <RowDivider />
      <ActionRow
        label="Import files or manage folder"
        onPress={() => setImportVisible(true)}
      />
      <RowDivider />
      <ActionRow
        label={scanning ? 'Scanning folder…' : 'Scan folder for new books'}
        onPress={() => void scanFolders()}
      />
      {manualEmbedCount > 0 && !autoEmbedPersonalFiles && !embeddingActiveBookId ? (
        <>
          <RowDivider />
          <ActionRow
            label={`Embed ${manualEmbedCount} pending work${manualEmbedCount === 1 ? '' : 's'} now`}
            onPress={() =>
              void processEmbeddingQueue({ force: true, retryErrors: true })
            }
          />
        </>
      ) : errorCount > 0 && !embeddingActiveBookId ? (
        <>
          <RowDivider />
          <ActionRow
            label={`Retry ${errorCount} paused work${errorCount === 1 ? '' : 's'}`}
            onPress={() =>
              void processEmbeddingQueue({ force: true, retryErrors: true })
            }
          />
        </>
      ) : null}
      <EmbeddingProgressCard style={styles.embeddingCard} />
      <QuietNote>
        Edit any book&apos;s title, author, era, shelf, tags, or echo toggle anytime
        from Word → Library.
      </QuietNote>

      <PersonalLibraryImportModal
        visible={importVisible}
        onClose={() => setImportVisible(false)}
      />
    </Section>
  );
}

// ── 3. Reading Preferences ────────────────────────────────────────────────

const FONT_SIZE_OPTIONS = [
  { value: 'small' as const, label: 'Small' },
  { value: 'medium' as const, label: 'Medium' },
  { value: 'large' as const, label: 'Large' },
];

const TRANSLATION_OPTIONS = [
  { value: 'WEB' as const, label: 'WEB' },
  { value: 'KJV' as const, label: 'KJV' },
];

const THEME_OPTIONS = [
  { value: 'auto' as const, label: 'Auto' },
  { value: 'light' as const, label: 'Light' },
  { value: 'dark' as const, label: 'Dark' },
];

function ReadingPreferencesSection(): ReactNode {
  const readingFontSize = useSettingsStore((s) => s.readingFontSize);
  const readingTranslation = useSettingsStore((s) => s.readingTranslation);
  const theme = useSettingsStore((s) => s.theme);
  const setReadingFontSize = useSettingsStore((s) => s.setReadingFontSize);
  const setReadingTranslation = useSettingsStore((s) => s.setReadingTranslation);
  const setTheme = useSettingsStore((s) => s.setTheme);

  return (
    <Section title="Reading Preferences">
      <SegmentedRow
        label="Default translation"
        options={TRANSLATION_OPTIONS}
        selected={readingTranslation}
        onChoose={setReadingTranslation}
      />
      <RowDivider />
      <SegmentedRow
        label="Reading font size"
        options={FONT_SIZE_OPTIONS}
        selected={readingFontSize}
        onChoose={setReadingFontSize}
      />
      <RowDivider />
      <SegmentedRow
        label="Theme"
        options={THEME_OPTIONS}
        selected={theme}
        onChoose={setTheme}
      />
      <QuietNote>Auto follows your device appearance.</QuietNote>
    </Section>
  );
}

// ── 4. Privacy & Data ─────────────────────────────────────────────────────

type PasscodeModalState =
  | null
  | {
      mode: 'create' | 'verify';
      purpose: 'enable' | 'disable' | 'set_pin' | 'change_pin';
      title: string;
      subtitle: string;
    };

function PrivacyDataSection(): ReactNode {
  const appLockEnabled = useSettingsStore((s) => s.appLockEnabled);
  const setAppLockEnabled = useSettingsStore((s) => s.setAppLockEnabled);

  const [status, setStatus] = useState<string | null>(null);
  const [confirmType, setConfirmType] = useState<null | 'journal' | 'vectors'>(null);
  const [lockCaps, setLockCaps] = useState<AppLockCapabilities | null>(null);
  const [lockBusy, setLockBusy] = useState(false);
  const [passcodeModal, setPasscodeModal] = useState<PasscodeModalState>(null);

  const refreshLockCaps = useCallback(async () => {
    const caps = await getAppLockCapabilities();
    setLockCaps(caps);
    return caps;
  }, []);

  useEffect(() => {
    void refreshLockCaps();
  }, [refreshLockCaps]);

  const handleExport = useCallback(async () => {
    const result = await exportJournalToFile();
    setStatus(
      result.path
        ? `Exported ${result.segmentCount} segment(s) to your device.`
        : 'Nothing to export yet.'
    );
  }, []);

  const confirmClearJournal = useCallback(async () => {
    await clearAllJournalData();
    setConfirmType(null);
    setStatus('Journal cleared.');
  }, []);

  const confirmClearVectors = useCallback(async () => {
    await clearResonanceVectors();
    setConfirmType(null);
    setStatus('Resonance vectors cleared.');
  }, []);

  const handleToggleAppLock = useCallback(
    async (next: boolean) => {
      if (lockBusy) return;
      setLockBusy(true);
      setStatus(null);
      try {
        const caps = await refreshLockCaps();
        if (next) {
          if (caps.isEnrolled) {
            const res = await authenticateWithBiometrics('Confirm to enable App Lock');
            if (res.success) {
              setAppLockEnabled(true);
              setStatus(`App lock enabled (${caps.biometricLabel}).`);
            } else if (caps.hasPasscode && res.error !== 'user_cancel') {
              setPasscodeModal({
                mode: 'verify',
                purpose: 'enable',
                title: 'Enable App Lock',
                subtitle: 'Enter your 4-digit passcode to turn on App Lock.',
              });
            }
          } else if (caps.hasPasscode) {
            setPasscodeModal({
              mode: 'verify',
              purpose: 'enable',
              title: 'Enable App Lock',
              subtitle: 'Confirm your 4-digit passcode to turn on App Lock.',
            });
          } else {
            setPasscodeModal({
              mode: 'create',
              purpose: 'enable',
              title: 'Set a 4-digit passcode',
              subtitle:
                'No device biometrics are enrolled. Create a 4-digit passcode to enable App Lock.',
            });
          }
        } else {
          if (caps.isEnrolled) {
            const res = await authenticateWithBiometrics('Confirm to disable App Lock');
            if (res.success) {
              setAppLockEnabled(false);
              setStatus('App lock disabled.');
            } else if (caps.hasPasscode && res.error !== 'user_cancel') {
              setPasscodeModal({
                mode: 'verify',
                purpose: 'disable',
                title: 'Disable App Lock',
                subtitle: 'Enter your 4-digit passcode to turn off App Lock.',
              });
            }
          } else if (caps.hasPasscode) {
            setPasscodeModal({
              mode: 'verify',
              purpose: 'disable',
              title: 'Disable App Lock',
              subtitle: 'Enter your 4-digit passcode to turn off App Lock.',
            });
          } else {
            setAppLockEnabled(false);
            setStatus('App lock disabled.');
          }
        }
      } finally {
        setLockBusy(false);
      }
    },
    [lockBusy, refreshLockCaps, setAppLockEnabled]
  );

  const handlePasscodeModalSuccess = useCallback(async () => {
    const purpose = passcodeModal?.purpose;
    setPasscodeModal(null);
    await refreshLockCaps();
    if (purpose === 'enable') {
      setAppLockEnabled(true);
      setStatus('App lock enabled.');
    } else if (purpose === 'disable') {
      setAppLockEnabled(false);
      setStatus('App lock disabled.');
    } else if (purpose === 'set_pin') {
      setStatus('4-digit passcode saved.');
    } else if (purpose === 'change_pin') {
      setStatus('4-digit passcode updated.');
    }
  }, [passcodeModal, refreshLockCaps, setAppLockEnabled]);

  const handleRemovePasscode = useCallback(() => {
    Alert.alert(
      'Remove 4-digit passcode?',
      `Resonance will continue to unlock with ${lockCaps?.biometricLabel ?? 'biometrics'}.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: () => {
            void clearPasscode().then(async () => {
              await refreshLockCaps();
              setStatus('4-digit passcode removed.');
            });
          },
        },
      ]
    );
  }, [lockCaps, refreshLockCaps]);

  const appLockHint = useMemo(() => {
    if (!lockCaps) {
      return 'Protect your journal with biometrics or a 4-digit passcode.';
    }
    if (lockCaps.isEnrolled) {
      return lockCaps.hasPasscode
        ? `Uses ${lockCaps.biometricLabel} or your 4-digit passcode.`
        : `Uses ${lockCaps.biometricLabel} (locks after 5s in background).`;
    }
    if (lockCaps.hasPasscode) {
      return 'Uses your 4-digit passcode (locks after 5s in background).';
    }
    return 'Protect your journal with biometrics or a 4-digit passcode.';
  }, [lockCaps]);

  return (
    <Section
      title="Privacy & Data"
      description="What you write never leaves this device. Export, erase, or lock your data."
    >
      <ActionRow label="Export readable journal (.txt)" onPress={handleExport} />
      <RowDivider />
      <ActionRow
        label="Clear all journal data"
        destructive
        onPress={() => setConfirmType('journal')}
      />
      <RowDivider />
      <ActionRow
        label="Clear resonance vectors"
        destructive
        onPress={() => setConfirmType('vectors')}
      />
      <RowDivider />
      <ToggleRow
        label="App lock"
        hint={appLockHint}
        value={appLockEnabled}
        disabled={lockBusy}
        onToggle={(next) => void handleToggleAppLock(next)}
      />
      {appLockEnabled ? (
        <>
          <RowDivider />
          <ActionRow
            label={
              lockCaps?.hasPasscode
                ? 'Change 4-digit passcode'
                : 'Set 4-digit passcode'
            }
            trailing={
              lockCaps?.hasPasscode
                ? 'Active as backup unlock'
                : 'Optional fallback alongside biometrics'
            }
            onPress={() =>
              setPasscodeModal({
                mode: 'create',
                purpose: lockCaps?.hasPasscode ? 'change_pin' : 'set_pin',
                title: lockCaps?.hasPasscode
                  ? 'Change 4-digit passcode'
                  : 'Set a 4-digit passcode',
                subtitle:
                  'Choose a 4-digit passcode stored locally in your device keychain.',
              })
            }
          />
          {lockCaps?.hasPasscode && lockCaps?.isEnrolled ? (
            <>
              <RowDivider />
              <ActionRow
                label="Remove 4-digit passcode"
                destructive
                onPress={handleRemovePasscode}
              />
            </>
          ) : null}
          <RowDivider />
          <ActionRow
            label="Lock app now"
            onPress={() => useAppLockStore.getState().lockNow()}
          />
        </>
      ) : null}
      {status ? <QuietNote>{status}</QuietNote> : null}

      <ConfirmModal
        visible={confirmType !== null}
        title={confirmType === 'journal' ? 'Clear journal?' : 'Clear resonance vectors?'}
        body={
          confirmType === 'journal'
            ? 'This permanently removes every journal entry on this device. This cannot be undone.'
            : 'Embeddings of your writing will be deleted and rebuilt on next indexing. Your entries stay.'
        }
        confirmLabel="Clear"
        destructive
        onConfirm={confirmType === 'journal' ? confirmClearJournal : confirmClearVectors}
        onCancel={() => setConfirmType(null)}
      />

      <PasscodeSetupModal
        visible={passcodeModal !== null}
        mode={passcodeModal?.mode ?? 'create'}
        title={passcodeModal?.title}
        subtitle={passcodeModal?.subtitle}
        onCancel={() => setPasscodeModal(null)}
        onSuccess={() => void handlePasscodeModalSuccess()}
      />
    </Section>
  );
}

// ── 5. Storage ────────────────────────────────────────────────────────────

function StorageSection(): ReactNode {
  const colors = useThemeColors();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [info, setInfo] = useState<StorageInfo | null>(null);

  useEffect(() => {
    let mounted = true;
    void getStorageInfo().then((i) => {
      if (mounted) setInfo(i);
    });
    return () => {
      mounted = false;
    };
  }, []);

  const totalBytes =
    info && info.dbFileSizeBytes > 0
      ? info.dbFileSizeBytes
      : info?.estimatedTotalBytes ?? 0;

  return (
    <Section title="Storage" description="Library footprint, per-package size, storage headroom.">
      {info ? (
        <>
          <InfoRow label="Total used" value={formatBytes(totalBytes)} />
          {info.dbFileSizeBytes === 0 ? (
            <QuietNote>Estimated — on-disk size unavailable in this build.</QuietNote>
          ) : null}
        </>
      ) : (
        <View style={styles.loadingInline}>
          <ActivityIndicator color={colors.accentMuted} size="small" />
        </View>
      )}

      {info && info.packages.length > 0 ? (
        <View style={styles.subBlock}>
          <RowDivider />
          {info.packages.map((p) => (
            <View key={p.label} style={styles.packageRow}>
              <View style={styles.packageLabel}>
                <Text style={styles.packageText}>{p.label}</Text>
              </View>
              <Text style={styles.packageMeta}>
                {formatBytes(p.bytes)} · {p.count.toLocaleString()} rows
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      <QuietNote>All data is stored locally on this device.</QuietNote>
    </Section>
  );
}

// ── 6. Accessibility ──────────────────────────────────────────────────────

const TEXT_SCALE_OPTIONS = [
  { value: 'small' as const, label: 'S' },
  { value: 'medium' as const, label: 'M' },
  { value: 'large' as const, label: 'L' },
  { value: 'extra_large' as const, label: 'XL' },
];

function AccessibilitySection(): ReactNode {
  const colors = useThemeColors();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const textScale = useSettingsStore((s) => s.textScale);
  const reduceMotion = useSettingsStore((s) => s.reduceMotion);
  const setTextScale = useSettingsStore((s) => s.setTextScale);
  const setReduceMotion = useSettingsStore((s) => s.setReduceMotion);

  // A live preview of the accessibility text scale.
  const previewSize = (() => {
    const map: Record<typeof textScale, number> = {
      small: 13,
      medium: 15,
      large: 17,
      extra_large: 19,
    };
    return map[textScale];
  })();

  return (
    <Section title="Accessibility">
      <SegmentedRow
        label="Text scale"
        options={TEXT_SCALE_OPTIONS}
        selected={textScale}
        onChoose={setTextScale}
      />
      <Text style={[styles.previewText, { fontSize: previewSize }]}>
        The Lord is my shepherd; I shall not want.
      </Text>
      <RowDivider />
      <ToggleRow
        label="Reduce motion"
        hint="Soften transitions; avoid entrance animations."
        value={reduceMotion}
        onToggle={setReduceMotion}
      />
      <QuietNote>These apply across the app on your next interaction.</QuietNote>
    </Section>
  );
}

// ── Developer Options (Opt-In, OFF by default) ────────────────────────────

function DeveloperOptionsSection({
  onOpenReembedSheet,
}: {
  onOpenReembedSheet: (modelId: string) => void;
}): ReactNode {
  const developerOptionsEnabled = useSettingsStore((s) => s.developerOptionsEnabled);
  const setDeveloperOptionsEnabled = useSettingsStore((s) => s.setDeveloperOptionsEnabled);

  return (
    <>
      <Section
        title="Developer Options"
        description="Optional controls for power users and testers. Everyday offline and cloud features work without turning this on."
      >
        <ToggleRow
          label="Developer Options"
          hint="Show OpenRouter API keys (BYOK), individual AI model pickers, routing modes, and local engine diagnostics."
          value={developerOptionsEnabled}
          onToggle={(v) => setDeveloperOptionsEnabled(v)}
        />
      </Section>
      {developerOptionsEnabled ? (
        <ResonanceEngineOverviewCard onOpenReembedSheet={onOpenReembedSheet} />
      ) : null}
    </>
  );
}

// ── 7. Licenses & Acknowledgments ─────────────────────────────────────────

function LicensesSection(): ReactNode {
  const colors = useThemeColors();
  const styles = useMemo(() => createStyles(colors), [colors]);

  return (
    <Section
      title="Licenses & Acknowledgments"
      description="All third-party content and software. Not hidden — just discreet."
    >
      <QuietNote>Every voice is given freely to the Church. Used here with gratitude.</QuietNote>
      {LICENSE_GROUPS.map((group) => (
        <View key={group.title} style={styles.licenseGroup}>
          <Text style={styles.licenseGroupTitle}>{group.title}</Text>
          {group.entries.map((entry) => (
            <View key={`${group.title}-${entry.name}`} style={styles.licenseEntry}>
              <Text style={styles.licenseName}>{entry.name}</Text>
              <Text style={styles.licenseMeta}>
                {entry.license}
                {entry.detail ? ` · ${entry.detail}` : ''}
              </Text>
            </View>
          ))}
        </View>
      ))}
    </Section>
  );
}

// ── Confirm modal ─────────────────────────────────────────────────────────

interface ConfirmModalProps {
  visible: boolean;
  title: string;
  body: string;
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

function ConfirmModal({
  visible,
  title,
  body,
  confirmLabel,
  destructive,
  onConfirm,
  onCancel,
}: ConfirmModalProps): ReactNode {
  const colors = useThemeColors();
  const styles = useMemo(() => createStyles(colors), [colors]);

  return (
    <Modal
      visible={visible}
      transparent
      statusBarTranslucent
      animationType="fade"
      onRequestClose={onCancel}
    >
      <Pressable style={styles.modalOverlay} onPress={onCancel}>
        <Pressable style={styles.modalCard} onPress={(e) => e.stopPropagation()}>
          <Text style={styles.modalTitle}>{title}</Text>
          <Text style={styles.modalBody}>{body}</Text>
          <View style={styles.modalActions}>
            <Pressable
              style={({ pressed }) => [
                styles.modalAction,
                pressed && styles.modalActionPressed,
              ]}
              onPress={onCancel}
              hitSlop={8}
              accessibilityRole="button"
            >
              <Text style={styles.modalActionText}>Cancel</Text>
            </Pressable>
            <Pressable
              style={({ pressed }) => [
                styles.modalAction,
                pressed && styles.modalActionPressed,
              ]}
              onPress={onConfirm}
              hitSlop={8}
              accessibilityRole="button"
            >
              <Text
                style={[
                  styles.modalActionText,
                  destructive && styles.modalActionDestructive,
                ]}
              >
                {confirmLabel}
              </Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: colors.background,
    },
    content: {
      paddingHorizontal: layout.screenPaddingX,
      paddingVertical: spacing.xl,
      paddingBottom: spacing.xxl,
    },
    center: {
      justifyContent: 'center',
      alignItems: 'center',
    },
    loadingInline: {
      paddingVertical: spacing.sm,
      alignItems: 'center',
    },
    subBlock: {
      gap: 0,
    },
    previewText: {
      fontFamily: fontFamilies.serifItalic,
      fontStyle: 'italic',
      color: colors.textSecondary,
      marginTop: spacing.sm,
      marginLeft: spacing.xs,
    },
    footer: {
      fontFamily: fontFamilies.serifItalic,
      fontStyle: 'italic',
      fontSize: 13,
      lineHeight: 19,
      color: colors.textTertiary,
      textAlign: 'center',
      marginTop: spacing.xxl,
      marginBottom: spacing.xl,
    },

    // Storage package rows
    packageRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingVertical: spacing.sm,
      gap: spacing.md,
    },
    packageLabel: {
      flex: 1,
    },
    packageText: {
      fontFamily: fontFamilies.sans,
      fontSize: 14,
      color: colors.textPrimary,
    },
    packageMeta: {
      fontFamily: fontFamilies.sans,
      fontSize: 12.5,
      color: colors.textTertiary,
    },

    // Licenses
    licenseGroup: {
      marginTop: spacing.md,
    },
    licenseGroupTitle: {
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 12.5,
      letterSpacing: 0.5,
      textTransform: 'uppercase',
      color: colors.accentMuted,
      marginBottom: spacing.xs,
    },
    licenseEntry: {
      paddingVertical: spacing.xs - 1,
    },
    licenseName: {
      fontFamily: fontFamilies.serif,
      fontSize: 14.5,
      lineHeight: 20,
      color: colors.textPrimary,
    },
    licenseMeta: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      lineHeight: 17,
      color: colors.textTertiary,
    },

    // Modal
    modalOverlay: {
      flex: 1,
      backgroundColor: colors.overlayBackdrop,
      justifyContent: 'center',
      alignItems: 'center',
      padding: spacing.xxl,
    },
    modalCard: {
      backgroundColor: colors.surface,
      borderRadius: 14,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      padding: spacing.xl,
      width: '100%',
      maxWidth: 340,
    },
    modalTitle: {
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 18,
      color: colors.textPrimary,
      marginBottom: spacing.sm,
    },
    modalBody: {
      fontFamily: fontFamilies.serif,
      fontSize: 15,
      lineHeight: 22,
      color: colors.textSecondary,
      marginBottom: spacing.lg,
    },
    modalActions: {
      flexDirection: 'row',
      justifyContent: 'flex-end',
      gap: spacing.lg,
    },
    modalAction: {
      minHeight: 38,
      justifyContent: 'center',
      paddingVertical: spacing.sm,
      paddingHorizontal: spacing.md,
    },
    modalActionPressed: {
      opacity: 0.55,
    },
    modalActionText: {
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 14,
      color: colors.accent,
    },
    modalActionDestructive: {
      color: colors.danger,
    },
    embeddingCard: {
      marginTop: spacing.sm,
    },
    collapsedSectionWrap: {
      marginBottom: spacing.xl,
    },
    collapsedCard: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      backgroundColor: colors.surface,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.border,
      paddingHorizontal: spacing.md,
      paddingVertical: 13,
    },
    collapsedCardPressed: {
      opacity: 0.65,
    },
    collapsedTitle: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 14,
      color: colors.textPrimary,
    },
    collapsedSub: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      color: colors.textSecondary,
      marginTop: 2,
    },
    collapsedChevron: {
      fontSize: 14,
      color: colors.textTertiary,
    },
  });
}
