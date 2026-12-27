/**
 * Word screen — dedicated reading surface for Scripture and Library texts.
 *
 * Entry point for the Word tab: shows a Scripture/Library toggle in the
 * header, a search icon, and renders either the Scripture browser,
 * Library browser, reading view, or search screen depending on state.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import {
  BookOpenIcon,
  SearchIcon,
  SettingsIcon,
  TranslationSelector,
  XIcon,
  type RecentReadingEntry,
} from '@resonance/ui';

import {
  fontFamilies,
  layout,
  radii,
  spacing,
  useThemeColors,
  type ThemeColors,
} from '@resonance/theme';
import {
  getCachedSync,
  resolveBibleBookName,
  type LibraryBook,
  type Translation,
} from '@resonance/core';
import { useDataLayer } from '@resonance/core/data-layer-context';
import { ScriptureBrowser } from './ScriptureBrowser';
import { LibraryBrowser } from './LibraryBrowser';
import { ReadingView, type ReadingMode } from './ReadingView';
import { SearchScreen } from './SearchScreen';
import { HighlightsHub } from './HighlightsHub';

type ScreenView =
  | { name: 'browse' }
  | { name: 'reading'; mode: ReadingMode; targetVerse?: number; targetPassageId?: number }
  | { name: 'search' }
  | { name: 'notebook' };

interface HistorySlot extends RecentReadingEntry {
  mode: ReadingMode;
  targetVerse?: number;
  targetPassageId?: number;
}

export interface WordBackgroundStatus {
  label: string;
  detail?: string;
  progressPct?: number;
  onPress: () => void;
}

interface WordScreenProps {
  onOpenSettings?: () => void;
  /** Hide Settings gear in subHeader when the platform top header already renders it. */
  hideSettingsInSubHeader?: boolean;
  /** Optional mobile callback to browse & download optional Church Library books/collections. */
  onOpenCatalog?: () => void;
  /** Optional mobile callback to open Personal Library device-folder import flow. */
  onOpenImport?: () => void;
  /** Optional mobile callback to edit metadata on a personal imported book. */
  onEditBookMetadata?: (book: LibraryBook) => void;
  /** Optional mobile callback to jump to a Journal segment (e.g. from Echoes sheet). */
  onOpenJournalSegment?: (segmentId: string) => void;
  /** Optional revision counter to refresh the Library browser after imports/edits. */
  libraryRevision?: number;
  /** Incrementing signal (e.g. tapping the active Word tab) returns to the browse list. */
  resetSignal?: number;
  /** Optional live background sync/download/embedding banner (Mobile). */
  backgroundStatus?: WordBackgroundStatus | null;
  /** Deep-link: auto-open this book on mount or when changed */
  initialBook?: string;
  /** Deep-link: chapter number */
  initialChapter?: number;
  /** Deep-link: scroll to this verse */
  initialVerse?: number;
  /** Deep-link: scroll to this Library passage ID */
  initialPassageId?: number;
  /** Incrementing nonce so repeated deep-links to the exact same verse/book re-open cleanly. */
  deepLinkNonce?: number;
  /** Optional callback fired when exiting ReadingView so mobile host can clear local deep-link state. */
  onExitReading?: () => void;
  /** Optional bottom safe-area inset forwarded to full-screen reader modals. */
  bottomInset?: number;
  /** Whether the Word tab is currently focused (scopes Android hardware BackHandler and flushes reading progress). */
  isTabFocused?: boolean;
}

export function WordScreen({
  onOpenSettings,
  hideSettingsInSubHeader = false,
  onOpenCatalog,
  onOpenImport,
  onEditBookMetadata,
  onOpenJournalSegment,
  libraryRevision = 0,
  resetSignal = 0,
  backgroundStatus = null,
  initialBook,
  initialChapter,
  initialVerse,
  initialPassageId,
  deepLinkNonce = 0,
  onExitReading,
  bottomInset = 0,
  isTabFocused = true,
}: WordScreenProps): ReactNode {
  const colors = useThemeColors();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [surface, setSurface] = useState<'scripture' | 'library'>('scripture');
  const [translation, setTranslation] = useState<Translation>(() => {
    const cached = getCachedSync<{ translation?: string }>('/api/settings');
    const saved = cached?.translation?.toLowerCase();
    if (saved === 'kjv' || saved === 'web') {
      return saved.toUpperCase() as Translation;
    }
    return 'WEB';
  });
  const [view, setView] = useState<ScreenView>({ name: 'browse' });
  const [historyStack, setHistoryStack] = useState<HistorySlot[]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);
  const navigatingHistoryRef = useRef(false);
  const [lastReadPosition, setLastReadPosition] = useState<{
    bookId: string;
    chapter: number;
    verseRef: string;
  } | null>(null);
  const [continueDismissed, setContinueDismissed] = useState(false);

  const dataLayer = useDataLayer();
  const chapterCountCacheRef = useRef<Map<string, number>>(new Map());
  const appliedDeepLinkKeyRef = useRef<string | null>(null);
  const prevResetSignalRef = useRef(resetSignal);

  // Record visited reading locations in a max-30 back/forward history stack
  useEffect(() => {
    if (view.name !== 'reading') return;
    if (navigatingHistoryRef.current) {
      navigatingHistoryRef.current = false;
      return;
    }
    const slot: HistorySlot =
      view.mode.kind === 'scripture'
        ? {
            mode: view.mode,
            targetVerse: view.targetVerse,
            bookId: view.mode.bookName,
            chapter: view.mode.chapter,
            verse: view.targetVerse,
            label: view.targetVerse
              ? `${view.mode.bookName} ${view.mode.chapter}:${view.targetVerse}`
              : `${view.mode.bookName} ${view.mode.chapter}`,
            timestamp: Date.now(),
          }
        : {
            mode: view.mode,
            targetPassageId: view.targetPassageId,
            bookId: view.mode.bookId,
            chapter: 1,
            label: view.mode.bookId.replace(/[-_]/g, ' '),
            timestamp: Date.now(),
          };
    setHistoryStack((prev) => {
      const base = historyIdx >= 0 ? prev.slice(0, historyIdx + 1) : prev;
      const top = base[base.length - 1];
      if (
        top &&
        top.bookId === slot.bookId &&
        top.chapter === slot.chapter &&
        top.verse === slot.verse &&
        top.targetPassageId === slot.targetPassageId
      ) {
        return base;
      }
      const next = [...base, slot].slice(-30);
      setHistoryIdx(next.length - 1);
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  const handleHistoryBack = useCallback(() => {
    if (historyIdx <= 0) return;
    const nextIdx = historyIdx - 1;
    const slot = historyStack[nextIdx];
    if (!slot) return;
    navigatingHistoryRef.current = true;
    setHistoryIdx(nextIdx);
    setSurface(slot.mode.kind);
    setView({
      name: 'reading',
      mode: slot.mode,
      targetVerse: slot.targetVerse,
      targetPassageId: slot.targetPassageId,
    });
  }, [historyIdx, historyStack]);

  const handleHistoryForward = useCallback(() => {
    if (historyIdx >= historyStack.length - 1) return;
    const nextIdx = historyIdx + 1;
    const slot = historyStack[nextIdx];
    if (!slot) return;
    navigatingHistoryRef.current = true;
    setHistoryIdx(nextIdx);
    setSurface(slot.mode.kind);
    setView({
      name: 'reading',
      mode: slot.mode,
      targetVerse: slot.targetVerse,
      targetPassageId: slot.targetPassageId,
    });
  }, [historyIdx, historyStack]);

  const handleSelectRecent = useCallback(
    (entry: RecentReadingEntry) => {
      const idx = historyStack.findIndex(
        (s) =>
          s.bookId === entry.bookId &&
          s.chapter === entry.chapter &&
          s.timestamp === entry.timestamp
      );
      if (idx >= 0) {
        const slot = historyStack[idx];
        navigatingHistoryRef.current = true;
        setHistoryIdx(idx);
        setSurface(slot.mode.kind);
        setView({
          name: 'reading',
          mode: slot.mode,
          targetVerse: slot.targetVerse,
          targetPassageId: slot.targetPassageId,
        });
      }
    },
    [historyStack]
  );

  // Return to browse when user taps the active Word tab
  useEffect(() => {
    if (resetSignal !== prevResetSignalRef.current) {
      prevResetSignalRef.current = resetSignal;
      appliedDeepLinkKeyRef.current = null;
      setView({ name: 'browse' });
      onExitReading?.();
    }
  }, [resetSignal, onExitReading]);

  // Load saved translation preference on mount
  useEffect(() => {
    dataLayer
      .getSettings()
      .then((settings) => {
        const saved = settings?.translation?.toLowerCase();
        if (saved === 'kjv' || saved === 'web') {
          setTranslation(saved.toUpperCase() as Translation);
        }
      })
      .catch(() => {});
  }, [dataLayer]);

  const refreshLastReadPosition = useCallback(() => {
    dataLayer
      .getLastReadPosition?.()
      .then((pos) => {
        if (pos) setLastReadPosition(pos);
      })
      .catch(() => {});
  }, [dataLayer]);

  useEffect(() => {
    refreshLastReadPosition();
  }, [refreshLastReadPosition]);

  // Helper: fetch and cache chapter count for a book+translation
  const resolveTotalChapters = useCallback(
    async (bookName: string, tr: Translation, knownTotal?: number): Promise<number> => {
      const key = `${tr}:${bookName}`;
      if (knownTotal && knownTotal > 0) {
        chapterCountCacheRef.current.set(key, knownTotal);
        return knownTotal;
      }
      const cached = chapterCountCacheRef.current.get(key);
      if (cached && cached > 0) return cached;
      try {
        const chapters = await dataLayer.getChapters(bookName, tr);
        const count = chapters.length || 1;
        chapterCountCacheRef.current.set(key, count);
        return count;
      } catch {
        return 1;
      }
    },
    [dataLayer]
  );

  // Apply deep-link on mount or whenever deep-link props change
  useEffect(() => {
    if (!initialBook) return;
    const key = `${initialBook}|${initialChapter ?? ''}|${initialVerse ?? ''}|${initialPassageId ?? ''}|${deepLinkNonce}`;
    if (appliedDeepLinkKeyRef.current === key) return;
    appliedDeepLinkKeyRef.current = key;

    const canonicalBibleBook = resolveBibleBookName(initialBook);
    if (canonicalBibleBook) {
      const chapter = initialChapter != null && initialChapter > 0 ? initialChapter : 1;
      setSurface('scripture');
      void resolveTotalChapters(canonicalBibleBook, translation).then((total) => {
        setView({
          name: 'reading',
          mode: {
            kind: 'scripture',
            bookName: canonicalBibleBook,
            chapter,
            translation,
            totalChapters: total,
          },
          targetVerse: initialVerse,
        });
      });
    } else {
      // Any non-Bible book ID (slugs like "augustine-confessions", "personal_...", "voice_...")
      setSurface('library');
      setView({
        name: 'reading',
        mode: { kind: 'library', bookId: initialBook },
        targetPassageId: initialPassageId,
      });
    }
  }, [
    initialBook,
    initialChapter,
    initialVerse,
    initialPassageId,
    deepLinkNonce,
    translation,
    resolveTotalChapters,
  ]);

  // ── Handlers ──────────────────────────────────────────────────────────────

  const persistTranslation = useCallback(
    (nextTranslation: Translation) => {
      setTranslation(nextTranslation);
      void dataLayer
        .setSetting?.('translation', nextTranslation.toLowerCase())
        ?.catch(() => {});
    },
    [dataLayer]
  );

  const openScriptureChapter = useCallback(
    async (
      bookName: string,
      chapter: number,
      totalOrVerse?: number,
      explicitVerse?: number
    ) => {
      const canonical = resolveBibleBookName(bookName) ?? bookName;
      const total = await resolveTotalChapters(canonical, translation, totalOrVerse);
      setSurface('scripture');
      setView({
        name: 'reading',
        mode: {
          kind: 'scripture',
          bookName: canonical,
          chapter,
          translation,
          totalChapters: total,
        },
        targetVerse: explicitVerse,
      });
    },
    [translation, resolveTotalChapters]
  );

  const openScriptureFromBrowser = useCallback(
    (bookName: string, chapter: number, totalChapters?: number) => {
      void openScriptureChapter(bookName, chapter, totalChapters, undefined);
    },
    [openScriptureChapter]
  );

  const openScriptureFromSearch = useCallback(
    (bookName: string, chapter: number, verse?: number) => {
      void openScriptureChapter(bookName, chapter, undefined, verse);
    },
    [openScriptureChapter]
  );

  const openLibraryBook = useCallback((bookId: string, passageId?: number) => {
    setSurface('library');
    setView({
      name: 'reading',
      mode: { kind: 'library', bookId },
      targetPassageId: passageId,
    });
  }, []);

  const navigateChapter = useCallback(
    async (bookName: string, chapter: number, verse?: number) => {
      const canonical = resolveBibleBookName(bookName) ?? bookName;
      // Reuse known totalChapters immediately when staying in the same book!
      const existingTotal =
        view.name === 'reading' &&
        view.mode.kind === 'scripture' &&
        view.mode.bookName === canonical &&
        view.mode.translation === translation
          ? view.mode.totalChapters
          : undefined;

      const total = await resolveTotalChapters(canonical, translation, existingTotal);
      setView({
        name: 'reading',
        mode: {
          kind: 'scripture',
          bookName: canonical,
          chapter,
          translation,
          totalChapters: total,
        },
        targetVerse: verse,
      });
    },
    [view, translation, resolveTotalChapters]
  );

  const handleChangeTranslation = useCallback(
    (nextTranslation: Translation) => {
      persistTranslation(nextTranslation);
      if (view.name === 'reading' && view.mode.kind === 'scripture') {
        const { bookName, chapter } = view.mode;
        void resolveTotalChapters(bookName, nextTranslation).then((total) => {
          setView({
            name: 'reading',
            mode: {
              kind: 'scripture',
              bookName,
              chapter,
              translation: nextTranslation,
              totalChapters: total,
            },
          });
        });
      }
    },
    [view, persistTranslation, resolveTotalChapters]
  );

  const handleExitReading = useCallback(() => {
    appliedDeepLinkKeyRef.current = null;
    setView({ name: 'browse' });
    setContinueDismissed(false);
    refreshLastReadPosition();
    onExitReading?.();
  }, [refreshLastReadPosition, onExitReading]);

  const handleResumeReading = useCallback(() => {
    if (!lastReadPosition) return;
    const pos = lastReadPosition;
    const canonicalBibleBook = resolveBibleBookName(pos.bookId);
    if (canonicalBibleBook) {
      void openScriptureChapter(canonicalBibleBook, pos.chapter || 1);
    } else {
      openLibraryBook(pos.bookId);
    }
  }, [lastReadPosition, openScriptureChapter, openLibraryBook]);

  // ── Render ────────────────────────────────────────────────────────────────

  if (view.name === 'search') {
    return (
      <SearchScreen
        onCancel={() => setView({ name: 'browse' })}
        onOpenScripture={openScriptureFromSearch}
        onOpenLibrary={openLibraryBook}
        isTabFocused={isTabFocused}
      />
    );
  }

  if (view.name === 'notebook') {
    return (
      <HighlightsHub
        onBack={() => setView({ name: 'browse' })}
        onOpenScripture={openScriptureFromSearch}
        onOpenLibrary={openLibraryBook}
        isTabFocused={isTabFocused}
      />
    );
  }

  if (view.name === 'reading') {
    return (
      <ReadingView
        mode={view.mode}
        onNavigateChapter={navigateChapter}
        onChangeTranslation={handleChangeTranslation}
        onOpenLibraryBook={openLibraryBook}
        onOpenJournalSegment={onOpenJournalSegment}
        canGoBackHistory={historyIdx > 0}
        canGoForwardHistory={historyIdx >= 0 && historyIdx < historyStack.length - 1}
        onHistoryBack={handleHistoryBack}
        onHistoryForward={handleHistoryForward}
        recentHistory={historyStack}
        onSelectRecent={handleSelectRecent}
        onBack={handleExitReading}
        initialVerse={view.targetVerse}
        initialPassageId={view.targetPassageId}
        bottomInset={bottomInset}
        isTabFocused={isTabFocused}
      />
    );
  }

  // Inline top header card for Continue Reading (never floats over bottom books!)
  const continueReadingBanner =
    lastReadPosition && !continueDismissed ? (
      <View style={styles.continueCard}>
        <Pressable
          onPress={handleResumeReading}
          style={({ pressed }) => [
            styles.continueCardMain,
            pressed && styles.pressed,
          ]}
          accessibilityRole="button"
          accessibilityLabel={`Continue reading ${lastReadPosition.verseRef}`}
        >
          <View style={styles.continueTextCol}>
            <Text style={styles.continueLabel} numberOfLines={1}>Continue Reading</Text>
            <Text style={styles.continueRef} numberOfLines={1}>
              {lastReadPosition.verseRef}
            </Text>
          </View>
          <Text style={styles.continueAction}>Resume →</Text>
        </Pressable>
        <Pressable
          onPress={() => setContinueDismissed(true)}
          hitSlop={8}
          style={({ pressed }) => [
            styles.continueDismissBtn,
            pressed && styles.pressed,
          ]}
          accessibilityRole="button"
          accessibilityLabel="Dismiss continue reading"
        >
          <XIcon size={14} color={colors.textTertiary} />
        </Pressable>
      </View>
    ) : null;

  const browseListHeader =
    backgroundStatus || continueReadingBanner ? (
      <View style={styles.browseHeaderStack}>
        {backgroundStatus ? (
          <Pressable
            onPress={backgroundStatus.onPress}
            style={({ pressed }) => [
              styles.bgStatusCard,
              pressed && styles.pressed,
            ]}
            accessibilityRole="button"
            accessibilityLabel={backgroundStatus.label}
          >
            <View style={styles.bgStatusRow}>
              <View style={styles.continueTextCol}>
                <Text style={styles.bgStatusLabel} numberOfLines={1}>
                  {backgroundStatus.label}
                </Text>
                {backgroundStatus.detail ? (
                  <Text style={styles.bgStatusDetail} numberOfLines={1}>
                    {backgroundStatus.detail}
                  </Text>
                ) : null}
              </View>
              {typeof backgroundStatus.progressPct === 'number' ? (
                <Text style={styles.bgStatusPct}>
                  {backgroundStatus.progressPct}%
                </Text>
              ) : null}
            </View>
            {typeof backgroundStatus.progressPct === 'number' ? (
              <View style={styles.bgProgressTrack}>
                <View
                  style={[
                    styles.bgProgressFill,
                    {
                      width: `${Math.max(4, Math.min(100, backgroundStatus.progressPct))}%`,
                    },
                  ]}
                />
              </View>
            ) : null}
          </Pressable>
        ) : null}
        {continueReadingBanner}
      </View>
    ) : null;

  return (
    <View style={styles.screen}>
      <View style={styles.subHeader}>
        <View style={styles.toggle}>
          {(['scripture', 'library'] as const).map((s) => {
            const active = surface === s;
            const label = s === 'scripture' ? 'Scripture' : 'Library';
            return (
              <Pressable
                key={s}
                onPress={() => setSurface(s)}
                style={({ pressed }) => [
                  styles.toggleItem,
                  active && styles.toggleItemActive,
                  pressed && !active && styles.pressed,
                ]}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
              >
                <Text
                  style={[
                    styles.toggleText,
                    active && styles.toggleTextActive,
                  ]}
                  numberOfLines={1}
                >
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <View style={styles.headerRight}>
          {surface === 'scripture' ? (
            <TranslationSelector
              value={translation}
              onChange={persistTranslation}
              placement="top"
            />
          ) : null}
          <Pressable
            onPress={() => setView({ name: 'notebook' })}
            hitSlop={8}
            style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Commonplace Book (Highlights and Notes)"
          >
            <BookOpenIcon size={19} color={colors.textSecondary} />
          </Pressable>
          <Pressable
            onPress={() => setView({ name: 'search' })}
            hitSlop={8}
            style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Search"
          >
            <SearchIcon size={20} color={colors.textSecondary} />
          </Pressable>
          {onOpenSettings && !hideSettingsInSubHeader ? (
            <Pressable
              onPress={onOpenSettings}
              hitSlop={8}
              style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Settings"
            >
              <SettingsIcon size={20} color={colors.textSecondary} />
            </Pressable>
          ) : null}
        </View>
      </View>

      {surface === 'scripture' ? (
        <ScriptureBrowser
          translation={translation}
          onOpenChapter={openScriptureFromBrowser}
          ListHeaderComponent={browseListHeader}
          isTabFocused={isTabFocused}
        />
      ) : (
        <LibraryBrowser
          onOpenBook={openLibraryBook}
          onOpenCatalog={onOpenCatalog}
          onOpenImport={onOpenImport}
          onEditBookMetadata={onEditBookMetadata}
          libraryRevision={libraryRevision}
          ListHeaderComponent={browseListHeader}
        />
      )}
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    screen: {
      flex: 1,
      backgroundColor: colors.background,
    },
    pressed: {
      opacity: 0.6,
    },
    subHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.xs,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
      backgroundColor: colors.background,
    },
    toggle: {
      flexDirection: 'row',
      flexShrink: 1,
      minWidth: 0,
      borderRadius: radii.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.surface,
      padding: 2,
    },
    toggleItem: {
      minHeight: 34,
      minWidth: 0,
      justifyContent: 'center',
      paddingVertical: 6,
      paddingHorizontal: 11,
      borderRadius: radii.sm,
    },
    toggleItemActive: {
      backgroundColor: colors.accent,
    },
    toggleText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13,
      color: colors.textSecondary,
    },
    toggleTextActive: {
      color: colors.surface,
    },
    headerRight: {
      flexDirection: 'row',
      alignItems: 'center',
      flexShrink: 0,
      gap: 2,
    },
    iconBtn: {
      width: 36,
      height: 36,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radii.sm,
    },
    browseHeaderStack: {
      gap: spacing.sm,
    },
    continueCard: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.surface,
      borderRadius: radii.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      paddingLeft: spacing.md,
      paddingRight: spacing.xs,
      paddingVertical: spacing.sm,
      overflow: 'hidden',
    },
    continueCardMain: {
      flex: 1,
      minWidth: 0,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    continueTextCol: {
      flex: 1,
      minWidth: 0,
      gap: 1,
    },
    continueLabel: {
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 11,
      letterSpacing: 0.5,
      textTransform: 'uppercase',
      color: colors.textTertiary,
    },
    continueRef: {
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 16,
      color: colors.textPrimary,
    },
    continueAction: {
      flexShrink: 0,
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13,
      color: colors.accent,
    },
    continueDismissBtn: {
      flexShrink: 0,
      width: 36,
      height: 36,
      alignItems: 'center',
      justifyContent: 'center',
      marginLeft: 2,
    },
    bgStatusCard: {
      backgroundColor: colors.accentSoft,
      borderRadius: radii.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.accentMuted,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      gap: 6,
      overflow: 'hidden',
    },
    bgStatusRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    bgStatusLabel: {
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 13,
      color: colors.textPrimary,
    },
    bgStatusDetail: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      color: colors.textSecondary,
    },
    bgStatusPct: {
      flexShrink: 0,
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 12.5,
      color: colors.accent,
    },
    bgProgressTrack: {
      height: 4,
      borderRadius: 2,
      backgroundColor: colors.border,
      overflow: 'hidden',
    },
    bgProgressFill: {
      height: '100%',
      backgroundColor: colors.accent,
    },
  });
