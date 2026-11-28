/**
 * BackgroundActivityBar — calm, global, non-blocking status bar docked above
 * the tab bar so the user can freely journal, read, and browse across every
 * tab while Personal Library imports and embeddings run in the background.
 *
 * Clearly separates:
 *   Stage 1 · Loading book into Library (fast file read, text extraction, SQLite save)
 *   Ready   · Book immediately readable with 1-tap "Open"
 *   Stage 2 · Background embedding (Gemini Embedding 2 / Voyage-4-Nano passages)
 */

import { useEffect, useState, type ReactNode } from 'react';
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
import { colors, fontFamilies, radii, spacing } from '@resonance/theme';
import { usePersonalLibraryStore } from '../personal/personalLibraryService';
import {
  getActiveEmbeddingModelId,
  useOpenRouterStore,
} from '../openrouter/openrouterStore';
import { formatShortModelName } from '../openrouter/indexStatusService';
import { useReembedStore } from '../openrouter/reembedService';

interface BackgroundActivityBarProps {
  /** Bottom inset offset so the bar sits cleanly above the tab bar or screen bottom. */
  bottomOffset: number;
  /** Navigate directly to a newly loaded book in Word -> Library. */
  onOpenBook: (bookId: string) => void;
}

const READY_TOAST_TTL_MS = 12_000;

export function BackgroundActivityBar({
  bottomOffset,
  onOpenBook,
}: BackgroundActivityBarProps): ReactNode {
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

  const reembedRunning = useReembedStore((s) => s.running);
  const reembedScope = useReembedStore((s) => s.currentScopeLabel);
  const reembedCompleted = useReembedStore((s) => s.completed);
  const reembedTotal = useReembedStore((s) => s.total);
  const reembedModelId = useReembedStore((s) => s.targetModelId);
  const pauseReembed = useReembedStore((s) => s.pauseReembed);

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

  // Tuck the floating bar away whenever the keyboard is open (e.g. writing in Journal).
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

  const isEmbeddingActive =
    embeddingProgress?.phase === 'loading_model' ||
    embeddingProgress?.phase === 'embedding';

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

  if (keyboardVisible) return null;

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
            <ActivityIndicator size="small" color={colors.accent} />
            <View style={styles.flexOne}>
              <Text style={styles.title} numberOfLines={1}>
                {batchProgress.total === 1
                  ? 'Loading book into Library'
                  : `Loading ${batchProgress.currentIndex} of ${batchProgress.total} books`}
              </Text>
              <Text style={styles.sub} numberOfLines={1}>
                {stageLabel} · {batchProgress.currentFilename}
              </Text>
            </View>
            <Pressable
              onPress={() => cancelBatchImport()}
              style={styles.ghostBtn}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Stop loading book"
            >
              <Text style={styles.ghostBtnText}>Stop</Text>
            </Pressable>
          </View>
          <View style={styles.track}>
            <View style={[styles.fill, { width: `${pct}%` }]} />
          </View>
          <Text style={styles.caption} numberOfLines={1}>
            Stage 1 of 2 · Keep using Resonance — embedding runs separately afterward
          </Text>
        </View>
      </View>
    );
  }

  // ── 2. Stage 1 Error (never silent after modal closes) ─────────────────
  if (batchError) {
    return (
      <View
        pointerEvents="box-none"
        style={[styles.overlay, { bottom: bottomOffset }]}
      >
        <View style={[styles.card, styles.errorCard]}>
          <View style={styles.row}>
            <Feather name="alert-circle" size={16} color="#a85c5c" />
            <View style={styles.flexOne}>
              <Text style={[styles.title, styles.errorTitle]} numberOfLines={1}>
                Could not load file
              </Text>
              <Text style={styles.errorSub} numberOfLines={2}>
                {batchError}
              </Text>
            </View>
            <Pressable
              onPress={() => clearBatchBanner()}
              hitSlop={8}
              style={styles.iconBtn}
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

    return (
      <View
        pointerEvents="box-none"
        style={[styles.overlay, { bottom: bottomOffset }]}
      >
        <View style={styles.card}>
          {lastImportedWork ? (
            <View style={styles.readyBannerRow}>
              <Feather name="check-circle" size={14} color="#2f603d" />
              <Text style={styles.readyBannerText} numberOfLines={1}>
                &ldquo;{lastImportedWork.title}&rdquo; loaded · ready to read
              </Text>
              <Pressable
                onPress={() => {
                  const id = lastImportedWork.bookId;
                  dismissLastImported();
                  onOpenBook(id);
                }}
                style={styles.openPill}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={`Open ${lastImportedWork.title}`}
              >
                <Text style={styles.openPillText}>Open</Text>
              </Pressable>
              <Pressable
                onPress={() => dismissLastImported()}
                hitSlop={6}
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
              style={styles.ghostBtn}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Pause background embedding"
            >
              <Text style={styles.ghostBtnText}>Pause</Text>
            </Pressable>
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
              style={styles.ghostBtn}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Pause library re-embedding"
            >
              <Text style={styles.ghostBtnText}>Pause</Text>
            </Pressable>
          </View>
          <View style={styles.track}>
            <View style={[styles.fill, { width: `${Math.max(4, pct)}%` }]} />
          </View>
        </View>
      </View>
    );
  }

  // ── 4. Stage 2 Error ───────────────────────────────────────────────────
  if (embeddingProgress?.phase === 'error') {
    return (
      <View
        pointerEvents="box-none"
        style={[styles.overlay, { bottom: bottomOffset }]}
      >
        <View style={[styles.card, styles.errorCard]}>
          <View style={styles.row}>
            <Feather name="alert-circle" size={16} color="#a85c5c" />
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
              style={styles.openPill}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Retry embedding"
            >
              <Text style={styles.openPillText}>Retry</Text>
            </Pressable>
            <Pressable
              onPress={() => clearEmbeddingError()}
              hitSlop={8}
              style={styles.iconBtn}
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

  // ── 5. Stage 1 Completed & Ready to Read ───────────────────────────────
  if (lastImportedWork) {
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
              color={lastImportedWork.ocrRequired ? colors.accent : '#2f603d'}
            />
            <View style={styles.flexOne}>
              <Text style={styles.title} numberOfLines={1}>
                {lastImportedWork.alreadyInLibrary
                  ? `Already in Library`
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
              style={styles.openPill}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={`Open ${lastImportedWork.title}`}
            >
              <Text style={styles.openPillText}>Open</Text>
            </Pressable>
            <Pressable
              onPress={() => dismissLastImported()}
              hitSlop={8}
              style={styles.iconBtn}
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

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    left: spacing.md,
    right: spacing.md,
    zIndex: 50,
  },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    gap: 7,
    shadowColor: '#2c251d',
    shadowOpacity: 0.1,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 3 },
    elevation: 4,
  },
  errorCard: {
    backgroundColor: '#fbf2ef',
    borderColor: '#e3c4bc',
  },
  row: {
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
  errorTitle: {
    color: '#8c3f3f',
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
    color: '#7a4545',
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
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radii.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.background,
  },
  ghostBtnText: {
    fontFamily: fontFamilies.sansMedium,
    fontSize: 12,
    color: colors.textSecondary,
  },
  openPill: {
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: radii.sm,
    backgroundColor: colors.accent,
  },
  openPillText: {
    fontFamily: fontFamilies.sansSemibold,
    fontSize: 12,
    color: colors.surface,
  },
  iconBtn: {
    padding: 2,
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
    color: '#2f603d',
  },
});
