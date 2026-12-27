/**
 * BackgroundActivityBar — calm, global, non-blocking status indicator docked
 * above the tab bar so the user can freely journal, read, and browse across
 * every tab while Personal Library imports, passage embeddings, and full-library
 * re-embeddings run in the background.
 *
 * Minimizable to a compact 48x48 circular SVG progress ring in the bottom-right
 * corner so it never covers app content. Tap the circle anytime to expand full
 * details & controls (Open, Pause, Stop, Retry); tap the chevron to collapse.
 *
 * Clearly separates:
 *   Stage 1 · Loading book into Library (fast file read, text extraction, SQLite save)
 *   Ready   · Book immediately readable with 1-tap "Open"
 *   Stage 2 · Background embedding / Full-Library re-embedding
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import Svg, { Circle } from 'react-native-svg';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  radii,
  spacing,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';
import { usePersonalLibraryStore } from '../personal/personalLibraryService';
import {
  getActiveEmbeddingModelId,
  useOpenRouterStore,
} from '../openrouter/openrouterStore';
import { formatShortModelName } from '../openrouter/indexStatusService';
import { useReembedStore } from '../openrouter/reembedService';
import { useBackupStore } from '../backup/backupStore';
import { useDiaryMediaStore } from '../diary/diaryMediaService';

interface BackgroundActivityBarProps {
  /** Bottom inset offset so the bar sits cleanly above the tab bar or screen bottom. */
  bottomOffset: number;
  /** Navigate directly to a newly loaded book in Word -> Library. */
  onOpenBook: (bookId: string) => void;
}

const READY_TOAST_TTL_MS = 12_000;
const AUTO_MINIMIZE_DELAY_MS = 4_000;

const CIRCLE_SIZE = 48;
const CIRCLE_STROKE = 3.2;
const CIRCLE_RADIUS = (CIRCLE_SIZE - CIRCLE_STROKE) / 2;
const CIRCLE_CIRCUMFERENCE = 2 * Math.PI * CIRCLE_RADIUS;

type CircleTone = 'active' | 'ready' | 'error';

interface MinimizedProgressCircleProps {
  pct: number;
  indeterminate?: boolean;
  tone: CircleTone;
  hasReadyDot?: boolean;
  accessibilityLabel: string;
  bottomOffset: number;
  onExpand: () => void;
}

function MinimizedProgressCircle({
  pct,
  indeterminate = false,
  tone,
  hasReadyDot = false,
  accessibilityLabel,
  bottomOffset,
  onExpand,
}: MinimizedProgressCircleProps): ReactNode {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const clampedPct = Math.max(0, Math.min(100, pct));
  const ringColor =
    tone === 'error'
      ? colors.danger
      : tone === 'ready'
        ? colors.success
        : colors.accent;
  const trackColor =
    tone === 'error'
      ? colors.dangerBorder
      : tone === 'ready'
        ? colors.successBorder
        : colors.border;
  const progressFrac = indeterminate
    ? 0.25
    : tone === 'ready' || tone === 'error'
      ? 1
      : Math.max(0.05, clampedPct / 100);
  const strokeDashoffset = CIRCLE_CIRCUMFERENCE * (1 - progressFrac);

  return (
    <View
      pointerEvents="box-none"
      style={[styles.circleOverlay, { bottom: bottomOffset }]}
    >
      <Pressable
        onPress={onExpand}
        style={({ pressed }) => [
          styles.circleBtn,
          tone === 'error' && styles.circleBtnError,
          pressed && styles.circleBtnPressed,
        ]}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
      >
        <Svg
          width={CIRCLE_SIZE}
          height={CIRCLE_SIZE}
          style={StyleSheet.absoluteFill}
        >
          <Circle
            cx={CIRCLE_SIZE / 2}
            cy={CIRCLE_SIZE / 2}
            r={CIRCLE_RADIUS}
            stroke={trackColor}
            strokeWidth={CIRCLE_STROKE}
            fill="none"
          />
          <Circle
            cx={CIRCLE_SIZE / 2}
            cy={CIRCLE_SIZE / 2}
            r={CIRCLE_RADIUS}
            stroke={ringColor}
            strokeWidth={CIRCLE_STROKE}
            strokeDasharray={`${CIRCLE_CIRCUMFERENCE} ${CIRCLE_CIRCUMFERENCE}`}
            strokeDashoffset={strokeDashoffset}
            strokeLinecap="round"
            rotation="-90"
            origin={`${CIRCLE_SIZE / 2}, ${CIRCLE_SIZE / 2}`}
            fill="none"
          />
        </Svg>

        {tone === 'error' ? (
          <Feather name="alert-circle" size={18} color={colors.danger} />
        ) : tone === 'ready' ? (
          <Feather name="check" size={18} color={colors.success} />
        ) : indeterminate ? (
          <ActivityIndicator size="small" color={colors.accent} />
        ) : (
          <Text style={styles.circlePctText} numberOfLines={1}>
            {clampedPct}%
          </Text>
        )}

        {hasReadyDot && tone === 'active' ? (
          <View style={styles.readyCornerDot} />
        ) : null}
      </Pressable>
    </View>
  );
}

export function BackgroundActivityBar(props: BackgroundActivityBarProps): ReactNode {
  const hasPersonalActivity = usePersonalLibraryStore((s) =>
    Boolean(
      (s.batchImporting && s.batchProgress) ||
        s.batchError ||
        s.embeddingProgress?.phase === 'loading_model' ||
        s.embeddingProgress?.phase === 'embedding' ||
        s.embeddingProgress?.phase === 'error' ||
        (s.embeddingPaused &&
          s.embeddingProgress &&
          s.embeddingProgress.totalChunks > s.embeddingProgress.embeddedChunks) ||
        s.lastImportedWork
    )
  );
  const hasReembedActivity = useReembedStore(
    (s) => s.running || (s.paused && s.total > s.completed)
  );
  const hasMediaActivity = useDiaryMediaStore(
    (s) =>
      s.processingQueueRunning ||
      (s.processingPaused &&
        s.allMedia.some(
          (m) => m.processingStatus === 'queued' || m.processingStatus === 'processing'
        ))
  );
  const hasBackupActivity = useBackupStore(
    (s) => s.status === 'backing_up' || s.status === 'restoring'
  );

  if (!hasPersonalActivity && !hasReembedActivity && !hasMediaActivity && !hasBackupActivity) {
    return null;
  }
  return <BackgroundActivityBarInner {...props} />;
}

function BackgroundActivityBarInner({
  bottomOffset,
  onOpenBook,
}: BackgroundActivityBarProps): ReactNode {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const batchImporting = usePersonalLibraryStore((s) => s.batchImporting);
  const batchProgress = usePersonalLibraryStore((s) => s.batchProgress);
  const batchError = usePersonalLibraryStore((s) => s.batchError);
  const lastImportedWork = usePersonalLibraryStore((s) => s.lastImportedWork);
  const embeddingProgress = usePersonalLibraryStore((s) => s.embeddingProgress);

  const cancelBatchImport = usePersonalLibraryStore((s) => s.cancelBatchImport);
  const clearBatchBanner = usePersonalLibraryStore((s) => s.clearBatchBanner);
  const dismissLastImported = usePersonalLibraryStore((s) => s.dismissLastImported);
  const pauseEmbeddingQueue = usePersonalLibraryStore((s) => s.pauseEmbeddingQueue);
  const processEmbeddingQueue = usePersonalLibraryStore((s) => s.processEmbeddingQueue);
  const clearEmbeddingError = usePersonalLibraryStore((s) => s.clearEmbeddingError);

  const embeddingPaused = usePersonalLibraryStore((s) => s.embeddingPaused);
  const reembedRunning = useReembedStore((s) => s.running);
  const reembedPaused = useReembedStore((s) => s.paused);
  const reembedScope = useReembedStore((s) => s.currentScopeLabel);
  const reembedCompleted = useReembedStore((s) => s.completed);
  const reembedTotal = useReembedStore((s) => s.total);
  const reembedModelId = useReembedStore((s) => s.targetModelId);
  const pauseReembed = useReembedStore((s) => s.pauseReembed);
  const resumePendingReembed = useReembedStore((s) => s.resumePendingReembed);

  const mediaQueueRunning = useDiaryMediaStore((s) => s.processingQueueRunning);
  const mediaQueuePaused = useDiaryMediaStore((s) => s.processingPaused);
  const allMedia = useDiaryMediaStore((s) => s.allMedia);
  const pauseMediaQueue = useDiaryMediaStore((s) => s.pauseMediaQueue);
  const resumeMediaQueue = useDiaryMediaStore((s) => s.resumeMediaQueue);

  const backupStatus = useBackupStore((s) => s.status);
  const backupProgress = useBackupStore((s) => s.progress);
  const isBackupActive =
    backupStatus === 'backing_up' || backupStatus === 'restoring';

  const openRouterEmbedReady = useOpenRouterStore(
    (s) =>
      s.hasKey &&
      s.routingMode !== 'local_only' &&
      s.features.embeddings &&
      !s.creditsExhausted
  );
  useOpenRouterStore((s) => s.embeddingModel);
  const activeShortModel = formatShortModelName(getActiveEmbeddingModelId('books'));

  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const userToggledRef = useRef(false);

  // Tuck the floating indicator away whenever the keyboard is open (e.g. writing in Journal).
  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const subShow = Keyboard.addListener(showEvent, () => setKeyboardVisible(true));
    const subHide = Keyboard.addListener(hideEvent, () => setKeyboardVisible(false));
    return () => {
      subShow.remove();
      subHide.remove();
    };
  }, []);

  const pendingMediaCount = useMemo(
    () =>
      allMedia.filter(
        (m) => m.processingStatus === 'queued' || m.processingStatus === 'processing'
      ).length,
    [allMedia]
  );
  const isMediaQueueVisible =
    mediaQueueRunning || (mediaQueuePaused && pendingMediaCount > 0);
  const isEmbeddingActive =
    embeddingProgress?.phase === 'loading_model' ||
    embeddingProgress?.phase === 'embedding';
  const isEmbeddingPausedState =
    embeddingPaused &&
    !isEmbeddingActive &&
    Boolean(
      embeddingProgress &&
        embeddingProgress.totalChunks > embeddingProgress.embeddedChunks
    );
  const isReembedPausedState =
    reembedPaused && !reembedRunning && reembedTotal > reembedCompleted;
  const isEmbeddingError = embeddingProgress?.phase === 'error';
  const hasAnyActivity = Boolean(
    (batchImporting && batchProgress) ||
      batchError ||
      isEmbeddingActive ||
      isEmbeddingPausedState ||
      reembedRunning ||
      isReembedPausedState ||
      isMediaQueueVisible ||
      isBackupActive ||
      isEmbeddingError ||
      lastImportedWork
  );

  // Reset manual toggle once all background activity finishes so the next job starts fresh.
  useEffect(() => {
    if (!hasAnyActivity) {
      userToggledRef.current = false;
      setMinimized(false);
    }
  }, [hasAnyActivity]);

  // Gently auto-minimize long-running embedding / re-embedding / multi-book imports
  // into the compact corner progress ring so it never blocks screens indefinitely.
  const isLongRunningJob =
    !batchError &&
    !isEmbeddingError &&
    !isEmbeddingPausedState &&
    !isReembedPausedState &&
    !mediaQueuePaused &&
    (isEmbeddingActive ||
      reembedRunning ||
      mediaQueueRunning ||
      Boolean(batchImporting && batchProgress && batchProgress.total > 1));
  useEffect(() => {
    if (!isLongRunningJob || minimized || userToggledRef.current) return;
    const delayMs = batchImporting ? 8_000 : AUTO_MINIMIZE_DELAY_MS;
    const timer = setTimeout(() => {
      if (!userToggledRef.current) {
        setMinimized(true);
      }
    }, delayMs);
    return () => clearTimeout(timer);
  }, [isLongRunningJob, batchImporting, minimized]);

  // Auto-dismiss the standalone "Loaded & ready" notice after 12s once Stage 2 isn't running.
  useEffect(() => {
    if (!lastImportedWork || batchImporting || isEmbeddingActive) return;
    const elapsed = Date.now() - lastImportedWork.timestamp;
    const remaining = Math.max(0, READY_TOAST_TTL_MS - elapsed);
    const timer = setTimeout(() => {
      dismissLastImported();
    }, remaining);
    return () => clearTimeout(timer);
  }, [lastImportedWork, batchImporting, isEmbeddingActive, dismissLastImported]);

  const handleMinimize = () => {
    userToggledRef.current = true;
    setMinimized(true);
  };

  const handleExpand = () => {
    userToggledRef.current = true;
    setMinimized(false);
  };

  if (keyboardVisible || !hasAnyActivity) return null;

  const minimizeBtn = (
    <Pressable
      onPress={handleMinimize}
      hitSlop={8}
      style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityLabel="Minimize progress bar to circle"
    >
      <Feather name="chevron-down" size={17} color={colors.textSecondary} />
    </Pressable>
  );

  // ── 1. Stage 1: Fast Book Loading into Library ─────────────────────────
  if (batchImporting && batchProgress) {
    const subFrac =
      batchProgress.stage === 'saving'
        ? 0.9
        : batchProgress.stage === 'extracting'
          ? 0.2 + ((batchProgress.stagePct ?? 10) / 100) * 0.7
          : 0.12;
    const done =
      batchProgress.imported + batchProgress.skipped + batchProgress.failed;
    const pct = Math.max(
      5,
      Math.min(100, Math.round(((done + subFrac) / Math.max(1, batchProgress.total)) * 100))
    );

    if (minimized) {
      return (
        <MinimizedProgressCircle
          pct={pct}
          tone="active"
          bottomOffset={bottomOffset}
          accessibilityLabel={`Loading book into Library (${pct}%). Tap to expand.`}
          onExpand={handleExpand}
        />
      );
    }

    const stageLabel =
      batchProgress.stage === 'reading'
        ? 'Reading file'
        : batchProgress.stage === 'downloading'
          ? 'Downloading'
          : batchProgress.stage === 'extracting'
            ? batchProgress.stagePct !== undefined && batchProgress.stagePct > 0
              ? `Extracting text (${batchProgress.stagePct}%)`
              : 'Extracting text'
            : 'Saving to Library';

    return (
      <View
        pointerEvents="box-none"
        style={[styles.overlay, { bottom: bottomOffset }]}
      >
        <View style={styles.card}>
          <View style={styles.row}>
            <View style={styles.spinnerSlot}>
              <ActivityIndicator size="small" color={colors.accent} />
            </View>
            <View style={styles.flexOne}>
              <Text style={styles.title} numberOfLines={1}>
                {batchProgress.total === 1
                  ? 'Loading book into Library'
                  : `Loading ${batchProgress.currentIndex} of ${batchProgress.total} books`}
              </Text>
              <Text style={styles.sub} numberOfLines={1} ellipsizeMode="middle">
                {stageLabel} · {batchProgress.currentFilename}
              </Text>
            </View>
            <Pressable
              onPress={() => cancelBatchImport()}
              style={({ pressed }) => [styles.ghostBtn, pressed && styles.pressed]}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Stop loading book"
            >
              <Text style={styles.ghostBtnText}>Stop</Text>
            </Pressable>
            {minimizeBtn}
          </View>
          <View style={styles.track}>
            <View style={[styles.fill, { width: `${pct}%` }]} />
          </View>
          <Text style={styles.caption} numberOfLines={2}>
            Stage 1 of 2 · Readable right away; indexing follows
          </Text>
        </View>
      </View>
    );
  }

  // ── 2. Stage 1 Error (never silent after modal closes) ─────────────────
  if (batchError) {
    if (minimized) {
      return (
        <MinimizedProgressCircle
          pct={100}
          tone="error"
          bottomOffset={bottomOffset}
          accessibilityLabel="Could not load file. Tap to view details."
          onExpand={handleExpand}
        />
      );
    }

    return (
      <View
        pointerEvents="box-none"
        style={[styles.overlay, { bottom: bottomOffset }]}
      >
        <View style={[styles.card, styles.errorCard]}>
          <View style={styles.row}>
            <Feather name="alert-circle" size={16} color={colors.danger} />
            <View style={styles.flexOne}>
              <Text style={[styles.title, styles.errorTitle]} numberOfLines={1}>
                Could not load file
              </Text>
              <Text style={styles.errorSub} numberOfLines={2}>
                {batchError}
              </Text>
            </View>
            {minimizeBtn}
            <Pressable
              onPress={() => clearBatchBanner()}
              hitSlop={8}
              style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Dismiss import error"
            >
              <Feather name="x" size={16} color={colors.textSecondary} />
            </Pressable>
          </View>
        </View>
      </View>
    );
  }

  // ── 3. Stage 2: Separate Background Embedding (with optional Ready chip) ─
  if (isEmbeddingActive && embeddingProgress) {
    const isModelLoad = embeddingProgress.phase === 'loading_model';
    const total = Math.max(1, embeddingProgress.totalChunks);
    const done = Math.min(total, embeddingProgress.embeddedChunks);
    const pct = Math.min(100, Math.round((done / total) * 100));
    const fillPct = isModelLoad ? 22 : Math.max(4, pct);

    if (minimized) {
      return (
        <MinimizedProgressCircle
          pct={pct}
          indeterminate={isModelLoad}
          tone="active"
          hasReadyDot={Boolean(lastImportedWork)}
          bottomOffset={bottomOffset}
          accessibilityLabel={
            isModelLoad
              ? 'Preparing on-device embedder. Tap to expand details.'
              : `Embedding ${embeddingProgress.bookTitle ?? 'book'} (${pct}%). Tap to expand details.`
          }
          onExpand={handleExpand}
        />
      );
    }

    return (
      <View
        pointerEvents="box-none"
        style={[styles.overlay, { bottom: bottomOffset }]}
      >
        <View style={styles.card}>
          {lastImportedWork ? (
            <View style={styles.readyBannerRow}>
              <Feather name="check-circle" size={14} color={colors.success} />
              <Text style={styles.readyBannerText} numberOfLines={1}>
                &ldquo;{lastImportedWork.title}&rdquo; loaded · ready to read
              </Text>
              <Pressable
                onPress={() => {
                  const id = lastImportedWork.bookId;
                  dismissLastImported();
                  onOpenBook(id);
                }}
                style={({ pressed }) => [styles.openPill, pressed && styles.pressed]}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={`Open ${lastImportedWork.title}`}
              >
                <Text style={styles.openPillText}>Open</Text>
              </Pressable>
              <Pressable
                onPress={() => dismissLastImported()}
                hitSlop={6}
                style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel="Dismiss ready notice"
              >
                <Feather name="x" size={14} color={colors.textTertiary} />
              </Pressable>
            </View>
          ) : null}

          <View style={styles.row}>
            <ActivityIndicator size="small" color={colors.accent} />
            <View style={styles.flexOne}>
              <Text style={styles.title} numberOfLines={1}>
                {isModelLoad
                  ? 'Preparing on-device embedder…'
                  : `Embedding "${embeddingProgress.bookTitle ?? 'Book'}"`}
              </Text>
              <Text style={styles.sub} numberOfLines={1}>
                {isModelLoad
                  ? 'Loading Voyage-4-Nano runtime · Stage 2'
                  : `${done}/${total} passages (${pct}%)${
                      embeddingProgress.queueTotal > 1
                        ? ` · Book ${embeddingProgress.queueIndex}/${embeddingProgress.queueTotal}`
                        : ''
                    } · ${openRouterEmbedReady ? activeShortModel : 'Voyage-4-Nano'}`}
              </Text>
            </View>
            <Pressable
              onPress={() => pauseEmbeddingQueue()}
              style={({ pressed }) => [styles.ghostBtn, pressed && styles.pressed]}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Pause background embedding"
            >
              <Text style={styles.ghostBtnText}>Pause</Text>
            </Pressable>
            {minimizeBtn}
          </View>
          <View style={styles.track}>
            <View style={[styles.fill, { width: `${fillPct}%` }]} />
          </View>
        </View>
      </View>
    );
  }

  // ── 3b. Full-Library Re-Embedding (runs in background across tabs & outside app) ─
  if (reembedRunning) {
    const total = Math.max(1, reembedTotal);
    const done = Math.min(total, reembedCompleted);
    const pct = Math.min(100, Math.round((done / total) * 100));
    const shortModel = reembedModelId
      ? formatShortModelName(reembedModelId)
      : activeShortModel;

    if (minimized) {
      return (
        <MinimizedProgressCircle
          pct={pct}
          tone="active"
          bottomOffset={bottomOffset}
          accessibilityLabel={`Re-embedding ${reembedScope ?? 'Library'} (${pct}%). Tap to expand details.`}
          onExpand={handleExpand}
        />
      );
    }

    return (
      <View
        pointerEvents="box-none"
        style={[styles.overlay, { bottom: bottomOffset }]}
      >
        <View style={styles.card}>
          <View style={styles.row}>
            <ActivityIndicator size="small" color={colors.accent} />
            <View style={styles.flexOne}>
              <Text style={styles.title} numberOfLines={1}>
                Re-embedding · {reembedScope ?? 'Library'}
              </Text>
              <Text style={styles.sub} numberOfLines={1}>
                {done}/{total} items ({pct}%) · {shortModel} · runs in background
              </Text>
            </View>
            <Pressable
              onPress={() => pauseReembed()}
              style={({ pressed }) => [styles.ghostBtn, pressed && styles.pressed]}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Pause library re-embedding"
            >
              <Text style={styles.ghostBtnText}>Pause</Text>
            </Pressable>
            {minimizeBtn}
          </View>
          <View style={styles.track}>
            <View style={[styles.fill, { width: `${Math.max(4, pct)}%` }]} />
          </View>
        </View>
      </View>
    );
  }

  // ── 3c. Paused Embedding / Re-Embedding Queue (#74) ────────────────────
  if (isEmbeddingPausedState && embeddingProgress) {
    const total = Math.max(1, embeddingProgress.totalChunks);
    const done = Math.min(total, embeddingProgress.embeddedChunks);
    const pct = Math.min(100, Math.round((done / total) * 100));

    if (minimized) {
      return (
        <MinimizedProgressCircle
          pct={pct}
          tone="active"
          bottomOffset={bottomOffset}
          accessibilityLabel={`Embedding paused (${pct}%). Tap to expand and resume.`}
          onExpand={handleExpand}
        />
      );
    }

    return (
      <View
        pointerEvents="box-none"
        style={[styles.overlay, { bottom: bottomOffset }]}
      >
        <View style={styles.card}>
          <View style={styles.row}>
            <Feather name="pause-circle" size={16} color={colors.accent} />
            <View style={styles.flexOne}>
              <Text style={styles.title} numberOfLines={1} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
                Indexing paused
                {embeddingProgress.bookTitle ? ` · ${embeddingProgress.bookTitle}` : ''}
              </Text>
              <Text style={styles.sub} numberOfLines={1} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
                {done}/{total} passages ({pct}%) · tap Resume to continue
              </Text>
            </View>
            <Pressable
              onPress={() => void processEmbeddingQueue({ force: true })}
              style={({ pressed }) => [styles.openPill, pressed && styles.pressed]}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Resume background embedding"
            >
              <Text style={styles.openPillText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>Resume</Text>
            </Pressable>
            {minimizeBtn}
          </View>
          <View style={styles.track}>
            <View style={[styles.fill, { width: `${Math.max(4, pct)}%` }]} />
          </View>
        </View>
      </View>
    );
  }

  if (isReembedPausedState) {
    const total = Math.max(1, reembedTotal);
    const done = Math.min(total, reembedCompleted);
    const pct = Math.min(100, Math.round((done / total) * 100));

    if (minimized) {
      return (
        <MinimizedProgressCircle
          pct={pct}
          tone="active"
          bottomOffset={bottomOffset}
          accessibilityLabel={`Re-embedding paused (${pct}%). Tap to expand and resume.`}
          onExpand={handleExpand}
        />
      );
    }

    return (
      <View
        pointerEvents="box-none"
        style={[styles.overlay, { bottom: bottomOffset }]}
      >
        <View style={styles.card}>
          <View style={styles.row}>
            <Feather name="pause-circle" size={16} color={colors.accent} />
            <View style={styles.flexOne}>
              <Text style={styles.title} numberOfLines={1} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
                Re-embedding paused · {reembedScope ?? 'Library'}
              </Text>
              <Text style={styles.sub} numberOfLines={1} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
                {done}/{total} items ({pct}%)
              </Text>
            </View>
            <Pressable
              onPress={() => void resumePendingReembed()}
              style={({ pressed }) => [styles.openPill, pressed && styles.pressed]}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Resume library re-embedding"
            >
              <Text style={styles.openPillText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>Resume</Text>
            </Pressable>
            {minimizeBtn}
          </View>
          <View style={styles.track}>
            <View style={[styles.fill, { width: `${Math.max(4, pct)}%` }]} />
          </View>
        </View>
      </View>
    );
  }

  // ── 3d. Diary Media Processing Queue (#74) ─────────────────────────────
  if (isMediaQueueVisible) {
    const readyCount = allMedia.filter((m) => m.processingStatus === 'ready').length;
    const totalCount = Math.max(1, readyCount + pendingMediaCount);
    const pct = Math.min(100, Math.max(6, Math.round((readyCount / totalCount) * 100)));

    if (minimized) {
      return (
        <MinimizedProgressCircle
          pct={pct}
          indeterminate={mediaQueueRunning && !mediaQueuePaused}
          tone="active"
          bottomOffset={bottomOffset}
          accessibilityLabel={`Indexing diary media (${pendingMediaCount} remaining). Tap to expand.`}
          onExpand={handleExpand}
        />
      );
    }

    return (
      <View
        pointerEvents="box-none"
        style={[styles.overlay, { bottom: bottomOffset }]}
      >
        <View style={styles.card}>
          <View style={styles.row}>
            {mediaQueuePaused ? (
              <Feather name="pause-circle" size={16} color={colors.accent} />
            ) : (
              <ActivityIndicator size="small" color={colors.accent} />
            )}
            <View style={styles.flexOne}>
              <Text style={styles.title} numberOfLines={1} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
                {mediaQueuePaused ? 'Media indexing paused' : 'Indexing diary media'}
              </Text>
              <Text style={styles.sub} numberOfLines={1} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
                {pendingMediaCount} {pendingMediaCount === 1 ? 'item' : 'items'} queued
              </Text>
            </View>
            <Pressable
              onPress={() => (mediaQueuePaused ? resumeMediaQueue() : pauseMediaQueue())}
              style={({ pressed }) => [
                mediaQueuePaused ? styles.openPill : styles.ghostBtn,
                pressed && styles.pressed,
              ]}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={mediaQueuePaused ? 'Resume media indexing' : 'Pause media indexing'}
            >
              <Text
                style={mediaQueuePaused ? styles.openPillText : styles.ghostBtnText}
                maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
              >
                {mediaQueuePaused ? 'Resume' : 'Pause'}
              </Text>
            </Pressable>
            {minimizeBtn}
          </View>
          <View style={styles.track}>
            <View style={[styles.fill, { width: `${pct}%` }]} />
          </View>
        </View>
      </View>
    );
  }

  // ── 4. Stage 2 Error ───────────────────────────────────────────────────
  if (isEmbeddingError && embeddingProgress) {
    if (minimized) {
      return (
        <MinimizedProgressCircle
          pct={100}
          tone="error"
          bottomOffset={bottomOffset}
          accessibilityLabel="Embedding paused with an error. Tap to view details."
          onExpand={handleExpand}
        />
      );
    }

    return (
      <View
        pointerEvents="box-none"
        style={[styles.overlay, { bottom: bottomOffset }]}
      >
        <View style={[styles.card, styles.errorCard]}>
          <View style={styles.row}>
            <Feather name="alert-circle" size={16} color={colors.danger} />
            <View style={styles.flexOne}>
              <Text style={[styles.title, styles.errorTitle]} numberOfLines={1}>
                Embedding paused
                {embeddingProgress.bookTitle ? ` · ${embeddingProgress.bookTitle}` : ''}
              </Text>
              <Text style={styles.errorSub} numberOfLines={2}>
                {embeddingProgress.error ?? 'Embedding could not complete.'}
              </Text>
            </View>
            <Pressable
              onPress={() =>
                void processEmbeddingQueue({ force: true, retryErrors: true })
              }
              style={({ pressed }) => [styles.openPill, pressed && styles.pressed]}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Retry embedding"
            >
              <Text style={styles.openPillText}>Retry</Text>
            </Pressable>
            <Pressable
              onPress={() => clearEmbeddingError()}
              hitSlop={8}
              style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Dismiss embedding error"
            >
              <Feather name="x" size={16} color={colors.textSecondary} />
            </Pressable>
          </View>
        </View>
      </View>
    );
  }

  // ── 4.5. Cloud Backup / Restore Transfer (Q18) ─────────────────────────
  if (isBackupActive) {
    const cur = backupProgress?.current ?? 0;
    const tot = Math.max(1, backupProgress?.total ?? 1);
    const pct = Math.max(5, Math.min(100, Math.round((cur / tot) * 100)));
    const label =
      backupStatus === 'restoring'
        ? 'Restoring from Google Drive'
        : 'Backing up to Google Drive';

    if (minimized) {
      return (
        <MinimizedProgressCircle
          pct={pct}
          indeterminate={cur === 0}
          tone="active"
          bottomOffset={bottomOffset}
          accessibilityLabel={`${label} (${pct}%). Tap to expand.`}
          onExpand={handleExpand}
        />
      );
    }

    return (
      <View
        style={[styles.overlay, { bottom: bottomOffset }]}
        pointerEvents="box-none"
      >
        <View style={styles.card}>
          <View style={styles.row}>
            <View style={styles.spinnerSlot}>
              <ActivityIndicator size="small" color={colors.accent} />
            </View>
            <View style={styles.flexOne}>
              <Text style={styles.title} numberOfLines={1}>
                {label}
              </Text>
              <Text style={styles.sub} numberOfLines={1}>
                {backupProgress?.stage ?? 'Syncing…'}
                {tot > 1 ? ` · ${cur}/${tot}` : ''}
              </Text>
            </View>
            {minimizeBtn}
          </View>
          <View style={styles.track}>
            <View style={[styles.fill, { width: `${pct}%` }]} />
          </View>
        </View>
      </View>
    );
  }

  // ── 5. Stage 1 Completed & Ready to Read ───────────────────────────────
  if (lastImportedWork) {
    if (minimized) {
      return (
        <MinimizedProgressCircle
          pct={100}
          tone="ready"
          bottomOffset={bottomOffset}
          accessibilityLabel={`Added ${lastImportedWork.title}. Tap to expand or open.`}
          onExpand={handleExpand}
        />
      );
    }

    return (
      <View
        pointerEvents="box-none"
        style={[styles.overlay, { bottom: bottomOffset }]}
      >
        <View style={styles.card}>
          <View style={styles.row}>
            <Feather
              name={lastImportedWork.ocrRequired ? 'file-text' : 'check-circle'}
              size={16}
              color={lastImportedWork.ocrRequired ? colors.accent : colors.success}
            />
            <View style={styles.flexOne}>
              <Text style={styles.title} numberOfLines={1}>
                {lastImportedWork.alreadyInLibrary
                  ? 'Already in Library'
                  : `Added "${lastImportedWork.title}"`}
              </Text>
              <Text style={styles.sub} numberOfLines={1}>
                {lastImportedWork.alreadyInLibrary
                  ? `"${lastImportedWork.title}" is ready to read`
                  : lastImportedWork.ocrRequired
                    ? 'Scanned PDF saved · open book to run OCR'
                    : 'Ready to read in Word → Library'}
              </Text>
            </View>
            <Pressable
              onPress={() => {
                const id = lastImportedWork.bookId;
                dismissLastImported();
                onOpenBook(id);
              }}
              style={({ pressed }) => [styles.openPill, pressed && styles.pressed]}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={`Open ${lastImportedWork.title}`}
            >
              <Text style={styles.openPillText}>Open</Text>
            </Pressable>
            <Pressable
              onPress={() => dismissLastImported()}
              hitSlop={8}
              style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Dismiss loaded book notice"
            >
              <Feather name="x" size={16} color={colors.textSecondary} />
            </Pressable>
          </View>
        </View>
      </View>
    );
  }

  return null;
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    overlay: {
      position: 'absolute',
      left: spacing.md,
      right: spacing.md,
      zIndex: 50,
    },
    circleOverlay: {
      position: 'absolute',
      right: spacing.md,
      zIndex: 50,
    },
    circleBtn: {
      width: CIRCLE_SIZE,
      height: CIRCLE_SIZE,
      borderRadius: CIRCLE_SIZE / 2,
      backgroundColor: colors.surface,
      alignItems: 'center',
      justifyContent: 'center',
      shadowColor: '#000000',
      shadowOpacity: 0.16,
      shadowRadius: 8,
      shadowOffset: { width: 0, height: 3 },
      elevation: 5,
    },
    circleBtnError: {
      backgroundColor: colors.dangerSoft,
    },
    circleBtnPressed: {
      opacity: 0.85,
      transform: [{ scale: 0.96 }],
    },
    pressed: {
      opacity: 0.65,
    },
    circlePctText: {
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 11,
      color: colors.textPrimary,
      letterSpacing: -0.2,
    },
    readyCornerDot: {
      position: 'absolute',
      top: 2,
      right: 2,
      width: 10,
      height: 10,
      borderRadius: 5,
      backgroundColor: colors.success,
      borderWidth: 1.5,
      borderColor: colors.surface,
    },
    card: {
      backgroundColor: colors.surface,
      borderRadius: radii.md,
      borderWidth: 1,
      borderColor: colors.border,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm + 2,
      gap: 7,
      overflow: 'hidden',
      shadowColor: '#000000',
      shadowOpacity: 0.14,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: 3 },
      elevation: 4,
    },
    errorCard: {
      backgroundColor: colors.dangerSoft,
      borderColor: colors.dangerBorder,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    spinnerSlot: {
      width: 22,
      height: 22,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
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
    errorTitle: {
      color: colors.danger,
    },
    sub: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      color: colors.textSecondary,
      marginTop: 1,
    },
    errorSub: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      color: colors.danger,
      marginTop: 1,
    },
    caption: {
      fontFamily: fontFamilies.sans,
      fontSize: 11,
      color: colors.textTertiary,
    },
    track: {
      height: 4,
      borderRadius: 2,
      backgroundColor: colors.background,
      overflow: 'hidden',
    },
    fill: {
      height: '100%',
      borderRadius: 2,
      backgroundColor: colors.accent,
    },
    ghostBtn: {
      minHeight: 38,
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radii.sm,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.background,
      justifyContent: 'center',
    },
    ghostBtnText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.textSecondary,
    },
    openPill: {
      minHeight: 38,
      paddingHorizontal: 11,
      paddingVertical: 5,
      borderRadius: radii.sm,
      backgroundColor: colors.accent,
      justifyContent: 'center',
    },
    openPillText: {
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 12,
      color: colors.surface,
    },
    iconBtn: {
      minWidth: 30,
      minHeight: 38,
      alignItems: 'center',
      justifyContent: 'center',
    },
    readyBannerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingBottom: 6,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
    },
    readyBannerText: {
      flex: 1,
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.success,
    },
  });
}
