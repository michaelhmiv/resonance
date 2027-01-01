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

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { Feather } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  FONT_SCALE_CAPS,
  fontFamilies,
  layout,
  radii,
  spacing,
  useReducedMotion,
  useThemeColors,
  type ThemeColors,
} from '@resonance/theme';
import { EmptyState } from '@resonance/ui/EmptyState';
import { hapticLight } from '@resonance/ui/haptics';
import { showToast } from '@resonance/ui/toastStore';
import { isVoyage4SharedSpace } from '@resonance/core/embedding';
import { useSettingsStore } from '../settings/settingsStore';
import { useOfflineEngineStore } from '../packages/offlineEngineManager';
import {
  usePersonalLibraryStore,
  type FolderAutoScanFrequency,
} from '../personal/personalLibraryService';
import { useBackupStore } from '../backup/backupStore';
import { useMarkdownMirrorStore } from '../export/markdownMirrorService';
import { clearDiaryCaches } from '../diary/diaryMediaService';
import { EmbeddingProgressCard } from '../components/EmbeddingProgressCard';
import { OpenRouterSettingsSection } from '../components/OpenRouterSettingsSection';

function createLazySettingsComponent<P extends object>(
  loader: () => React.ComponentType<P>
): React.ComponentType<P> {
  let Cached: React.ComponentType<P> | null = null;
  return function LazySettingsComp(props: P) {
    if (!Cached) Cached = loader();
    const Comp = Cached;
    return <Comp {...props} />;
  };
}

const PersonalLibraryImportModal = createLazySettingsComponent<
  React.ComponentProps<typeof import('../components/PersonalLibraryImportModal').PersonalLibraryImportModal>
>(() => require('../components/PersonalLibraryImportModal').PersonalLibraryImportModal);
const LibraryCatalogModal = createLazySettingsComponent<
  React.ComponentProps<typeof import('../components/LibraryCatalogModal').LibraryCatalogModal>
>(() => require('../components/LibraryCatalogModal').LibraryCatalogModal);
const BackupSettingsSection = createLazySettingsComponent<Record<string, never>>(
  () => require('../components/BackupSettingsSection').BackupSettingsSection
);
const ResonanceEngineOverviewCard = createLazySettingsComponent<
  React.ComponentProps<typeof import('../components/ResonanceEngineOverviewCard').ResonanceEngineOverviewCard>
>(() => require('../components/ResonanceEngineOverviewCard').ResonanceEngineOverviewCard);
const PasscodeSetupModal = createLazySettingsComponent<
  React.ComponentProps<typeof import('../components/AppLockGate').PasscodeSetupModal>
>(() => require('../components/AppLockGate').PasscodeSetupModal);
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
import { formatShortModelName } from '../openrouter/modelDisplay';
import {
  getStorageInfo,
  clearAllJournalData,
  clearResonanceVectors,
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

type SettingsCategory =
  | null
  | 'library'
  | 'reading'
  | 'backup'
  | 'privacy'
  | 'storage'
  | 'acknowledgments'
  | 'developer';

const CATEGORY_TITLES: Record<Exclude<SettingsCategory, null>, string> = {
  library: 'Library & Books',
  reading: 'Reading & Display',
  backup: 'Backup & Export',
  privacy: 'Privacy & Security',
  storage: 'Storage',
  acknowledgments: 'Acknowledgments & Licenses',
  developer: 'Developer Options',
};

interface SettingsSearchEntry {
  id: string;
  label: string;
  category: Exclude<SettingsCategory, null>;
  keywords: string;
  summary: string;
}

const SETTINGS_SEARCH_ITEMS: SettingsSearchEntry[] = [
  { id: 'offline-library', label: 'Offline Library & Packs', category: 'library', keywords: 'offline bible church download wifi model voyage reranker', summary: 'Library & Books' },
  { id: 'church-catalog', label: 'Browse Library Catalog', category: 'library', keywords: 'catalog books collections classics download', summary: 'Library & Books' },
  { id: 'personal-folder', label: 'Personal Library Folder', category: 'library', keywords: 'epub pdf docx markdown txt import folder scan', summary: 'Library & Books' },
  { id: 'auto-scan', label: 'Auto-check folder', category: 'library', keywords: 'folder scan daily weekly manual', summary: 'Library & Books' },
  { id: 'auto-import', label: 'Auto-import new books', category: 'library', keywords: 'auto import personal library', summary: 'Library & Books' },
  { id: 'auto-index', label: 'Auto-index added files', category: 'library', keywords: 'auto embed index vectors echoes books', summary: 'Library & Books' },
  { id: 'translation', label: 'Default translation', category: 'reading', keywords: 'web kjv bible scripture translation', summary: 'Reading & Display' },
  { id: 'theme', label: 'Theme & Night Paper', category: 'reading', keywords: 'dark light auto warm night bedtime paper color', summary: 'Reading & Display' },
  { id: 'theme-schedule', label: 'Night theme schedule', category: 'reading', keywords: 'schedule bedtime automatic sunset night paper dark', summary: 'Reading & Display' },
  { id: 'font-size', label: 'Reading font size', category: 'reading', keywords: 'font size small medium large serif reader', summary: 'Reading & Display' },
  { id: 'text-scale', label: 'Text scale', category: 'reading', keywords: 'accessibility text scale dynamic type size', summary: 'Reading & Display' },
  { id: 'smart-typography', label: 'Smart quotes & em-dashes', category: 'reading', keywords: 'smart quotes curly em dash typography writing', summary: 'Reading & Display' },
  { id: 'word-count', label: 'Show word counts', category: 'reading', keywords: 'word count writing journal stats', summary: 'Reading & Display' },
  { id: 'collapse-long', label: 'Collapse long entries', category: 'reading', keywords: 'collapse long entries fold older stream', summary: 'Reading & Display' },
  { id: 'startup-behavior', label: 'On launch', category: 'reading', keywords: 'startup launch today resume last journal page', summary: 'Reading & Display' },
  { id: 'reduce-motion', label: 'Reduce motion', category: 'reading', keywords: 'reduce motion animation accessibility fade', summary: 'Reading & Display' },
  { id: 'drive-backup', label: 'Google Drive backup', category: 'backup', keywords: 'backup sync google drive auto cloud', summary: 'Backup & Export' },
  { id: 'backup-now', label: 'Backup Now', category: 'backup', keywords: 'backup now sync manual export', summary: 'Backup & Export' },
  { id: 'encryption', label: 'End-to-end encryption & recovery key', category: 'backup', keywords: 'encrypt passphrase recovery key security backup', summary: 'Backup & Export' },
  { id: 'markdown-export', label: 'Markdown vault & folder mirror', category: 'backup', keywords: 'markdown export obsidian zip mirror', summary: 'Backup & Export' },
  { id: 'app-lock', label: 'App lock & biometrics', category: 'privacy', keywords: 'lock fingerprint face id biometric pin passcode', summary: 'Privacy & Security' },
  { id: 'lock-grace', label: 'Lock after (grace period)', category: 'privacy', keywords: 'grace period delay timer relock background minutes', summary: 'Privacy & Security' },
  { id: 'privacy-screen', label: 'Hide content in app switcher', category: 'privacy', keywords: 'flag secure recents blur privacy screenshot hide', summary: 'Privacy & Security' },
  { id: 'clear-journal', label: 'Clear all journal data', category: 'privacy', keywords: 'delete erase reset clear journal', summary: 'Privacy & Security' },
  { id: 'storage-usage', label: 'Total storage used', category: 'storage', keywords: 'storage disk space footprint database', summary: 'Storage' },
  { id: 'media-storage', label: 'Voice, photo & video storage', category: 'storage', keywords: 'media voice photo video models breakdown size', summary: 'Storage' },
  { id: 'clear-cache', label: 'Clear temporary caches', category: 'storage', keywords: 'cache clear clean thumbnails free space', summary: 'Storage' },
  { id: 'licenses', label: 'Acknowledgments & Licenses', category: 'acknowledgments', keywords: 'licenses copyright open source scripture credits', summary: 'Acknowledgments & Licenses' },
  { id: 'dev-options', label: 'Developer Options & BYOK', category: 'developer', keywords: 'developer openrouter api key model vectors debug', summary: 'Developer Options' },
];

export function SettingsScreen(): ReactNode {
  const colors = useThemeColors();
  const styles = getStyles(colors);
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();

  const loaded = useSettingsStore((s) => s.loaded);
  const load = useSettingsStore((s) => s.load);
  const readingTranslation = useSettingsStore((s) => s.readingTranslation);
  const theme = useSettingsStore((s) => s.theme);
  const appLockEnabled = useSettingsStore((s) => s.appLockEnabled);
  const developerOptionsEnabled = useSettingsStore((s) => s.developerOptionsEnabled);

  const installedWorkCount = useOfflineEngineStore((s) => s.installedWorkIds.length);
  const personalWorkCount = usePersonalLibraryStore((s) => s.works.length);
  const backupConnectedEmail = useBackupStore((s) => s.connectedEmail);
  const backupAutoEnabled = useBackupStore((s) => s.autoBackupEnabled);
  const backupStatus = useBackupStore((s) => s.status);
  const backupLastAt = useBackupStore((s) => s.lastBackupAt);
  const backupNow = useBackupStore((s) => s.backupNow);
  const mdMirrorLocalUri = useMarkdownMirrorStore((s) => s.localFolderUri);
  const mdDriveMirrorEnabled = useMarkdownMirrorStore((s) => s.driveMirrorEnabled);

  const [activeCategory, setActiveCategory] = useState<SettingsCategory>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [reembedTrigger, setReembedTrigger] = useState<{
    modelId: string;
    nonce: number;
  } | null>(null);

  const handleHubBackupNow = useCallback(async () => {
    if (backupStatus === 'backing_up') return;
    hapticLight();
    try {
      const res = await backupNow();
      showToast({
        message: res ? 'Backup complete' : 'Could not complete backup',
        tone: res ? 'success' : 'warning',
      });
    } catch (err) {
      showToast({
        message: err instanceof Error ? err.message : 'Backup failed',
        tone: 'warning',
      });
    }
  }, [backupStatus, backupNow]);

  // Load persisted settings once the SQLite connection is live.
  useEffect(() => {
    if (!loaded) {
      void load();
    }
  }, [loaded, load]);

  // Keep a single clean native navigation header (never stack two back bars).
  useLayoutEffect(() => {
    if (activeCategory !== null) {
      navigation.setOptions({
        title: CATEGORY_TITLES[activeCategory],
        headerBackVisible: false,
        headerLeft: () => (
          <Pressable
            onPress={() => setActiveCategory(null)}
            hitSlop={10}
            style={({ pressed }) => [
              styles.headerBackBtn,
              pressed && styles.subPageBackBtnPressed,
            ]}
            accessibilityRole="button"
            accessibilityLabel="Back to Settings"
          >
            <Feather name="arrow-left" size={22} color={colors.textPrimary} />
          </Pressable>
        ),
      });
    } else {
      navigation.setOptions({
        title: 'Settings',
        headerBackVisible: true,
        headerLeft: undefined,
      });
    }
  }, [activeCategory, navigation, colors.textPrimary, styles.headerBackBtn, styles.subPageBackBtnPressed]);

  // Android hardware back button returns from a category sub-page to the Settings hub.
  useEffect(() => {
    if (!activeCategory) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setActiveCategory(null);
      return true;
    });
    return () => sub.remove();
  }, [activeCategory]);

  if (!loaded) {
    return (
      <View style={[styles.container, styles.center]}>
        <ActivityIndicator color={colors.accentMuted} />
      </View>
    );
  }

  // Leave generous clearance at the bottom so rows can scroll cleanly above
  // BackgroundActivityBar (when active) and the Android edge-to-edge gesture bar.
  const scrollBottomPad = insets.bottom + 120;

  if (activeCategory !== null) {
    return (
      <ScrollView
        style={styles.container}
        contentContainerStyle={[
          styles.content,
          { paddingTop: spacing.md, paddingBottom: scrollBottomPad },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        {activeCategory === 'library' ? (
          <>
            <OfflineEngineSection />
            <PersonalLibrarySection />
          </>
        ) : activeCategory === 'reading' ? (
          <ReadingPreferencesSection />
        ) : activeCategory === 'backup' ? (
          <BackupSettingsSection />
        ) : activeCategory === 'privacy' ? (
          <PrivacyDataSection />
        ) : activeCategory === 'storage' ? (
          <StorageSection />
        ) : activeCategory === 'acknowledgments' ? (
          <LicensesSection />
        ) : activeCategory === 'developer' ? (
          <DeveloperOptionsSection
            onOpenReembedSheet={(modelId) => {
              setActiveCategory(null);
              setReembedTrigger({ modelId, nonce: Date.now() });
            }}
          />
        ) : null}
      </ScrollView>
    );
  }

  const librarySummary =
    personalWorkCount > 0
      ? `${installedWorkCount} Church · ${personalWorkCount} personal`
      : `${installedWorkCount} Church books`;
  const themeLabel =
    theme === 'auto'
      ? 'Auto'
      : theme === 'dark'
        ? 'Dark'
        : theme === 'warm_night'
          ? 'Night Paper'
          : 'Light';
  const anyMarkdownMirror = Boolean(mdMirrorLocalUri || mdDriveMirrorEnabled);
  const backupSummary =
    backupConnectedEmail && anyMarkdownMirror
      ? 'Drive & Markdown auto-sync'
      : backupConnectedEmail && backupAutoEnabled
        ? 'Google Drive · Auto'
        : backupConnectedEmail
          ? 'Google Drive connected'
          : anyMarkdownMirror
            ? 'Markdown auto-sync On'
            : 'Drive & Markdown export';

  const trimmedQuery = searchQuery.trim().toLowerCase();
  const searchMatches = trimmedQuery
    ? SETTINGS_SEARCH_ITEMS.filter(
        (item) =>
          item.label.toLowerCase().includes(trimmedQuery) ||
          item.keywords.includes(trimmedQuery) ||
          item.summary.toLowerCase().includes(trimmedQuery)
      )
    : [];

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={[
        styles.content,
        { paddingBottom: scrollBottomPad },
      ]}
      keyboardShouldPersistTaps="handled"
    >
      {/* ── Settings Search Bar (#97) ─────────────────────────────────── */}
      <View style={styles.searchBarWrap}>
        <Feather name="search" size={16} color={colors.textTertiary} />
        <TextInput
          value={searchQuery}
          onChangeText={setSearchQuery}
          placeholder="Search settings…"
          placeholderTextColor={colors.placeholder}
          style={styles.searchInput}
          returnKeyType="search"
          clearButtonMode="while-editing"
          accessibilityLabel="Search settings"
        />
        {searchQuery.length > 0 ? (
          <Pressable
            onPress={() => setSearchQuery('')}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Clear search"
          >
            <Feather name="x" size={16} color={colors.textTertiary} />
          </Pressable>
        ) : null}
      </View>

      {trimmedQuery.length > 0 ? (
        searchMatches.length > 0 ? (
          <Section title="Matching settings">
            {searchMatches.map((entry, idx) => (
              <View key={entry.id}>
                {idx > 0 ? <RowDivider /> : null}
                <CategoryRow
                  icon={
                    entry.category === 'library'
                      ? 'book-open'
                      : entry.category === 'reading'
                        ? 'type'
                        : entry.category === 'backup'
                          ? 'upload-cloud'
                          : entry.category === 'privacy'
                            ? 'lock'
                            : entry.category === 'storage'
                              ? 'hard-drive'
                              : entry.category === 'acknowledgments'
                                ? 'file-text'
                                : 'sliders'
                  }
                  label={entry.label}
                  summary={entry.summary}
                  onPress={() => setActiveCategory(entry.category)}
                />
              </View>
            ))}
          </Section>
        ) : (
          <EmptyState
            icon={<Feather name="search" size={20} color={colors.accent} />}
            title="No matching settings"
            subtitle="Try searching for theme, lock, backup, cache, or quotes."
            primaryActionLabel="Clear search"
            onPrimaryAction={() => setSearchQuery('')}
            compact
          />
        )
      ) : (
        <>
          {/* ── One-tap Backup Now status pill (#96) ─────────────────────── */}
          {backupConnectedEmail ? (
            <View style={styles.backupPill}>
              <View style={styles.backupPillLeft}>
                <Feather
                  name={backupStatus === 'backing_up' ? 'refresh-cw' : 'check-circle'}
                  size={15}
                  color={colors.accent}
                />
                <Text
                  style={styles.backupPillText}
                  numberOfLines={1}
                  maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                >
                  {backupStatus === 'backing_up'
                    ? 'Backing up…'
                    : backupLastAt
                      ? `Backed up ${formatFolderRelativeTime(backupLastAt)}`
                      : 'Not backed up yet'}
                </Text>
              </View>
              <Pressable
                onPress={() => void handleHubBackupNow()}
                disabled={backupStatus === 'backing_up'}
                hitSlop={6}
                style={({ pressed }) => [
                  styles.backupPillBtn,
                  pressed && styles.categoryRowPressed,
                  backupStatus === 'backing_up' && { opacity: 0.55 },
                ]}
                accessibilityRole="button"
                accessibilityLabel="Backup now"
              >
                <Text
                  style={styles.backupPillBtnText}
                  maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                >
                  Backup Now
                </Text>
              </Pressable>
            </View>
          ) : null}

          <OpenRouterSettingsSection reembedTrigger={reembedTrigger} />

          <Section title="General">
            <CategoryRow
              icon="book-open"
              label="Library & Books"
              summary={librarySummary}
              onPress={() => setActiveCategory('library')}
            />
            <RowDivider />
            <CategoryRow
              icon="type"
              label="Reading & Display"
              summary={`${readingTranslation} · ${themeLabel}`}
              onPress={() => setActiveCategory('reading')}
            />
            <RowDivider />
            <CategoryRow
              icon="upload-cloud"
              label="Backup & Export"
              summary={backupSummary}
              onPress={() => setActiveCategory('backup')}
            />
            <RowDivider />
            <CategoryRow
              icon="lock"
              label="Privacy & Security"
              summary={appLockEnabled ? 'App Lock On' : 'App Lock & data reset'}
              onPress={() => setActiveCategory('privacy')}
            />
            <RowDivider />
            <CategoryRow
              icon="hard-drive"
              label="Storage"
              summary="On-device footprint & caches"
              onPress={() => setActiveCategory('storage')}
            />
          </Section>

          <Section title="About & Advanced">
            <CategoryRow
              icon="file-text"
              label="Acknowledgments & Licenses"
              summary="Scripture, works & software"
              onPress={() => setActiveCategory('acknowledgments')}
            />
            <RowDivider />
            <CategoryRow
              icon="sliders"
              label="Developer Options"
              summary={developerOptionsEnabled ? 'On' : 'Off'}
              onPress={() => setActiveCategory('developer')}
            />
          </Section>

          <Text style={styles.footer}>
            Resonance — local-first, zero data stored, ad-free.{'\n'}
            Everything you read and write stays on this device. Optional cloud features connect
            directly to zero-data-retention providers.
          </Text>
        </>
      )}
    </ScrollView>
  );
}

function CategoryRow({
  icon,
  label,
  summary,
  onPress,
}: {
  icon: React.ComponentProps<typeof Feather>['name'];
  label: string;
  summary?: string;
  onPress: () => void;
}): ReactNode {
  const colors = useThemeColors();
  const styles = getStyles(colors);

  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.categoryRow, pressed && styles.categoryRowPressed]}
      accessibilityRole="button"
      accessibilityLabel={summary ? `${label}, ${summary}` : label}
    >
      <View style={styles.categoryIconWrap}>
        <Feather name={icon} size={16} color={colors.accent} />
      </View>
      <View style={styles.categoryTextWrap}>
        <Text style={styles.categoryLabel} numberOfLines={1}>
          {label}
        </Text>
        {summary ? (
          <Text style={styles.categorySummary} numberOfLines={1}>
            {summary}
          </Text>
        ) : null}
      </View>
      <Feather name="chevron-right" size={16} color={colors.textTertiary} />
    </Pressable>
  );
}

// ── 1. Offline Resonance Engine (Voyage-4-Nano 512d + Qwen3-Reranker-0.6B) ──

function OfflineEngineSection(): ReactNode {
  const colors = useThemeColors();
  const styles = getStyles(colors);

  const phase = useOfflineEngineStore((s) => s.phase);
  const rerankerPhase = useOfflineEngineStore((s) => s.rerankerPhase);
  const rerankerError = useOfflineEngineStore((s) => s.rerankerError);
  const wifiOnly = useOfflineEngineStore((s) => s.wifiOnly);
  const downloadedBytes = useOfflineEngineStore((s) => s.downloadedBytes);
  const totalBytes = useOfflineEngineStore((s) => s.totalBytes);
  const groups = useOfflineEngineStore((s) => s.groups);
  const corpusManifest = useOfflineEngineStore((s) => s.corpusManifest);
  const installedWorkIds = useOfflineEngineStore((s) => s.installedWorkIds);
  const setSheetVisible = useOfflineEngineStore((s) => s.setSheetVisible);
  const setWifiOnly = useOfflineEngineStore((s) => s.setWifiOnly);
  const startDownload = useOfflineEngineStore((s) => s.startDownload);
  const pauseDownload = useOfflineEngineStore((s) => s.pauseDownload);
  const downloadReranker = useOfflineEngineStore((s) => s.downloadReranker);
  const pauseRerankerDownload = useOfflineEngineStore((s) => s.pauseRerankerDownload);
  const removeReranker = useOfflineEngineStore((s) => s.removeReranker);
  const syncCorpusManifest = useOfflineEngineStore((s) => s.syncCorpusManifest);
  const removeOfflineEngine = useOfflineEngineStore((s) => s.removeOfflineEngine);
  const refreshStatus = useOfflineEngineStore((s) => s.refreshStatus);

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
        {catalogVisible ? (
          <LibraryCatalogModal
            visible={catalogVisible}
            onClose={() => setCatalogVisible(false)}
          />
        ) : null}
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

      {catalogVisible ? (
        <LibraryCatalogModal
          visible={catalogVisible}
          onClose={() => setCatalogVisible(false)}
        />
      ) : null}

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

const AUTO_SCAN_OPTIONS: { value: FolderAutoScanFrequency; label: string }[] = [
  { value: 'on_open', label: 'On open' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'manual', label: 'Manual' },
];

function formatFolderRelativeTime(ts: number | null): string {
  if (!ts) return 'Not yet';
  const diffMin = Math.max(0, Math.round((Date.now() - ts) / 60_000));
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.round(diffHr / 24);
  return `${diffDays}d ago`;
}

function PersonalLibrarySection(): ReactNode {
  const colors = useThemeColors();
  const styles = getStyles(colors);

  const connectedFolderUri = usePersonalLibraryStore((s) => s.connectedFolderUri);
  const connectedFolderLabel = usePersonalLibraryStore((s) => s.connectedFolderLabel);
  const folderPermissionLost = usePersonalLibraryStore((s) => s.folderPermissionLost);
  const autoScanFrequency = usePersonalLibraryStore((s) => s.autoScanFrequency);
  const autoImportEnabled = usePersonalLibraryStore((s) => s.autoImportEnabled);
  const lastAutoScanAt = usePersonalLibraryStore((s) => s.lastAutoScanAt);
  const lastScannedAt = usePersonalLibraryStore((s) => s.lastScannedAt);
  const scanProgress = usePersonalLibraryStore((s) => s.scanProgress);
  const scanNotice = usePersonalLibraryStore((s) => s.scanNotice);
  const scanError = usePersonalLibraryStore((s) => s.scanError);
  const works = usePersonalLibraryStore((s) => s.works);
  const scanning = usePersonalLibraryStore((s) => s.scanning);
  const batchImporting = usePersonalLibraryStore((s) => s.batchImporting);
  const batchProgress = usePersonalLibraryStore((s) => s.batchProgress);
  const embeddingActiveBookId = usePersonalLibraryStore((s) => s.embeddingActiveBookId);
  const initialize = usePersonalLibraryStore((s) => s.initialize);
  const setAutoScanFrequency = usePersonalLibraryStore((s) => s.setAutoScanFrequency);
  const setAutoImportEnabled = usePersonalLibraryStore((s) => s.setAutoImportEnabled);
  const scanFolders = usePersonalLibraryStore((s) => s.scanFolders);
  const processEmbeddingQueue = usePersonalLibraryStore((s) => s.processEmbeddingQueue);
  const pauseEmbeddingQueue = usePersonalLibraryStore((s) => s.pauseEmbeddingQueue);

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
  const stubCount = works.filter((w) => w.syncStatus === 'needs_source_file').length;
  const pendingCount = works.filter(
    (w) =>
      w.syncStatus !== 'needs_source_file' &&
      w.totalChunks > 0 &&
      !w.ocrRequired &&
      (w.embeddingStatus === 'pending' || w.embeddingStatus === 'embedding')
  ).length;
  const errorCount = works.filter(
    (w) =>
      w.syncStatus !== 'needs_source_file' &&
      w.totalChunks > 0 &&
      !w.ocrRequired &&
      w.embeddingStatus === 'error'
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
  const lastCheckedAt = Math.max(lastScannedAt ?? 0, lastAutoScanAt ?? 0) || null;

  return (
    <Section
      title="Personal Library"
      description="Import EPUB, PDF, DOCX, Markdown, or TXT files from your device or Google Drive folder. Subfolders are scanned automatically."
    >
      <InfoRow
        label="Connected folder"
        value={
          folderPermissionLost
            ? 'Reconnect required'
            : connectedFolderLabel ?? 'Not linked'
        }
      />
      <RowDivider />
      <InfoRow
        label="Imported works"
        value={
          works.length === 0
            ? 'None yet'
            : stubCount > 0
              ? `${works.length} (${stubCount} awaiting folder)`
              : `${works.length} (${readyCount} embedded)`
        }
      />
      {connectedFolderUri || lastCheckedAt ? (
        <>
          <RowDivider />
          <InfoRow
            label="Last checked"
            value={
              scanning
                ? scanProgress
                  ? `Scanning (${scanProgress.filesFound} found)…`
                  : 'Scanning…'
                : formatFolderRelativeTime(lastCheckedAt)
            }
          />
        </>
      ) : null}
      {batchImporting && batchProgress ? (
        <>
          <RowDivider />
          <InfoRow
            label="Loading book"
            valueLines={1}
            ellipsizeMode="middle"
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
      <SegmentedRow
        label="Auto-check folder"
        options={AUTO_SCAN_OPTIONS}
        selected={autoScanFrequency}
        onChoose={setAutoScanFrequency}
      />
      <RowDivider />
      <ToggleRow
        label="Auto-import new books"
        hint="Automatically imports newly discovered books and re-attaches highlights if files move or rename."
        value={autoImportEnabled}
        onToggle={setAutoImportEnabled}
      />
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
        label={
          scanning
            ? scanProgress
              ? `Scanning folder… (${scanProgress.filesFound} found)`
              : 'Scanning folder…'
            : 'Scan folder for new books'
        }
        onPress={() =>
          void scanFolders({
            forceRestart: true,
            autoImport: autoImportEnabled,
          })
        }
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
      {folderPermissionLost ? (
        <QuietNote>
          Folder permission expired (often after an app reinstall). Tap &ldquo;Import files or
          manage folder&rdquo; to reconnect your folder — all highlights and notes stay linked.
        </QuietNote>
      ) : null}
      {stubCount > 0 ? (
        <QuietNote>
          {stubCount} restored book{stubCount === 1 ? ' has' : 's have'} your highlights and notes
          saved. Connect or scan your folder to re-attach their text automatically.
        </QuietNote>
      ) : null}
      {scanError ? <QuietNote>{scanError}</QuietNote> : null}
      {!scanError && scanNotice ? <QuietNote>{scanNotice}</QuietNote> : null}
      <EmbeddingProgressCard style={styles.embeddingCard} />
      <QuietNote>
        Edit any book&apos;s title, author, era, shelf, tags, or echo toggle anytime
        from Word → Library.
      </QuietNote>

      {importVisible ? (
        <PersonalLibraryImportModal
          visible={importVisible}
          onClose={() => setImportVisible(false)}
        />
      ) : null}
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
  { value: 'warm_night' as const, label: 'Night' },
];

const NIGHT_SCHEDULE_PRESETS = [
  { value: '21:00|06:30', label: '9p–6:30a' },
  { value: '22:00|07:00', label: '10p–7a' },
  { value: '20:00|06:00', label: '8p–6a' },
];

const NIGHT_TARGET_OPTIONS = [
  { value: 'warm_night' as const, label: 'Night Paper' },
  { value: 'dark' as const, label: 'Dark' },
];

const STARTUP_OPTIONS = [
  { value: 'resume_last' as const, label: 'Resume last' },
  { value: 'always_today' as const, label: 'Always Today' },
];

const TEXT_SCALE_OPTIONS = [
  { value: 'small' as const, label: 'S' },
  { value: 'medium' as const, label: 'M' },
  { value: 'large' as const, label: 'L' },
  { value: 'extra_large' as const, label: 'XL' },
];

function ReadingPreferencesSection(): ReactNode {
  const colors = useThemeColors();
  const styles = getStyles(colors);

  const readingFontSize = useSettingsStore((s) => s.readingFontSize);
  const readingTranslation = useSettingsStore((s) => s.readingTranslation);
  const theme = useSettingsStore((s) => s.theme);
  const themeScheduleEnabled = useSettingsStore((s) => s.themeScheduleEnabled);
  const themeNightStart = useSettingsStore((s) => s.themeNightStart);
  const themeNightEnd = useSettingsStore((s) => s.themeNightEnd);
  const themeNightTarget = useSettingsStore((s) => s.themeNightTarget);
  const textScale = useSettingsStore((s) => s.textScale);
  const smartTypography = useSettingsStore((s) => s.smartTypography);
  const showWordCount = useSettingsStore((s) => s.showWordCount);
  const collapseLongEntries = useSettingsStore((s) => s.collapseLongEntries);
  const startupBehavior = useSettingsStore((s) => s.startupBehavior);
  const reduceMotion = useSettingsStore((s) => s.reduceMotion);

  const setReadingFontSize = useSettingsStore((s) => s.setReadingFontSize);
  const setReadingTranslation = useSettingsStore((s) => s.setReadingTranslation);
  const setTheme = useSettingsStore((s) => s.setTheme);
  const setThemeScheduleEnabled = useSettingsStore((s) => s.setThemeScheduleEnabled);
  const setThemeNightStart = useSettingsStore((s) => s.setThemeNightStart);
  const setThemeNightEnd = useSettingsStore((s) => s.setThemeNightEnd);
  const setThemeNightTarget = useSettingsStore((s) => s.setThemeNightTarget);
  const setTextScale = useSettingsStore((s) => s.setTextScale);
  const setSmartTypography = useSettingsStore((s) => s.setSmartTypography);
  const setShowWordCount = useSettingsStore((s) => s.setShowWordCount);
  const setCollapseLongEntries = useSettingsStore((s) => s.setCollapseLongEntries);
  const setStartupBehavior = useSettingsStore((s) => s.setStartupBehavior);
  const setReduceMotion = useSettingsStore((s) => s.setReduceMotion);

  const currentScheduleKey = `${themeNightStart}|${themeNightEnd}`;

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
    <>
      <Section title="Reading & Display">
        <SegmentedRow
          label="Default translation"
          options={TRANSLATION_OPTIONS}
          selected={readingTranslation}
          onChoose={setReadingTranslation}
        />
        <RowDivider />
        <SegmentedRow
          label="Theme"
          options={THEME_OPTIONS}
          selected={theme}
          onChoose={setTheme}
        />
        <QuietNote>Auto follows your device appearance. Night selects low-glare warm Night Paper.</QuietNote>
        <RowDivider />
        <ToggleRow
          label="Night theme schedule"
          hint="Automatically switch to a warmer bedtime appearance overnight."
          value={themeScheduleEnabled}
          onToggle={setThemeScheduleEnabled}
        />
        {themeScheduleEnabled ? (
          <>
            <RowDivider />
            <SegmentedRow
              label="Schedule window"
              options={NIGHT_SCHEDULE_PRESETS}
              selected={currentScheduleKey}
              onChoose={(val) => {
                const [start, end] = val.split('|');
                if (start && end) {
                  setThemeNightStart(start);
                  setThemeNightEnd(end);
                }
              }}
            />
            <RowDivider />
            <SegmentedRow
              label="Night appearance"
              options={NIGHT_TARGET_OPTIONS}
              selected={themeNightTarget}
              onChoose={setThemeNightTarget}
            />
          </>
        ) : null}
        <RowDivider />
        <SegmentedRow
          label="Reading font size"
          options={FONT_SIZE_OPTIONS}
          selected={readingFontSize}
          onChoose={setReadingFontSize}
        />
        <RowDivider />
        <SegmentedRow
          label="Text scale"
          options={TEXT_SCALE_OPTIONS}
          selected={textScale}
          onChoose={setTextScale}
        />
        <Text style={[styles.previewText, { fontSize: previewSize }]}>
          The Lord is my shepherd; I shall not want.
        </Text>
      </Section>

      <Section title="Writing & Accessibility">
        <ToggleRow
          label="Smart quotes & em-dashes"
          hint="Convert -- to — and straight quotes to curly quotes as you type (off by default)."
          value={smartTypography}
          onToggle={setSmartTypography}
        />
        <RowDivider />
        <ToggleRow
          label="Show word counts"
          hint="Display unobtrusive word counts beneath journal entries."
          value={showWordCount}
          onToggle={setShowWordCount}
        />
        <RowDivider />
        <ToggleRow
          label="Collapse long entries"
          hint="Fold older entries longer than 20 lines to a tappable preview."
          value={collapseLongEntries}
          onToggle={setCollapseLongEntries}
        />
        <RowDivider />
        <SegmentedRow
          label="On launch"
          options={STARTUP_OPTIONS}
          selected={startupBehavior}
          onChoose={setStartupBehavior}
        />
        <RowDivider />
        <ToggleRow
          label="Reduce motion"
          hint="Swap slide and scroll animations for calm fades or instant transitions."
          value={reduceMotion}
          onToggle={setReduceMotion}
        />
      </Section>
    </>
  );
}

// ── 4. Privacy & Data ─────────────────────────────────────────────────────

const LOCK_GRACE_OPTIONS = [
  { value: '0', label: 'Now' },
  { value: '60000', label: '1 min' },
  { value: '300000', label: '5 min' },
  { value: '900000', label: '15 min' },
];

function formatGraceLabel(ms: number): string {
  if (ms <= 0) return 'immediately';
  if (ms === 5_000) return 'after 5s';
  if (ms < 60_000) return `after ${Math.round(ms / 1000)}s`;
  return `after ${Math.round(ms / 60_000)} min`;
}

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
  const appLockGraceMs = useSettingsStore((s) => s.appLockGraceMs);
  const privacyScreenEnabled = useSettingsStore((s) => s.privacyScreenEnabled);
  const setAppLockEnabled = useSettingsStore((s) => s.setAppLockEnabled);
  const setAppLockGraceMs = useSettingsStore((s) => s.setAppLockGraceMs);
  const setPrivacyScreenEnabled = useSettingsStore((s) => s.setPrivacyScreenEnabled);

  const [status, setStatus] = useState<string | null>(null);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [lockCaps, setLockCaps] = useState<AppLockCapabilities | null>(null);
  const [lockBusy, setLockBusy] = useState(false);
  const [passcodeModal, setPasscodeModal] = useState<PasscodeModalState>(null);

  const mountedRef = useRef(true);

  const refreshLockCaps = useCallback(async () => {
    const caps = await getAppLockCapabilities();
    if (mountedRef.current) setLockCaps(caps);
    return caps;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void refreshLockCaps();
    return () => {
      mountedRef.current = false;
    };
  }, [refreshLockCaps]);

  const confirmClearJournal = useCallback(async () => {
    await clearAllJournalData();
    setConfirmClearOpen(false);
    setStatus('Journal cleared.');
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
    const gracePhrase = formatGraceLabel(appLockGraceMs);
    if (!lockCaps) {
      return `Protect your journal with biometrics or a 4-digit passcode (locks ${gracePhrase} in background).`;
    }
    if (lockCaps.isEnrolled) {
      return lockCaps.hasPasscode
        ? `Uses ${lockCaps.biometricLabel} or passcode (locks ${gracePhrase} in background).`
        : `Uses ${lockCaps.biometricLabel} (locks ${gracePhrase} in background).`;
    }
    if (lockCaps.hasPasscode) {
      return `Uses your 4-digit passcode (locks ${gracePhrase} in background).`;
    }
    return 'Protect your journal with biometrics or a 4-digit passcode.';
  }, [lockCaps, appLockGraceMs]);

  return (
    <Section
      title="Privacy & Security"
      description="Your journal lives on this device. Lock the app, hide previews in Recents, or erase local journal data. For Drive backups and Markdown exports, open Backup & Export."
    >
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
          <SegmentedRow
            label="Lock after"
            options={LOCK_GRACE_OPTIONS}
            selected={String(appLockGraceMs)}
            onChoose={(v) => setAppLockGraceMs(Number(v))}
          />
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
      <RowDivider />
      <ToggleRow
        label="Hide content in app switcher"
        hint="Blurs journal text in Android Recents (FLAG_SECURE). Independent of App Lock."
        value={privacyScreenEnabled}
        onToggle={setPrivacyScreenEnabled}
      />
      <RowDivider />
      <ActionRow
        label="Clear all journal data"
        destructive
        onPress={() => setConfirmClearOpen(true)}
      />
      {status ? <QuietNote>{status}</QuietNote> : null}

      <ConfirmModal
        visible={confirmClearOpen}
        title="Clear journal?"
        body="This permanently removes every journal entry, voice recording, photo, and video on this device. This cannot be undone."
        confirmLabel="Clear"
        destructive
        onConfirm={() => void confirmClearJournal()}
        onCancel={() => setConfirmClearOpen(false)}
      />

      {passcodeModal !== null ? (
        <PasscodeSetupModal
          visible
          mode={passcodeModal.mode}
          title={passcodeModal.title}
          subtitle={passcodeModal.subtitle}
          onCancel={() => setPasscodeModal(null)}
          onSuccess={() => void handlePasscodeModalSuccess()}
        />
      ) : null}
    </Section>
  );
}

// ── 5. Storage ────────────────────────────────────────────────────────────

function StorageSection(): ReactNode {
  const colors = useThemeColors();
  const styles = getStyles(colors);

  const [info, setInfo] = useState<StorageInfo | null>(null);
  const [clearingCache, setClearingCache] = useState(false);

  const refreshStorage = useCallback(async () => {
    const next = await getStorageInfo();
    setInfo(next);
  }, []);

  useEffect(() => {
    let mounted = true;
    void getStorageInfo().then((i) => {
      if (mounted) setInfo(i);
    });
    return () => {
      mounted = false;
    };
  }, []);

  const handleClearCaches = useCallback(async () => {
    if (clearingCache) return;
    hapticLight();
    setClearingCache(true);
    try {
      const { freedBytes } = await clearDiaryCaches();
      await refreshStorage();
      showToast({
        message:
          freedBytes > 0
            ? `Cleared ${formatBytes(freedBytes)} of temporary cache`
            : 'Temporary caches are already clean',
        tone: 'success',
      });
    } catch {
      showToast({ message: 'Could not clear caches', tone: 'warning' });
    } finally {
      setClearingCache(false);
    }
  }, [clearingCache, refreshStorage]);

  const totalBytes =
    info && info.dbFileSizeBytes > 0
      ? info.dbFileSizeBytes
      : info?.estimatedTotalBytes ?? 0;
  const media = info?.mediaBreakdown;

  return (
    <>
      <Section title="Storage" description="Library footprint, per-package size, storage headroom.">
        {info ? (
          <>
            <InfoRow label="Total database used" value={formatBytes(totalBytes)} />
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

      <Section
        title="Media & Local Models"
        description="Space used by voice notes, photos, videos, offline models, and safe-to-clear temporary caches."
      >
        {media ? (
          <>
            <View style={styles.packageRow}>
              <View style={styles.packageLabel}>
                <Text style={styles.packageText}>Voice notes</Text>
              </View>
              <Text style={styles.packageMeta}>
                {formatBytes(media.voiceBytes)} · {media.voiceCount} clips
              </Text>
            </View>
            <RowDivider />
            <View style={styles.packageRow}>
              <View style={styles.packageLabel}>
                <Text style={styles.packageText}>Photos</Text>
              </View>
              <Text style={styles.packageMeta}>
                {formatBytes(media.photoBytes)} · {media.photoCount} items
              </Text>
            </View>
            <RowDivider />
            <View style={styles.packageRow}>
              <View style={styles.packageLabel}>
                <Text style={styles.packageText}>Videos</Text>
              </View>
              <Text style={styles.packageMeta}>
                {formatBytes(media.videoBytes)} · {media.videoCount} clips
              </Text>
            </View>
            <RowDivider />
            <View style={styles.packageRow}>
              <View style={styles.packageLabel}>
                <Text style={styles.packageText}>Local models & packs</Text>
              </View>
              <Text style={styles.packageMeta}>{formatBytes(media.modelBytes)}</Text>
            </View>
            <RowDivider />
            <View style={styles.packageRow}>
              <View style={styles.packageLabel}>
                <Text style={styles.packageText}>Temporary cache</Text>
              </View>
              <Text style={styles.packageMeta}>{formatBytes(media.cacheBytes)}</Text>
            </View>
            <RowDivider />
            <ActionRow
              label={clearingCache ? 'Clearing temporary caches…' : 'Clear temporary caches'}
              trailing="Keeps all memories intact"
              onPress={() => void handleClearCaches()}
            />
          </>
        ) : (
          <View style={styles.loadingInline}>
            <ActivityIndicator color={colors.accentMuted} size="small" />
          </View>
        )}
      </Section>
    </>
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
  const [confirmClearVectorsOpen, setConfirmClearVectorsOpen] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  const handleClearVectors = useCallback(async () => {
    await clearResonanceVectors();
    setConfirmClearVectorsOpen(false);
    setStatus('Resonance vectors cleared.');
  }, []);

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
        {developerOptionsEnabled ? (
          <>
            <RowDivider />
            <ActionRow
              label="Clear resonance vectors"
              destructive
              onPress={() => setConfirmClearVectorsOpen(true)}
            />
          </>
        ) : null}
        {status ? <QuietNote>{status}</QuietNote> : null}
      </Section>

      {developerOptionsEnabled ? (
        <ResonanceEngineOverviewCard onOpenReembedSheet={onOpenReembedSheet} />
      ) : null}

      <ConfirmModal
        visible={confirmClearVectorsOpen}
        title="Clear resonance vectors?"
        body="Embeddings of your writing will be deleted and rebuilt on next indexing. Your entries stay."
        confirmLabel="Clear"
        destructive
        onConfirm={() => void handleClearVectors()}
        onCancel={() => setConfirmClearVectorsOpen(false)}
      />
    </>
  );
}

// ── 7. Licenses & Acknowledgments ─────────────────────────────────────────

function LicensesSection(): ReactNode {
  const colors = useThemeColors();
  const styles = getStyles(colors);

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

function ConfirmModal(props: ConfirmModalProps): ReactNode {
  if (!props.visible) return null;
  return <ConfirmModalInner {...props} />;
}

function ConfirmModalInner({
  visible,
  title,
  body,
  confirmLabel,
  destructive,
  onConfirm,
  onCancel,
}: ConfirmModalProps): ReactNode {
  const colors = useThemeColors();
  const reducedMotion = useReducedMotion();
  const styles = getStyles(colors);

  return (
    <Modal
      visible={visible}
      transparent
      statusBarTranslucent
      animationType={reducedMotion ? 'none' : 'fade'}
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

const stylesCache = new WeakMap<ThemeColors, ReturnType<typeof createStyles>>();
function getStyles(colors: ThemeColors) {
  let cached = stylesCache.get(colors);
  if (!cached) {
    cached = createStyles(colors);
    stylesCache.set(colors, cached);
  }
  return cached;
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: colors.background,
    },
    headerBackBtn: {
      minWidth: 40,
      minHeight: 40,
      marginLeft: -4,
      paddingRight: spacing.sm,
      alignItems: 'flex-start',
      justifyContent: 'center',
    },
    subPageBackBtnPressed: {
      opacity: 0.55,
    },
    categoryRow: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: spacing.sm + 4,
      gap: spacing.sm + 2,
      minHeight: 48,
    },
    categoryRowPressed: {
      opacity: 0.6,
    },
    categoryIconWrap: {
      width: 30,
      height: 30,
      borderRadius: 8,
      backgroundColor: colors.background,
      alignItems: 'center',
      justifyContent: 'center',
    },
    categoryTextWrap: {
      flex: 1,
    },
    categoryLabel: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 15,
      color: colors.textPrimary,
    },
    categorySummary: {
      fontFamily: fontFamilies.sans,
      fontSize: 12.5,
      color: colors.textTertiary,
      marginTop: 1,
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
    searchBarWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingHorizontal: spacing.md,
      minHeight: 44,
      marginBottom: spacing.md,
      borderRadius: radii.md,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    searchInput: {
      flex: 1,
      minWidth: 0,
      paddingVertical: 10,
      fontFamily: fontFamilies.sans,
      fontSize: 14.5,
      color: colors.textPrimary,
    },
    backupPill: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingHorizontal: spacing.md,
      paddingVertical: 10,
      marginBottom: spacing.md,
      borderRadius: radii.md,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    backupPillLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      flex: 1,
      minWidth: 0,
    },
    backupPillText: {
      flexShrink: 1,
      fontFamily: fontFamilies.sans,
      fontSize: 13,
      color: colors.textSecondary,
    },
    backupPillBtn: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 999,
      backgroundColor: colors.accentSoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      flexShrink: 0,
    },
    backupPillBtnText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12.5,
      color: colors.accent,
    },
  });
}
