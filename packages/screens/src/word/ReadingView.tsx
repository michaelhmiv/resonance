/**
 * ReadingView v2 — Resonance's book-grade contemplative reading surface.
 *
 * Capabilities:
 *   - In-reader `Aa` typography sheet (typeface, 14–28px size, line spacing,
 *     margins, alignment) on Resonance's signature warm cream paper
 *   - Rich block formatting (chapter headings, paragraphs, blockquotes, poetry,
 *     epigraphs, lists, ornamental dividers, inline tappable Scripture refs)
 *   - Scripture Reader Flow vs. Verse-by-Verse Study mode
 *   - Continuous vertical scroll with hierarchical TOC accordion drawer
 *     (Contents · Notes · Bookmarks) and exact per-book position resume
 *   - In-Book Find bar (Exact keyword + Semantic concept search) with chapter
 *     grouping and match highlighting
 *   - Zero-mode phrase highlighting (word/sentence snapping handles, 4 semantic
 *     colors, Fill/Underline styles, W3C durable anchors, collapsible margin notes
 *     with #tags) automatically embedded into Resonance vectors
 *   - Bidirectional `Echoes ✦` sheet showing resonant Journal entries, Highlights,
 *     Scripture, and Library Voices right from the page you're reading
 */

import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  ActivityIndicator,
  Animated,
  AppState,
  BackHandler,
  FlatList,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ViewToken,
} from 'react-native';

import {
  FONT_SCALE_CAPS,
  fontFamilies,
  radii,
  spacing,
  useReaderPalette,
  useReducedMotion,
  useThemeColors,
  withAlpha,
  type ReaderThemePalette,
} from '@resonance/theme';
import {
  DEFAULT_READER_PREFERENCES,
  bindHighlightsToBlocks,
  buildCumulativeWordCounts,
  buildScriptureBlocks,
  estimateChapterRemainingMinutes,
  estimateRemainingMinutesFromPrefix,
  extractQuoteAffixes,
  formatPassageCitation,
  getSentenceRange,
  parseReaderPreferences,
  reconstructBookDocument,
  resolveBibleBookName,
  resolveBookmarkBlockIndex,
  searchBlocksKeyword,
  serializeReaderPreferences,
  stepRangeByWord,
  type BookChapter,
  type Bookmark,
  type Highlight,
  type HighlightStyle,
  type InBookSearchHit,
  type LibraryBook,
  type ReaderPreferences,
  type ReadingBlock,
  type ResonanceCard,
  type ResonanceResult,
  type TextRange,
  type Translation,
  type VersePassage,
} from '@resonance/core';
import { useDataLayer } from '@resonance/core/data-layer-context';
import {
  BookDrawerModal,
  BookmarkButton,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  ListIcon,
  NoteModal,
  PassageEchoesSheet,
  ReaderAppearanceSheet,
  ReaderGestureLayer,
  ReaderSkeleton,
  ReferencePreviewPopover,
  RichBlockText,
  SearchIcon,
  SelectionActionBar,
  SparklesIcon,
  TranslationSelector,
  TypeIcon,
  XIcon,
  copyTextToClipboard,
  getEchoCardKey,
  hapticLight,
  hapticSelection,
  shareTextNative,
  showToast,
  useKeepScreenAwake,
  type BookDrawerTab,
  type RecentReadingEntry,
  type ReferencePreviewMode,
} from '@resonance/ui';
import { CrossRefInline } from './CrossRefInline';

// ── Types & Helpers ─────────────────────────────────────────────────────────

const READER_PREFS_SETTING_KEY = 'reader_prefs_v2';
const TOUCH_MIN = 40;

function formatNoteDate(iso: string): string {
  try {
    const d = new Date(iso);
    const diff = Date.now() - d.getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `${days}d ago`;
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  } catch {
    return '';
  }
}

function resolveFontFamily(pref: ReaderPreferences['fontFamily']): string {
  if (pref === 'sans') return fontFamilies.sans;
  if (pref === 'serif') return Platform.OS === 'ios' ? 'Georgia' : 'serif';
  return fontFamilies.serif;
}

function resolveHorizontalPadding(margin: ReaderPreferences['margin']): number {
  if (margin === 'compact') return 14;
  if (margin === 'wide') return 30;
  return 22;
}

export type ReadingMode =
  | {
      kind: 'scripture';
      bookName: string;
      chapter: number;
      translation: Translation;
      totalChapters: number;
    }
  | { kind: 'library'; bookId: string };

interface ReadingViewProps {
  mode: ReadingMode;
  onChangeTranslation?: (t: Translation) => void;
  onNavigateChapter?: (bookName: string, chapter: number, verse?: number) => void;
  /** Optional: jump to another Library book (e.g. from Echoes sheet). */
  onOpenLibraryBook?: (bookId: string, passageId?: number) => void;
  /** Optional: jump to a Journal segment (e.g. from Echoes sheet). */
  onOpenJournalSegment?: (segmentId: string) => void;
  /** Reading history back/forward navigation stack. */
  canGoBackHistory?: boolean;
  canGoForwardHistory?: boolean;
  onHistoryBack?: () => void;
  onHistoryForward?: () => void;
  recentHistory?: RecentReadingEntry[];
  onSelectRecent?: (entry: RecentReadingEntry) => void;
  onBack: () => void;
  /** Optional: scroll to this verse number after load (Scripture deep linking). */
  initialVerse?: number;
  /** Optional: scroll to this passage ID after load (Library deep linking). */
  initialPassageId?: number;
  /** Optional bottom safe-area inset forwarded to full-screen reader modals. */
  bottomInset?: number;
  /** Whether the Word tab is currently focused (scopes Android BackHandler and flushes reading progress). */
  isTabFocused?: boolean;
}

const EMPTY_HIGHLIGHTS: Highlight[] = Object.freeze([]) as unknown as Highlight[];
const EMPTY_TAGS: string[] = [];
const CHAPTER_CACHE_MAX = 8;

interface CachedChapterDoc {
  blocks: ReadingBlock[];
  chapters: BookChapter[];
  totalWords: number;
  libraryBook: LibraryBook | null;
}

interface ActiveSelectionState {
  block: ReadingBlock;
  range: TextRange;
  existingHighlight: Highlight | null;
}

// ── Memoized Rich Reading Block Row ─────────────────────────────────────────

interface BlockRowProps {
  block: ReadingBlock;
  isScripture: boolean;
  scriptureFlow: boolean;
  prefs: ReaderPreferences;
  theme: ReaderThemePalette;
  highlights: Highlight[];
  activeSelectionRange: TextRange | null;
  searchQuery: string;
  isActiveSearchHit: boolean;
  isFlashing: boolean;
  flashOpacity: Animated.Value;
  expandedNoteIds: Set<string>;
  crossRefList?: string[];
  onSelectBlock: (block: ReadingBlock) => void;
  onLongPressCompare?: (block: ReadingBlock) => void;
  onPressHighlight: (block: ReadingBlock, highlight: Highlight) => void;
  onToggleNote: (highlightId: string) => void;
  onEditNote: (block: ReadingBlock, highlight: Highlight) => void;
  onLoadCrossRefs: (refs: string[]) => Promise<Record<string, string[]>>;
  onNavigateScriptureRef: (ref: string) => void;
  onPreviewCrossRef?: (ref: string) => void;
  onPressFootnoteRef?: (target: string, label: string) => void;
}

const ReadingBlockRow = memo(function ReadingBlockRow({
  block,
  isScripture,
  scriptureFlow,
  prefs,
  theme,
  highlights,
  activeSelectionRange,
  searchQuery,
  isActiveSearchHit,
  isFlashing,
  flashOpacity,
  expandedNoteIds,
  crossRefList,
  onSelectBlock,
  onLongPressCompare,
  onPressHighlight,
  onToggleNote,
  onEditNote,
  onLoadCrossRefs,
  onNavigateScriptureRef,
  onPreviewCrossRef,
  onPressFootnoteRef,
}: BlockRowProps): ReactNode {
  const fontFamily = resolveFontFamily(prefs.fontFamily);
  const lineHeight = Math.round(prefs.fontSize * prefs.lineHeightMultiplier);
  const textAlign = prefs.align === 'justify' ? 'justify' : 'left';
  const annotatedHighlights = useMemo(
    () => highlights.filter((h) => h.note_text && h.note_text.trim().length > 0),
    [highlights]
  );

  // Ornamental divider
  if (block.kind === 'divider') {
    return (
      <View style={styles.dividerBlock}>
        <Text style={[styles.dividerGlyph, { color: theme.accentMuted }]}>❦</Text>
      </View>
    );
  }

  // Book / Chapter Headings
  if (block.kind === 'h1' || block.kind === 'h2' || block.kind === 'h3' || block.kind === 'title') {
    const isMajor = block.kind === 'h1' || block.kind === 'title';
    return (
      <View
        style={[
          styles.headingBlock,
          isMajor && styles.headingBlockMajor,
          { borderBottomColor: theme.border },
        ]}
      >
        {isMajor ? (
          <View style={[styles.headingRule, { backgroundColor: theme.accentMuted }]} />
        ) : null}
        <Text
          style={[
            isMajor ? styles.h1Text : styles.h2Text,
            { color: theme.textPrimary },
          ]}
        >
          {block.text}
        </Text>
      </View>
    );
  }

  const isSelectedBlock = activeSelectionRange !== null;

  const baseTextStyle = [
    {
      fontFamily:
        block.kind === 'blockquote' || block.kind === 'epigraph'
          ? fontFamilies.serifItalic
          : fontFamily,
      fontStyle:
        block.kind === 'blockquote' || block.kind === 'epigraph'
          ? ('italic' as const)
          : ('normal' as const),
      fontSize:
        block.kind === 'epigraph'
          ? Math.max(14, prefs.fontSize - 1)
          : prefs.fontSize,
      lineHeight,
      color:
        block.kind === 'blockquote' || block.kind === 'epigraph'
          ? theme.textSecondary
          : theme.textPrimary,
      textAlign: block.kind === 'epigraph' ? ('center' as const) : textAlign,
    },
  ];

  const verseLabel =
    isScripture && block.verseStart != null
      ? `${block.verseStart}${
          block.verseEnd != null && block.verseEnd !== block.verseStart
            ? `–${block.verseEnd}`
            : ''
        }`
      : null;

  const leadingVerseInline =
    isScripture && scriptureFlow && verseLabel ? (
      <Text
        style={{
          fontFamily: fontFamilies.sansSemibold,
          fontSize: Math.max(10, Math.round(prefs.fontSize * 0.58)),
          color: theme.accentMuted,
        }}
      >
        {`${verseLabel} `}
      </Text>
    ) : null;

  const hasNote = annotatedHighlights.length > 0;
  const primaryHlColor = highlights[0]?.color ?? null;

  return (
    <View
      style={[
        styles.blockOuter,
        isScripture && scriptureFlow && styles.blockOuterFlow,
      ]}
    >
      {isFlashing ? (
        <Animated.View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            {
              backgroundColor: withAlpha(theme.accent, 0.24),
              borderRadius: radii.sm,
              opacity: flashOpacity,
            },
          ]}
        />
      ) : null}
      <Pressable
        onPress={() => onSelectBlock(block)}
        onLongPress={() =>
          isScripture && onLongPressCompare ? onLongPressCompare(block) : onSelectBlock(block)
        }
        delayLongPress={240}
        style={({ pressed }) => [
          styles.blockInner,
          block.kind === 'blockquote' && [
            styles.blockquoteWrap,
            { borderLeftColor: theme.quoteBar },
          ],
          block.kind === 'poetry' && styles.poetryWrap,
          block.kind === 'epigraph' && styles.epigraphWrap,
          block.kind === 'list_item' && styles.listItemWrap,
          isSelectedBlock && {
            backgroundColor: withAlpha(theme.accent, 0.08),
            borderRadius: radii.sm,
          },
          pressed && !isSelectedBlock && styles.blockPressed,
        ]}
      >
        {isScripture && !scriptureFlow && verseLabel ? (
          <View style={styles.verseGutter}>
            <Text
              selectable={false}
              style={[styles.verseMarginNum, { color: theme.textTertiary }]}
              maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
            >
              {verseLabel}
            </Text>
            {primaryHlColor || hasNote ? (
              <View style={styles.gutterIndicators}>
                {primaryHlColor ? (
                  <View style={[styles.gutterDot, { backgroundColor: primaryHlColor }]} />
                ) : null}
                {hasNote ? (
                  <Text
                    style={[styles.gutterNoteGlyph, { color: theme.accent }]}
                    maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                  >
                    ✎
                  </Text>
                ) : null}
              </View>
            ) : null}
          </View>
        ) : null}

        {block.kind === 'list_item' ? (
          <Text style={[styles.listBullet, { color: theme.accentMuted }]}>•</Text>
        ) : null}

        <View style={styles.blockTextCol}>
          <RichBlockText
            text={block.text}
            spans={block.spans}
            highlights={highlights}
            activeSelection={activeSelectionRange}
            searchQuery={searchQuery}
            isActiveSearchHit={isActiveSearchHit}
            theme={theme}
            baseTextStyle={baseTextStyle}
            leadingInline={leadingVerseInline}
            onPressHighlight={(hl) => onPressHighlight(block, hl)}
            onPressScriptureRef={onPreviewCrossRef ?? onNavigateScriptureRef}
            onPressFootnoteRef={onPressFootnoteRef}
          />
        </View>
      </Pressable>

      {/* Collapsible Margin Note Accordions */}
      {annotatedHighlights.map((hl) => {
        const expanded = expandedNoteIds.has(hl.id);
        return (
          <View
            key={hl.id}
            style={[
              styles.noteAccordion,
              {
                borderLeftColor: hl.color,
                backgroundColor: withAlpha(hl.color, 0.09),
              },
            ]}
          >
            <Pressable
              onPress={() => onToggleNote(hl.id)}
              hitSlop={8}
              style={({ pressed }) => [
                styles.noteAccordionHeader,
                pressed && styles.pressed,
              ]}
              accessibilityRole="button"
              accessibilityLabel={expanded ? 'Collapse margin note' : 'Expand margin note'}
            >
              <Text style={[styles.noteAccordionToggle, { color: theme.accent }]}>
                {expanded ? '▾ Margin note' : '▸ Margin note'}
              </Text>
              {hl.tags && hl.tags.length > 0 ? (
                <Text
                  style={[styles.noteAccordionTags, { color: theme.textTertiary }]}
                  numberOfLines={1}
                >
                  {hl.tags.map((t) => `#${t}`).join(' ')}
                </Text>
              ) : null}
            </Pressable>

            {expanded ? (
              <Pressable
                onPress={() => onEditNote(block, hl)}
                style={({ pressed }) => [
                  styles.noteAccordionBody,
                  pressed && styles.pressed,
                ]}
                accessibilityRole="button"
                accessibilityLabel="Edit margin note"
              >
                <Text
                  style={[styles.noteAccordionText, { color: theme.textSecondary }]}
                >
                  {hl.note_text}
                </Text>
                {hl.note_updated_at ? (
                  <Text style={[styles.noteTimestamp, { color: theme.textTertiary }]}>
                    {formatNoteDate(hl.note_updated_at)} · Tap to edit
                  </Text>
                ) : null}
              </Pressable>
            ) : null}
          </View>
        );
      })}

      {/* Scripture Lazy Cross-References (in Study mode) */}
      {isScripture && !scriptureFlow ? (
        <CrossRefInline
          verseRef={block.anchorRef}
          refs={crossRefList}
          loadRefs={onLoadCrossRefs}
          onNavigate={onNavigateScriptureRef}
          onPreviewRef={onPreviewCrossRef}
        />
      ) : null}
    </View>
  );
});

// ── Main Component ──────────────────────────────────────────────────────────

export function ReadingView({
  mode,
  onChangeTranslation,
  onNavigateChapter,
  onOpenLibraryBook,
  onOpenJournalSegment,
  canGoBackHistory = false,
  canGoForwardHistory = false,
  onHistoryBack,
  onHistoryForward,
  recentHistory = [],
  onSelectRecent,
  onBack,
  initialVerse,
  initialPassageId,
  bottomInset = 0,
  isTabFocused = true,
}: ReadingViewProps): ReactNode {
  const dataLayer = useDataLayer();
  const themeColors = useThemeColors();
  const theme: ReaderThemePalette = useReaderPalette();
  const reducedMotion = useReducedMotion();
  const isScripture = mode.kind === 'scripture';

  // Document state
  const [blocks, setBlocks] = useState<ReadingBlock[]>([]);
  const [chapters, setChapters] = useState<BookChapter[]>([]);
  const [totalWords, setTotalWords] = useState(0);
  const [libraryBook, setLibraryBook] = useState<LibraryBook | null>(null);
  const [loading, setLoading] = useState(true);
  const loadSeqRef = useRef(0);
  const isRestoredRef = useRef(false);
  const chapterCacheRef = useRef<Map<string, CachedChapterDoc>>(new Map());
  const chapterFadeAnim = useRef(new Animated.Value(1)).current;
  const scrollRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingProgressRef = useRef<{
    bookId: string;
    chapterId: string;
    chapterIndex: number;
    blockIndex: number;
    passageId: number | null;
    verseNumber: number | null;
    scrollPct: number;
    updatedAt: number;
  } | null>(null);

  // Reading preferences (follows app Light / Dark theme)
  const [prefs, setPrefs] = useState<ReaderPreferences>(DEFAULT_READER_PREFERENCES);
  useKeepScreenAwake(prefs.keepAwake ?? true, 'reader');

  // Annotations, cross-refs, bookmarks, pinned echoes
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [crossRefs, setCrossRefs] = useState<Record<string, string[]>>({});
  const [expandedNoteIds, setExpandedNoteIds] = useState<Set<string>>(new Set());
  const [pinnedEchoMap, setPinnedEchoMap] = useState<Map<string, string>>(new Map());

  // Zero-mode phrase selection & study actions
  const [selection, setSelection] = useState<ActiveSelectionState | null>(null);
  const [activeColor, setActiveColor] = useState<string>(themeColors.highlightGold);
  const [activeStyle, setActiveStyle] = useState<HighlightStyle>('fill');
  const [copiedFeedback, setCopiedFeedback] = useState(false);
  const [journalSentFeedback, setJournalSentFeedback] = useState(false);

  // Pinch-to-zoom HUD + arrival flash highlight
  const [pinchHudPx, setPinchHudPx] = useState<number | null>(null);
  const pinchHudTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [flashBlockId, setFlashBlockId] = useState<string | null>(null);
  const flashOpacity = useRef(new Animated.Value(0)).current;

  // Modals, Popovers & Drawers
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [drawerState, setDrawerState] = useState<{ open: boolean; tab: BookDrawerTab }>({
    open: false,
    tab: 'contents',
  });
  const [noteModal, setNoteModal] = useState<{
    block: ReadingBlock;
    highlight: Highlight | null;
    range: TextRange;
    quoteContext: string;
  } | null>(null);
  const [previewState, setPreviewState] = useState<{
    visible: boolean;
    mode: ReferencePreviewMode;
    title: string;
    subtitle?: string | null;
    bodyText?: string | null;
    loading: boolean;
    primaryLabel?: string;
    primaryText?: string | null;
    alternateLabel?: string;
    alternateText?: string | null;
    targetRef?: string;
    targetTranslation?: Translation;
  }>({
    visible: false,
    mode: 'reference',
    title: '',
    loading: false,
  });
  const [echoesState, setEchoesState] = useState<{
    visible: boolean;
    sourceLabel: string;
    excerpt: string;
    loading: boolean;
    result: ResonanceResult | null;
  }>({
    visible: false,
    sourceLabel: '',
    excerpt: '',
    loading: false,
    result: null,
  });

  // In-Book Find Bar
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findMode, setFindMode] = useState<'keyword' | 'semantic'>('keyword');
  const [findScope, setFindScope] = useState<'chapter' | 'book'>('chapter');
  const [findHits, setFindHits] = useState<InBookSearchHit[]>([]);
  const [findLoading, setFindLoading] = useState(false);
  const [activeHitIdx, setActiveHitIdx] = useState(0);
  const [findResultsExpanded, setFindResultsExpanded] = useState(false);

  // Focus mode (immersive reading) + live chapter/progress tracking
  const [immersive, setImmersive] = useState(false);
  const [currentChapterIdx, setCurrentChapterIdx] = useState(0);
  const [currentBlockIdx, setCurrentBlockIdx] = useState(0);

  const listRef = useRef<FlatList<ReadingBlock>>(null);
  const progressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const journalSentTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restoredKeyRef = useRef<string | null>(null);
  const echoesAbortRef = useRef<AbortController | null>(null);
  const findAbortRef = useRef<AbortController | null>(null);
  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;
  const selectionRef = useRef(selection);
  selectionRef.current = selection;

  const bookId = mode.kind === 'scripture' ? mode.bookName : mode.bookId;

  const triggerFlash = useCallback(
    (blockId: string) => {
      setFlashBlockId(blockId);
      if (flashTimerRef.current) {
        clearTimeout(flashTimerRef.current);
        flashTimerRef.current = null;
      }
      if (reducedMotion) {
        flashOpacity.setValue(1);
        flashTimerRef.current = setTimeout(() => {
          flashTimerRef.current = null;
          flashOpacity.setValue(0);
          setFlashBlockId((cur) => (cur === blockId ? null : cur));
        }, 900);
        return;
      }
      flashOpacity.setValue(0);
      Animated.sequence([
        Animated.timing(flashOpacity, { toValue: 1, duration: 220, useNativeDriver: true }),
        Animated.delay(560),
        Animated.timing(flashOpacity, { toValue: 0, duration: 620, useNativeDriver: true }),
      ]).start(({ finished }) => {
        if (finished) setFlashBlockId((cur) => (cur === blockId ? null : cur));
      });
    },
    [reducedMotion, flashOpacity]
  );

  // Cleanup pending timers / abort controllers
  useEffect(() => {
    return () => {
      if (pinchHudTimerRef.current) clearTimeout(pinchHudTimerRef.current);
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
      if (journalSentTimerRef.current) clearTimeout(journalSentTimerRef.current);
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
      echoesAbortRef.current?.abort();
      findAbortRef.current?.abort();
    };
  }, []);

  // ── Load persisted Reader preferences & last-used highlight style ──────
  useEffect(() => {
    let cancelled = false;
    dataLayer
      .getSettings()
      .then((settings) => {
        if (cancelled) return;
        const parsed = parseReaderPreferences(
          settings?.[READER_PREFS_SETTING_KEY],
          settings?.fontSize
        );
        setPrefs(parsed);
        if (parsed.lastHighlightColor) {
          setActiveColor(parsed.lastHighlightColor);
        }
        if (parsed.lastHighlightStyle) {
          setActiveStyle(parsed.lastHighlightStyle);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [dataLayer]);

  useEffect(() => {
    let cancelled = false;
    dataLayer
      .getPinnedEchoes?.()
      .then((rows) => {
        if (cancelled) return;
        const m = new Map<string, string>();
        for (const r of rows) {
          m.set(`${r.target_kind}:${r.target_book_id ?? ''}:${r.target_passage_id ?? 0}:`, r.id);
          m.set(r.target_ref, r.id);
        }
        setPinnedEchoMap(m);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [dataLayer]);

  const updatePrefs = useCallback(
    (patch: Partial<ReaderPreferences>) => {
      setPrefs((prev) => {
        const next = { ...prev, ...patch };
        void dataLayer
          .setSetting?.(READER_PREFS_SETTING_KEY, serializeReaderPreferences(next))
          ?.catch(() => {});
        return next;
      });
    },
    [dataLayer]
  );

  const showPinchHud = useCallback((px: number) => {
    setPinchHudPx(px);
    if (pinchHudTimerRef.current) clearTimeout(pinchHudTimerRef.current);
    pinchHudTimerRef.current = setTimeout(() => setPinchHudPx(null), 2200);
  }, []);

  // ── Flush pending reading progress immediately ─────────────────────────
  const flushReadingProgress = useCallback(() => {
    if (progressTimerRef.current) {
      clearTimeout(progressTimerRef.current);
      progressTimerRef.current = null;
    }
    const pending = pendingProgressRef.current;
    if (!pending) return;
    pendingProgressRef.current = null;
    void dataLayer.saveReadingProgress?.(pending)?.catch(() => {});
  }, [dataLayer]);

  useEffect(() => {
    if (!isTabFocused) {
      flushReadingProgress();
    }
  }, [isTabFocused, flushReadingProgress]);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'background' || nextState === 'inactive') {
        flushReadingProgress();
      }
    });
    return () => sub.remove();
  }, [flushReadingProgress]);

  // ── Android Hardware BackHandler (scoped strictly to focused tab) ──────
  const backHandlerRef = useRef<() => boolean>(() => false);
  backHandlerRef.current = () => {
    if (previewState.visible) {
      setPreviewState((prev) => ({ ...prev, visible: false }));
      return true;
    }
    if (noteModal) {
      setNoteModal(null);
      return true;
    }
    if (echoesState.visible) {
      echoesAbortRef.current?.abort();
      setEchoesState((prev) => ({ ...prev, visible: false, loading: false }));
      return true;
    }
    if (appearanceOpen) {
      setAppearanceOpen(false);
      return true;
    }
    if (drawerState.open) {
      setDrawerState((prev) => ({ ...prev, open: false }));
      return true;
    }
    if (findOpen) {
      findAbortRef.current?.abort();
      setFindOpen(false);
      setFindQuery('');
      setFindHits([]);
      return true;
    }
    if (selection) {
      setSelection(null);
      return true;
    }
    if (immersive) {
      setImmersive(false);
      return true;
    }
    onBack();
    return true;
  };

  useEffect(() => {
    if (Platform.OS === 'web' || isTabFocused === false) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () =>
      backHandlerRef.current()
    );
    return () => sub.remove();
  }, [isTabFocused]);

  // ── Load Book / Chapter Document (retained display + LRU cache) ────────
  useEffect(() => {
    flushReadingProgress();
    let cancelled = false;
    let prewarmTimer: ReturnType<typeof setTimeout> | null = null;
    const seq = ++loadSeqRef.current;
    isRestoredRef.current = false;

    const cacheKey =
      mode.kind === 'scripture'
        ? `s:${mode.bookName}:${mode.translation}:${mode.chapter}`
        : `l:${mode.bookId}`;

    const readCachedDoc = (): CachedChapterDoc | null => {
      const hit = chapterCacheRef.current.get(cacheKey);
      if (!hit) return null;
      chapterCacheRef.current.delete(cacheKey);
      chapterCacheRef.current.set(cacheKey, hit);
      return hit;
    };

    const writeCachedDoc = (key: string, doc: CachedChapterDoc) => {
      if (chapterCacheRef.current.has(key)) {
        chapterCacheRef.current.delete(key);
      } else if (chapterCacheRef.current.size >= CHAPTER_CACHE_MAX) {
        const oldestKey = chapterCacheRef.current.keys().next().value;
        if (oldestKey !== undefined) chapterCacheRef.current.delete(oldestKey);
      }
      chapterCacheRef.current.set(key, doc);
    };

    const buildScriptureDoc = async (
      bookName: string,
      chapter: number,
      translation: Translation
    ): Promise<CachedChapterDoc> => {
      const rawVerses = await dataLayer.getVerses(bookName, chapter, translation);
      const merged = new Map<number, VersePassage>();
      for (const p of rawVerses) {
        const key = p.verse_start ?? 0;
        const existing = merged.get(key);
        if (existing) {
          existing.text = `${existing.text} ${p.text}`;
          if (
            p.verse_end != null &&
            (existing.verse_end == null || p.verse_end > existing.verse_end)
          ) {
            existing.verse_end = p.verse_end;
          }
        } else {
          merged.set(key, { ...p });
        }
      }
      const sortedVerses = Array.from(merged.values()).sort(
        (a, b) => (a.verse_start ?? 0) - (b.verse_start ?? 0)
      );
      return {
        blocks: buildScriptureBlocks(bookName, chapter, sortedVerses),
        chapters: [],
        totalWords: sortedVerses.reduce(
          (acc, v) => acc + v.text.trim().split(/\s+/).length,
          0
        ),
        libraryBook: null,
      };
    };

    const runFadeIn = () => {
      if (reducedMotionRef.current) {
        chapterFadeAnim.setValue(1);
        return;
      }
      chapterFadeAnim.setValue(0.85);
      Animated.timing(chapterFadeAnim, {
        toValue: 1,
        duration: 140,
        useNativeDriver: true,
      }).start();
    };

    const prewarmAdjacent = () => {
      if (mode.kind !== 'scripture') return;
      const neighbors = [mode.chapter - 1, mode.chapter + 1].filter(
        (ch) => ch >= 1 && ch <= mode.totalChapters
      );
      if (prewarmTimer) clearTimeout(prewarmTimer);
      prewarmTimer = setTimeout(() => {
        prewarmTimer = null;
        if (cancelled || loadSeqRef.current !== seq) return;
        for (const ch of neighbors) {
          const nKey = `s:${mode.bookName}:${mode.translation}:${ch}`;
          if (chapterCacheRef.current.has(nKey)) continue;
          void buildScriptureDoc(mode.bookName, ch, mode.translation)
            .then((doc) => {
              if (!cancelled && loadSeqRef.current === seq) {
                writeCachedDoc(nKey, doc);
              }
            })
            .catch(() => {});
        }
      }, 450);
    };

    setSelection(null);
    setFindOpen(false);
    setFindQuery('');
    setFindHits([]);
    setCurrentChapterIdx(0);
    setCurrentBlockIdx(0);

    const loadData = async () => {
      const cached = readCachedDoc();
      // Only show full-page loading state when we have nothing to display yet.
      if (!cached && blocksRef.current.length === 0) {
        setLoading(true);
      }
      try {
        let doc: CachedChapterDoc;
        if (cached) {
          doc = cached;
        } else if (mode.kind === 'scripture') {
          doc = await buildScriptureDoc(mode.bookName, mode.chapter, mode.translation);
          writeCachedDoc(cacheKey, doc);
        } else {
          const [libPassages, book] = await Promise.all([
            dataLayer.getLibraryPassages(mode.bookId),
            dataLayer.getLibraryBook(mode.bookId),
          ]);
          const reconstructed = reconstructBookDocument(
            mode.bookId,
            libPassages,
            book?.title ?? 'Opening'
          );
          doc = {
            blocks: reconstructed.blocks,
            chapters: reconstructed.chapters,
            totalWords: reconstructed.totalWords,
            libraryBook: book,
          };
          writeCachedDoc(cacheKey, doc);
        }

        if (cancelled || loadSeqRef.current !== seq) return;
        setBlocks(doc.blocks);
        setChapters(doc.chapters);
        setTotalWords(doc.totalWords);
        setLibraryBook(doc.libraryBook);
        setLoading(false);
        runFadeIn();
        prewarmAdjacent();

        // Non-blocking: load highlights (both new anchorRef and legacy passage.id), bookmarks, cross-refs
        const refSet = new Set<string>();
        for (const blk of doc.blocks) {
          if (blk.anchorRef) refSet.add(blk.anchorRef);
          if (blk.legacyRef) refSet.add(blk.legacyRef);
        }
        const refsToLoad = Array.from(refSet);

        const hlPromise = dataLayer.getBookHighlights
          ? Promise.all([
              dataLayer.getHighlightsForRefs(refsToLoad),
              dataLayer.getBookHighlights(bookId),
            ]).then(([byRef, byBook]) => {
              const dedup = new Map<string, Highlight>();
              for (const h of byBook) dedup.set(h.id, h);
              for (const h of byRef) dedup.set(h.id, h);
              return Array.from(dedup.values());
            })
          : dataLayer.getHighlightsForRefs(refsToLoad);

        hlPromise
          .then((hl) => {
            if (!cancelled && loadSeqRef.current === seq) setHighlights(hl);
          })
          .catch(() => {});

        dataLayer
          .getBookmarks()
          .then((bms) => {
            if (!cancelled && loadSeqRef.current === seq) setBookmarks(bms);
          })
          .catch(() => {});

        if (mode.kind === 'scripture' && refsToLoad.length > 0) {
          dataLayer
            .getCrossReferencesBatch(refsToLoad)
            .then((xrefMap) => {
              if (!cancelled && loadSeqRef.current === seq) setCrossRefs(xrefMap);
            })
            .catch(() => {});
        } else if (mode.kind !== 'scripture') {
          setCrossRefs({});
        }
      } catch (err) {
        console.error('[ReadingView] load failed:', err);
        if (!cancelled && loadSeqRef.current === seq) {
          setBlocks([]);
          setLoading(false);
        }
      }
    };

    void loadData();
    return () => {
      cancelled = true;
      if (prewarmTimer) clearTimeout(prewarmTimer);
    };
  }, [mode, bookId, dataLayer, flushReadingProgress, chapterFadeAnim]);

  // ── Restore Exact Position or Deep-Link Scroll ─────────────────────────
  const restoreKey =
    mode.kind === 'scripture'
      ? `s:${mode.bookName}:${mode.translation}:${mode.chapter}:${initialVerse ?? ''}`
      : `l:${mode.bookId}:${initialPassageId ?? ''}`;

  useEffect(() => {
    if (loading || blocks.length === 0) return;
    if (restoredKeyRef.current === restoreKey) return;
    restoredKeyRef.current = restoreKey;
    const seq = loadSeqRef.current;
    let cancelled = false;
    let restoreScrollTimer: ReturnType<typeof setTimeout> | null = null;

    const scrollToBlock = (idx: number, flash = false) => {
      if (idx < 0 || idx >= blocks.length) return;
      setCurrentBlockIdx(idx);
      setCurrentChapterIdx(blocks[idx]?.chapterIndex ?? 0);
      if (idx > 0) {
        if (restoreScrollTimer) clearTimeout(restoreScrollTimer);
        restoreScrollTimer = setTimeout(() => {
          restoreScrollTimer = null;
          if (cancelled || loadSeqRef.current !== seq) return;
          listRef.current?.scrollToIndex({
            index: idx,
            animated: false,
            viewPosition: 0.08,
          });
        }, 90);
      }
      if (flash) {
        triggerFlash(blocks[idx].id);
      }
    };

    const scriptureTargetIdx =
      isScripture && initialVerse != null
        ? blocks.findIndex((b) => b.verseStart === initialVerse)
        : -1;
    const libraryTargetIdx =
      !isScripture && initialPassageId != null
        ? blocks.findIndex((b) => b.passageId === initialPassageId)
        : -1;

    if (scriptureTargetIdx >= 0) {
      scrollToBlock(scriptureTargetIdx, true);
      isRestoredRef.current = true;
    } else if (libraryTargetIdx >= 0) {
      scrollToBlock(libraryTargetIdx, true);
      isRestoredRef.current = true;
    } else if (!isScripture && dataLayer.getReadingProgress) {
      // Resume saved exact reading progress for Library books
      void dataLayer
        .getReadingProgress(bookId)
        .then((prog) => {
          if (cancelled || loadSeqRef.current !== seq) return;
          if (prog) {
            if (prog.blockIndex > 0 && prog.blockIndex < blocks.length) {
              scrollToBlock(prog.blockIndex);
            } else if (prog.passageId != null) {
              const idx = blocks.findIndex((b) => b.passageId === prog.passageId);
              if (idx > 0) scrollToBlock(idx);
            }
          }
          isRestoredRef.current = true;
        })
        .catch(() => {
          if (!cancelled && loadSeqRef.current === seq) {
            isRestoredRef.current = true;
          }
        });
    } else {
      listRef.current?.scrollToOffset({ offset: 0, animated: false });
      isRestoredRef.current = true;
    }

    return () => {
      cancelled = true;
      if (restoreScrollTimer) clearTimeout(restoreScrollTimer);
    };
  }, [loading, blocks, isScripture, initialVerse, initialPassageId, restoreKey, bookId, dataLayer]);

  // ── Record reading event ───────────────────────────────────────────────
  useEffect(() => {
    if (mode.kind === 'scripture') {
      const ref = `${mode.bookName} ${mode.chapter}`;
      dataLayer
        .recordReadingEvent(mode.bookName, mode.chapter, ref, Date.now())
        .catch(() => {});
    } else if (libraryBook) {
      const ref = libraryBook.title ?? mode.bookId;
      dataLayer
        .recordReadingEvent(mode.bookId, currentChapterIdx + 1, ref, Date.now())
        .catch(() => {});
    }
  }, [mode, libraryBook, currentChapterIdx, dataLayer]);

  // ── Debounced Exact Position Save via onViewableItemsChanged ───────────
  const blocksRef = useRef<ReadingBlock[]>([]);
  blocksRef.current = blocks;
  const chaptersRef = useRef<BookChapter[]>([]);
  chaptersRef.current = chapters;

  const viewabilityConfig = useRef({ itemVisiblePercentThreshold: 25 }).current;

  const onViewableItemsChanged = useRef(
    ({ viewableItems }: { viewableItems: ViewToken[] }) => {
      if (!isRestoredRef.current) return;
      if (!viewableItems || viewableItems.length === 0) return;
      const first = viewableItems[0]?.item as ReadingBlock | undefined;
      if (!first) return;

      setCurrentBlockIdx(first.blockIndex);
      setCurrentChapterIdx(first.chapterIndex);

      const total = Math.max(1, blocksRef.current.length);
      const pct = Math.min(1, Math.max(0, first.blockIndex / total));
      const ch = chaptersRef.current[first.chapterIndex];
      pendingProgressRef.current = {
        bookId: first.bookId,
        chapterId: ch?.id ?? first.chapterId,
        chapterIndex: first.chapterIndex,
        blockIndex: first.blockIndex,
        passageId: first.passageId ?? null,
        verseNumber: first.verseStart ?? null,
        scrollPct: pct,
        updatedAt: Date.now(),
      };

      if (progressTimerRef.current) clearTimeout(progressTimerRef.current);
      progressTimerRef.current = setTimeout(() => {
        progressTimerRef.current = null;
        const payload = pendingProgressRef.current;
        if (!payload) return;
        pendingProgressRef.current = null;
        void dataLayer.saveReadingProgress?.(payload)?.catch(() => {});
      }, 650);
    }
  ).current;

  useEffect(() => {
    return () => {
      flushReadingProgress();
      if (scrollRetryTimerRef.current) clearTimeout(scrollRetryTimerRef.current);
    };
  }, [flushReadingProgress]);

  // ── Memoized Highlight Lookups (Deterministic + Book-Wide W3C Quote Rescue) ─
  const boundHighlights = useMemo(
    () =>
      bindHighlightsToBlocks(blocks, highlights, {
        bookId,
        isScripture,
      }),
    [blocks, highlights, bookId, isScripture]
  );

  const highlightsByRef = boundHighlights.byAnchorRef;

  // Silently self-heal legacy SQLite rowid refs or W3C-rescued anchors in the background
  // so future opens bind in O(1) and remain portable across restores.
  const healedIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (boundHighlights.healed.length === 0) return;
    const toHeal = boundHighlights.healed.filter(
      (item) => !healedIdsRef.current.has(item.highlightId)
    );
    if (toHeal.length === 0) return;
    for (const item of toHeal) {
      healedIdsRef.current.add(item.highlightId);
      void dataLayer
        .updateHighlight(item.highlightId, {
          verseRef: item.verseRef,
          chapterId: item.chapterId,
          startOffset: item.startOffset,
          endOffset: item.endOffset,
          quotePrefix: item.quotePrefix,
          quoteSuffix: item.quoteSuffix,
        })
        .catch(() => {});
    }
  }, [boundHighlights.healed, dataLayer]);

  const highlightCountsByChapter = useMemo(() => {
    const counts: Record<number, number> = {};
    if (isScripture) return counts;
    for (const b of blocks) {
      const list = highlightsByRef.get(b.anchorRef);
      if (list && list.length > 0) {
        counts[b.chapterIndex] = (counts[b.chapterIndex] ?? 0) + list.length;
      }
    }
    return counts;
  }, [blocks, highlightsByRef, isScripture]);

  // ── Bookmarks ──────────────────────────────────────────────────────────
  const headerTitle = useMemo(() => {
    if (mode.kind === 'scripture') return `${mode.bookName} ${mode.chapter}`;
    return libraryBook?.title ?? 'Reading';
  }, [mode, libraryBook]);

  const headerSubtitle = useMemo(() => {
    if (mode.kind === 'scripture') return null;
    const activeCh = chapters[currentChapterIdx];
    if (activeCh && activeCh.title !== headerTitle) return activeCh.title;
    return libraryBook?.author ?? null;
  }, [mode, libraryBook, chapters, currentChapterIdx, headerTitle]);

  const bookmarkRef = useMemo(() => {
    if (mode.kind === 'scripture') return `${mode.bookName} ${mode.chapter}`;
    const curBlk = blocks[currentBlockIdx];
    if (curBlk) return curBlk.anchorRef;
    return libraryBook?.title ?? mode.bookId;
  }, [mode, libraryBook, blocks, currentBlockIdx]);

  const bookmarkLabel = useMemo(() => {
    if (mode.kind === 'scripture') return headerTitle;
    const chTitle = chapters[currentChapterIdx]?.title;
    return chTitle ? `${headerTitle} — ${chTitle}` : headerTitle;
  }, [mode, headerTitle, chapters, currentChapterIdx]);

  const isBookmarked = useMemo(() => {
    const curBlk = blocks[currentBlockIdx];
    const legacyBmRef =
      mode.kind === 'library' && curBlk?.passageId != null
        ? `${mode.bookId}#p${curBlk.passageId}`
        : null;
    return bookmarks.some(
      (b) => b.verse_ref === bookmarkRef || (legacyBmRef != null && b.verse_ref === legacyBmRef)
    );
  }, [bookmarks, bookmarkRef, blocks, currentBlockIdx, mode]);

  const bookBookmarks = useMemo(() => {
    return bookmarks.filter((b) => {
      if (mode.kind === 'scripture') {
        return b.verse_ref.startsWith(`${mode.bookName} `);
      }
      return (
        b.book_id === mode.bookId ||
        b.verse_ref.startsWith(`${mode.bookId}#`) ||
        b.verse_ref === mode.bookId ||
        (libraryBook?.title && b.verse_ref === libraryBook.title)
      );
    });
  }, [bookmarks, mode, libraryBook]);

  const handleToggleBookmark = useCallback(async () => {
    const curBlk = blocks[currentBlockIdx];
    const legacyBmRef =
      mode.kind === 'library' && curBlk?.passageId != null
        ? `${mode.bookId}#p${curBlk.passageId}`
        : null;

    if (isBookmarked) {
      hapticLight();
      setBookmarks((prev) =>
        prev.filter(
          (b) => b.verse_ref !== bookmarkRef && (legacyBmRef == null || b.verse_ref !== legacyBmRef)
        )
      );
      try {
        await dataLayer.removeBookmark(bookmarkRef);
        if (legacyBmRef && legacyBmRef !== bookmarkRef) {
          await dataLayer.removeBookmark(legacyBmRef);
        }
      } catch {
        // ignore
      }
    } else {
      hapticLight();
      const ch = chapters[currentChapterIdx];
      const optimistic: Bookmark = {
        id: `bm-${Date.now()}`,
        verse_ref: bookmarkRef,
        label: bookmarkLabel,
        book_id: bookId,
        chapter_id: ch?.id ?? curBlk?.chapterId ?? null,
        passage_id: curBlk?.passageId ?? null,
        created_at: Date.now(),
      };
      setBookmarks((prev) => [optimistic, ...prev]);
      try {
        await dataLayer.saveBookmark(bookmarkRef, bookmarkLabel, {
          bookId,
          chapterId: ch?.id ?? curBlk?.chapterId ?? null,
          passageId: curBlk?.passageId ?? null,
        });
      } catch {
        setBookmarks((prev) => prev.filter((b) => b.id !== optimistic.id));
      }
    }
  }, [
    isBookmarked,
    bookmarkRef,
    bookmarkLabel,
    dataLayer,
    blocks,
    currentBlockIdx,
    chapters,
    currentChapterIdx,
    bookId,
    mode,
  ]);

  const handleRemoveBookmark = useCallback(
    async (verseRef: string) => {
      setBookmarks((prev) => prev.filter((b) => b.verse_ref !== verseRef));
      try {
        await dataLayer.removeBookmark(verseRef);
      } catch {
        // ignore
      }
    },
    [dataLayer]
  );

  // ── Navigation Helpers ─────────────────────────────────────────────────
  const jumpToBlockIndex = useCallback(
    (idx: number, flash = false) => {
      if (idx < 0 || idx >= blocks.length) return;
      setCurrentBlockIdx(idx);
      setCurrentChapterIdx(blocks[idx]?.chapterIndex ?? 0);
      listRef.current?.scrollToIndex({
        index: idx,
        animated: !reducedMotion,
        viewPosition: 0.1,
      });
      if (flash) {
        triggerFlash(blocks[idx].id);
      }
    },
    [blocks, reducedMotion, triggerFlash]
  );

  const jumpToLibraryChapter = useCallback(
    (chIdx: number) => {
      const ch = chapters[chIdx];
      if (!ch) return;
      jumpToBlockIndex(ch.startBlockIndex);
    },
    [chapters, jumpToBlockIndex]
  );

  const goPrevChapter = useCallback(() => {
    if (mode.kind === 'scripture') {
      if (mode.chapter > 1) {
        hapticSelection();
        onNavigateChapter?.(mode.bookName, mode.chapter - 1);
      }
      return;
    }
    if (currentChapterIdx > 0) {
      hapticSelection();
      jumpToLibraryChapter(currentChapterIdx - 1);
    }
  }, [mode, onNavigateChapter, currentChapterIdx, jumpToLibraryChapter]);

  const goNextChapter = useCallback(() => {
    if (mode.kind === 'scripture') {
      if (mode.chapter < mode.totalChapters) {
        hapticSelection();
        onNavigateChapter?.(mode.bookName, mode.chapter + 1);
      }
      return;
    }
    if (currentChapterIdx < chapters.length - 1) {
      hapticSelection();
      jumpToLibraryChapter(currentChapterIdx + 1);
    }
  }, [mode, onNavigateChapter, currentChapterIdx, chapters.length, jumpToLibraryChapter]);

  const handleNavigateScriptureRef = useCallback(
    (ref: string) => {
      if (!onNavigateChapter) return;
      const match = ref.match(/^(.+?)\s+(\d+):(\d+)/);
      if (!match) return;
      const resolvedBook = resolveBibleBookName(match[1].trim()) ?? match[1].trim();
      const chapter = parseInt(match[2], 10);
      const verse = parseInt(match[3], 10);
      if (!resolvedBook || isNaN(chapter)) return;
      onNavigateChapter(resolvedBook, chapter, isNaN(verse) ? undefined : verse);
    },
    [onNavigateChapter]
  );

  const handleJumpToHighlight = useCallback(
    (hl: Highlight) => {
      if (isScripture) {
        const refMatch = /^(.+?)\s+(\d+):(\d+)/.exec(hl.verse_ref);
        if (refMatch) {
          const ch = parseInt(refMatch[2], 10);
          const v = parseInt(refMatch[3], 10);
          if (mode.kind === 'scripture' && ch === mode.chapter) {
            const idx = blocks.findIndex((b) => b.verseStart === v);
            if (idx >= 0) jumpToBlockIndex(idx, true);
          } else {
            handleNavigateScriptureRef(hl.verse_ref);
          }
          return;
        }
      }
      // First check direct/legacy ref, then check rescued binding map by highlight ID
      let idx = blocks.findIndex(
        (b) => b.anchorRef === hl.verse_ref || b.legacyRef === hl.verse_ref
      );
      if (idx < 0) {
        idx = blocks.findIndex((b) =>
          (highlightsByRef.get(b.anchorRef) ?? []).some((x) => x.id === hl.id)
        );
      }
      if (idx >= 0) {
        jumpToBlockIndex(idx, true);
      }
    },
    [isScripture, mode, blocks, highlightsByRef, jumpToBlockIndex, handleNavigateScriptureRef]
  );

  const handleJumpToBookmark = useCallback(
    (bm: Bookmark) => {
      if (isScripture) {
        const m = /^(.+?)\s+(\d+)/.exec(bm.verse_ref);
        if (m) {
          const ch = parseInt(m[2], 10);
          if (!isNaN(ch)) onNavigateChapter?.(m[1].trim(), ch);
        }
        return;
      }
      const idx = resolveBookmarkBlockIndex(blocks, bm.verse_ref);
      if (idx >= 0) jumpToBlockIndex(idx, true);
    },
    [isScripture, onNavigateChapter, blocks, jumpToBlockIndex]
  );

  // ── Translation Compare, Cross-Ref & Footnote Popovers ─────────────────
  const handleCompareTranslation = useCallback(
    async (blk: ReadingBlock) => {
      if (mode.kind !== 'scripture' || blk.verseStart == null) return;
      hapticLight();
      const altTr: Translation = mode.translation === 'WEB' ? 'KJV' : 'WEB';
      setPreviewState({
        visible: true,
        mode: 'compare',
        title: blk.anchorRef,
        subtitle: `${mode.translation} ↔ ${altTr}`,
        primaryLabel: mode.translation,
        primaryText: blk.text,
        alternateLabel: altTr,
        alternateText: null,
        targetTranslation: altTr,
        loading: true,
      });
      try {
        const verses = await dataLayer.getVerses(mode.bookName, mode.chapter, altTr);
        const match = verses.find((v) => v.verse_start === blk.verseStart);
        setPreviewState((prev) => ({
          ...prev,
          loading: false,
          alternateText: match?.text ?? null,
        }));
      } catch {
        setPreviewState((prev) => ({ ...prev, loading: false, alternateText: null }));
      }
    },
    [mode, dataLayer]
  );

  const handlePreviewCrossRef = useCallback(
    async (ref: string) => {
      const m = /^(.+?)\s+(\d+)(?::(\d+))?/.exec(ref.trim());
      if (!m) {
        handleNavigateScriptureRef(ref);
        return;
      }
      const resolvedBook = resolveBibleBookName(m[1].trim()) ?? m[1].trim();
      const ch = parseInt(m[2], 10);
      const vNum = m[3] ? parseInt(m[3], 10) : undefined;
      const tr: Translation = mode.kind === 'scripture' ? mode.translation : 'WEB';
      setPreviewState({
        visible: true,
        mode: 'reference',
        title: ref,
        subtitle: `${tr} Scripture`,
        targetRef: ref,
        bodyText: null,
        loading: true,
      });
      try {
        const verses = await dataLayer.getVerses(resolvedBook, ch, tr);
        const hit =
          vNum != null
            ? verses.find((v) => v.verse_start === vNum)
            : verses[0];
        const preview = hit
          ? hit.text
          : verses.slice(0, 3).map((v) => `${v.verse_start ?? ''} ${v.text}`).join(' ');
        setPreviewState((prev) => ({
          ...prev,
          loading: false,
          bodyText: preview || 'Passage preview unavailable.',
        }));
      } catch {
        setPreviewState((prev) => ({
          ...prev,
          loading: false,
          bodyText: 'Could not load passage preview.',
        }));
      }
    },
    [mode, dataLayer, handleNavigateScriptureRef]
  );

  const handlePressFootnoteRef = useCallback((target: string, label: string) => {
    setPreviewState({
      visible: true,
      mode: 'footnote',
      title: `Footnote ${label.trim()}`,
      subtitle: libraryBook?.title ?? null,
      bodyText: target && target !== label ? target : `Reference note (${label.trim()})`,
      loading: false,
    });
  }, [libraryBook]);

  // ── In-Book Search (Whole Book / Chapter + Keyword / Semantic + Stop) ──
  const handleStopFind = useCallback(() => {
    findAbortRef.current?.abort();
    findAbortRef.current = null;
    setFindLoading(false);
  }, []);

  const navigateToSearchHit = useCallback(
    (hit: InBookSearchHit) => {
      if (mode.kind === 'scripture') {
        const m = /^(.+?)\s+(\d+):(\d+)/.exec(hit.anchorRef || '');
        if (m) {
          const hitCh = parseInt(m[2], 10);
          const hitVerse = parseInt(m[3], 10);
          if (!isNaN(hitCh) && hitCh !== mode.chapter) {
            onNavigateChapter?.(mode.bookName, hitCh, isNaN(hitVerse) ? undefined : hitVerse);
            return;
          }
        } else if (hit.chapterIndex + 1 !== mode.chapter) {
          onNavigateChapter?.(mode.bookName, hit.chapterIndex + 1);
          return;
        }
      }
      jumpToBlockIndex(hit.blockIndex, true);
    },
    [mode, onNavigateChapter, jumpToBlockIndex]
  );

  const runInBookSearch = useCallback(
    async (
      q: string,
      searchMode: 'keyword' | 'semantic',
      scope: 'chapter' | 'book'
    ) => {
      findAbortRef.current?.abort();
      const controller = new AbortController();
      findAbortRef.current = controller;
      const trimmed = q.trim();
      if (trimmed.length < 2) {
        setFindHits([]);
        setActiveHitIdx(0);
        setFindLoading(false);
        return;
      }
      setFindLoading(true);
      try {
        let results: InBookSearchHit[] = [];
        if (isScripture && scope === 'book' && dataLayer.searchInBook && mode.kind === 'scripture') {
          results = await dataLayer.searchInBook(bookId, trimmed, searchMode, {
            translation: mode.translation,
            signal: controller.signal,
          });
        } else if (searchMode === 'semantic' && dataLayer.searchInBook) {
          results = await dataLayer.searchInBook(bookId, trimmed, 'semantic', {
            translation: mode.kind === 'scripture' ? mode.translation : undefined,
            signal: controller.signal,
          });
        } else {
          results = searchBlocksKeyword(blocks, chapters, trimmed);
        }
        if (controller.signal.aborted) return;
        setFindHits(results);
        setActiveHitIdx(0);
        if (results.length > 0 && !(isScripture && scope === 'book')) {
          jumpToBlockIndex(results[0].blockIndex, true);
        } else if (results.length > 0 && isScripture && scope === 'book') {
          setFindResultsExpanded(true);
        }
      } catch {
        if (!controller.signal.aborted) setFindHits([]);
      } finally {
        if (findAbortRef.current === controller) {
          setFindLoading(false);
        }
      }
    },
    [blocks, chapters, isScripture, mode, bookId, dataLayer, jumpToBlockIndex]
  );

  useEffect(() => {
    if (!findOpen) return;
    if (findQuery.trim().length < 2) {
      setFindHits([]);
      return;
    }
    const timer = setTimeout(() => {
      void runInBookSearch(findQuery, findMode, findScope);
    }, 240);
    return () => clearTimeout(timer);
  }, [findOpen, findQuery, findMode, findScope, runInBookSearch]);

  const stepSearchHit = useCallback(
    (delta: number) => {
      if (findHits.length === 0) return;
      const next = (activeHitIdx + delta + findHits.length) % findHits.length;
      setActiveHitIdx(next);
      navigateToSearchHit(findHits[next]);
    },
    [findHits, activeHitIdx, navigateToSearchHit]
  );

  // ── Zero-Mode Phrase Selection & Highlighting ──────────────────────────
  const sourceLabelForBlock = useCallback(
    (blk: ReadingBlock): string => {
      if (isScripture) return blk.anchorRef;
      const ch = chapters[blk.chapterIndex]?.title;
      const parts = [libraryBook?.author, libraryBook?.title ?? bookId, ch].filter(Boolean);
      return parts.join(' · ');
    },
    [isScripture, chapters, libraryBook, bookId]
  );

  const handleSelectBlock = useCallback(
    (blk: ReadingBlock) => {
      // In Focus (immersive) mode, tapping anywhere on the text cleanly restores reader controls
      if (immersive) {
        setImmersive(false);
        return;
      }
      // If clicking the exact same already-selected block, toggle off selection cleanly
      const currentSelection = selectionRef.current;
      if (currentSelection && currentSelection.block.id === blk.id) {
        setSelection(null);
        return;
      }
      // Snap initial selection cleanly: full verse for Scripture, opening sentence for long prose
      const range =
        isScripture || blk.text.length <= 160
          ? { start: 0, end: blk.text.length }
          : getSentenceRange(blk.text, 0);

      const blockHls = [
        ...(highlightsByRef.get(blk.anchorRef) ?? []),
        ...(blk.legacyRef ? highlightsByRef.get(blk.legacyRef) ?? [] : []),
      ];
      const existing = blockHls[0] ?? null;

      setCopiedFeedback(false);
      setJournalSentFeedback(false);
      if (existing) {
        setActiveColor(existing.color);
        setActiveStyle(existing.style ?? 'fill');
      }
      setSelection({
        block: blk,
        range:
          existing && existing.start_offset != null && existing.end_offset != null
            ? {
                start: Math.max(0, existing.start_offset),
                end: Math.min(blk.text.length, existing.end_offset),
              }
            : range,
        existingHighlight: existing,
      });
    },
    [immersive, isScripture, highlightsByRef]
  );

  const handlePressHighlight = useCallback(
    (blk: ReadingBlock, hl: Highlight) => {
      if (immersive) {
        setImmersive(false);
        return;
      }
      setCopiedFeedback(false);
      setJournalSentFeedback(false);
      setActiveColor(hl.color);
      setActiveStyle(hl.style ?? 'fill');
      setSelection({
        block: blk,
        range: {
          start: hl.start_offset ?? 0,
          end: hl.end_offset ?? blk.text.length,
        },
        existingHighlight: hl,
      });
    },
    [immersive]
  );

  const commitHighlight = useCallback(
    async (color: string, style: HighlightStyle) => {
      if (!selection) return;
      const { block, range, existingHighlight } = selection;
      const { selectedText, quotePrefix, quoteSuffix } = extractQuoteAffixes(
        block.text,
        range.start,
        range.end
      );
      if (!selectedText.trim()) return;

      const sourceLabel = sourceLabelForBlock(block);
      const nowIso = new Date().toISOString();

      if (existingHighlight && !existingHighlight.id.startsWith('opt-')) {
        // Update existing highlight color / style / range
        const optimistic: Highlight = {
          ...existingHighlight,
          color,
          style,
          start_offset: range.start,
          end_offset: range.end,
          selected_text: selectedText,
          quote_prefix: quotePrefix,
          quote_suffix: quoteSuffix,
          updated_at: nowIso,
        };
        setHighlights((prev) =>
          prev.map((h) => (h.id === existingHighlight.id ? optimistic : h))
        );
        setSelection({ ...selection, existingHighlight: optimistic });
        try {
          const updated = await dataLayer.updateHighlight(existingHighlight.id, {
            color,
            style,
            startOffset: range.start,
            endOffset: range.end,
            selectedText,
            quotePrefix,
            quoteSuffix,
            contextText: block.text,
            sourceLabel,
          });
          setHighlights((prev) =>
            prev.map((h) => (h.id === existingHighlight.id ? updated : h))
          );
          setSelection((cur) =>
            cur && cur.block.id === block.id
              ? { ...cur, existingHighlight: updated }
              : cur
          );
        } catch (err) {
          console.error('[ReadingView] highlight update failed:', err);
        }
        return;
      }

      // Create new phrase highlight
      const optId = `opt-${Date.now()}`;
      const optimistic: Highlight = {
        id: optId,
        verse_ref: block.anchorRef,
        color,
        style,
        start_offset: range.start,
        end_offset: range.end,
        selected_text: selectedText,
        quote_prefix: quotePrefix,
        quote_suffix: quoteSuffix,
        book_id: bookId,
        chapter_id: block.chapterId,
        tags: [],
        note_text: null,
        note_updated_at: null,
        created_at: nowIso,
        updated_at: nowIso,
      };
      setHighlights((prev) => [...prev, optimistic]);
      setSelection({ ...selection, existingHighlight: optimistic });

      try {
        const saved = await dataLayer.saveHighlight({
          verseRef: block.anchorRef,
          color,
          style,
          startOffset: range.start,
          endOffset: range.end,
          selectedText,
          bookId,
          chapterId: block.chapterId,
          quotePrefix,
          quoteSuffix,
          contextText: block.text,
          sourceLabel,
        });
        setHighlights((prev) => prev.map((h) => (h.id === optId ? saved : h)));
        setSelection((cur) =>
          cur && cur.block.id === block.id ? { ...cur, existingHighlight: saved } : cur
        );
      } catch (err) {
        console.error('[ReadingView] highlight save failed:', err);
      }
    },
    [selection, bookId, sourceLabelForBlock, dataLayer]
  );

  const handleSelectColor = useCallback(
    (color: string) => {
      hapticLight();
      setActiveColor(color);
      updatePrefs({ lastHighlightColor: color });
      void commitHighlight(color, activeStyle);
    },
    [activeStyle, commitHighlight, updatePrefs]
  );

  const handleQuickHighlight = useCallback(() => {
    hapticLight();
    void commitHighlight(activeColor, activeStyle);
  }, [activeColor, activeStyle, commitHighlight]);

  const handleToggleStyle = useCallback(() => {
    const next: HighlightStyle = activeStyle === 'fill' ? 'underline' : 'fill';
    hapticLight();
    setActiveStyle(next);
    updatePrefs({ lastHighlightStyle: next });
    if (selection?.existingHighlight) {
      void commitHighlight(activeColor, next);
    }
  }, [activeStyle, activeColor, selection, commitHighlight, updatePrefs]);

  const handleDeleteSelectedHighlight = useCallback(async () => {
    if (!selection?.existingHighlight) return;
    hapticLight();
    const targetId = selection.existingHighlight.id;
    setHighlights((prev) => prev.filter((h) => h.id !== targetId));
    setSelection((cur) => (cur ? { ...cur, existingHighlight: null } : null));
    if (!targetId.startsWith('opt-')) {
      try {
        await dataLayer.deleteHighlight(targetId);
        showToast({ message: 'Highlight removed' });
      } catch (err) {
        console.error('[ReadingView] highlight delete failed:', err);
      }
    }
  }, [selection, dataLayer]);

  // ── Margin Note Composer ───────────────────────────────────────────────
  const handleOpenNoteForSelection = useCallback(() => {
    if (!selection) return;
    const quote = selection.block.text.slice(selection.range.start, selection.range.end);
    setNoteModal({
      block: selection.block,
      highlight: selection.existingHighlight,
      range: selection.range,
      quoteContext: quote || selection.block.text,
    });
  }, [selection]);

  const handleEditNote = useCallback((block: ReadingBlock, hl: Highlight) => {
    setNoteModal({
      block,
      highlight: hl,
      range: {
        start: hl.start_offset ?? 0,
        end: hl.end_offset ?? block.text.length,
      },
      quoteContext: hl.selected_text ?? block.text,
    });
  }, []);

  const handleNoteSave = useCallback(
    async (text: string, meta?: { tags: string[]; color: string }) => {
      if (!noteModal) return;
      const { block, highlight, range } = noteModal;
      const chosenColor = meta?.color ?? highlight?.color ?? activeColor;
      const chosenTags = meta?.tags ?? highlight?.tags ?? [];
      const sourceLabel = sourceLabelForBlock(block);
      setNoteModal(null);

      const { selectedText, quotePrefix, quoteSuffix } = extractQuoteAffixes(
        block.text,
        range.start,
        range.end
      );

      const hasPersisted = Boolean(highlight?.id && !highlight.id.startsWith('opt-'));
      try {
        let result: Highlight;
        if (hasPersisted && highlight) {
          result = await dataLayer.updateHighlight(highlight.id, {
            noteText: text || null,
            color: chosenColor,
            tags: chosenTags,
            contextText: block.text,
            sourceLabel,
          });
          setHighlights((prev) => prev.map((h) => (h.id === highlight.id ? result : h)));
        } else {
          result = await dataLayer.saveHighlight({
            verseRef: block.anchorRef,
            color: chosenColor,
            style: activeStyle,
            startOffset: range.start,
            endOffset: range.end,
            selectedText: selectedText || block.text,
            noteText: text || null,
            bookId,
            chapterId: block.chapterId,
            quotePrefix,
            quoteSuffix,
            tags: chosenTags,
            contextText: block.text,
            sourceLabel,
          });
          setHighlights((prev) => [
            ...prev.filter((h) => h.id !== highlight?.id),
            result,
          ]);
        }
        if (text.length > 0) {
          setExpandedNoteIds((prev) => new Set(prev).add(result.id));
        }
        setSelection(null);
      } catch (err) {
        console.error('[ReadingView] note save failed:', err);
      }
    },
    [noteModal, activeColor, activeStyle, bookId, sourceLabelForBlock, dataLayer]
  );

  const handleNoteDelete = useCallback(async () => {
    if (!noteModal?.highlight) return;
    const hl = noteModal.highlight;
    setNoteModal(null);
    if (hl.id.startsWith('opt-')) return;
    setHighlights((prev) =>
      prev.map((h) =>
        h.id === hl.id ? { ...h, note_text: null, note_updated_at: null } : h
      )
    );
    try {
      await dataLayer.updateHighlight(hl.id, { noteText: null });
    } catch {
      // ignore
    }
  }, [noteModal, dataLayer]);

  const handleToggleNoteAccordion = useCallback((highlightId: string) => {
    setExpandedNoteIds((prev) => {
      const next = new Set(prev);
      if (next.has(highlightId)) next.delete(highlightId);
      else next.add(highlightId);
      return next;
    });
  }, []);

  // ── Bidirectional Passage Echoes (`✦`) ─────────────────────────────────
  const handleCancelEchoes = useCallback(() => {
    echoesAbortRef.current?.abort();
    echoesAbortRef.current = null;
    setEchoesState((prev) => ({ ...prev, loading: false }));
  }, []);

  const handleOpenEchoes = useCallback(
    async (blk?: ReadingBlock, customExcerpt?: string) => {
      const targetBlock = blk ?? selection?.block ?? blocks[currentBlockIdx];
      if (!targetBlock) return;
      echoesAbortRef.current?.abort();
      const controller = new AbortController();
      echoesAbortRef.current = controller;

      const excerpt =
        customExcerpt ??
        (selection && selection.block.id === targetBlock.id
          ? targetBlock.text.slice(selection.range.start, selection.range.end)
          : targetBlock.text);
      const label = sourceLabelForBlock(targetBlock);

      setEchoesState({
        visible: true,
        sourceLabel: label,
        excerpt,
        loading: true,
        result: null,
      });

      try {
        const res = dataLayer.findPassageEchoes
          ? await dataLayer.findPassageEchoes(excerpt, label, {
              bookId,
              excludePassageId: targetBlock.passageId ?? null,
              signal: controller.signal,
            })
          : await dataLayer.findResonance(excerpt, undefined, {
              signal: controller.signal,
            });
        if (controller.signal.aborted) return;
        setEchoesState((prev) => ({ ...prev, loading: false, result: res }));
      } catch {
        if (!controller.signal.aborted) {
          setEchoesState((prev) => ({ ...prev, loading: false, result: null }));
        }
      }
    },
    [selection, blocks, currentBlockIdx, sourceLabelForBlock, dataLayer, bookId]
  );

  const handleOpenEchoCard = useCallback(
    (card: ResonanceCard) => {
      if (card.kind === 'past_entry') {
        const segId = card.bookId.startsWith('journal:')
          ? card.bookId.slice('journal:'.length)
          : card.bookId;
        if (segId) onOpenJournalSegment?.(segId);
        return;
      }
      if (card.kind === 'scripture' || card.translation) {
        handleNavigateScriptureRef(card.source.replace(/\s*\([A-Z]+\)\s*$/, ''));
        return;
      }
      if (card.bookId && onOpenLibraryBook) {
        onOpenLibraryBook(card.bookId, card.passageId || undefined);
      }
    },
    [handleNavigateScriptureRef, onOpenLibraryBook, onOpenJournalSegment]
  );

  const handleTogglePinEchoCard = useCallback(
    async (card: ResonanceCard) => {
      const key = getEchoCardKey(card);
      const existingId = pinnedEchoMap.get(key) ?? pinnedEchoMap.get(card.source);
      hapticLight();
      if (existingId && dataLayer.unpinEcho) {
        await dataLayer.unpinEcho(existingId).catch(() => {});
        setPinnedEchoMap((prev) => {
          const next = new Map(prev);
          next.delete(key);
          next.delete(card.source);
          return next;
        });
        showToast({ message: 'Removed saved echo' });
        return;
      }
      if (dataLayer.pinEcho) {
        const id = `pe-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
        const refMatch = /\s+(\d+):(\d+)/.exec(card.source);
        await dataLayer
          .pinEcho({
            id,
            source_kind: isScripture ? 'scripture' : 'book',
            source_id: bookId,
            source_excerpt: echoesState.excerpt.slice(0, 240),
            target_kind: card.kind,
            target_id: card.bookId || String(card.passageId),
            target_ref: card.source,
            target_book_id: card.bookId || null,
            target_chapter: refMatch ? parseInt(refMatch[1], 10) : null,
            target_verse: refMatch ? parseInt(refMatch[2], 10) : null,
            target_passage_id: card.passageId > 0 ? card.passageId : null,
            target_text: card.text.slice(0, 400),
            why_summary: card.why ?? null,
          })
          .then(() => {
            setPinnedEchoMap((prev) => {
              const next = new Map(prev);
              next.set(key, id);
              next.set(card.source, id);
              return next;
            });
            showToast({ message: 'Saved echo to Patterns', tone: 'success' });
          })
          .catch(() => {});
      }
    },
    [pinnedEchoMap, dataLayer, isScripture, bookId, echoesState.excerpt]
  );

  const handleDismissEchoCard = useCallback(
    (card: ResonanceCard) => {
      hapticLight();
      const targetKey = getEchoCardKey(card);
      setEchoesState((prev) => {
        if (!prev.result) return prev;
        const keep = (c: ResonanceCard) => getEchoCardKey(c) !== targetKey;
        return {
          ...prev,
          result: {
            scripture: prev.result.scripture.filter(keep),
            voices: prev.result.voices.filter(keep),
            pastEntries: prev.result.pastEntries.filter(keep),
            highlights: prev.result.highlights?.filter(keep),
          },
        };
      });
      void dataLayer.recordPatternFeedback?.({
        surface: 'echo',
        action: 'dismissed',
        itemId: String(card.passageId || card.source),
        metadata: {
          bookId: card.bookId,
          source: card.source,
          kind: card.kind,
        },
      });
      showToast({ message: 'Marked not relevant' });
    },
    [dataLayer]
  );

  // ── Send to Journal, Copy & Share Citation ─────────────────────────────
  const handleSendSelectionToJournal = useCallback(async () => {
    if (!selection) return;
    const excerpt = selection.block.text.slice(selection.range.start, selection.range.end);
    const label = sourceLabelForBlock(selection.block);
    try {
      await dataLayer.appendQuoteToJournal(excerpt, label);
      hapticLight();
      setJournalSentFeedback(true);
      showToast({ message: 'Sent passage to Journal', tone: 'success' });
      if (journalSentTimerRef.current) clearTimeout(journalSentTimerRef.current);
      journalSentTimerRef.current = setTimeout(() => {
        journalSentTimerRef.current = null;
        setJournalSentFeedback(false);
      }, 1800);
    } catch {
      // ignore
    }
  }, [selection, sourceLabelForBlock, dataLayer]);

  const buildSelectionCitation = useCallback(() => {
    if (!selection) return '';
    const excerpt = selection.block.text.slice(selection.range.start, selection.range.end);
    return formatPassageCitation({
      text: excerpt,
      title: isScripture ? selection.block.anchorRef : libraryBook?.title ?? bookId,
      author: isScripture ? null : libraryBook?.author,
      section: isScripture ? null : chapters[selection.block.chapterIndex]?.title,
      translation: mode.kind === 'scripture' ? mode.translation : null,
    });
  }, [selection, isScripture, libraryBook, bookId, chapters, mode]);

  const handleCopySelectionCitation = useCallback(async () => {
    const formatted = buildSelectionCitation();
    if (!formatted) return;
    const ok = await copyTextToClipboard(formatted);
    if (ok) {
      hapticLight();
      setCopiedFeedback(true);
      showToast({ message: 'Copied citation', tone: 'success' });
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = setTimeout(() => {
        copiedTimerRef.current = null;
        setCopiedFeedback(false);
      }, 1800);
    }
  }, [buildSelectionCitation]);

  const pinnedCardKeys = useMemo(
    () => new Set(pinnedEchoMap.keys()),
    [pinnedEchoMap]
  );

  const handleShareSelectionCitation = useCallback(async () => {
    const formatted = buildSelectionCitation();
    if (!formatted) return;
    await shareTextNative(formatted, headerTitle);
  }, [buildSelectionCitation, headerTitle]);

  // ── Progress & Reading Time Derived Metrics ────────────────────────────
  const progressPct =
    blocks.length > 1
      ? Math.min(100, Math.round((currentBlockIdx / (blocks.length - 1)) * 100))
      : 0;
  const wordPrefixSums = useMemo(() => buildCumulativeWordCounts(blocks), [blocks]);
  const remainingMinutes = estimateRemainingMinutesFromPrefix(
    wordPrefixSums,
    currentBlockIdx,
    Math.max(0, blocks.length - 1),
    210
  );
  const chapterMinutesLeft = useMemo(() => {
    if (blocks.length === 0) return 1;
    if (isScripture || chapters.length <= 1) {
      return estimateRemainingMinutesFromPrefix(
        wordPrefixSums,
        currentBlockIdx,
        blocks.length - 1,
        210
      );
    }
    const ch = chapters[currentChapterIdx];
    const nextCh = chapters[currentChapterIdx + 1];
    const endIdx = nextCh ? Math.max(ch?.startBlockIndex ?? 0, nextCh.startBlockIndex - 1) : blocks.length - 1;
    return estimateRemainingMinutesFromPrefix(wordPrefixSums, currentBlockIdx, endIdx, 210);
  }, [blocks.length, chapters, currentBlockIdx, currentChapterIdx, isScripture, wordPrefixSums]);
  const stickyChapterLabel = useMemo(() => {
    if (mode.kind === 'scripture') return `${mode.bookName} ${mode.chapter}`;
    return chapters[currentChapterIdx]?.title ?? headerTitle;
  }, [mode, chapters, currentChapterIdx, headerTitle]);

  const prevScriptureCh = isScripture && mode.chapter > 1 ? mode.chapter - 1 : 0;
  const nextScriptureCh =
    isScripture && mode.chapter < mode.totalChapters ? mode.chapter + 1 : 0;
  const canPrevLibCh = !isScripture && currentChapterIdx > 0;
  const canNextLibCh = !isScripture && currentChapterIdx < chapters.length - 1;

  const activeSearchHitBlockId = findHits[activeHitIdx]?.blockId ?? null;
  const horizontalPad = resolveHorizontalPadding(prefs.margin);
  const loadCrossRefsBatch = useCallback(
    (refs: string[]) => dataLayer.getCrossReferencesBatch(refs),
    [dataLayer]
  );

  // Precompute per-block highlight arrays once so unchanged rows receive stable references.
  const highlightsByBlockId = useMemo(() => {
    const map = new Map<string, Highlight[]>();
    for (const blk of blocks) {
      const a = highlightsByRef.get(blk.anchorRef);
      const l = blk.legacyRef ? highlightsByRef.get(blk.legacyRef) : undefined;
      if (!a && !l) continue;
      if (a && !l) {
        map.set(blk.id, a);
      } else if (!a && l) {
        map.set(blk.id, l);
      } else {
        map.set(blk.id, [...(a ?? []), ...(l ?? [])]);
      }
    }
    return map;
  }, [blocks, highlightsByRef]);

  const onLongPressCompareStable = useCallback(
    (b: ReadingBlock) => {
      void handleCompareTranslation(b);
    },
    [handleCompareTranslation]
  );

  const onPreviewCrossRefStable = useCallback(
    (ref: string) => {
      void handlePreviewCrossRef(ref);
    },
    [handlePreviewCrossRef]
  );

  const renderBlockItem = useCallback(
    ({ item: blk }: { item: ReadingBlock }) => {
      const hls = highlightsByBlockId.get(blk.id) ?? EMPTY_HIGHLIGHTS;
      return (
        <ReadingBlockRow
          block={blk}
          isScripture={isScripture}
          scriptureFlow={isScripture && prefs.scriptureMode === 'flow'}
          prefs={prefs}
          theme={theme}
          highlights={hls}
          activeSelectionRange={
            selection && selection.block.id === blk.id ? selection.range : null
          }
          searchQuery={findOpen ? findQuery : ''}
          isActiveSearchHit={findOpen && activeSearchHitBlockId === blk.id}
          isFlashing={flashBlockId === blk.id}
          flashOpacity={flashOpacity}
          expandedNoteIds={expandedNoteIds}
          crossRefList={crossRefs[blk.anchorRef]}
          onSelectBlock={handleSelectBlock}
          onLongPressCompare={isScripture ? onLongPressCompareStable : undefined}
          onPressHighlight={handlePressHighlight}
          onToggleNote={handleToggleNoteAccordion}
          onEditNote={handleEditNote}
          onLoadCrossRefs={loadCrossRefsBatch}
          onNavigateScriptureRef={handleNavigateScriptureRef}
          onPreviewCrossRef={onPreviewCrossRefStable}
          onPressFootnoteRef={handlePressFootnoteRef}
        />
      );
    },
    [
      highlightsByBlockId,
      isScripture,
      prefs,
      theme,
      selection,
      findOpen,
      findQuery,
      activeSearchHitBlockId,
      flashBlockId,
      flashOpacity,
      expandedNoteIds,
      crossRefs,
      handleSelectBlock,
      onLongPressCompareStable,
      handlePressHighlight,
      handleToggleNoteAccordion,
      handleEditNote,
      loadCrossRefsBatch,
      handleNavigateScriptureRef,
      onPreviewCrossRefStable,
      handlePressFootnoteRef,
    ]
  );

  // End-of-chapter footer for Scripture (seamless next chapter CTA)
  const listFooter = useMemo(() => {
    if (loading || blocks.length === 0) return null;
    if (isScripture && nextScriptureCh > 0) {
      return (
        <Pressable
          onPress={() => onNavigateChapter?.(mode.bookName, nextScriptureCh)}
          style={({ pressed }) => [
            styles.nextChapterCard,
            { backgroundColor: theme.surface, borderColor: theme.border },
            pressed && styles.pressed,
          ]}
          accessibilityRole="button"
        >
          <Text style={[styles.nextChapterEyebrow, { color: theme.textTertiary }]}>
            Continue Reading
          </Text>
          <Text style={[styles.nextChapterTitle, { color: theme.accent }]}>
            {mode.bookName} {nextScriptureCh} →
          </Text>
        </Pressable>
      );
    }
    return (
      <View style={styles.endOfWork}>
        <Text style={[styles.dividerGlyph, { color: theme.accentMuted }]}>❦</Text>
      </View>
    );
  }, [loading, blocks.length, isScripture, nextScriptureCh, mode, onNavigateChapter, theme]);

  const compareAltLabel =
    mode.kind === 'scripture' ? (mode.translation === 'WEB' ? 'KJV' : 'WEB') : 'Compare';

  // ── Render ─────────────────────────────────────────────────────────────
  return (
    <View style={[styles.container, { backgroundColor: theme.background }]}>
      {/* ── Top Header (auto-hides in immersive focus mode) ────────────── */}
      {!immersive ? (
        <View
          style={[
            styles.topHeader,
            { backgroundColor: theme.background, borderBottomColor: theme.border },
          ]}
        >
          <View style={styles.topLeftGroup}>
            <Pressable
              onPress={onBack}
              hitSlop={8}
              style={({ pressed }) => [styles.backBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel={isScripture ? 'Back to Books' : 'Back to Library'}
            >
              <ChevronLeftIcon size={18} color={theme.accent} />
              <Text
                style={[styles.backBtnText, { color: theme.accent }]}
                maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}
              >
                {isScripture ? 'Books' : 'Library'}
              </Text>
            </Pressable>
            {(canGoBackHistory || canGoForwardHistory) ? (
              <View style={styles.historyBtns}>
                <Pressable
                  onPress={onHistoryBack}
                  disabled={!canGoBackHistory}
                  hitSlop={4}
                  style={({ pressed }) => [
                    styles.historyNavBtn,
                    !canGoBackHistory && styles.disabled,
                    pressed && styles.pressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel="Reading history back"
                >
                  <ChevronLeftIcon size={15} color={theme.textSecondary} />
                </Pressable>
                <Pressable
                  onPress={onHistoryForward}
                  disabled={!canGoForwardHistory}
                  hitSlop={4}
                  style={({ pressed }) => [
                    styles.historyNavBtn,
                    !canGoForwardHistory && styles.disabled,
                    pressed && styles.pressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel="Reading history forward"
                >
                  <ChevronRightIcon size={15} color={theme.textSecondary} />
                </Pressable>
              </View>
            ) : null}
          </View>

          <Pressable
            onPress={() => setDrawerState({ open: true, tab: 'contents' })}
            hitSlop={4}
            style={({ pressed }) => [styles.topTitleWrap, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Open table of contents"
          >
            <View style={styles.topTitleRow}>
              <Text
                style={[styles.topTitle, { color: theme.textPrimary }]}
                numberOfLines={1}
                maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}
              >
                {headerTitle}
              </Text>
              <Text style={[styles.topTitleCaret, { color: theme.textTertiary }]}>▾</Text>
            </View>
            {headerSubtitle ? (
              <Text
                style={[styles.topSubtitle, { color: theme.textTertiary }]}
                numberOfLines={1}
                maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
              >
                {headerSubtitle}
              </Text>
            ) : null}
          </Pressable>

          <View style={styles.topActions}>
            <Pressable
              onPress={() => {
                setFindOpen((prev) => {
                  if (prev) {
                    findAbortRef.current?.abort();
                    setFindQuery('');
                    setFindHits([]);
                  }
                  return !prev;
                });
              }}
              hitSlop={6}
              style={({ pressed }) => [styles.headerIconBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Find in book"
            >
              <SearchIcon size={18} color={findOpen ? theme.accent : theme.textSecondary} />
            </Pressable>

            <Pressable
              onPress={() => setAppearanceOpen(true)}
              hitSlop={6}
              style={({ pressed }) => [styles.headerIconBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Reading typography"
            >
              <TypeIcon size={18} color={theme.textSecondary} />
            </Pressable>

            <BookmarkButton bookmarked={isBookmarked} onPress={handleToggleBookmark} />
          </View>
        </View>
      ) : null}

      {/* ── In-Book Find Bar (Chapter / Whole Book + Keyword / Semantic) ─ */}
      {findOpen && !immersive ? (
        <View
          style={[
            styles.findBar,
            { backgroundColor: theme.surface, borderBottomColor: theme.border },
          ]}
        >
          <View style={styles.findRow}>
            <View
              style={[
                styles.findInputWrap,
                { backgroundColor: theme.background, borderColor: theme.border },
              ]}
            >
              <TextInput
                value={findQuery}
                onChangeText={setFindQuery}
                placeholder={
                  findMode === 'semantic'
                    ? 'Search concepts in this book…'
                    : isScripture && findScope === 'book'
                      ? `Search all of ${mode.kind === 'scripture' ? mode.bookName : 'book'}…`
                      : 'Find in this chapter…'
                }
                placeholderTextColor={theme.textTertiary}
                autoFocus
                returnKeyType="search"
                onSubmitEditing={() => void runInBookSearch(findQuery, findMode, findScope)}
                style={[styles.findInput, { color: theme.textPrimary }]}
              />
              {findLoading ? (
                <View style={styles.findLoadingInline}>
                  <ActivityIndicator size="small" color={theme.accentMuted} />
                  <Pressable
                    onPress={handleStopFind}
                    hitSlop={6}
                    style={({ pressed }) => [
                      styles.stopFindBtn,
                      { borderColor: theme.border, backgroundColor: theme.surface },
                      pressed && styles.pressed,
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel="Stop in-book search"
                  >
                    <Text
                      style={[styles.stopFindText, { color: theme.textPrimary }]}
                      maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                    >
                      Stop
                    </Text>
                  </Pressable>
                </View>
              ) : findHits.length > 0 ? (
                <Pressable
                  onPress={() => setFindResultsExpanded((e) => !e)}
                  hitSlop={6}
                  style={({ pressed }) => pressed && styles.pressed}
                >
                  <Text
                    style={[styles.findCount, { color: theme.accent }]}
                    maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                  >
                    {activeHitIdx + 1}/{findHits.length}
                  </Text>
                </Pressable>
              ) : null}
            </View>

            <Pressable
              onPress={() => stepSearchHit(-1)}
              disabled={findHits.length === 0}
              hitSlop={4}
              style={({ pressed }) => [
                styles.findNavBtn,
                findHits.length === 0 && styles.disabled,
                pressed && styles.pressed,
              ]}
              accessibilityRole="button"
              accessibilityLabel="Previous match"
            >
              <ChevronUpIcon size={16} color={theme.textSecondary} />
            </Pressable>
            <Pressable
              onPress={() => stepSearchHit(1)}
              disabled={findHits.length === 0}
              hitSlop={4}
              style={({ pressed }) => [
                styles.findNavBtn,
                findHits.length === 0 && styles.disabled,
                pressed && styles.pressed,
              ]}
              accessibilityRole="button"
              accessibilityLabel="Next match"
            >
              <ChevronDownIcon size={16} color={theme.textSecondary} />
            </Pressable>
            <Pressable
              onPress={() => {
                findAbortRef.current?.abort();
                setFindOpen(false);
                setFindQuery('');
                setFindHits([]);
              }}
              hitSlop={4}
              style={({ pressed }) => [styles.findNavBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Close search"
            >
              <XIcon size={16} color={theme.textTertiary} />
            </Pressable>
          </View>

          <View style={styles.findModeRow}>
            {isScripture ? (
              (['chapter', 'book'] as const).map((sc) => {
                const active = findScope === sc;
                return (
                  <Pressable
                    key={sc}
                    onPress={() => setFindScope(sc)}
                    style={({ pressed }) => [
                      styles.findModePill,
                      {
                        backgroundColor: active ? theme.accent : theme.background,
                        borderColor: active ? theme.accent : theme.border,
                      },
                      pressed && !active && styles.pressed,
                    ]}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                  >
                    <Text
                      style={[
                        styles.findModeText,
                        { color: active ? theme.surface : theme.textSecondary },
                      ]}
                      maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                    >
                      {sc === 'chapter' ? 'This Chapter' : 'Whole Book'}
                    </Text>
                  </Pressable>
                );
              })
            ) : null}
            {(['keyword', 'semantic'] as const).map((m) => {
              const active = findMode === m;
              return (
                <Pressable
                  key={m}
                  onPress={() => setFindMode(m)}
                  style={({ pressed }) => [
                    styles.findModePill,
                    {
                      backgroundColor: active ? theme.accent : theme.background,
                      borderColor: active ? theme.accent : theme.border,
                    },
                    pressed && !active && styles.pressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                >
                  <Text
                    style={[
                      styles.findModeText,
                      { color: active ? theme.surface : theme.textSecondary },
                    ]}
                    maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                  >
                    {m === 'keyword' ? 'Exact' : '✦ Meaning'}
                  </Text>
                </Pressable>
              );
            })}
            {findHits.length > 0 ? (
              <Pressable
                onPress={() => setFindResultsExpanded((e) => !e)}
                style={({ pressed }) => [styles.findListToggle, pressed && styles.pressed]}
                accessibilityRole="button"
              >
                <Text
                  style={[styles.findListToggleText, { color: theme.accent }]}
                  maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                >
                  {findResultsExpanded ? 'Hide ▴' : `All (${findHits.length}) ▾`}
                </Text>
              </Pressable>
            ) : null}
          </View>

          {findResultsExpanded && findHits.length > 0 ? (
            <ScrollView
              style={[styles.findDropdown, { borderTopColor: theme.border }]}
              keyboardShouldPersistTaps="handled"
              nestedScrollEnabled
            >
              {findHits.slice(0, 40).map((hit, i) => (
                <Pressable
                  key={`${hit.blockId}-${i}`}
                  onPress={() => {
                    setActiveHitIdx(i);
                    setFindResultsExpanded(false);
                    navigateToSearchHit(hit);
                  }}
                  style={({ pressed }) => [
                    styles.findDropdownRow,
                    i === activeHitIdx && { backgroundColor: withAlpha(theme.accent, 0.12) },
                    pressed && styles.pressed,
                  ]}
                  accessibilityRole="button"
                >
                  <Text
                    style={[styles.findDropdownCh, { color: theme.accent }]}
                    numberOfLines={1}
                    maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                  >
                    {hit.anchorRef || hit.chapterTitle}
                  </Text>
                  <Text
                    style={[styles.findDropdownSnip, { color: theme.textSecondary }]}
                    numberOfLines={2}
                    maxFontSizeMultiplier={FONT_SCALE_CAPS.body}
                  >
                    {hit.snippet}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          ) : null}
        </View>
      ) : null}

      {/* ── Sticky Chapter Indicator & Time Left Strip ─────────────────── */}
      {!loading && blocks.length > 0 ? (
        <View
          style={[
            styles.stickyChapterStrip,
            { backgroundColor: theme.background, borderBottomColor: theme.border },
          ]}
        >
          <Text
            style={[styles.stickyChapterLabel, { color: theme.textSecondary }]}
            numberOfLines={1}
            maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
          >
            {stickyChapterLabel}
          </Text>
          <Text
            style={[styles.stickyChapterTime, { color: theme.textTertiary }]}
            maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
          >
            ~{chapterMinutesLeft} min left
          </Text>
        </View>
      ) : null}

      {/* ── Reading Body ───────────────────────────────────────────────── */}
      {loading ? (
        <View style={styles.skeletonWrap}>
          <ReaderSkeleton />
        </View>
      ) : !isScripture && blocks.length === 0 && libraryBook?.syncStatus === 'needs_source_file' ? (
        <View style={[styles.centerLoading, { paddingHorizontal: spacing.xl, gap: spacing.md }]}>
          <Text
            style={{
              fontFamily: fontFamilies.serifSemibold,
              fontSize: 22,
              color: theme.textPrimary,
              textAlign: 'center',
            }}
          >
            {libraryBook.title ?? 'Synced Book'}
          </Text>
          <Text
            style={{
              fontFamily: fontFamilies.sans,
              fontSize: 14,
              lineHeight: 21,
              color: theme.textSecondary,
              textAlign: 'center',
              maxWidth: 340,
            }}
          >
            This book lives in your Google Drive or connected library folder. Connect or scan your folder in Settings → Library & Books to open its pages here.
          </Text>
          {highlights.length > 0 ? (
            <Text
              style={{
                fontFamily: fontFamilies.sansMedium,
                fontSize: 13,
                lineHeight: 19,
                color: theme.accent,
                textAlign: 'center',
                maxWidth: 340,
              }}
            >
              {highlights.length} highlight{highlights.length === 1 ? '' : 's'} & margin note{highlights.length === 1 ? '' : 's'} are safely preserved and will reconnect automatically.
            </Text>
          ) : null}
          {highlights.length > 0 || bookBookmarks.length > 0 ? (
            <Pressable
              onPress={() => {
                setDrawerState({
                  open: true,
                  tab: highlights.length > 0 ? 'highlights' : 'bookmarks',
                });
              }}
              style={({ pressed }) => [
                {
                  marginTop: spacing.xs,
                  paddingHorizontal: spacing.md,
                  paddingVertical: spacing.sm,
                  borderRadius: radii.md,
                  borderWidth: StyleSheet.hairlineWidth,
                  borderColor: theme.border,
                  backgroundColor: theme.surface,
                },
                pressed && styles.pressed,
              ]}
              accessibilityRole="button"
            >
              <Text
                style={{
                  fontFamily: fontFamilies.sansMedium,
                  fontSize: 13,
                  color: theme.textPrimary,
                }}
              >
                View saved highlights & notes
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : (
        <View style={styles.readerBodyWrap}>
          <ReaderGestureLayer
            enabled={!selection}
            onSwipePrevChapter={goPrevChapter}
            onSwipeNextChapter={goNextChapter}
            fontSize={prefs.fontSize}
            onPreviewFontSize={(px) => {
              showPinchHud(px);
            }}
            onCommitFontSize={(px) => {
              updatePrefs({ fontSize: px });
              showPinchHud(px);
            }}
          >
            <Animated.View style={{ flex: 1, opacity: chapterFadeAnim }}>
              <FlatList
                ref={listRef}
                data={blocks}
                keyExtractor={(item) => item.id}
                style={styles.passageList}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="on-drag"
                contentContainerStyle={[
                  styles.passageListContent,
                  {
                    paddingHorizontal: horizontalPad,
                    paddingBottom: Platform.OS === 'web' ? 150 : 36,
                  },
                ]}
                renderItem={renderBlockItem}
                ListFooterComponent={listFooter}
                initialNumToRender={18}
                maxToRenderPerBatch={14}
                windowSize={9}
                viewabilityConfig={viewabilityConfig}
                onViewableItemsChanged={onViewableItemsChanged}
                onScrollToIndexFailed={(info) => {
                  listRef.current?.scrollToOffset({
                    offset: info.averageItemLength * info.index,
                    animated: false,
                  });
                  if (scrollRetryTimerRef.current) clearTimeout(scrollRetryTimerRef.current);
                  scrollRetryTimerRef.current = setTimeout(() => {
                    scrollRetryTimerRef.current = null;
                    listRef.current?.scrollToIndex({
                      index: info.index,
                      animated: false,
                      viewPosition: 0.08,
                    });
                  }, 120);
                }}
              />
            </Animated.View>
          </ReaderGestureLayer>

          {/* Optional one-handed edge-tap zones to turn chapters */}
          {prefs.edgeTapNavigation && !selection ? (
            <>
              <Pressable
                onPress={goPrevChapter}
                style={styles.edgeZoneLeft}
                accessibilityLabel="Previous chapter"
              />
              <Pressable
                onPress={goNextChapter}
                style={styles.edgeZoneRight}
                accessibilityLabel="Next chapter"
              />
            </>
          ) : null}

          {/* Floating pinch-to-zoom font HUD */}
          {pinchHudPx != null ? (
            <View
              style={[
                styles.pinchHud,
                { backgroundColor: theme.surface, borderColor: theme.border },
              ]}
            >
              <Pressable
                onPress={() => {
                  const next = Math.max(14, prefs.fontSize - 1);
                  updatePrefs({ fontSize: next });
                  showPinchHud(next);
                }}
                hitSlop={6}
                style={styles.pinchHudBtn}
                accessibilityRole="button"
                accessibilityLabel="Decrease text size"
              >
                <Text
                  style={[styles.pinchHudText, { color: theme.textPrimary }]}
                  maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                >
                  A−
                </Text>
              </Pressable>
              <Text
                style={[styles.pinchHudValue, { color: theme.accent }]}
                maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
              >
                {pinchHudPx}px
              </Text>
              <Pressable
                onPress={() => {
                  const next = Math.min(28, prefs.fontSize + 1);
                  updatePrefs({ fontSize: next });
                  showPinchHud(next);
                }}
                hitSlop={6}
                style={styles.pinchHudBtn}
                accessibilityRole="button"
                accessibilityLabel="Increase text size"
              >
                <Text
                  style={[styles.pinchHudText, { color: theme.textPrimary }]}
                  maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                >
                  A+
                </Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      )}

      {/* ── Bottom Chrome: Selection Bar OR Quiet Reader Bar ────────────── */}
      {selection ? (
        <View style={Platform.OS === 'web' ? styles.bottomChromeWeb : undefined}>
          <SelectionActionBar
            theme={theme}
            selectedPreview={selection.block.text.slice(
              selection.range.start,
              selection.range.end
            )}
            activeColor={activeColor}
            activeStyle={activeStyle}
            hasExistingHighlight={Boolean(selection.existingHighlight)}
            canAdjustPhrase={selection.block.text.length > 24}
            onSelectColor={handleSelectColor}
            onQuickHighlight={handleQuickHighlight}
            onToggleStyle={handleToggleStyle}
            onStepStartLeft={() =>
              setSelection((s) =>
                s
                  ? { ...s, range: stepRangeByWord(s.block.text, s.range, 'start', 'left') }
                  : null
              )
            }
            onStepStartRight={() =>
              setSelection((s) =>
                s
                  ? { ...s, range: stepRangeByWord(s.block.text, s.range, 'start', 'right') }
                  : null
              )
            }
            onStepEndLeft={() =>
              setSelection((s) =>
                s
                  ? { ...s, range: stepRangeByWord(s.block.text, s.range, 'end', 'left') }
                  : null
              )
            }
            onStepEndRight={() =>
              setSelection((s) =>
                s
                  ? { ...s, range: stepRangeByWord(s.block.text, s.range, 'end', 'right') }
                  : null
              )
            }
            onSelectSentence={() =>
              setSelection((s) =>
                s ? { ...s, range: getSentenceRange(s.block.text, s.range.start) } : null
              )
            }
            onSelectFull={() =>
              setSelection((s) =>
                s ? { ...s, range: { start: 0, end: s.block.text.length } } : null
              )
            }
            onAnnotate={handleOpenNoteForSelection}
            onEchoes={() => void handleOpenEchoes()}
            onSendToJournal={() => void handleSendSelectionToJournal()}
            onCopyCitation={() => void handleCopySelectionCitation()}
            onShareCitation={() => void handleShareSelectionCitation()}
            onCompareTranslation={
              isScripture ? () => void handleCompareTranslation(selection.block) : undefined
            }
            compareLabel={compareAltLabel}
            onDeleteHighlight={() => void handleDeleteSelectedHighlight()}
            onDismiss={() => setSelection(null)}
            copiedFeedback={copiedFeedback}
            journalSentFeedback={journalSentFeedback}
            bottomInset={bottomInset}
          />
        </View>
      ) : (
        <View
          style={[
            styles.bottomChrome,
            { backgroundColor: theme.background, borderTopColor: theme.border },
            Platform.OS === 'web' && styles.bottomChromeWeb,
          ]}
        >
          {/* Subtle reading progress hairline */}
          <View style={[styles.progressTrack, { backgroundColor: theme.border }]}>
            <View
              style={[
                styles.progressFill,
                { backgroundColor: theme.accent, width: `${Math.max(2, progressPct)}%` },
              ]}
            />
          </View>

          {immersive ? (
            <Pressable
              onPress={() => setImmersive(false)}
              style={({ pressed }) => [styles.immersiveFooter, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Restore reader toolbar"
            >
              <Text
                style={[styles.progressText, { color: theme.textTertiary }]}
                numberOfLines={1}
                maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
              >
                {isScripture
                  ? `${mode.bookName} ${mode.chapter} · ~${chapterMinutesLeft} min left · Tap for controls`
                  : `${progressPct}% · ~${chapterMinutesLeft} min left in ch. · Tap for controls`}
              </Text>
            </Pressable>
          ) : (
            <View style={styles.bottomNav}>
              {/* Left: Book Drawer (TOC / Notes / Bookmarks) + Prev/Next */}
              <View style={styles.bottomLeft}>
                <Pressable
                  onPress={() => setDrawerState({ open: true, tab: 'contents' })}
                  hitSlop={6}
                  style={({ pressed }) => [
                    styles.navIconBtn,
                    { borderColor: theme.border, backgroundColor: theme.surface },
                    pressed && styles.pressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel="Contents, highlights, and bookmarks"
                >
                  <ListIcon size={17} color={theme.accent} />
                </Pressable>

                {isScripture ? (
                  <>
                    <Pressable
                      onPress={goPrevChapter}
                      disabled={prevScriptureCh === 0}
                      style={({ pressed }) => [
                        styles.navStepBtn,
                        { borderColor: theme.border, backgroundColor: theme.surface },
                        prevScriptureCh === 0 && styles.disabled,
                        pressed && styles.pressed,
                      ]}
                      accessibilityRole="button"
                      accessibilityLabel="Previous chapter"
                    >
                      <Text style={[styles.navArrow, { color: theme.accent }]}>‹</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => setDrawerState({ open: true, tab: 'contents' })}
                      style={({ pressed }) => [styles.posBtn, pressed && styles.pressed]}
                      accessibilityRole="button"
                      accessibilityLabel="Open chapter list"
                    >
                      <Text
                        style={[styles.posText, { color: theme.textSecondary }]}
                        numberOfLines={1}
                        maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                      >
                        {mode.chapter}/{mode.totalChapters} · ~{chapterMinutesLeft}m
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={goNextChapter}
                      disabled={nextScriptureCh === 0}
                      style={({ pressed }) => [
                        styles.navStepBtn,
                        { borderColor: theme.border, backgroundColor: theme.surface },
                        nextScriptureCh === 0 && styles.disabled,
                        pressed && styles.pressed,
                      ]}
                      accessibilityRole="button"
                      accessibilityLabel="Next chapter"
                    >
                      <Text style={[styles.navArrow, { color: theme.accent }]}>›</Text>
                    </Pressable>
                  </>
                ) : (
                  <>
                    <Pressable
                      onPress={goPrevChapter}
                      disabled={!canPrevLibCh}
                      style={({ pressed }) => [
                        styles.navStepBtn,
                        { borderColor: theme.border, backgroundColor: theme.surface },
                        !canPrevLibCh && styles.disabled,
                        pressed && styles.pressed,
                      ]}
                      accessibilityRole="button"
                      accessibilityLabel="Previous chapter"
                    >
                      <Text style={[styles.navArrow, { color: theme.accent }]}>‹</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => setDrawerState({ open: true, tab: 'contents' })}
                      style={({ pressed }) => [styles.posBtn, pressed && styles.pressed]}
                      accessibilityRole="button"
                      accessibilityLabel="Open table of contents"
                    >
                      <Text
                        style={[styles.posText, { color: theme.textSecondary }]}
                        numberOfLines={1}
                        maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                      >
                        {chapters.length > 0
                          ? `Ch ${currentChapterIdx + 1}/${chapters.length} · ~${chapterMinutesLeft}m`
                          : `${progressPct}% · ~${remainingMinutes}m`}
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={goNextChapter}
                      disabled={!canNextLibCh}
                      style={({ pressed }) => [
                        styles.navStepBtn,
                        { borderColor: theme.border, backgroundColor: theme.surface },
                        !canNextLibCh && styles.disabled,
                        pressed && styles.pressed,
                      ]}
                      accessibilityRole="button"
                      accessibilityLabel="Next chapter"
                    >
                      <Text style={[styles.navArrow, { color: theme.accent }]}>›</Text>
                    </Pressable>
                  </>
                )}
              </View>

              {/* Right: Translation (Scripture), Echoes, Focus */}
              <View style={styles.bottomRight}>
                {isScripture && onChangeTranslation ? (
                  <TranslationSelector
                    value={mode.translation}
                    onChange={onChangeTranslation}
                    placement="bottom"
                  />
                ) : null}

                <Pressable
                  onPress={() => void handleOpenEchoes()}
                  hitSlop={6}
                  style={({ pressed }) => [
                    styles.navIconBtn,
                    { borderColor: theme.border, backgroundColor: theme.surface },
                    pressed && styles.pressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel="Find resonant echoes for current passage"
                >
                  <SparklesIcon size={17} color={theme.accent} />
                </Pressable>

                <Pressable
                  onPress={() => setImmersive(true)}
                  hitSlop={6}
                  style={({ pressed }) => [
                    styles.focusPill,
                    { borderColor: theme.border, backgroundColor: theme.surface },
                    pressed && styles.pressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel="Focus reading mode"
                >
                  <Text
                    style={[styles.focusPillText, { color: theme.textSecondary }]}
                    numberOfLines={1}
                    maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                  >
                    Focus
                  </Text>
                </Pressable>
              </View>
            </View>
          )}
        </View>
      )}

      {/* ── Unified Book Drawer (Contents · Highlights · Bookmarks) ────── */}
      {drawerState.open ? (
        <BookDrawerModal
          visible
          initialTab={drawerState.tab}
          theme={theme}
          bookTitle={headerTitle}
          bookAuthor={isScripture ? `${mode.translation} Scripture` : libraryBook?.author}
          isScripture={isScripture}
          currentBookName={isScripture ? mode.bookName : undefined}
          totalChapters={isScripture ? mode.totalChapters : undefined}
          currentChapterNumber={isScripture ? mode.chapter : undefined}
          onSelectScriptureChapter={(ch) =>
            isScripture && onNavigateChapter?.(mode.bookName, ch)
          }
          onSelectScriptureBookChapterVerse={
            isScripture && onNavigateChapter
              ? (bn, ch, v) => onNavigateChapter(bn, ch, v)
              : undefined
          }
          onLoadBookChapters={
            isScripture
              ? async (bn) => {
                  const list = await dataLayer.getChapters(
                    bn,
                    mode.kind === 'scripture' ? mode.translation : 'WEB'
                  );
                  return list.length;
                }
              : undefined
          }
          onLoadChapterVerses={
            isScripture
              ? async (bn, ch) => {
                  const list = await dataLayer.getVerses(
                    bn,
                    ch,
                    mode.kind === 'scripture' ? mode.translation : 'WEB'
                  );
                  return list.reduce((mx, v) => Math.max(mx, v.verse_start ?? 0), 0);
                }
              : undefined
          }
          chapters={chapters}
          currentChapterIndex={currentChapterIdx}
          highlightCountsByChapter={highlightCountsByChapter}
          onSelectLibraryChapter={jumpToLibraryChapter}
          highlights={highlights}
          bookmarks={bookBookmarks}
          recentHistory={recentHistory}
          onSelectRecent={onSelectRecent}
          onJumpToHighlight={handleJumpToHighlight}
          onJumpToBookmark={handleJumpToBookmark}
          onRemoveBookmark={(ref) => void handleRemoveBookmark(ref)}
          onClose={() => setDrawerState((prev) => ({ ...prev, open: false }))}
          bottomInset={bottomInset}
        />
      ) : null}

      {/* ── Reading Typography Sheet (`Aa`) ────────────────────────────── */}
      {appearanceOpen ? (
        <ReaderAppearanceSheet
          visible
          prefs={prefs}
          theme={theme}
          isScripture={isScripture}
          onChange={updatePrefs}
          onClose={() => setAppearanceOpen(false)}
          bottomInset={bottomInset}
        />
      ) : null}

      {/* ── Margin Note Composer Modal ─────────────────────────────────── */}
      {noteModal !== null ? (
        <NoteModal
          visible
          verseRef={sourceLabelForBlock(noteModal.block)}
          quoteContext={noteModal.quoteContext}
          initialText={noteModal.highlight?.note_text ?? ''}
          initialTags={noteModal.highlight?.tags ?? EMPTY_TAGS}
          initialColor={noteModal.highlight?.color ?? activeColor}
          theme={theme}
          isEdit={Boolean(
            noteModal.highlight?.id && !noteModal.highlight.id.startsWith('opt-')
          )}
          onSave={(txt, meta) => void handleNoteSave(txt, meta)}
          onDelete={() => void handleNoteDelete()}
          onClose={() => setNoteModal(null)}
          bottomInset={bottomInset}
        />
      ) : null}

      {/* ── Bidirectional Passage Echoes Sheet (`✦`) ───────────────────── */}
      {echoesState.visible ? (
        <PassageEchoesSheet
          visible
          theme={theme}
          sourceLabel={echoesState.sourceLabel}
          passageExcerpt={echoesState.excerpt}
          loading={echoesState.loading}
          result={echoesState.result}
          onCancel={handleCancelEchoes}
          onOpenCard={handleOpenEchoCard}
          onSendToJournal={(quote, src) => {
            void dataLayer.appendQuoteToJournal(quote, src);
            showToast({ message: 'Sent echo to Journal', tone: 'success' });
          }}
          pinnedCardKeys={pinnedCardKeys}
          onTogglePinCard={(card) => void handleTogglePinEchoCard(card)}
          onDismissCard={handleDismissEchoCard}
          onClose={() => {
            echoesAbortRef.current?.abort();
            setEchoesState((prev) => ({ ...prev, visible: false, loading: false }));
          }}
          bottomInset={bottomInset}
        />
      ) : null}

      {/* ── Compare Translation / Cross-Ref / Footnote Popover ─────────── */}
      {previewState.visible ? (
        <ReferencePreviewPopover
          visible
          mode={previewState.mode}
          title={previewState.title}
          subtitle={previewState.subtitle}
          bodyText={previewState.bodyText}
          loading={previewState.loading}
          primaryLabel={previewState.primaryLabel}
          primaryText={previewState.primaryText}
          alternateLabel={previewState.alternateLabel}
          alternateText={previewState.alternateText}
          onSwitchTranslation={
            previewState.targetTranslation && onChangeTranslation
              ? () => {
                  onChangeTranslation(previewState.targetTranslation!);
                  setPreviewState((prev) => ({ ...prev, visible: false }));
                }
              : undefined
          }
          onOpenInWord={
            previewState.targetRef
              ? () => {
                  handleNavigateScriptureRef(previewState.targetRef!);
                  setPreviewState((prev) => ({ ...prev, visible: false }));
                }
              : undefined
          }
          onCopy={() => {
            const text = previewState.mode === 'compare'
              ? `${previewState.title} (${previewState.primaryLabel})\n${previewState.primaryText ?? ''}\n\n(${previewState.alternateLabel})\n${previewState.alternateText ?? ''}`
              : `${previewState.title}\n${previewState.bodyText ?? ''}`;
            void copyTextToClipboard(text).then((ok) => {
              if (ok) showToast({ message: 'Copied preview', tone: 'success' });
            });
          }}
          onClose={() => setPreviewState((prev) => ({ ...prev, visible: false }))}
          theme={theme}
          bottomInset={bottomInset}
        />
      ) : null}
    </View>
  );
}

// ── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  pressed: {
    opacity: 0.6,
  },
  blockPressed: {
    opacity: 0.78,
  },
  disabled: {
    opacity: 0.35,
  },
  topHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: 6,
    minHeight: 48,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  backBtn: {
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    minHeight: TOUCH_MIN,
    paddingRight: spacing.xs,
  },
  backBtnText: {
    fontFamily: fontFamilies.sansMedium,
    fontSize: 13.5,
  },
  topTitleWrap: {
    flex: 1,
    minWidth: 0,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xs,
    minHeight: TOUCH_MIN,
  },
  topTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    maxWidth: '100%',
    minWidth: 0,
  },
  topTitle: {
    fontFamily: fontFamilies.serifSemibold,
    fontSize: 17.5,
    textAlign: 'center',
    flexShrink: 1,
  },
  topTitleCaret: {
    flexShrink: 0,
    fontSize: 11,
    marginTop: 1,
  },
  topSubtitle: {
    fontFamily: fontFamilies.sans,
    fontSize: 11,
    textAlign: 'center',
  },
  topActions: {
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  headerIconBtn: {
    width: 38,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.sm,
  },
  // ── In-book Find Bar ────────────────────────────────────────────────────
  findBar: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 6,
  },
  findRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  findInputWrap: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.md,
    paddingHorizontal: spacing.sm + 2,
    gap: 6,
  },
  findInput: {
    flex: 1,
    minWidth: 0,
    fontFamily: fontFamilies.sans,
    fontSize: 14,
    paddingVertical: 8,
  },
  findCount: {
    flexShrink: 0,
    fontFamily: fontFamilies.sansSemibold,
    fontSize: 11.5,
  },
  findNavBtn: {
    flexShrink: 0,
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.sm,
  },
  findModeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
  },
  findModePill: {
    minHeight: 32,
    justifyContent: 'center',
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  findModeText: {
    fontFamily: fontFamilies.sansMedium,
    fontSize: 12,
  },
  findListToggle: {
    marginLeft: 'auto',
    minHeight: 32,
    justifyContent: 'center',
    paddingVertical: 4,
    paddingHorizontal: 4,
  },
  findListToggleText: {
    fontFamily: fontFamilies.sansMedium,
    fontSize: 12,
  },
  findDropdown: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 4,
    maxHeight: 210,
    overflow: 'hidden',
  },
  findDropdownRow: {
    paddingVertical: 8,
    paddingHorizontal: 8,
    borderRadius: radii.sm,
    gap: 2,
  },
  findDropdownCh: {
    fontFamily: fontFamilies.sansSemibold,
    fontSize: 11,
  },
  findDropdownSnip: {
    fontFamily: fontFamilies.serif,
    fontSize: 14,
    lineHeight: 19,
  },
  // ── Reading Body ────────────────────────────────────────────────────────
  centerLoading: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  passageList: {
    flex: 1,
  },
  passageListContent: {
    paddingTop: spacing.lg,
    maxWidth: 720,
    width: '100%',
    alignSelf: 'center',
  },
  headingBlock: {
    paddingTop: spacing.xl,
    paddingBottom: spacing.sm,
    marginBottom: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headingBlockMajor: {
    paddingTop: spacing.xxl,
    alignItems: 'center',
  },
  headingRule: {
    width: 36,
    height: 2,
    borderRadius: 1,
    marginBottom: spacing.sm,
  },
  h1Text: {
    fontFamily: fontFamilies.serifSemibold,
    fontSize: 24,
    lineHeight: 31,
    textAlign: 'center',
    letterSpacing: 0.3,
  },
  h2Text: {
    fontFamily: fontFamilies.serifSemibold,
    fontSize: 19,
    lineHeight: 26,
  },
  dividerBlock: {
    paddingVertical: spacing.lg,
    alignItems: 'center',
  },
  dividerGlyph: {
    fontFamily: fontFamilies.serif,
    fontSize: 20,
  },
  blockOuter: {
    marginBottom: spacing.md,
  },
  blockOuterFlow: {
    marginBottom: spacing.xs + 2,
  },
  blockInner: {
    flexDirection: 'row',
    paddingVertical: 3,
    paddingHorizontal: 4,
  },
  blockquoteWrap: {
    borderLeftWidth: 2.5,
    paddingLeft: spacing.md,
    marginVertical: spacing.xs,
  },
  poetryWrap: {
    paddingLeft: spacing.lg,
  },
  epigraphWrap: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  listItemWrap: {
    paddingLeft: spacing.sm,
  },
  listBullet: {
    fontSize: 16,
    marginRight: 8,
    marginTop: 2,
  },
  verseMarginNum: {
    fontFamily: fontFamilies.sansMedium,
    fontSize: 10.5,
    marginTop: 6,
    marginRight: 8,
    minWidth: 22,
    textAlign: 'right',
  },
  blockTextCol: {
    flex: 1,
    minWidth: 0,
  },
  // ── Collapsible Margin Note Accordion ───────────────────────────────────
  noteAccordion: {
    marginLeft: 18,
    marginTop: 4,
    borderLeftWidth: 2.5,
    borderRadius: radii.sm,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: 6,
    overflow: 'hidden',
  },
  noteAccordionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    minHeight: 28,
  },
  noteAccordionToggle: {
    flexShrink: 0,
    fontFamily: fontFamilies.sansSemibold,
    fontSize: 11.5,
  },
  noteAccordionTags: {
    fontFamily: fontFamilies.sans,
    fontSize: 11,
    flexShrink: 1,
    minWidth: 0,
  },
  noteAccordionBody: {
    marginTop: 5,
    gap: 3,
  },
  noteAccordionText: {
    fontFamily: fontFamilies.serifItalic,
    fontStyle: 'italic',
    fontSize: 14.5,
    lineHeight: 20,
  },
  noteTimestamp: {
    fontFamily: fontFamilies.sans,
    fontSize: 10.5,
  },
  nextChapterCard: {
    marginTop: spacing.xl,
    marginBottom: spacing.md,
    padding: spacing.lg,
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    gap: 4,
    overflow: 'hidden',
  },
  nextChapterEyebrow: {
    fontFamily: fontFamilies.sansSemibold,
    fontSize: 11,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  nextChapterTitle: {
    fontFamily: fontFamilies.serifSemibold,
    fontSize: 19,
    textAlign: 'center',
  },
  endOfWork: {
    paddingVertical: spacing.xl,
    alignItems: 'center',
  },
  // ── Bottom Chrome ───────────────────────────────────────────────────────
  bottomChrome: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  bottomChromeWeb: {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    position: 'fixed' as any,
    bottom: 60,
    left: 0,
    right: 0,
    zIndex: 240,
  },
  progressTrack: {
    height: 2,
    width: '100%',
  },
  progressFill: {
    height: '100%',
  },
  immersiveFooter: {
    minHeight: 36,
    paddingHorizontal: spacing.md,
    paddingVertical: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  progressText: {
    fontFamily: fontFamilies.sans,
    fontSize: 11.5,
    textAlign: 'center',
  },
  bottomNav: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 4,
    paddingHorizontal: spacing.xs + 2,
    paddingVertical: 6,
  },
  bottomLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  bottomRight: {
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  navIconBtn: {
    flexShrink: 0,
    width: 36,
    height: 38,
    borderRadius: radii.sm,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  navStepBtn: {
    flexShrink: 0,
    width: 32,
    height: 38,
    borderRadius: radii.sm,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  navArrow: {
    fontFamily: fontFamilies.serif,
    fontSize: 20,
    lineHeight: 22,
  },
  posBtn: {
    flexShrink: 1,
    minWidth: 0,
    paddingHorizontal: 4,
    minHeight: 38,
    justifyContent: 'center',
    alignItems: 'center',
  },
  posText: {
    fontFamily: fontFamilies.sansMedium,
    fontSize: 12,
  },
  focusPill: {
    flexShrink: 0,
    minHeight: 38,
    paddingHorizontal: 9,
    borderRadius: radii.sm,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  focusPillText: {
    fontFamily: fontFamilies.sansMedium,
    fontSize: 12,
  },
  topLeftGroup: {
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  historyBtns: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  historyNavBtn: {
    width: 28,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  findLoadingInline: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  stopFindBtn: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  stopFindText: {
    fontFamily: fontFamilies.sansSemibold,
    fontSize: 11.5,
  },
  stickyChapterStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: 5,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  stickyChapterLabel: {
    flex: 1,
    minWidth: 0,
    fontFamily: fontFamilies.sansMedium,
    fontSize: 11.5,
  },
  stickyChapterTime: {
    flexShrink: 0,
    fontFamily: fontFamilies.sans,
    fontSize: 11,
  },
  skeletonWrap: {
    flex: 1,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
  },
  readerBodyWrap: {
    flex: 1,
    position: 'relative',
  },
  verseGutter: {
    width: 34,
    paddingRight: 6,
    paddingTop: 5,
    alignItems: 'flex-end',
    flexShrink: 0,
    gap: 2,
  },
  gutterIndicators: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  gutterDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  gutterNoteGlyph: {
    fontSize: 9.5,
    lineHeight: 11,
  },
  edgeZoneLeft: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    width: 28,
    zIndex: 5,
  },
  edgeZoneRight: {
    position: 'absolute',
    right: 0,
    top: 0,
    bottom: 0,
    width: 28,
    zIndex: 5,
  },
  pinchHud: {
    position: 'absolute',
    top: spacing.md,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: 6,
    borderRadius: radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
    zIndex: 20,
  },
  pinchHudBtn: {
    minWidth: 34,
    minHeight: 30,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pinchHudText: {
    fontFamily: fontFamilies.serifSemibold,
    fontSize: 15,
  },
  pinchHudValue: {
    fontFamily: fontFamilies.sansSemibold,
    fontSize: 12.5,
    minWidth: 36,
    textAlign: 'center',
  },
});
