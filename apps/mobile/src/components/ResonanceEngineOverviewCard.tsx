/**
 * ResonanceEngineOverviewCard — compact, calm top-of-Settings status card.
 *
 * Shows in one glance:
 *   - Active mode (`OpenRouter Cloud` / `Hybrid` / `On-Device`)
 *   - Active embedder, reranker, and Life Diary summary
 *   - A collapsible `Index Coverage` drawer (auto-collapsed to 1 summary line
 *     when everything is ready; auto-expanded only when something needs action,
 *     like re-embedding for a custom model or downloading the free Bible pack).
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import {
  formatCredits,
  modelSupportsMultimodalEmbeddings,
  rawUsdToCredits,
} from '@resonance/core';
import {
  fontFamilies,
  radii,
  spacing,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';
import {
  backfillMissingActiveSpaceItems,
  formatShortModelName,
  getIndexCoverageReport,
  repairDeviceVectorHealth,
  runDeviceHealthAudit,
  type DeviceHealthAuditReport,
  type EngineBadgeKind,
  type HealthCheckStatus,
  type IndexCoverageReport,
  type ScopeCoverageStatus,
} from '../openrouter/indexStatusService';
import { useOpenRouterStore } from '../openrouter/openrouterStore';
import { useOfflineEngineStore } from '../packages/offlineEngineManager';
import { usePersonalLibraryStore } from '../personal/personalLibraryService';
import { useReembedStore } from '../openrouter/reembedService';

interface Props {
  onOpenReembedSheet: (modelId: string) => void;
}

function ModePill({
  kind,
  text,
}: {
  kind: EngineBadgeKind;
  text: string;
}): ReactNode {
  const { colors, isDark } = useTheme();
  const styles = useMemo(() => createStyles(colors, isDark), [colors, isDark]);
  const pillStyle =
    kind === 'cloud'
      ? styles.pillCloud
      : kind === 'preembedded'
        ? styles.pillPreembedded
        : kind === 'local'
          ? styles.pillLocal
          : kind === 'hybrid'
            ? styles.pillHybrid
            : styles.pillOff;
  const textStyle =
    kind === 'cloud'
      ? styles.pillCloudText
      : kind === 'preembedded'
        ? styles.pillPreembeddedText
        : kind === 'local'
          ? styles.pillLocalText
          : kind === 'hybrid'
            ? styles.pillHybridText
            : styles.pillOffText;
  const iconName: React.ComponentProps<typeof Feather>['name'] =
    kind === 'cloud'
      ? 'cloud'
      : kind === 'preembedded'
        ? 'package'
        : kind === 'local'
          ? 'smartphone'
          : kind === 'hybrid'
            ? 'layers'
            : 'minus-circle';

  return (
    <View style={[styles.pill, pillStyle]}>
      <Feather name={iconName} size={11} color={textStyle.color} />
      <Text style={[styles.pillText, textStyle]} numberOfLines={1}>
        {text}
      </Text>
    </View>
  );
}

function StatusDot({ status }: { status: ScopeCoverageStatus }): ReactNode {
  const { colors } = useTheme();
  const bg =
    status === 'ready'
      ? colors.success
      : status === 'partial'
        ? '#c07a28'
        : status === 'missing'
          ? colors.danger
          : colors.textTertiary;
  return <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: bg }} />;
}

function HealthIcon({ status }: { status: HealthCheckStatus }): ReactNode {
  const { colors } = useTheme();
  if (status === 'ok') {
    return <Feather name="check-circle" size={13} color={colors.success} />;
  }
  if (status === 'warn') {
    return <Feather name="alert-circle" size={13} color="#c07a28" />;
  }
  return <Feather name="x-circle" size={13} color={colors.danger} />;
}

export function ResonanceEngineOverviewCard({
  onOpenReembedSheet,
}: Props): ReactNode {
  const { colors, isDark } = useTheme();
  const styles = useMemo(() => createStyles(colors, isDark), [colors, isDark]);

  const fundingSource = useOpenRouterStore((s) => s.fundingSource);
  const qualityTier = useOpenRouterStore((s) => s.qualityTier);
  const keyStatus = useOpenRouterStore((s) => s.keyStatus);
  const hasKey = useOpenRouterStore((s) => s.hasKey);
  const routingMode = useOpenRouterStore((s) => s.routingMode);
  const features = useOpenRouterStore((s) => s.features);
  const embeddingModel = useOpenRouterStore((s) => s.embeddingModel);
  const rerankerModel = useOpenRouterStore((s) => s.rerankerModel);
  const transcriptionModel = useOpenRouterStore((s) => s.transcriptionModel);
  const visionModel = useOpenRouterStore((s) => s.visionModel);
  const creditsExhausted = useOpenRouterStore((s) => s.creditsExhausted);

  const offlinePhase = useOfflineEngineStore((s) => s.phase);
  const rerankerPhase = useOfflineEngineStore((s) => s.rerankerPhase);
  const installedWorkCount = useOfflineEngineStore((s) => s.installedWorkIds.length);
  const setEngineSheetVisible = useOfflineEngineStore((s) => s.setSheetVisible);

  const libraryRevision = usePersonalLibraryStore((s) => s.libraryRevision);
  const reembedRunning = useReembedStore((s) => s.running);

  const [report, setReport] = useState<IndexCoverageReport | null>(null);
  const [health, setHealth] = useState<DeviceHealthAuditReport | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [repairing, setRepairing] = useState(false);
  const [backfilling, setBackfilling] = useState(false);
  const [actionNote, setActionNote] = useState<string | null>(null);
  const [coverageOpen, setCoverageOpen] = useState(false);
  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadReport = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setRefreshing(true);
    try {
      const next = await getIndexCoverageReport();
      const audit = await runDeviceHealthAudit(next);
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      setReport(next);
      setHealth(audit);
      // Auto-expand only when initial re-embedding or storage repair is needed
      if (next.customSpaceNeedsInitialReembed || audit.overallStatus === 'needs_repair') {
        setCoverageOpen(true);
      }
    } finally {
      if (mountedRef.current && seq === loadSeqRef.current) {
        setRefreshing(false);
      }
    }
  }, []);

  const handleRepairHealth = useCallback(async () => {
    setRepairing(true);
    setActionNote(null);
    try {
      const { purgedTruncated, cleanedOrphans } = await repairDeviceVectorHealth();
      const total = purgedTruncated + cleanedOrphans;
      if (mountedRef.current) {
        setActionNote(
          total > 0
            ? `Cleaned ${total.toLocaleString()} invalid/orphaned vector rows.`
            : 'Storage already clean.'
        );
      }
      await loadReport();
    } finally {
      if (mountedRef.current) setRepairing(false);
    }
  }, [loadReport]);

  const handleBackfillMissing = useCallback(async () => {
    setBackfilling(true);
    setActionNote(null);
    try {
      const res = await backfillMissingActiveSpaceItems();
      const parts = [
        res.journalEmbedded > 0 ? `${res.journalEmbedded} journal` : null,
        res.highlightsEmbedded > 0 ? `${res.highlightsEmbedded} highlights` : null,
        res.personalQueued ? 'personal books queued' : null,
      ].filter(Boolean);
      if (mountedRef.current) {
        setActionNote(
          parts.length > 0
            ? `Indexed: ${parts.join(', ')}.`
            : 'Everything eligible is already embedded.'
        );
      }
      await loadReport();
    } finally {
      if (mountedRef.current) setBackfilling(false);
    }
  }, [loadReport]);

  useEffect(() => {
    void loadReport();
  }, [
    loadReport,
    hasKey,
    routingMode,
    features,
    embeddingModel,
    rerankerModel,
    transcriptionModel,
    visionModel,
    creditsExhausted,
    offlinePhase,
    rerankerPhase,
    installedWorkCount,
    libraryRevision,
    reembedRunning,
  ]);

  const pipeline = report?.pipeline;
  const needsRepair = health?.overallStatus === 'needs_repair';
  const needsAction = Boolean(
    needsRepair ||
      (report &&
        (report.totalMissingInActiveSpace > 0 ||
          (report.pipeline.isVoyage4Space && !report.biblePreembeddedReady)))
  );

  const accordionDotStatus: ScopeCoverageStatus = needsRepair
    ? 'missing'
    : needsAction
      ? 'partial'
      : 'ready';

  const summaryLine =
    !report
      ? 'Auditing device chunks & vectors…'
      : health
        ? health.headline
        : 'Ready';

  const hasRepairableSqlIssues = Boolean(
    health && (health.truncatedVectors > 0 || health.orphanedVectors > 0)
  );
  const canBackfillMissingDirectly = Boolean(
    report &&
      report.totalMissingInActiveSpace > 0 &&
      (pipeline?.isVoyage4Space
        ? report.biblePreembeddedReady &&
          (pipeline.journalEngine === 'cloud' || pipeline.localEmbedderInstalled)
        : false)
  );

  return (
    <View style={styles.wrapper}>
      <View style={styles.headerRow}>
        <Text style={styles.sectionTitle}>Resonance Engine</Text>
        <Pressable
          onPress={() => void loadReport()}
          hitSlop={10}
          style={({ pressed }) => [pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel="Refresh engine status and run health audit"
        >
          {refreshing ? (
            <ActivityIndicator size="small" color={colors.accent} />
          ) : (
            <Feather name="refresh-cw" size={14} color={colors.textTertiary} />
          )}
        </Pressable>
      </View>

      <View style={styles.card}>
        {!pipeline ? (
          <View style={styles.loadingBox}>
            <ActivityIndicator color={colors.accent} />
          </View>
        ) : (
          <>
            {/* Compact 1-glance summary */}
            <View style={styles.topRow}>
              <View style={{ flex: 1, gap: 3 }}>
                <Text style={styles.activeModelLine} numberOfLines={1}>
                  {pipeline.booksEngine === 'cloud'
                    ? formatShortModelName(pipeline.booksModel)
                    : pipeline.booksEngine === 'local'
                      ? 'Voyage-4-Nano (512d)'
                      : 'Embedder not downloaded'}
                  {pipeline.rerankerEngine !== 'off'
                    ? ` · ${formatShortModelName(pipeline.rerankerModel)}`
                    : ''}
                </Text>
                <Text style={styles.subLine} numberOfLines={1}>
                  {pipeline.isVoyage4Space
                    ? 'Voyage-4 shared space (zero re-embed)'
                    : 'Custom vector space'}
                  {pipeline.diaryEngine === 'cloud' ? ' · Life Diary active' : ''}
                  {fundingSource === 'resonance_credits' &&
                  keyStatus?.limitRemainingUsd != null
                    ? ` · ${formatCredits(rawUsdToCredits(keyStatus.limitRemainingUsd), { compact: true })}`
                    : ''}
                </Text>
              </View>
              <ModePill
                kind={pipeline.overallMode}
                text={
                  pipeline.overallMode === 'cloud'
                    ? `${
                        fundingSource === 'resonance_credits' ? 'Cloud' : 'BYOK'
                      } · ${
                        qualityTier === 'light'
                          ? 'Light'
                          : qualityTier === 'balanced'
                            ? 'Balanced'
                            : qualityTier === 'deep'
                              ? 'Deep'
                              : 'Custom'
                      }`
                    : pipeline.overallLabel
                }
              />
            </View>

            <View style={styles.divider} />

            {/* Collapsible Index Coverage & Health Audit Row */}
            <Pressable
              onPress={() => setCoverageOpen((v) => !v)}
              style={({ pressed }) => [styles.accordionHeader, pressed && styles.pressed]}
              accessibilityRole="button"
            >
              <StatusDot status={accordionDotStatus} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.accordionTitle}>Index Coverage & Health</Text>
                <Text style={styles.accordionSub} numberOfLines={1}>
                  {summaryLine}
                </Text>
              </View>
              <Feather
                name={coverageOpen ? 'chevron-up' : 'chevron-down'}
                size={16}
                color={colors.textTertiary}
              />
            </Pressable>

            {coverageOpen ? (
              <View style={styles.expandedBody}>
                <View style={styles.divider} />

                {/* Concise Vector Space & Multimodal note */}
                <View style={styles.noteBox}>
                  <Text style={styles.noteText}>
                    {pipeline.isVoyage4Space
                      ? 'Shared Voyage-4 Space: Pre-embedded Bible & Church packs work out of the box with zero API cost, and On-Device + OpenRouter Voyage-4 vectors mix seamlessly.'
                      : `Custom Space (${formatShortModelName(pipeline.activeSearchModel)}): Pre-embedded Voyage-4 packs stay safe if you switch back, but won't mix with this model until re-embedded.`}
                  </Text>
                  {pipeline.diaryEngine === 'cloud' ? (
                    <Text style={styles.noteSub}>
                      {modelSupportsMultimodalEmbeddings(pipeline.activeSearchModel)
                        ? `Multimodal: Photos embed directly as pixels + text via ${formatShortModelName(pipeline.activeSearchModel)}.`
                        : 'Multimodal: Voice, Photos & Videos work with any embedder via Whisper & Gemini Vision (Google/multimodal embedder is optional for direct pixel vectors).'}
                    </Text>
                  ) : null}
                </View>

                <View style={styles.divider} />

                {/* 5-Scope Coverage Rows */}
                <View style={styles.scopesList}>
                  {report.scopes.map((scope) => (
                    <View key={scope.scope} style={styles.scopeRow}>
                      <StatusDot status={scope.status} />
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <View style={styles.scopeTopLine}>
                          <Text style={styles.scopeLabel}>{scope.label}</Text>
                          <Text style={styles.scopeCount}>{scope.countLabel}</Text>
                        </View>
                        <Text style={styles.scopeSource}>{scope.sourceBadge}</Text>
                      </View>
                    </View>
                  ))}

                  {/* On-Device Chunk & Storage Health Audit */}
                  {health ? (
                    <View style={styles.auditBox}>
                      <View style={styles.auditHeader}>
                        <Text style={styles.auditTitle}>Device Health Audit</Text>
                        <Pressable
                          onPress={() => void loadReport()}
                          hitSlop={8}
                          disabled={refreshing}
                          style={({ pressed }) => [pressed && styles.pressed]}
                          accessibilityRole="button"
                        >
                          <Text style={styles.auditRefreshText}>
                            {refreshing ? 'Checking…' : 'Re-verify'}
                          </Text>
                        </Pressable>
                      </View>
                      {health.checks.map((chk) => (
                        <View key={chk.id} style={styles.auditRow}>
                          <View style={{ marginTop: 2 }}>
                            <HealthIcon status={chk.status} />
                          </View>
                          <View style={{ flex: 1 }}>
                            <Text style={styles.auditLabel}>{chk.label}</Text>
                            <Text style={styles.auditDetail}>{chk.detail}</Text>
                          </View>
                        </View>
                      ))}
                      {actionNote ? (
                        <Text style={styles.actionNoteText}>{actionNote}</Text>
                      ) : null}
                    </View>
                  ) : null}

                  {hasRepairableSqlIssues ? (
                    <Pressable
                      onPress={() => void handleRepairHealth()}
                      disabled={repairing}
                      style={({ pressed }) => [styles.ctaBtnSecondary, pressed && styles.pressed]}
                      accessibilityRole="button"
                    >
                      <Feather name="tool" size={14} color={colors.accent} />
                      <Text style={styles.ctaBtnSecondaryText}>
                        {repairing
                          ? 'Repairing storage…'
                          : 'Repair & clean invalid/orphaned vectors'}
                      </Text>
                    </Pressable>
                  ) : null}

                  {!pipeline.isVoyage4Space &&
                  report.totalMissingInActiveSpace > 0 &&
                  hasKey ? (
                    <Pressable
                      onPress={() => onOpenReembedSheet(pipeline.activeSearchModel)}
                      style={({ pressed }) => [styles.ctaBtn, pressed && styles.pressed]}
                      accessibilityRole="button"
                    >
                      <Feather name="layers" size={14} color={colors.surface} />
                      <Text style={styles.ctaBtnText}>
                        Re-embed for {formatShortModelName(pipeline.activeSearchModel)}
                      </Text>
                    </Pressable>
                  ) : pipeline.isVoyage4Space && !report.biblePreembeddedReady ? (
                    <Pressable
                      onPress={() => setEngineSheetVisible(true)}
                      style={({ pressed }) => [styles.ctaBtnSecondary, pressed && styles.pressed]}
                      accessibilityRole="button"
                    >
                      <Feather name="download" size={14} color={colors.accent} />
                      <Text style={styles.ctaBtnSecondaryText}>
                        Download pre-embedded Bible pack (~4 MB)
                      </Text>
                    </Pressable>
                  ) : canBackfillMissingDirectly ? (
                    <Pressable
                      onPress={() => void handleBackfillMissing()}
                      disabled={backfilling}
                      style={({ pressed }) => [styles.ctaBtnSecondary, pressed && styles.pressed]}
                      accessibilityRole="button"
                    >
                      <Feather name="zap" size={14} color={colors.accent} />
                      <Text style={styles.ctaBtnSecondaryText}>
                        {backfilling
                          ? 'Embedding missing items…'
                          : `Embed ${report.totalMissingInActiveSpace.toLocaleString()} missing ${report.totalMissingInActiveSpace === 1 ? 'item' : 'items'} now`}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              </View>
            ) : null}
          </>
        )}
      </View>
    </View>
  );
}

function createStyles(colors: ThemeColors, isDark: boolean) {
  return StyleSheet.create({
    wrapper: {
      marginBottom: spacing.lg,
    },
    pressed: {
      opacity: 0.65,
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: spacing.xs,
    },
    sectionTitle: {
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 12,
      letterSpacing: 0.9,
      textTransform: 'uppercase',
      color: colors.textTertiary,
    },
    card: {
      backgroundColor: colors.surface,
      borderRadius: radii.md,
      borderWidth: 1,
      borderColor: colors.border,
      overflow: 'hidden',
    },
    loadingBox: {
      padding: spacing.lg,
      alignItems: 'center',
    },
    divider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: colors.border,
    },
    topRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      padding: spacing.md,
    },
    activeModelLine: {
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 14,
      color: colors.textPrimary,
    },
    subLine: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      color: colors.textSecondary,
    },
    pill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: 9,
      paddingVertical: 4,
      borderRadius: 999,
      borderWidth: StyleSheet.hairlineWidth,
    },
    pillText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 11,
    },
    pillCloud: {
      backgroundColor: colors.successSoft,
      borderColor: colors.successBorder,
    },
    pillCloudText: {
      color: colors.success,
    },
    pillPreembedded: {
      backgroundColor: colors.accentSoft,
      borderColor: colors.border,
    },
    pillPreembeddedText: {
      color: colors.accent,
    },
    pillLocal: {
      backgroundColor: isDark ? '#1e2730' : '#eef2f6',
      borderColor: isDark ? '#324252' : '#cad5e0',
    },
    pillLocalText: {
      color: isDark ? '#98b4d0' : '#34506b',
    },
    pillHybrid: {
      backgroundColor: isDark ? '#2c2418' : '#faf3e6',
      borderColor: isDark ? '#4d3e26' : '#e2cca3',
    },
    pillHybridText: {
      color: isDark ? '#ddb472' : '#80561b',
    },
    pillOff: {
      backgroundColor: colors.background,
      borderColor: colors.border,
    },
    pillOffText: {
      color: colors.textTertiary,
    },
    accordionHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      minHeight: 48,
      paddingHorizontal: spacing.md,
      paddingVertical: 12,
    },
    accordionTitle: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13.5,
      color: colors.textPrimary,
    },
    accordionSub: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      color: colors.textSecondary,
      marginTop: 1,
    },
    expandedBody: {
      backgroundColor: colors.background,
    },
    noteBox: {
      padding: spacing.md,
      gap: 5,
    },
    noteText: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      lineHeight: 17,
      color: colors.textPrimary,
    },
    noteSub: {
      fontFamily: fontFamilies.sans,
      fontSize: 11.5,
      lineHeight: 16,
      color: colors.textSecondary,
    },
    scopesList: {
      padding: spacing.md,
      gap: 10,
    },
    scopeRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 9,
    },
    scopeTopLine: {
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      gap: spacing.xs,
    },
    scopeLabel: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13,
      color: colors.textPrimary,
    },
    scopeCount: {
      flexShrink: 0,
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      color: colors.textSecondary,
    },
    scopeSource: {
      fontFamily: fontFamilies.sans,
      fontSize: 11.5,
      color: colors.textTertiary,
      marginTop: 1,
    },
    ctaBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 7,
      minHeight: 42,
      marginTop: 4,
      paddingVertical: 10,
      paddingHorizontal: spacing.md,
      borderRadius: radii.sm,
      backgroundColor: colors.accent,
    },
    ctaBtnText: {
      flexShrink: 1,
      textAlign: 'center',
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13,
      lineHeight: 18,
      color: colors.surface,
    },
    ctaBtnSecondary: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 7,
      minHeight: 42,
      marginTop: 4,
      paddingVertical: 9,
      paddingHorizontal: spacing.md,
      borderRadius: radii.sm,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    ctaBtnSecondaryText: {
      flexShrink: 1,
      textAlign: 'center',
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13,
      lineHeight: 18,
      color: colors.accent,
    },
    auditBox: {
      marginTop: 4,
      padding: 10,
      borderRadius: radii.sm,
      backgroundColor: colors.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      gap: 8,
    },
    auditHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    auditTitle: {
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 11.5,
      letterSpacing: 0.4,
      textTransform: 'uppercase',
      color: colors.textTertiary,
    },
    auditRefreshText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 11.5,
      color: colors.accent,
    },
    auditRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 8,
    },
    auditLabel: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12.5,
      color: colors.textPrimary,
    },
    auditDetail: {
      fontFamily: fontFamilies.sans,
      fontSize: 11.5,
      lineHeight: 15.5,
      color: colors.textSecondary,
      marginTop: 1,
    },
    actionNoteText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 11.5,
      color: colors.success,
      marginTop: 2,
    },
  });
}
