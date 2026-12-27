/**
 * EmbeddingProgressCard — dedicated live progress indicator for on-device
 * Voyage-4-Nano passage embedding.
 *
 * Renders immediately whenever:
 *   - The ONNX model is loading into memory (`loading_model`)
 *   - Passages are actively being embedded (`embedding`) with live chunk count,
 *     percentage bar, book queue position (`Book 1 of 3`), and Pause control
 *   - An error occurred (`error`) with the real diagnostic reason + Retry button
 *   - Books are waiting on the Offline Engine download (`waiting_engine`)
 */

import { useMemo, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import {
  fontFamilies,
  radii,
  spacing,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';
import { useShallow } from 'zustand/react/shallow';
import { usePersonalLibraryStore } from '../personal/personalLibraryService';
import { useOfflineEngineStore } from '../packages/offlineEngineManager';
import {
  getActiveEmbeddingModelId,
  useOpenRouterStore,
} from '../openrouter/openrouterStore';
import { formatShortModelName } from '../openrouter/indexStatusService';

interface EmbeddingProgressCardProps {
  /** Optional compact styling when pinned inside a modal header/banner. */
  compact?: boolean;
  /** Optional extra container style (only applied when the card is visible). */
  style?: ViewStyle;
  /** Optional callback when user taps "Download Engine" from the card. */
  onOpenEngineSheet?: () => void;
}

export function EmbeddingProgressCard({
  compact = false,
  style,
  onOpenEngineSheet,
}: EmbeddingProgressCardProps): ReactNode {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const embeddingProgress = usePersonalLibraryStore((s) => s.embeddingProgress);
  const pendingWorks = usePersonalLibraryStore(
    useShallow((s) =>
      s.works.filter(
        (w) =>
          w.totalChunks > 0 &&
          !w.ocrRequired &&
          (w.embeddingStatus === 'pending' || w.embeddingStatus === 'embedding')
      )
    )
  );
  const pauseEmbeddingQueue = usePersonalLibraryStore((s) => s.pauseEmbeddingQueue);
  const processEmbeddingQueue = usePersonalLibraryStore((s) => s.processEmbeddingQueue);
  const clearEmbeddingError = usePersonalLibraryStore((s) => s.clearEmbeddingError);

  const localEmbedderReady = useOfflineEngineStore(
    (s) => s.phase === 'ready' || s.groups.embedder.ready
  );
  const enginePhase = useOfflineEngineStore((s) => s.phase);
  const setEngineSheetVisible = useOfflineEngineStore((s) => s.setSheetVisible);

  const openRouterEmbedReady = useOpenRouterStore(
    (s) =>
      s.hasKey &&
      s.routingMode !== 'local_only' &&
      s.features.embeddings &&
      !s.creditsExhausted
  );
  // Subscribe to embeddingModel so caption updates immediately if user switches models
  useOpenRouterStore((s) => s.embeddingModel);
  const activeBookModel = getActiveEmbeddingModelId('books');
  const activeShortModel = formatShortModelName(activeBookModel);
  const embedderReady = localEmbedderReady || openRouterEmbedReady;

  // 1. Active model load (on-device ONNX only)
  if (embeddingProgress?.phase === 'loading_model') {
    const queueLabel =
      embeddingProgress.queueTotal > 1
        ? `Book 1 of ${embeddingProgress.queueTotal}`
        : embeddingProgress.bookTitle ?? 'Personal Library';
    return (
      <View style={[styles.card, compact && styles.cardCompact, style]}>
        <View style={styles.topRow}>
          <ActivityIndicator size="small" color={colors.accent} />
          <View style={styles.flexOne}>
            <Text style={styles.title} numberOfLines={1}>
              Loading Voyage-4-Nano embedder…
            </Text>
            <Text style={styles.sub} numberOfLines={1}>
              {queueLabel} · Preparing on-device ONNX runtime
            </Text>
          </View>
          <Pressable
            onPress={() => pauseEmbeddingQueue()}
            style={({ pressed }) => [styles.actionBtn, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Pause embedding"
          >
            <Text style={styles.actionBtnText}>Pause</Text>
          </Pressable>
        </View>
        <View style={styles.track}>
          <View style={[styles.fill, styles.fillLoading]} />
        </View>
        <Text style={styles.caption}>
          On-Device · First load takes a few seconds · runs 100% locally in background
        </Text>
      </View>
    );
  }

  // 2. Actively embedding passages
  if (embeddingProgress?.phase === 'embedding') {
    const total = Math.max(1, embeddingProgress.totalChunks);
    const done = Math.min(total, embeddingProgress.embeddedChunks);
    const pct = Math.min(100, Math.round((done / total) * 100));
    const fillPct = Math.max(3, pct);

    return (
      <View style={[styles.card, compact && styles.cardCompact, style]}>
        <View style={styles.topRow}>
          <ActivityIndicator size="small" color={colors.accent} />
          <View style={styles.flexOne}>
            <Text style={styles.title} numberOfLines={1}>
              Embedding &ldquo;{embeddingProgress.bookTitle ?? 'Book'}&rdquo;
            </Text>
            <Text style={styles.sub} numberOfLines={1}>
              {done} / {total} passages ({pct}%)
              {embeddingProgress.queueTotal > 1
                ? ` · Book ${embeddingProgress.queueIndex} of ${embeddingProgress.queueTotal}`
                : ''}
            </Text>
          </View>
          <Pressable
            onPress={() => pauseEmbeddingQueue()}
            style={({ pressed }) => [styles.actionBtn, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Pause embedding"
          >
            <Text style={styles.actionBtnText}>Pause</Text>
          </Pressable>
        </View>
        <View style={styles.track}>
          <View style={[styles.fill, { width: `${fillPct}%` }]} />
        </View>
        <View style={styles.engineRow}>
          <Feather
            name={openRouterEmbedReady ? 'cloud' : 'smartphone'}
            size={11}
            color={openRouterEmbedReady ? colors.success : colors.accent}
          />
          <Text style={styles.caption}>
            {openRouterEmbedReady
              ? `OpenRouter Cloud · ${activeShortModel} · fast cloud batch`
              : 'On-Device · Voyage-4-Nano 512d · continues locally in background'}
          </Text>
        </View>
      </View>
    );
  }

  // 3. Diagnostic error state (never silent!)
  if (embeddingProgress?.phase === 'error') {
    return (
      <View style={[styles.card, styles.errorCard, compact && styles.cardCompact, style]}>
        <View style={styles.topRow}>
          <Feather name="alert-circle" size={16} color={colors.danger} />
          <View style={styles.flexOne}>
            <Text style={[styles.title, styles.errorTitle]} numberOfLines={1}>
              Embedding paused
              {embeddingProgress.bookTitle
                ? ` · ${embeddingProgress.bookTitle}`
                : ''}
            </Text>
            <Text style={styles.errorBody}>
              {embeddingProgress.error ??
                'Embedding could not complete.'}
            </Text>
          </View>
        </View>
        <View style={styles.errorActions}>
          <Pressable
            onPress={() =>
              void processEmbeddingQueue({ force: true, retryErrors: true })
            }
            style={({ pressed }) => [styles.retryBtn, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Retry embedding"
          >
            <Feather name="refresh-cw" size={12} color={colors.surface} />
            <Text style={styles.retryBtnText}>Retry</Text>
          </Pressable>
          <Pressable
            onPress={() => clearEmbeddingError()}
            style={({ pressed }) => [styles.actionBtn, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Dismiss error"
          >
            <Text style={styles.actionBtnText}>Dismiss</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  // 4. Queued works waiting on an embedding backend (neither OpenRouter nor Local ready)
  if (!embedderReady && pendingWorks.length > 0) {
    return (
      <View style={[styles.card, compact && styles.cardCompact, style]}>
        <View style={styles.topRow}>
          <Feather name="cpu" size={15} color={colors.accent} />
          <View style={styles.flexOne}>
            <Text style={styles.title} numberOfLines={1}>
              {pendingWorks.length} book{pendingWorks.length === 1 ? '' : 's'} queued
              to embed
            </Text>
            <Text style={styles.sub} numberOfLines={2}>
              {enginePhase === 'downloading'
                ? 'Offline Engine is downloading — embedding will start automatically once ready.'
                : 'Download the Offline Engine or connect OpenRouter in Settings to embed these books.'}
            </Text>
          </View>
          <Pressable
            onPress={() => {
              onOpenEngineSheet?.();
              setEngineSheetVisible(true);
            }}
            style={({ pressed }) => [styles.actionBtn, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Open Offline Engine"
          >
            <Text style={styles.actionBtnText}>
              {enginePhase === 'downloading' ? 'View' : 'Download'}
            </Text>
          </Pressable>
        </View>
      </View>
    );
  }

  return null;
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    card: {
      backgroundColor: colors.surfaceElevated,
      borderRadius: radii.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm + 2,
      gap: 8,
      overflow: 'hidden',
    },
    cardCompact: {
      borderRadius: 0,
      borderLeftWidth: 0,
      borderRightWidth: 0,
      borderTopWidth: 0,
    },
    errorCard: {
      backgroundColor: colors.dangerSoft,
      borderColor: colors.dangerBorder,
    },
    pressed: {
      opacity: 0.65,
    },
    topRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    flexOne: {
      flex: 1,
      minWidth: 0,
    },
    title: {
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 13,
      color: colors.textPrimary,
    },
    sub: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      color: colors.textSecondary,
      marginTop: 1,
    },
    track: {
      height: 5,
      borderRadius: 3,
      backgroundColor: colors.border,
      overflow: 'hidden',
    },
    fill: {
      height: '100%',
      borderRadius: 3,
      backgroundColor: colors.accent,
    },
    fillLoading: {
      width: '28%',
      opacity: 0.7,
    },
    engineRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 6,
    },
    caption: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.sans,
      fontSize: 11,
      lineHeight: 15,
      color: colors.textTertiary,
    },
    actionBtn: {
      minHeight: 30,
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radii.sm,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.surface,
      justifyContent: 'center',
    },
    actionBtnText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.textSecondary,
    },
    errorTitle: {
      color: colors.danger,
    },
    errorBody: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      color: colors.textSecondary,
      marginTop: 2,
      lineHeight: 17,
    },
    errorActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    retryBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      minHeight: 32,
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: radii.sm,
      backgroundColor: colors.accent,
    },
    retryBtnText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.surface,
    },
  });
}
