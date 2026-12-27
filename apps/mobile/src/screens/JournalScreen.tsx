/**
 * Journal screen — the primary writing & Multimodal Life Diary surface.
 *
 * A continuous, auto-saving document rendered in a ScrollView of typed
 * segments using uncontrolled native JournalTextBlock inputs for flicker-free
 * 1-tap editing and automatic caret-above-keyboard scrolling.
 *
 * Milestone 2 (Waves 3–5) brings:
 *  - Sticky pinned day header + day media summary badges (#1, #50)
 *  - Calendar month grid + 12-week writing streak heatmap (#17, #46)
 *  - Right-edge date scrubber (#18) & floating Jump to Today pill (#2)
 *  - Android BackHandler (#3), active tabPress jump (#4), pull-to-load earlier (#6)
 *  - Per-journal / per-page scroll position memory (#21) & Quiet Saved pulse (#28)
 *  - On This Day memory banner (#41)
 *  - Enhanced Search: auto-focus, match highlighting, recent queries, quick chips
 *    for ALL users, date-range filters, match counter & ↑/↓ stepper (#10, #19, #44, #45)
 *  - Focus-gated RichJournalSegmentView: interactive checkboxes, auto-links,
 *    Scripture reference pills, #tags, @mentions, timestamps/word count,
 *    stars, collapsible long entries (#15, #16, #31–#33, #39, #42, #43)
 *  - Docked JournalKeyboardBar with Undo/Redo, formatting, autocomplete & Done (#5, #12, #13)
 *  - Zen Focus Mode (#37), Templates (#38), Split/Merge/Reorder/Move-date/Duplicate (#35, #36, #40, #49)
 *  - 30-day Recently Deleted Trash Recovery (#47) & MD/PDF/Quote Card export (#48)
 *  - Header quick-switch swipe (#55), custom accent/icon (#52), Binder auto-title (#57)
 */

import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  ActivityIndicator,
  Animated,
  AppState,
  BackHandler,
  Image,
  InteractionManager,
  Keyboard,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';

import {
  MAIN_JOURNAL_ID,
  computeScrollTargetForCaret,
  createSegment,
  extractHashtags,
  formatDateLong,
  getJournalLayoutMode,
  getSegmentJournalId,
  getSegmentPageId,
  isCountableEntrySegment,
  isMediaSegment,
  isTextSegment,
  parseVerseRefParts,
  resolveStreamTodayState,
  sortJournalsForSwitcher,
  toParentDate,
  toggleCheckboxAtLine,
  type AutocompleteToken,
  type DiaryMediaItem,
  type DiaryPerson,
  type JournalPage,
  type JournalSegment,
  type ResonanceCard,
  type ResonanceResult,
} from '@resonance/core';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  layout,
  radii,
  serifText,
  spacing,
  useReducedMotion,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';
import {
  EchoCardsSkeleton,
  EmptyState,
  JournalSkeleton,
  copyTextToClipboard,
  getEchoCardKey,
  hapticLight,
  hapticSelection,
  hapticWarning,
  shareTextNative,
  showToast,
} from '@resonance/ui';
import { useDbStore } from '../db/dbStore';
import {
  loadOnThisDaySegments,
  loadTrashedItems,
} from '../db/queries/journalQueries';
import {
  getPinnedEchoes,
  removePinnedEcho,
  upsertPinnedEcho,
  type PinnedEchoRow,
} from '../db/queries/readingQueries';
import {
  PREF_JOURNALS_CUSTOM_ORDER,
  PREF_OTD_DISMISSED,
  PREF_RECENT_SEARCHES,
  PREF_SCROLL_POSITIONS,
  getJsonUiPref,
  getUiPref,
  loadEchoedSegmentIds,
  setJsonUiPref,
  setUiPref,
} from '../db/queries/uiPrefsQueries';
import { notifyDurableDataChanged } from '../backup/backupDirtyNotifier';
import { useNetworkStore } from '../utils/networkStore';
import { recordOfflinePatternFeedback } from '../embedding/offlinePatternsStore';
import { registerDraftDrainer, useJournalStore } from '../journal/journalStore';
import { useFocusStore } from '../journal/focusManager';
import { useReadingTextStyle, useSettingsStore } from '../settings/settingsStore';
import { useOpenRouterStore } from '../openrouter/openrouterStore';
import {
  buildDiarySearchableText,
  useDiaryMediaStore,
} from '../diary/diaryMediaService';
import { useVoiceRecordingStore } from '../diary/voiceRecordingStore';
import {
  findResonance,
  searchDiarySemantic,
} from '../embedding/resonanceService';
import { useKeyboardHeight } from '../utils/useKeyboardHeight';
import { markUserInteraction } from '../utils/foregroundScheduler';
import { DiaryCaptureBar, VoiceRecorderHost } from '../components/DiaryCaptureBar';
import {
  JournalTextBlock,
  type JournalTextBlockHandle,
} from '../components/JournalTextBlock';
import { JournalKeyboardBar } from '../components/JournalKeyboardBar';
import { RichJournalSegmentView } from '../components/RichJournalSegmentView';
import { DiaryMediaCard } from '../components/DiaryMediaCard';
import { PhotoGalleryLightbox } from '../components/PhotoGalleryLightbox';
import {
  HeaderEngineDownloadPill,
  HeaderIconButton,
  HeaderSettingsButton,
  headerChromeStyles,
} from '../components/HeaderChrome';
import { BinderIndexView } from '../components/BinderIndexView';
import { JournalSwitcherSheet } from '../components/JournalSwitcherSheet';
import { MemoriesAndPeopleSheet } from '../components/MemoriesAndPeopleSheet';
import { MoveToJournalSheet } from '../components/MoveToJournalSheet';
import { ScripturePreviewPopover } from '../components/ScripturePreviewPopover';
import {
  JournalTemplatesSheet,
  type JournalTemplate,
} from '../components/JournalTemplatesSheet';
import { EntryExportSheet } from '../components/EntryExportSheet';
import { TrashRecoverySheet } from '../components/TrashRecoverySheet';
import { SegmentActionSheet } from '../components/SegmentActionSheet';
import {
  ConnectedJournalCalendarModal,
  ConnectedJournalDateScrubber,
  JournalPinnedHeader,
  JournalSaveBadge,
  JournalTodayPill,
  useJournalChromeStore,
} from '../components/JournalScrollChrome';
import {
  SwipeableRow,
  closeActiveSwipeableRow,
} from '../components/SwipeableRow';
import type { TabParamList } from '../navigation/RootNavigator';

// ── Item types for the journal canvas ────────────────────────────────────────

type ListItem =
  | { kind: 'segment'; segment: JournalSegment }
  | { kind: 'verse_day'; ref: string; text: string; parentDate: string }
  | { kind: 'date_divider'; label: string; parentDate: string };

type DiaryFilter =
  | 'all'
  | 'starred'
  | 'text'
  | 'voice'
  | 'photo'
  | 'video'
  | 'week'
  | 'echoes';

type DateRangeFilter = 'any' | '7d' | '30d' | 'year' | 'custom';

interface ScrollMemoryEntry {
  segmentId?: string;
  offsetWithinSegment?: number;
  scrollY: number;
  updatedAt: number;
}

const STREAM_WINDOW_STEP = 48;
const JOURNAL_WINDOW_OVERSCAN = 18;
const ESTIMATED_ITEM_HEIGHT = 96;
const SCROLL_MEMORY_MAX = 30;
const RECENT_SEARCHES_MAX = 8;

interface JournalRichTextRowProps {
  segment: JournalSegment;
  fontSize: number;
  lineHeight: number;
  colors: ThemeColors;
  showTimestamp: boolean;
  showWordCount: boolean;
  collapseLong: boolean;
  isToday: boolean;
  highlightQuery?: string;
  isActiveSearchMatch: boolean;
  canDirectEdit: boolean;
  isSelected: boolean;
  selectionMode: boolean;
  showReorder: boolean;
  provenanceLabel: string | null;
  isFlashing: boolean;
  styles: ReturnType<typeof createStyles>;
  onLayoutItem: (segmentId: string, y: number, h: number) => void;
  onPressEdit: (segmentId: string, cursorOffset?: number, tapPageY?: number) => void;
  onLongPressMenu: (target: JournalSegment) => void;
  onToggleCheckbox: (segmentId: string, lineIndex: number) => void;
  onPressScriptureRef: (ref: string) => void;
  onPressTag: (tag: string) => void;
  onPressMention: (name: string) => void;
  onToggleStar: (segmentId: string) => void;
  onRequestMove: (segmentId: string) => void;
  onRequestDelete: (segmentId: string) => void;
  onToggleSelect: (segmentId: string) => void;
  onMoveOrder: (segmentId: string, dir: 'up' | 'down') => void;
  onJumpProvenance: (seg: JournalSegment) => void;
}

const JournalRichTextRow = memo(function JournalRichTextRow({
  segment,
  fontSize,
  lineHeight,
  colors,
  showTimestamp,
  showWordCount,
  collapseLong,
  isToday,
  highlightQuery,
  isActiveSearchMatch,
  canDirectEdit,
  isSelected,
  selectionMode,
  showReorder,
  provenanceLabel,
  isFlashing,
  styles,
  onLayoutItem,
  onPressEdit,
  onLongPressMenu,
  onToggleCheckbox,
  onPressScriptureRef,
  onPressTag,
  onPressMention,
  onToggleStar,
  onRequestMove,
  onRequestDelete,
  onToggleSelect,
  onMoveOrder,
  onJumpProvenance,
}: JournalRichTextRowProps): ReactElement {
  const segId = segment.id;

  const richNode = (
    <RichJournalSegmentView
      segment={segment}
      fontSize={fontSize}
      lineHeight={lineHeight}
      colors={colors}
      showTimestamp={showTimestamp}
      showWordCount={showWordCount}
      collapseLong={collapseLong}
      isToday={isToday}
      highlightQuery={highlightQuery}
      isActiveSearchMatch={isActiveSearchMatch}
      onPressEdit={onPressEdit}
      onLongPressMenu={onLongPressMenu}
      onToggleCheckbox={onToggleCheckbox}
      onPressScriptureRef={onPressScriptureRef}
      onPressTag={onPressTag}
      onPressMention={onPressMention}
    />
  );

  const swipeNode = canDirectEdit ? (
    <SwipeableRow
      leftAction={{
        label: segment.starred ? 'Unstar' : 'Star',
        icon: 'star',
        color: colors.resonance,
        onPress: () => onToggleStar(segId),
      }}
      rightActions={[
        {
          label: 'Move',
          icon: 'corner-up-right',
          color: colors.accent,
          onPress: () => onRequestMove(segId),
        },
        {
          label: 'Delete',
          icon: 'trash-2',
          color: colors.danger,
          onPress: () => onRequestDelete(segId),
        },
      ]}
    >
      {richNode}
    </SwipeableRow>
  ) : (
    richNode
  );

  const provNode = provenanceLabel ? (
    <View style={styles.provenanceWrap}>
      <Pressable
        onPress={() => onJumpProvenance(segment)}
        hitSlop={6}
        style={[styles.provenanceHit, selectionMode && { paddingHorizontal: 0 }]}
        accessibilityRole="button"
        accessibilityLabel={`Open in ${provenanceLabel}`}
      >
        <Text style={styles.provenanceText}>in {provenanceLabel}</Text>
      </Pressable>
      {swipeNode}
    </View>
  ) : (
    swipeNode
  );

  const content = selectionMode ? (
    <View style={styles.selectableRow}>
      <Pressable
        onPress={() => onToggleSelect(segId)}
        hitSlop={10}
        style={styles.checkHit}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: isSelected }}
      >
        <View style={[styles.checkCircle, isSelected && styles.checkCircleSelected]}>
          {isSelected ? <Feather name="check" size={12} color={colors.surface} /> : null}
        </View>
      </Pressable>
      <View style={styles.selectableContent}>{provNode}</View>
      {showReorder ? (
        <View style={styles.reorderCol}>
          <Pressable
            onPress={() => {
              hapticSelection();
              onMoveOrder(segId, 'up');
            }}
            hitSlop={6}
            style={styles.reorderTinyBtn}
            accessibilityRole="button"
            accessibilityLabel="Move entry up"
          >
            <Feather name="chevron-up" size={14} color={colors.textTertiary} />
          </Pressable>
          <Pressable
            onPress={() => {
              hapticSelection();
              onMoveOrder(segId, 'down');
            }}
            hitSlop={6}
            style={styles.reorderTinyBtn}
            accessibilityRole="button"
            accessibilityLabel="Move entry down"
          >
            <Feather name="chevron-down" size={14} color={colors.textTertiary} />
          </Pressable>
        </View>
      ) : null}
    </View>
  ) : (
    provNode
  );

  return (
    <View
      style={[styles.segmentSpacer, isFlashing && styles.segmentFlash]}
      onLayout={(e) => {
        onLayoutItem(segId, e.nativeEvent.layout.y, e.nativeEvent.layout.height);
      }}
    >
      {content}
    </View>
  );
});

const stylesCache = new WeakMap<ThemeColors, ReturnType<typeof createStyles>>();
function getStyles(colors: ThemeColors) {
  let cached = stylesCache.get(colors);
  if (!cached) {
    cached = createStyles(colors);
    stylesCache.set(colors, cached);
  }
  return cached;
}

function addDaysToIso(baseIso: string, delta: number): string {
  const [y, m, d] = baseIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m ?? 1) - 1, (d ?? 1) + delta));
  return dt.toISOString().slice(0, 10);
}

function formatDayMediaSummary(counts: {
  photos: number;
  voice: number;
  videos: number;
}): string {
  const parts: string[] = [];
  if (counts.photos > 0) parts.push(`${counts.photos} ${counts.photos === 1 ? 'photo' : 'photos'}`);
  if (counts.voice > 0) parts.push(`${counts.voice} voice`);
  if (counts.videos > 0) parts.push(`${counts.videos} ${counts.videos === 1 ? 'video' : 'videos'}`);
  return parts.join(' · ');
}

function formatTimeShort(ts: number): string {
  return new Date(ts).toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  });
}

function deriveAutoTitle(text: string): string | null {
  const lines = text.split(/\r?\n/);
  for (const raw of lines) {
    const cleaned = raw.replace(/^#+\s*/, '').replace(/^[-*•]\s+/, '').trim();
    if (cleaned.length >= 2) {
      return cleaned.length > 52 ? `${cleaned.slice(0, 51).trimEnd()}…` : cleaned;
    }
  }
  return null;
}

export function JournalScreen(): ReactNode {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const reducedMotion = useReducedMotion();
  const readingStyle = useReadingTextStyle();
  const insets = useSafeAreaInsets();
  const db = useDbStore((s) => s.connection);
  const status = useDbStore((s) => s.status);

  const journals = useJournalStore((s) => s.journals);
  const sections = useJournalStore((s) => s.sections);
  const pages = useJournalStore((s) => s.pages);
  const activeJournalId = useJournalStore((s) => s.activeJournalId);
  const activePageId = useJournalStore((s) => s.activePageId);
  const segments = useJournalStore((s) => s.segments);
  const segmentsRevision = useJournalStore((s) => s.segmentsRevision);
  const loading = useJournalStore((s) => s.loading);
  const load = useJournalStore((s) => s.load);
  const setActiveJournal = useJournalStore((s) => s.setActiveJournal);
  const setActivePage = useJournalStore((s) => s.setActivePage);
  const createJournal = useJournalStore((s) => s.createJournal);
  const renameJournal = useJournalStore((s) => s.renameJournal);
  const archiveJournal = useJournalStore((s) => s.archiveJournal);
  const unarchiveJournal = useJournalStore((s) => s.unarchiveJournal);
  const deleteJournal = useJournalStore((s) => s.deleteJournal);
  const reorderJournals = useJournalStore((s) => s.reorderJournals);
  const updateJournalAppearance = useJournalStore((s) => s.updateJournalAppearance);
  const createSection = useJournalStore((s) => s.createSection);
  const renameSection = useJournalStore((s) => s.renameSection);
  const deleteSection = useJournalStore((s) => s.deleteSection);
  const createPage = useJournalStore((s) => s.createPage);
  const renamePage = useJournalStore((s) => s.renamePage);
  const movePageToSection = useJournalStore((s) => s.movePageToSection);
  const deletePage = useJournalStore((s) => s.deletePage);
  const movePageToJournal = useJournalStore((s) => s.movePageToJournal);
  const moveSegments = useJournalStore((s) => s.moveSegments);
  const restoreMoveUndo = useJournalStore((s) => s.restoreMoveUndo);
  const insertSegment = useJournalStore((s) => s.insertSegment);
  const deleteSegment = useJournalStore((s) => s.deleteSegment);
  const toggleSegmentStar = useJournalStore((s) => s.toggleSegmentStar);
  const togglePagePin = useJournalStore((s) => s.togglePagePin);
  const softDeleteSegments = useJournalStore((s) => s.softDeleteSegments);
  const restoreSegments = useJournalStore((s) => s.restoreSegments);
  const softDeletePage = useJournalStore((s) => s.softDeletePage);
  const restorePage = useJournalStore((s) => s.restorePage);
  const moveSegmentsToDate = useJournalStore((s) => s.moveSegmentsToDate);
  const moveSegmentWithinGroup = useJournalStore((s) => s.moveSegmentWithinGroup);
  const duplicateSegment = useJournalStore((s) => s.duplicateSegment);
  const duplicatePage = useJournalStore((s) => s.duplicatePage);
  const splitSegmentAtText = useJournalStore((s) => s.splitSegmentAtText);
  const mergeTextSegments = useJournalStore((s) => s.mergeTextSegments);
  const restoreMergedSegments = useJournalStore((s) => s.restoreMergedSegments);

  const activeSegmentId = useFocusStore((s) => s.activeSegmentId);
  const focusSessionId = useFocusStore((s) => s.focusSessionId);
  const initialCursorPosition = useFocusStore((s) => s.cursorPosition);
  const focusSegment = useFocusStore((s) => s.focusSegment);
  const blur = useFocusStore((s) => s.blur);
  const handleChangeText = useFocusStore((s) => s.handleChangeText);
  const handleBackspace = useFocusStore((s) => s.handleBackspace);
  const keyboardHeight = useKeyboardHeight();
  const [editorFocusedSessionId, setEditorFocusedSessionId] = useState<number | null>(null);
  const keyboardBarHeightRef = useRef(44);
  const pendingCaretRafRef = useRef<number | null>(null);
  const pendingCaretReqRef = useRef<{
    segmentId: string;
    localCaretY: number;
    sessionId: number;
    animated: boolean;
  } | null>(null);
  const lastRequestedScrollYRef = useRef<number | null>(null);

  const smartTypography = useSettingsStore((s) => s.smartTypography);
  const showWordCount = useSettingsStore((s) => s.showWordCount);
  const collapseLongEntries = useSettingsStore((s) => s.collapseLongEntries);
  const startupBehavior = useSettingsStore((s) => s.startupBehavior);
  const developerOptionsEnabled = useSettingsStore((s) => s.developerOptionsEnabled);

  const hasOpenRouterKey = useOpenRouterStore((s) => s.hasKey);
  const routingMode = useOpenRouterStore((s) => s.routingMode);
  const orFeatures = useOpenRouterStore((s) => s.features);

  const mediaBySegmentId = useDiaryMediaStore((s) => s.mediaBySegmentId);
  const allPeople = useDiaryMediaStore((s) => s.people);
  const deleteMediaMemory = useDiaryMediaStore((s) => s.deleteMediaMemory);
  const linkPersonToSegment = useDiaryMediaStore((s) => s.linkPersonToSegment);

  const navigation = useNavigation();
  const route = useRoute<RouteProp<TabParamList, 'Journal'>>();
  const scrollViewRef = useRef<ScrollView>(null);
  const searchInputRef = useRef<TextInput>(null);
  const inputHandlesRef = useRef<Map<string, JournalTextBlockHandle>>(new Map());
  const itemYRef = useRef<Map<string, number>>(new Map());
  const dateDividerYRef = useRef<Map<string, number>>(new Map());
  const scrollOffsetRef = useRef(0);
  const contentHeightRef = useRef(0);
  const viewportHeightRef = useRef(0);
  const lastCaretRef = useRef<{ segmentId: string; localCaretY: number } | null>(null);
  const preExpandRef = useRef<{ scrollY: number; contentH: number } | null>(null);
  const scrollPositionsRef = useRef<Record<string, ScrollMemoryEntry>>({});
  const coldBootAppliedRef = useRef(false);
  const scrollYAnim = useRef(new Animated.Value(0)).current;
  const sortedDividersRef = useRef<Array<{ date: string; y: number }>>([]);
  const itemHeightRef = useRef<Map<string, number>>(new Map());
  const jumpRequestSeqRef = useRef(0);
  const jumpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const todayPillShownRef = useRef(false);
  const pendingAnchorRestoreRef = useRef<ScrollMemoryEntry | null>(null);
  const vpSliceRef = useRef({ start: 0, end: STREAM_WINDOW_STEP + JOURNAL_WINDOW_OVERSCAN });
  const [vpSlice, setVpSlice] = useState({ start: 0, end: STREAM_WINDOW_STEP + JOURNAL_WINDOW_OVERSCAN });
  const itemsRef = useRef<ListItem[]>([]);

  const [listHeight, setListHeight] = useState(0);
  const [autoFocusSegmentId, setAutoFocusSegmentId] = useState<string | null>(null);
  const [streamWindowCount, setStreamWindowCount] = useState(STREAM_WINDOW_STEP);
  const [refreshingStream, setRefreshingStream] = useState(false);

  // Navigation / chrome state (pinned date, Today pill, Saved pulse live in JournalScrollChrome)
  const [zenMode, setZenMode] = useState(false);
  const [useCustomJournalOrder, setUseCustomJournalOrder] = useState(false);
  const [trashedCount, setTrashedCount] = useState(0);

  // Search & discovery state
  const SEARCH_RESULT_INITIAL_CAP = 60;
  const [searchVisible, setSearchVisible] = useState(false);
  const [searchInputDraft, setSearchInputDraft] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [searchResultCap, setSearchResultCap] = useState(SEARCH_RESULT_INITIAL_CAP);
  const [searchScope, setSearchScope] = useState<'current' | 'all'>('current');
  const [includeArchivedInSearch, setIncludeArchivedInSearch] = useState(false);
  const [semanticState, setSemanticState] = useState<{ key: string; ids: Set<string> } | null>(null);
  const semanticSeqRef = useRef(0);
  const semanticAbortRef = useRef<AbortController | null>(null);
  const [semanticSearching, setSemanticSearching] = useState(false);

  const commitSearchQuery = useCallback((next: string, immediate = false) => {
    setSearchInputDraft(next);
    if (searchDebounceRef.current) {
      clearTimeout(searchDebounceRef.current);
      searchDebounceRef.current = null;
    }
    if (immediate || next.length === 0) {
      setSearchQuery(next);
      setSearchResultCap(SEARCH_RESULT_INITIAL_CAP);
      return;
    }
    searchDebounceRef.current = setTimeout(() => {
      searchDebounceRef.current = null;
      setSearchQuery(next);
      setSearchResultCap(SEARCH_RESULT_INITIAL_CAP);
    }, 120);
  }, []);

  useEffect(() => {
    return () => {
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
      semanticAbortRef.current?.abort();
    };
  }, []);
  const [activeFilter, setActiveFilter] = useState<DiaryFilter>('all');
  const [activeTagFilter, setActiveTagFilter] = useState<string | null>(null);
  const [dateRangeFilter, setDateRangeFilter] = useState<DateRangeFilter>('any');
  const [customFromDate, setCustomFromDate] = useState('');
  const [customToDate, setCustomToDate] = useState('');
  const [recentSearches, setRecentSearches] = useState<string[]>([]);
  const [echoedSegmentIds, setEchoedSegmentIds] = useState<Set<string>>(() => new Set());
  const [activeSearchMatchIdx, setActiveSearchMatchIdx] = useState(0);
  const [filterPerson, setFilterPerson] = useState<DiaryPerson | null>(null);

  // On This Day
  const [onThisDaySegs, setOnThisDaySegs] = useState<JournalSegment[]>([]);
  const [otdDismissedDate, setOtdDismissedDate] = useState<string | null>(null);

  // Keyboard toolbar state
  const [autocompleteToken, setAutocompleteToken] = useState<AutocompleteToken | null>(null);
  const [activeUndoState, setActiveUndoState] = useState({ canUndo: false, canRedo: false });

  // Sheets & modals
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const [versePreviewRef, setVersePreviewRef] = useState<string | null>(null);
  const [segmentMenuTarget, setSegmentMenuTarget] = useState<JournalSegment | null>(null);
  const [segmentMenuMode, setSegmentMenuMode] = useState<'actions' | 'date'>('actions');
  const [exportTarget, setExportTarget] = useState<{
    title: string;
    subtitle?: string;
    bodyText: string;
  } | null>(null);

  // Selection Mode & Move-to-Journal state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const selectionMode = selectedIds.size > 0;
  const [moveSheetOpen, setMoveSheetOpen] = useState(false);
  const [movingPageIds, setMovingPageIds] = useState<string[]>([]);
  const [pageTitleDraft, setPageTitleDraft] = useState('');

  const [memoriesSheetOpen, setMemoriesSheetOpen] = useState(false);
  const [memoriesInitialTab, setMemoriesInitialTab] = useState<'people' | 'gallery'>('gallery');
  const [galleryState, setGalleryState] = useState<{
    photos: DiaryMediaItem[];
    initialIndex: number;
  } | null>(null);
  const [autoStartVoiceNonce, setAutoStartVoiceNonce] = useState(0);

  // Inline Echoes sheet
  const isOffline = useNetworkStore((s) => s.isOffline);
  const [echoModalOpen, setEchoModalOpen] = useState(false);
  const [echoLoading, setEchoLoading] = useState(false);
  const [echoResult, setEchoResult] = useState<ResonanceResult | null>(null);
  const [echoSourceMeta, setEchoSourceMeta] = useState<{
    segmentId?: string;
    segmentType?: string;
    queryText: string;
  }>({ queryText: '' });
  const [pinnedEchoMap, setPinnedEchoMap] = useState<Map<string, string>>(() => new Map());
  const [dismissedEchoKeys, setDismissedEchoKeys] = useState<Set<string>>(() => new Set());
  const echoAbortRef = useRef<AbortController | null>(null);
  const [flashSegmentId, setFlashSegmentId] = useState<string | null>(null);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const triggerSegmentFlash = useCallback((segId: string) => {
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    setFlashSegmentId(segId);
    flashTimerRef.current = setTimeout(() => {
      setFlashSegmentId((cur) => (cur === segId ? null : cur));
    }, 1400);
  }, []);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
      echoAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!echoModalOpen) return;
    let active = true;
    void getPinnedEchoes().then((rows) => {
      if (!active) return;
      const next = new Map<string, string>();
      for (const r of rows) {
        const key = r.target_passage_id
          ? `p:${r.target_passage_id}`
          : `${r.target_kind}:${r.target_book_id ?? ''}:${r.target_ref}`;
        next.set(key, r.id);
      }
      setPinnedEchoMap(next);
    });
    return () => {
      active = false;
    };
  }, [echoModalOpen]);

  const [hasLoadedFromDb, setHasLoadedFromDb] = useState(false);
  const [scrollPrefsLoaded, setScrollPrefsLoaded] = useState(false);
  const explicitDestinationClaimedRef = useRef(false);
  const [todayDate, setTodayDate] = useState(() => toParentDate());
  const lastAutoScrolledKeyRef = useRef<string | null>(null);
  const pendingScrollRestoreKeyRef = useRef<string | null>(null);
  const [pendingScrollSegmentId, setPendingScrollSegmentId] = useState<string | null>(null);

  // ── Load device UI prefs once ──────────────────────────────────────────
  useEffect(() => {
    void Promise.all([
      getJsonUiPref<Record<string, ScrollMemoryEntry>>(PREF_SCROLL_POSITIONS, {}),
      getJsonUiPref<string[]>(PREF_RECENT_SEARCHES, []),
      getUiPref(PREF_OTD_DISMISSED),
      getUiPref(PREF_JOURNALS_CUSTOM_ORDER),
    ])
      .then(([scrollMap, recents, otdDate, customOrder]) => {
        scrollPositionsRef.current = scrollMap && typeof scrollMap === 'object' ? scrollMap : {};
        setRecentSearches(Array.isArray(recents) ? recents : []);
        setOtdDismissedDate(otdDate);
        setUseCustomJournalOrder(customOrder === 'true');
      })
      .finally(() => {
        setScrollPrefsLoaded(true);
      });
  }, []);

  const refreshTrashCount = useCallback(async () => {
    try {
      const t = await loadTrashedItems();
      const pageIds = new Set(t.pages.map((p) => p.id));
      const standalone = t.segments.filter((s) => {
        const pid = getSegmentPageId(s);
        return !pid || !pageIds.has(pid);
      });
      setTrashedCount(t.pages.length + standalone.length);
    } catch {
      // non-fatal
    }
  }, []);

  useEffect(() => {
    if (switcherOpen || trashOpen) {
      void refreshTrashCount();
    }
  }, [switcherOpen, trashOpen, refreshTrashCount]);

  // ── Keep todayDate fresh on foreground resume & tab focus ──────────────
  useEffect(() => {
    const syncToday = () => {
      const nowDate = toParentDate();
      setTodayDate((prev) => (prev === nowDate ? prev : nowDate));
    };
    const appSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') syncToday();
    });
    const navUnsub = navigation.addListener('focus', syncToday);
    return () => {
      appSub.remove();
      navUnsub();
    };
  }, [navigation]);

  // ── Load journal on mount ──────────────────────────────────────────────
  useEffect(() => {
    if (db && status === 'ready') {
      void load(db).finally(() => setHasLoadedFromDb(true));
    }
  }, [db, status, load]);

  // ── Handle deep-link params from Patterns tab / Echo jumps ─────────────
  useEffect(() => {
    const personId = route.params?.filterPersonId;
    if (personId) {
      const found = allPeople.find((p) => p.id === personId) ?? null;
      if (found) {
        explicitDestinationClaimedRef.current = true;
        setFilterPerson(found);
        setSearchVisible(true);
      }
    }
  }, [route.params?.filterPersonId, allPeople]);

  useEffect(() => {
    const targetSegId = route.params?.focusSegmentId;
    if (!targetSegId || !hasLoadedFromDb) return;
    const found = segments.find((s) => s.id === targetSegId);
    if (!found) return;
    explicitDestinationClaimedRef.current = true;
    coldBootAppliedRef.current = true;
    pendingScrollRestoreKeyRef.current = null;
    const targetJid = getSegmentJournalId(found);
    if (targetJid !== activeJournalId) {
      setActiveJournal(targetJid);
    }
    const targetPid = getSegmentPageId(found);
    if (targetPid) {
      setActivePage(targetPid);
    } else if (targetJid === activeJournalId && activePageId) {
      setActivePage(null);
    }
    setSearchVisible(false);
    setPendingScrollSegmentId(found.id);
    (navigation as unknown as { setParams?: (p: Record<string, undefined>) => void }).setParams?.({
      focusSegmentId: undefined,
    });
  }, [
    route.params?.focusSegmentId,
    hasLoadedFromDb,
    segments,
    activeJournalId,
    activePageId,
    setActiveJournal,
    setActivePage,
    navigation,
  ]);

  // ── Handle Android home screen shortcut actions (#22) ──────────────────
  useEffect(() => {
    const action = route.params?.shortcutAction;
    if (!action || !hasLoadedFromDb) return;
    explicitDestinationClaimedRef.current = true;
    coldBootAppliedRef.current = true;
    pendingScrollRestoreKeyRef.current = null;
    if (action === 'search') {
      setSearchVisible(true);
    } else if (action === 'record_voice') {
      useVoiceRecordingStore.getState().triggerAutoStart();
    } else if (action === 'write_today') {
      const activeJ = useJournalStore
        .getState()
        .journals.find((j) => j.id === activeJournalId);
      const isCurrentBinder = activeJ ? getJournalLayoutMode(activeJ) === 'binder' : false;
      const targetJournalId = isCurrentBinder ? MAIN_JOURNAL_ID : activeJournalId;
      if (targetJournalId !== activeJournalId) {
        setActiveJournal(targetJournalId);
      }
      if (activePageId) {
        setActivePage(null);
      }
      const todaySeg = segments.find(
        (s) =>
          getSegmentJournalId(s) === targetJournalId &&
          isTextSegment(s) &&
          s.parent_date === todayDate &&
          !s.page_id
      );
      if (todaySeg) {
        focusSegment(todaySeg.id, (todaySeg.text ?? '').length);
        setAutoFocusSegmentId(todaySeg.id);
        setPendingScrollSegmentId(todaySeg.id);
      } else {
        const nextPos = segments.filter(
          (s) => getSegmentJournalId(s) === targetJournalId
        ).length;
        const fresh = createSegment('text', '', nextPos, todayDate, {
          journal_id: targetJournalId,
        });
        insertSegment(fresh);
        focusSegment(fresh.id, 0);
        setAutoFocusSegmentId(fresh.id);
        setPendingScrollSegmentId(fresh.id);
      }
    }
    (navigation as unknown as { setParams?: (p: Record<string, undefined>) => void }).setParams?.({
      shortcutAction: undefined,
      shortcutNonce: undefined,
    });
  }, [
    route.params?.shortcutAction,
    route.params?.shortcutNonce,
    hasLoadedFromDb,
    segments,
    activeJournalId,
    activePageId,
    todayDate,
    setActiveJournal,
    setActivePage,
    focusSegment,
    insertSegment,
    navigation,
  ]);

  const handleOpenPhotoGallery = useCallback(
    (target: DiaryMediaItem) => {
      const targetSeg = segments.find((s) => s.id === target.segmentId);
      const targetDate = targetSeg?.parent_date ?? null;
      const targetJournalId = targetSeg ? getSegmentJournalId(targetSeg) : activeJournalId;
      const targetPageId = targetSeg ? getSegmentPageId(targetSeg) : null;
      const dayPhotos: DiaryMediaItem[] = [];
      for (const s of segments) {
        if (!isMediaSegment(s) || s.segment_type !== 'photo') continue;
        if (getSegmentJournalId(s) !== targetJournalId) continue;
        if (targetPageId && getSegmentPageId(s) !== targetPageId) continue;
        if (targetDate && s.parent_date !== targetDate) continue;
        const m = mediaBySegmentId[s.id];
        if (m) dayPhotos.push(m);
      }
      const list = dayPhotos.length > 0 ? dayPhotos : [target];
      const idx = Math.max(0, list.findIndex((p) => p.id === target.id));
      setGalleryState({ photos: list, initialIndex: idx });
    },
    [segments, activeJournalId, mediaBySegmentId]
  );

  const handleInsertTextBelowSegment = useCallback(
    (anchorSegId: string, text: string) => {
      const cleaned = text.trim();
      if (!cleaned) return;
      const anchorIdx = segments.findIndex((s) => s.id === anchorSegId);
      const anchor = anchorIdx >= 0 ? segments[anchorIdx] : null;
      const dateStr = anchor?.parent_date ?? todayDate;
      const journalId = anchor ? getSegmentJournalId(anchor) : activeJournalId;
      const pageId = anchor ? getSegmentPageId(anchor) : null;
      const newSeg = createSegment('text', cleaned, anchorIdx >= 0 ? anchorIdx + 1 : segments.length, dateStr, {
        journal_id: journalId,
        page_id: pageId,
      });
      insertSegment(newSeg, anchorIdx >= 0 ? anchorIdx + 1 : undefined);
      showToast({ message: 'Inserted into journal', tone: 'success' });
      setPendingScrollSegmentId(newSeg.id);
    },
    [segments, todayDate, activeJournalId, insertSegment]
  );

  const registerInputHandle = useCallback(
    (segmentId: string, handle: JournalTextBlockHandle | null) => {
      if (handle) {
        inputHandlesRef.current.set(segmentId, handle);
      } else {
        inputHandlesRef.current.delete(segmentId);
      }
    },
    []
  );

  const flushAllDrafts = useCallback(() => {
    for (const handle of inputHandlesRef.current.values()) {
      handle.flushDraft();
    }
  }, []);

  useEffect(() => registerDraftDrainer(flushAllDrafts), [flushAllDrafts]);

  const persistCurrentScrollPosition = useCallback(() => {
    const key = `${activeJournalId}:${activePageId ?? '__stream__'}`;
    const y = Math.max(0, Math.round(scrollOffsetRef.current));
    let anchorSegId: string | undefined;
    let anchorOffset: number | undefined;
    let bestY = -Infinity;
    for (const [segId, segY] of itemYRef.current.entries()) {
      if (segY <= y + 24 && segY > bestY) {
        bestY = segY;
        anchorSegId = segId;
        anchorOffset = Math.round(y - segY);
      }
    }
    const map = { ...scrollPositionsRef.current };
    map[key] = {
      segmentId: anchorSegId,
      offsetWithinSegment: anchorOffset,
      scrollY: y,
      updatedAt: Date.now(),
    };
    const entries = Object.entries(map);
    if (entries.length > SCROLL_MEMORY_MAX) {
      entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
      const trimmed: Record<string, ScrollMemoryEntry> = {};
      for (const [k, v] of entries.slice(0, SCROLL_MEMORY_MAX)) {
        trimmed[k] = v;
      }
      scrollPositionsRef.current = trimmed;
    } else {
      scrollPositionsRef.current = map;
    }
    void setJsonUiPref(PREF_SCROLL_POSITIONS, scrollPositionsRef.current);
  }, [activeJournalId, activePageId]);

  const cancelPendingCaretScroll = useCallback(() => {
    if (pendingCaretRafRef.current != null) {
      cancelAnimationFrame(pendingCaretRafRef.current);
      pendingCaretRafRef.current = null;
    }
    pendingCaretReqRef.current = null;
    lastRequestedScrollYRef.current = null;
  }, []);

  const ensureCaretVisible = useCallback(
    (segmentId: string, localCaretY: number, animated = true, sessionId?: number) => {
      const currentSession = useFocusStore.getState().focusSessionId;
      if (sessionId !== undefined && sessionId !== currentSession) return;
      if (useFocusStore.getState().activeSegmentId !== segmentId) return;

      lastCaretRef.current = { segmentId, localCaretY };
      pendingCaretReqRef.current = {
        segmentId,
        localCaretY,
        sessionId: currentSession,
        animated,
      };
      if (pendingCaretRafRef.current != null) return;

      pendingCaretRafRef.current = requestAnimationFrame(() => {
        pendingCaretRafRef.current = null;
        const req = pendingCaretReqRef.current;
        pendingCaretReqRef.current = null;
        if (!req) return;
        const liveState = useFocusStore.getState();
        if (
          req.sessionId !== liveState.focusSessionId ||
          req.segmentId !== liveState.activeSegmentId
        ) {
          return;
        }
        const rowY = itemYRef.current.get(req.segmentId);
        if (rowY == null) return;
        const bottomMargin = Math.max(24, Math.min(48, keyboardBarHeightRef.current - 16));
        const targetY = computeScrollTargetForCaret({
          rowY,
          localCaretY: req.localCaretY,
          scrollOffset: scrollOffsetRef.current,
          viewportHeight: viewportHeightRef.current,
          topClearance: 56,
          bottomClearance: bottomMargin,
          lineHeight: readingStyle.lineHeight ?? 28,
        });
        if (targetY == null) return;
        if (
          lastRequestedScrollYRef.current != null &&
          Math.abs(targetY - lastRequestedScrollYRef.current) < 2
        ) {
          return;
        }
        lastRequestedScrollYRef.current = targetY;
        scrollViewRef.current?.scrollTo({ y: targetY, animated: req.animated });
      });
    },
    [readingStyle.lineHeight]
  );

  const handleCaretPositionY = useCallback(
    (segmentId: string, localCaretY: number, sessionId?: number) => {
      ensureCaretVisible(segmentId, localCaretY, !reducedMotion, sessionId);
    },
    [ensureCaretVisible, reducedMotion]
  );

  const handleAutoFocusConsumed = useCallback((segmentId: string) => {
    setAutoFocusSegmentId((prev) => (prev === segmentId ? null : prev));
  }, []);

  useEffect(() => {
    if (keyboardHeight <= 0) {
      cancelPendingCaretScroll();
      return;
    }
    // Only adjust once for the currently focused editor session (never fall back
    // to a stale lastCaretRef after blur or while typing in Search/Binder title).
    if (editorFocusedSessionId == null) return;
    const live = useFocusStore.getState();
    const activeId = live.activeSegmentId;
    if (!activeId || live.focusSessionId !== editorFocusedSessionId) return;
    const handle = inputHandlesRef.current.get(activeId);
    if (!handle) return;
    ensureCaretVisible(activeId, handle.getCaretY(), !reducedMotion, editorFocusedSessionId);
  }, [keyboardHeight, editorFocusedSessionId, ensureCaretVisible, cancelPendingCaretScroll, reducedMotion]);

  useEffect(() => cancelPendingCaretScroll, [cancelPendingCaretScroll]);

  useEffect(() => {
    const appSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'background' || nextState === 'inactive') {
        flushAllDrafts();
        persistCurrentScrollPosition();
      }
    });
    const navBlurUnsub = navigation.addListener('blur', () => {
      flushAllDrafts();
      persistCurrentScrollPosition();
    });
    return () => {
      appSub.remove();
      navBlurUnsub();
    };
  }, [navigation, flushAllDrafts, persistCurrentScrollPosition]);

  // ── Auto-focus Search & load echoed segment IDs when Search opens ──────
  useEffect(() => {
    if (!searchVisible) return;
    void loadEchoedSegmentIds().then(setEchoedSegmentIds);
    const task = InteractionManager.runAfterInteractions(() => {
      searchInputRef.current?.focus();
    });
    return () => task.cancel();
  }, [searchVisible]);

  const recordRecentSearch = useCallback((raw: string) => {
    const q = raw.trim();
    if (q.length < 2) return;
    setRecentSearches((prev) => {
      const deduped = [q, ...prev.filter((item) => item.toLowerCase() !== q.toLowerCase())].slice(
        0,
        RECENT_SEARCHES_MAX
      );
      void setJsonUiPref(PREF_RECENT_SEARCHES, deduped);
      return deduped;
    });
  }, []);

  const cancelPendingJump = useCallback(() => {
    jumpRequestSeqRef.current += 1;
    if (jumpTimerRef.current) {
      clearTimeout(jumpTimerRef.current);
      jumpTimerRef.current = null;
    }
  }, []);

  useEffect(() => cancelPendingJump, [cancelPendingJump]);

  // ── Reset window & prepare scroll restore on journal / page change ─────
  useEffect(() => {
    cancelPendingJump();
    pendingAnchorRestoreRef.current = null;
    setStreamWindowCount(STREAM_WINDOW_STEP);
    const initSlice = { start: 0, end: STREAM_WINDOW_STEP + JOURNAL_WINDOW_OVERSCAN };
    vpSliceRef.current = initSlice;
    setVpSlice(initSlice);
    itemYRef.current.clear();
    itemHeightRef.current.clear();
    dateDividerYRef.current.clear();
    sortedDividersRef.current = [];
    todayPillShownRef.current = false;
    useJournalChromeStore.getState().reset();
    pendingScrollRestoreKeyRef.current = `${activeJournalId}:${activePageId ?? '__stream__'}`;
  }, [activeJournalId, activePageId, cancelPendingJump]);

  const archivedJournalIds = useMemo(() => {
    const set = new Set<string>();
    for (const j of journals) {
      if (!j.is_main && j.id !== MAIN_JOURNAL_ID && j.archived_at != null) {
        set.add(j.id);
      }
    }
    return set;
  }, [journals]);

  const journalNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const j of journals) {
      map.set(j.id, j.is_main || j.id === MAIN_JOURNAL_ID ? 'Main Journal' : j.name);
    }
    return map;
  }, [journals]);

  const hasSideJournals = useMemo(
    () => journals.some((j) => !j.is_main && j.id !== MAIN_JOURNAL_ID),
    [journals]
  );

  const nonArchivedJournalsSorted = useMemo(
    () =>
      sortJournalsForSwitcher(
        journals.filter((j) => j.is_main || j.id === MAIN_JOURNAL_ID || j.archived_at == null),
        segments,
        useCustomJournalOrder
      ),
    [journals, segments, useCustomJournalOrder]
  );

  const isCrossJournalSearch = searchVisible && hasSideJournals && searchScope === 'all';

  const semanticQueryKey = useMemo(() => {
    const q = searchQuery.trim();
    if (q.length < 3) return '';
    return `${q}|${isCrossJournalSearch ? 'all' : activeJournalId}|${includeArchivedInSearch ? '1' : '0'}|${segmentsRevision}`;
  }, [searchQuery, isCrossJournalSearch, activeJournalId, includeArchivedInSearch, segmentsRevision]);

  const semanticMatchIds = useMemo(
    () => (semanticQueryKey && semanticState?.key === semanticQueryKey ? semanticState.ids : null),
    [semanticQueryKey, semanticState]
  );

  // ── Debounced, cancellable semantic diary search ───────────────────────
  useEffect(() => {
    semanticAbortRef.current?.abort();
    semanticAbortRef.current = null;
    const seq = ++semanticSeqRef.current;

    const q = searchQuery.trim();
    if (!semanticQueryKey || q.length < 3) {
      setSemanticState(null);
      setSemanticSearching(false);
      return;
    }

    // Clear incompatible semantic matches immediately on query/scope/journal/revision change.
    setSemanticState((prev) => (prev?.key === semanticQueryKey ? prev : null));
    setSemanticSearching(true);
    const controller = new AbortController();
    semanticAbortRef.current = controller;

    const timer = setTimeout(() => {
      const searchOpts = isCrossJournalSearch
        ? !includeArchivedInSearch && archivedJournalIds.size > 0
          ? { excludeJournalIds: Array.from(archivedJournalIds), signal: controller.signal }
          : { signal: controller.signal }
        : { journalId: activeJournalId, signal: controller.signal };
      void searchDiarySemantic(q, 30, searchOpts)
        .then((hits) => {
          if (semanticSeqRef.current !== seq || controller.signal.aborted) return;
          setSemanticState({
            key: semanticQueryKey,
            ids: new Set(hits.map((h) => h.segmentId)),
          });
        })
        .catch(() => {
          if (semanticSeqRef.current === seq && !controller.signal.aborted) {
            setSemanticState(null);
          }
        })
        .finally(() => {
          if (semanticSeqRef.current === seq) setSemanticSearching(false);
        });
    }, 320);

    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [
    searchQuery,
    semanticQueryKey,
    isCrossJournalSearch,
    activeJournalId,
    includeArchivedInSearch,
    archivedJournalIds,
  ]);

  const activeJournal = useMemo(
    () => journals.find((j) => j.id === activeJournalId) ?? journals[0] ?? null,
    [journals, activeJournalId]
  );
  const isMainJournal =
    !activeJournal || activeJournal.is_main || activeJournal.id === MAIN_JOURNAL_ID;
  const isActiveJournalArchived = Boolean(
    activeJournal && !isMainJournal && activeJournal.archived_at != null
  );
  const isBinderJournal = getJournalLayoutMode(activeJournal) === 'binder';

  const activeJournalSections = useMemo(
    () => sections.filter((s) => s.journal_id === activeJournalId),
    [sections, activeJournalId]
  );
  const activeJournalPages = useMemo(
    () => pages.filter((p) => p.journal_id === activeJournalId),
    [pages, activeJournalId]
  );
  const activePage = useMemo(
    () =>
      isBinderJournal && activePageId
        ? activeJournalPages.find((p) => p.id === activePageId) ?? null
        : null,
    [isBinderJournal, activePageId, activeJournalPages]
  );
  const activePageSection = useMemo(
    () =>
      activePage?.section_id
        ? activeJournalSections.find((s) => s.id === activePage.section_id) ?? null
        : null,
    [activePage, activeJournalSections]
  );

  useEffect(() => {
    setPageTitleDraft(activePage?.title ?? '');
  }, [activePage?.id, activePage?.title]);

  const showingBinderIndex =
    isBinderJournal &&
    !activePage &&
    !isCrossJournalSearch &&
    !searchVisible &&
    !filterPerson &&
    !activeTagFilter;

  // ── On This Day memory banner query (#41) ──────────────────────────────
  useEffect(() => {
    if (!hasLoadedFromDb || isBinderJournal || isActiveJournalArchived) {
      setOnThisDaySegs([]);
      return;
    }
    const mmdd = todayDate.slice(5, 10);
    const year = todayDate.slice(0, 4);
    let cancelled = false;
    void loadOnThisDaySegments(activeJournalId, mmdd, year, db).then((rows) => {
      if (!cancelled) setOnThisDaySegs(rows);
    });
    return () => {
      cancelled = true;
    };
  }, [hasLoadedFromDb, isBinderJournal, isActiveJournalArchived, activeJournalId, todayDate, db]);

  // ── Zen Focus Mode hides header & tab bar cleanly (#37) ────────────────
  useEffect(() => {
    const parent = (navigation as { getParent?: () => { setOptions?: (opts: Record<string, unknown>) => void } | undefined }).getParent?.();
    if (zenMode) {
      navigation.setOptions({ headerShown: false });
      parent?.setOptions?.({ tabBarStyle: { display: 'none' } });
    } else {
      navigation.setOptions({ headerShown: true });
      parent?.setOptions?.({
        tabBarStyle: {
          backgroundColor: colors.background,
          borderTopColor: colors.border,
          borderTopWidth: 1,
        },
      });
    }
    return () => {
      navigation.setOptions({ headerShown: true });
      parent?.setOptions?.({
        tabBarStyle: {
          backgroundColor: colors.background,
          borderTopColor: colors.border,
          borderTopWidth: 1,
        },
      });
    };
  }, [zenMode, navigation, colors.background, colors.border]);

  const handleSelectJournal = useCallback(
    (journalId: string) => {
      persistCurrentScrollPosition();
      flushAllDrafts();
      Keyboard.dismiss();
      blur();
      setSelectedIds(new Set());
      setActiveJournal(journalId);
    },
    [persistCurrentScrollPosition, flushAllDrafts, blur, setActiveJournal]
  );

  const cycleJournalByDelta = useCallback(
    (delta: number) => {
      if (nonArchivedJournalsSorted.length < 2) return;
      const curIdx = nonArchivedJournalsSorted.findIndex((j) => j.id === activeJournalId);
      const nextIdx =
        (curIdx + delta + nonArchivedJournalsSorted.length) %
        nonArchivedJournalsSorted.length;
      const target = nonArchivedJournalsSorted[nextIdx];
      if (!target || target.id === activeJournalId) return;
      hapticSelection();
      handleSelectJournal(target.id);
      const name =
        target.is_main || target.id === MAIN_JOURNAL_ID ? 'Main Journal' : target.name;
      showToast({ message: name, durationMs: 1600 });
    },
    [nonArchivedJournalsSorted, activeJournalId, handleSelectJournal]
  );

  const headerQuickSwitchGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(!selectionMode && nonArchivedJournalsSorted.length > 1)
        .activeOffsetX([-20, 20])
        .failOffsetY([-12, 12])
        .runOnJS(true)
        .onEnd((evt) => {
          if (evt.translationX < -32) cycleJournalByDelta(1);
          else if (evt.translationX > 32) cycleJournalByDelta(-1);
        }),
    [selectionMode, nonArchivedJournalsSorted.length, cycleJournalByDelta]
  );

  const enterSelectionMode = useCallback(
    (segmentId: string) => {
      flushAllDrafts();
      Keyboard.dismiss();
      blur();
      hapticSelection();
      setSelectedIds(new Set([segmentId]));
    },
    [flushAllDrafts, blur]
  );

  const toggleSelectSegment = useCallback((segmentId: string) => {
    hapticSelection();
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(segmentId)) next.delete(segmentId);
      else next.add(segmentId);
      return next;
    });
  }, []);

  const exitSelectionMode = useCallback(() => {
    setSelectedIds(new Set());
    setMoveSheetOpen(false);
    setMovingPageIds([]);
  }, []);

  const clearAllSearchFilters = useCallback(() => {
    commitSearchQuery('', true);
    semanticAbortRef.current?.abort();
    setSemanticState(null);
    setActiveFilter('all');
    setActiveTagFilter(null);
    setFilterPerson(null);
    setDateRangeFilter('any');
    setCustomFromDate('');
    setCustomToDate('');
    setSearchScope('current');
    setIncludeArchivedInSearch(false);
  }, [commitSearchQuery]);

  // ── Android hardware Back unwinding (#3) — focused tab only ────────────
  const backHandlerRef = useRef<() => boolean>(() => false);
  backHandlerRef.current = () => {
    if (galleryState) {
      setGalleryState(null);
      return true;
    }
    if (zenMode) {
      setZenMode(false);
      return true;
    }
    if (
      calendarOpen ||
      templatesOpen ||
      exportTarget ||
      trashOpen ||
      segmentMenuTarget ||
      versePreviewRef ||
      echoModalOpen ||
      moveSheetOpen ||
      switcherOpen ||
      memoriesSheetOpen
    ) {
      setCalendarOpen(false);
      setTemplatesOpen(false);
      setExportTarget(null);
      setTrashOpen(false);
      setSegmentMenuTarget(null);
      setVersePreviewRef(null);
      echoAbortRef.current?.abort();
      setEchoLoading(false);
      setEchoModalOpen(false);
      setMoveSheetOpen(false);
      setSwitcherOpen(false);
      setMemoriesSheetOpen(false);
      return true;
    }
    if (selectionMode) {
      exitSelectionMode();
      return true;
    }
    if (searchVisible || filterPerson || activeTagFilter) {
      setSearchVisible(false);
      clearAllSearchFilters();
      return true;
    }
    if (isBinderJournal && activePage) {
      persistCurrentScrollPosition();
      flushAllDrafts();
      Keyboard.dismiss();
      blur();
      setActivePage(null);
      return true;
    }
    return false;
  };

  useEffect(() => {
    let sub: { remove: () => void } | null = null;
    const attach = () => {
      if (sub) return;
      sub = BackHandler.addEventListener('hardwareBackPress', () => {
        if (!navigation.isFocused()) return false;
        return backHandlerRef.current();
      });
    };
    const detach = () => {
      if (sub) {
        sub.remove();
        sub = null;
      }
    };
    if (navigation.isFocused()) attach();
    const unsubFocus = navigation.addListener('focus', attach);
    const unsubBlur = navigation.addListener('blur', detach);
    return () => {
      detach();
      unsubFocus();
      unsubBlur();
    };
  }, [navigation]);

  // ── Re-tap active Journal tab to jump to Today / unwind (#4) ───────────
  useEffect(() => {
    const unsub = navigation.addListener('tabPress' as never, () => {
      if (!navigation.isFocused()) return;
      if (zenMode) {
        setZenMode(false);
        return;
      }
      if (selectionMode) {
        exitSelectionMode();
        return;
      }
      if (searchVisible || filterPerson || activeTagFilter) {
        setSearchVisible(false);
        clearAllSearchFilters();
        return;
      }
      if (isBinderJournal && activePage) {
        flushAllDrafts();
        setActivePage(null);
        return;
      }
      if (!isBinderJournal) {
        hapticLight();
        scrollViewRef.current?.scrollToEnd({ animated: !reducedMotion });
      }
    });
    return unsub;
  }, [
    navigation,
    zenMode,
    selectionMode,
    exitSelectionMode,
    searchVisible,
    filterPerson,
    activeTagFilter,
    clearAllSearchFilters,
    isBinderJournal,
    activePage,
    flushAllDrafts,
    setActivePage,
    reducedMotion,
  ]);

  const handleMoveToJournal = useCallback(
    (targetJournalId: string) => {
      blur();
      const target = journals.find((j) => j.id === targetJournalId);
      const targetName =
        !target || target.is_main || target.id === MAIN_JOURNAL_ID
          ? 'Main Journal'
          : target.name;

      if (movingPageIds.length > 0) {
        const pids = [...movingPageIds];
        setMovingPageIds([]);
        setMoveSheetOpen(false);
        void (async () => {
          let lastSnap = null;
          for (const pid of pids) {
            const snap = await movePageToJournal(pid, targetJournalId);
            if (snap) lastSnap = snap;
          }
          if (lastSnap) {
            showToast({
              message: `Moved ${pids.length === 1 ? '1 page' : `${pids.length} pages`} to ${targetName}`,
              actionLabel: 'Undo',
              durationMs: 4200,
              onAction: () => restoreMoveUndo(lastSnap!),
            });
          }
        })();
        return;
      }

      const ids = Array.from(selectedIds);
      const snapshot = moveSegments(ids, targetJournalId);
      setSelectedIds(new Set());
      setMoveSheetOpen(false);
      if (snapshot) {
        const count = snapshot.movedIds.length;
        showToast({
          message: `Moved ${count === 1 ? '1 entry' : `${count} entries`} to ${targetName}`,
          actionLabel: 'Undo',
          durationMs: 4200,
          onAction: () => restoreMoveUndo(snapshot),
        });
      }
    },
    [blur, movingPageIds, movePageToJournal, selectedIds, moveSegments, journals, restoreMoveUndo]
  );

  const handleCreateAndMove = useCallback(
    async (name: string) => {
      const created = await createJournal(name);
      handleMoveToJournal(created.id);
    },
    [createJournal, handleMoveToJournal]
  );

  const handleSoftDeleteSegmentList = useCallback(
    async (ids: string[]) => {
      if (ids.length === 0) return;
      blur();
      setSelectedIds(new Set());
      setMoveSheetOpen(false);
      const snapshot = await softDeleteSegments(ids);
      if (snapshot.length > 0) {
        hapticWarning();
        const label =
          snapshot.length === 1 ? 'Moved to Recently Deleted' : `${snapshot.length} moved to Recently Deleted`;
        showToast({
          message: label,
          actionLabel: 'Undo',
          durationMs: 4500,
          onAction: () => {
            void restoreSegments(snapshot);
          },
        });
      }
    },
    [blur, softDeleteSegments, restoreSegments]
  );

  const handleSoftDeleteBinderPages = useCallback(
    async (pageIds: string[]) => {
      if (pageIds.length === 0) return;
      const snaps: Array<{ page: JournalPage; segments: JournalSegment[] }> = [];
      for (const pid of pageIds) {
        const snap = await softDeletePage(pid);
        if (snap) snaps.push(snap);
      }
      if (snaps.length > 0) {
        hapticWarning();
        showToast({
          message:
            snaps.length === 1
              ? `Deleted "${snaps[0].page.title}"`
              : `${snaps.length} pages moved to Recently Deleted`,
          actionLabel: 'Undo',
          durationMs: 4500,
          onAction: () => {
            void (async () => {
              for (const s of snaps) await restorePage(s);
            })();
          },
        });
      }
    },
    [softDeletePage, restorePage]
  );

  const handleDeleteSelected = useCallback(() => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    void handleSoftDeleteSegmentList(ids);
  }, [selectedIds, handleSoftDeleteSegmentList]);

  const handleMergeSelected = useCallback(async () => {
    const ids = Array.from(selectedIds);
    if (ids.length < 2) return;
    const res = await mergeTextSegments(ids);
    if (!res) {
      showToast({ message: 'Select 2 or more text entries to merge' });
      return;
    }
    hapticSelection();
    setSelectedIds(new Set());
    showToast({
      message: `Merged ${res.removed.length + 1} entries`,
      actionLabel: 'Undo',
      durationMs: 4500,
      onAction: () => {
        void restoreMergedSegments(res.targetId, res.previousTargetText, res.removed);
      },
    });
  }, [selectedIds, mergeTextSegments, restoreMergedSegments]);

  const handleStarSelected = useCallback(async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    for (const id of ids) {
      await toggleSegmentStar(id);
    }
    hapticSelection();
    setSelectedIds(new Set());
    showToast({ message: `Updated star on ${ids.length} ${ids.length === 1 ? 'entry' : 'entries'}` });
  }, [selectedIds, toggleSegmentStar]);

  const handleCopySelected = useCallback(async () => {
    const idSet = selectedIds;
    const text = segments
      .filter((s) => idSet.has(s.id) && isTextSegment(s))
      .map((s) => (s.text ?? '').trim())
      .filter(Boolean)
      .join('\n\n');
    if (!text) return;
    const ok = await copyTextToClipboard(text);
    if (ok) {
      hapticSelection();
      showToast({ message: 'Copied selected entries' });
    }
  }, [selectedIds, segments]);

  const handleReorderJournals = useCallback(
    async (orderedIds: string[]) => {
      setUseCustomJournalOrder(true);
      await setUiPref(PREF_JOURNALS_CUSTOM_ORDER, 'true');
      await reorderJournals(orderedIds);
    },
    [reorderJournals]
  );

  const handleResetJournalOrder = useCallback(async () => {
    setUseCustomJournalOrder(false);
    await setUiPref(PREF_JOURNALS_CUSTOM_ORDER, 'false');
    showToast({ message: 'Sorted by most recently written' });
  }, []);

  // Ref keeps Select All always aligned with the latest filtered visibleSegments
  const visibleSegmentsRef = useRef<JournalSegment[]>([]);

  // ── Header wiring ──────────────────────────────────────────────────────
  useEffect(() => {
    const headerTitleLabel = isMainJournal
      ? 'Resonance'
      : (activeJournal?.name ?? 'Resonance');

    if (selectionMode) {
      navigation.setOptions({
        headerTitle: () => (
          <Text
            style={styles.selectionHeaderTitle}
            maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
          >
            {selectedIds.size} selected
          </Text>
        ),
        headerRight: () => (
          <View style={styles.selectionHeaderRight}>
            <Pressable
              onPress={() => {
                const allIds = visibleSegmentsRef.current
                  .filter((s) => isTextSegment(s) || isMediaSegment(s))
                  .map((s) => s.id);
                setSelectedIds(new Set(allIds));
              }}
              hitSlop={10}
              style={({ pressed }) => [styles.headerTextBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Select all entries"
            >
              <Text style={styles.headerActionText}>Select all</Text>
            </Pressable>
            <Pressable
              onPress={exitSelectionMode}
              hitSlop={10}
              style={({ pressed }) => [styles.headerTextBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Cancel selection"
            >
              <Text style={styles.headerCancelText}>Cancel</Text>
            </Pressable>
          </View>
        ),
      });
      return;
    }

    navigation.setOptions({
      headerTitle: () => (
        <GestureDetector gesture={headerQuickSwitchGesture}>
          <Pressable
            onPress={() => {
              flushAllDrafts();
              Keyboard.dismiss();
              blur();
              setSwitcherOpen(true);
            }}
            hitSlop={10}
            style={({ pressed }) => [styles.headerTitleBtn, pressed && { opacity: 0.65 }]}
            accessibilityRole="button"
            accessibilityLabel={`Switch journal. Current journal: ${headerTitleLabel}`}
          >
            {activeJournal?.icon ? (
              <Feather
                name={activeJournal.icon as keyof typeof Feather.glyphMap}
                size={15}
                color={activeJournal.accent_color || colors.accent}
              />
            ) : activeJournal?.accent_color ? (
              <View
                style={{
                  width: 9,
                  height: 9,
                  borderRadius: 4.5,
                  backgroundColor: activeJournal.accent_color,
                }}
              />
            ) : null}
            <Text
              style={styles.headerTitleText}
              numberOfLines={1}
              maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}
            >
              {headerTitleLabel}
            </Text>
            <Feather
              name="chevron-down"
              size={15}
              color={colors.textTertiary}
              style={hasSideJournals ? styles.headerChevron : styles.headerChevronSubtle}
            />
          </Pressable>
        </GestureDetector>
      ),
      headerRight: () => (
        <View style={headerChromeStyles.headerRight}>
          <HeaderEngineDownloadPill />
          {!showingBinderIndex && !isActiveJournalArchived ? (
            <HeaderIconButton
              icon="maximize-2"
              size={17}
              accessibilityLabel="Focus mode"
              onPress={() => {
                hapticSelection();
                setZenMode(true);
              }}
            />
          ) : null}
          <HeaderIconButton
            icon="grid"
            size={18}
            accessibilityLabel="Memories and People"
            onPress={() => {
              setMemoriesInitialTab('gallery');
              setMemoriesSheetOpen(true);
            }}
          />
          <HeaderIconButton
            icon="search"
            active={searchVisible}
            accessibilityLabel="Search journal"
            onPress={() => {
              setSearchVisible((v) => {
                if (v) {
                  clearAllSearchFilters();
                } else {
                  flushAllDrafts();
                  cancelPendingCaretScroll();
                  setEditorFocusedSessionId(null);
                  setAutocompleteToken(null);
                  blur();
                }
                return !v;
              });
            }}
          />
          <HeaderSettingsButton
            onPress={() => navigation.navigate('Settings' as never)}
          />
        </View>
      ),
    });
  }, [
    navigation,
    colors.textTertiary,
    colors.accent,
    styles,
    searchVisible,
    isMainJournal,
    activeJournal?.name,
    activeJournal?.accent_color,
    activeJournal?.icon,
    hasSideJournals,
    blur,
    flushAllDrafts,
    cancelPendingCaretScroll,
    selectionMode,
    selectedIds.size,
    exitSelectionMode,
    headerQuickSwitchGesture,
    showingBinderIndex,
    isActiveJournalArchived,
    clearAllSearchFilters,
  ]);

  // ── Segments belonging to the currently viewed journal / binder page ───
  const allActiveJournalSegments = useMemo(
    () => segments.filter((s) => getSegmentJournalId(s) === activeJournalId),
    [segments, activeJournalId]
  );
  const activeJournalSegments = useMemo(() => {
    if (isBinderJournal && activePage) {
      return allActiveJournalSegments.filter(
        (s) => getSegmentPageId(s) === activePage.id
      );
    }
    return allActiveJournalSegments;
  }, [isBinderJournal, activePage, allActiveJournalSegments]);

  // Discover existing #tags across current journal (#42)
  const existingTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const seg of allActiveJournalSegments) {
      if (!isTextSegment(seg) || !seg.text) continue;
      for (const tag of extractHashtags(seg.text)) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([t]) => t);
  }, [allActiveJournalSegments]);

  // Per-date media summary badges (#50)
  const dayMediaSummaryByDate = useMemo(() => {
    const raw = new Map<string, { photos: number; voice: number; videos: number }>();
    for (const seg of activeJournalSegments) {
      if (!seg.parent_date || !isMediaSegment(seg)) continue;
      const cur = raw.get(seg.parent_date) ?? { photos: 0, voice: 0, videos: 0 };
      if (seg.segment_type === 'photo') cur.photos += 1;
      else if (seg.segment_type === 'voice') cur.voice += 1;
      else if (seg.segment_type === 'video') cur.videos += 1;
      raw.set(seg.parent_date, cur);
    }
    const labels = new Map<string, string>();
    for (const [date, c] of raw.entries()) {
      const text = formatDayMediaSummary(c);
      if (text) labels.set(date, text);
    }
    return labels;
  }, [activeJournalSegments]);

  // Chronological unique dates for scrubber
  const streamDates = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const seg of activeJournalSegments) {
      if (seg.parent_date && !seen.has(seg.parent_date)) {
        seen.add(seg.parent_date);
        out.push(seg.parent_date);
      }
    }
    return out;
  }, [activeJournalSegments]);

  // ── Daily Date Check & Rollover (MUST read via getState() per CI contract) ─
  const activeBinderPageId = isBinderJournal ? (activePage?.id ?? null) : null;
  useEffect(() => {
    if (!hasLoadedFromDb || loading || isActiveJournalArchived) return;

    const latestSegments = useJournalStore.getState().segments;
    const latestJournalSegments = latestSegments.filter(
      (s) => (s.journal_id ?? MAIN_JOURNAL_ID) === activeJournalId
    );
    const latestScopedSegments =
      isBinderJournal && activeBinderPageId != null
        ? latestJournalSegments.filter((s) => getSegmentPageId(s) === activeBinderPageId)
        : latestJournalSegments;

    if (isBinderJournal) {
      if (activeBinderPageId != null && latestScopedSegments.length === 0) {
        const seg = createSegment('text', '', 0, todayDate, {
          journal_id: activeJournalId,
          page_id: activeBinderPageId,
        });
        insertSegment(seg);
        focusSegment(seg.id, 0);
        setAutoFocusSegmentId(seg.id);
      }
      return;
    }

    const { hasToday, staleEmptyStubIds } = resolveStreamTodayState(
      latestScopedSegments,
      todayDate
    );
    const scrollKey = `${activeJournalId}:${todayDate}`;

    if (!hasToday) {
      for (const staleId of staleEmptyStubIds) {
        deleteSegment(staleId);
      }
      const remainingCount = Math.max(
        0,
        latestJournalSegments.length - staleEmptyStubIds.length
      );
      const seg = createSegment('text', '', remainingCount, todayDate, {
        journal_id: activeJournalId,
        page_id: null,
      });
      insertSegment(seg);
      lastAutoScrolledKeyRef.current = scrollKey;
      if (remainingCount === 0) {
        focusSegment(seg.id, 0);
        setAutoFocusSegmentId(seg.id);
      } else if (!searchVisible && !filterPerson) {
        setPendingScrollSegmentId(seg.id);
      }
      return;
    }

    if (
      lastAutoScrolledKeyRef.current !== scrollKey &&
      scrollPrefsLoaded &&
      !searchVisible &&
      !filterPerson &&
      latestScopedSegments.length > 0
    ) {
      if (
        explicitDestinationClaimedRef.current ||
        route.params?.focusSegmentId ||
        route.params?.shortcutAction ||
        pendingScrollSegmentId
      ) {
        lastAutoScrolledKeyRef.current = scrollKey;
        coldBootAppliedRef.current = true;
        return;
      }

      lastAutoScrolledKeyRef.current = scrollKey;
      const savedEntry = scrollPositionsRef.current[`${activeJournalId}:__stream__`];
      const isColdBoot = !coldBootAppliedRef.current;
      coldBootAppliedRef.current = true;

      if (isColdBoot && startupBehavior === 'always_today') {
        pendingScrollRestoreKeyRef.current = null;
        const lastToday = [...latestScopedSegments]
          .reverse()
          .find((s) => s.parent_date === todayDate);
        if (lastToday) {
          setPendingScrollSegmentId(lastToday.id);
        }
        return;
      }

      // Under resume_last, preserve any saved scroll position (including scrollY near 0).
      if (savedEntry) {
        return;
      }

      const lastToday = [...latestScopedSegments]
        .reverse()
        .find((s) => s.parent_date === todayDate);
      if (lastToday) {
        setPendingScrollSegmentId(lastToday.id);
      }
    }
  }, [
    hasLoadedFromDb,
    loading,
    isActiveJournalArchived,
    isBinderJournal,
    activeBinderPageId,
    activeJournalId,
    todayDate,
    scrollPrefsLoaded,
    searchVisible,
    filterPerson,
    startupBehavior,
    route.params?.focusSegmentId,
    route.params?.shortcutAction,
    pendingScrollSegmentId,
    deleteSegment,
    insertSegment,
    focusSegment,
  ]);

  const showEmptyPrompt = useMemo(
    () =>
      !searchVisible &&
      !filterPerson &&
      !activeTagFilter &&
      (activeJournalSegments.length === 0 ||
        (activeJournalSegments.length === 1 &&
          isTextSegment(activeJournalSegments[0]) &&
          (activeJournalSegments[0].text ?? '').length === 0)),
    [searchVisible, filterPerson, activeTagFilter, activeJournalSegments]
  );

  // ── Filter & Search segments (precomputed index + sorted cross-journal pool) ─
  const normalizedSearchTextById = useMemo(() => {
    const map = new Map<string, string>();
    for (const seg of segments) {
      const media = mediaBySegmentId[seg.id];
      map.set(
        seg.id,
        media
          ? buildDiarySearchableText(media).toLowerCase()
          : (seg.text ?? '').toLowerCase()
      );
    }
    return map;
  }, [segments, mediaBySegmentId]);

  const crossJournalSegmentsSorted = useMemo(() => {
    if (!isCrossJournalSearch) return segments;
    return [...segments]
      .filter(
        (s) =>
          includeArchivedInSearch ||
          !archivedJournalIds.has(getSegmentJournalId(s))
      )
      .sort((a, b) => {
        const dA = a.parent_date ?? '';
        const dB = b.parent_date ?? '';
        if (dA !== dB) return dA.localeCompare(dB);
        if (a.created_at !== b.created_at) return a.created_at - b.created_at;
        return a.position_index - b.position_index;
      });
  }, [isCrossJournalSearch, segments, includeArchivedInSearch, archivedJournalIds]);

  const visibleSegments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const weekCutoff = addDaysToIso(todayDate, -6);
    const monthCutoff = addDaysToIso(todayDate, -29);
    const yearStart = `${todayDate.slice(0, 4)}-01-01`;
    const tagNeedle = activeTagFilter ? `#${activeTagFilter.toLowerCase()}` : null;
    const personNeedle = filterPerson ? filterPerson.name.toLowerCase() : null;

    const pool = isCrossJournalSearch ? crossJournalSegmentsSorted : activeJournalSegments;

    return pool.filter((seg) => {
      if (activeFilter === 'starred' && !seg.starred) return false;
      if (activeFilter === 'text' && seg.segment_type !== 'text') return false;
      if (activeFilter === 'voice' && seg.segment_type !== 'voice') return false;
      if (activeFilter === 'photo' && seg.segment_type !== 'photo') return false;
      if (activeFilter === 'video' && seg.segment_type !== 'video') return false;
      if (activeFilter === 'week' && (!seg.parent_date || seg.parent_date < weekCutoff)) {
        return false;
      }
      if (activeFilter === 'echoes' && !echoedSegmentIds.has(seg.id)) return false;

      if (dateRangeFilter === '7d' && (!seg.parent_date || seg.parent_date < weekCutoff)) {
        return false;
      }
      if (dateRangeFilter === '30d' && (!seg.parent_date || seg.parent_date < monthCutoff)) {
        return false;
      }
      if (dateRangeFilter === 'year' && (!seg.parent_date || seg.parent_date < yearStart)) {
        return false;
      }
      if (dateRangeFilter === 'custom') {
        const from = customFromDate.trim();
        const to = customToDate.trim();
        if (from && /^\d{4}-\d{2}-\d{2}$/.test(from) && (!seg.parent_date || seg.parent_date < from)) {
          return false;
        }
        if (to && /^\d{4}-\d{2}-\d{2}$/.test(to) && (!seg.parent_date || seg.parent_date > to)) {
          return false;
        }
      }

      const hay = normalizedSearchTextById.get(seg.id) ?? '';
      if (tagNeedle && !hay.includes(tagNeedle)) return false;

      if (filterPerson) {
        const media = mediaBySegmentId[seg.id];
        if (media) {
          if (!media.people.some((p) => p.id === filterPerson.id)) return false;
        } else if (personNeedle && !hay.includes(personNeedle)) {
          return false;
        }
      }

      if (q.length > 0) {
        const keywordHit = hay.includes(q);
        const semanticHit = semanticMatchIds?.has(seg.id) ?? false;
        if (!keywordHit && !semanticHit) return false;
      } else if (isCrossJournalSearch || activeFilter !== 'all' || activeTagFilter || dateRangeFilter !== 'any') {
        if (isTextSegment(seg) && (seg.text ?? '').trim().length === 0) {
          return false;
        }
      }

      return true;
    });
  }, [
    isCrossJournalSearch,
    crossJournalSegmentsSorted,
    activeJournalSegments,
    activeFilter,
    activeTagFilter,
    dateRangeFilter,
    customFromDate,
    customToDate,
    filterPerson,
    searchQuery,
    normalizedSearchTextById,
    mediaBySegmentId,
    semanticMatchIds,
    echoedSegmentIds,
    todayDate,
  ]);

  visibleSegmentsRef.current = visibleSegments;
  const isSearchActive = Boolean(
    isCrossJournalSearch ||
      searchQuery.trim().length > 0 ||
      filterPerson ||
      activeTagFilter ||
      activeFilter !== 'all' ||
      dateRangeFilter !== 'any'
  );

  // Clamp active search match index (#44)
  useEffect(() => {
    if (activeSearchMatchIdx >= visibleSegments.length) {
      setActiveSearchMatchIdx(0);
    }
  }, [visibleSegments.length, activeSearchMatchIdx]);

  const activeSearchMatchId =
    isSearchActive && visibleSegments[activeSearchMatchIdx]
      ? visibleSegments[activeSearchMatchIdx].id
      : null;

  const stepSearchMatch = useCallback(
    (delta: number) => {
      if (visibleSegments.length === 0) return;
      hapticSelection();
      setActiveSearchMatchIdx((prev) => {
        const next = (prev + delta + visibleSegments.length) % visibleSegments.length;
        const target = visibleSegments[next];
        if (target) {
          const y = itemYRef.current.get(target.id);
          if (y != null) {
            scrollViewRef.current?.scrollTo({ y: Math.max(0, y - 56), animated: !reducedMotion });
          }
        }
        return next;
      });
    },
    [visibleSegments, reducedMotion]
  );

  const hiddenEarlierCount =
    !isBinderJournal && !isSearchActive && visibleSegments.length > streamWindowCount
      ? visibleSegments.length - streamWindowCount
      : 0;
  const hiddenSearchResultsCount =
    isSearchActive && visibleSegments.length > searchResultCap
      ? visibleSegments.length - searchResultCap
      : 0;
  const windowedSegments = useMemo(() => {
    if (hiddenEarlierCount > 0) return visibleSegments.slice(hiddenEarlierCount);
    if (hiddenSearchResultsCount > 0) return visibleSegments.slice(0, searchResultCap);
    return visibleSegments;
  }, [visibleSegments, hiddenEarlierCount, hiddenSearchResultsCount, searchResultCap]);
  const omitDateDividers = Boolean(isBinderJournal && activePage && !isCrossJournalSearch);
  const items: ListItem[] = useBuildItems(windowedSegments, omitDateDividers);
  itemsRef.current = items;

  const cancelPendingAnchorRestore = useCallback(() => {
    pendingAnchorRestoreRef.current = null;
  }, []);

  // Restore saved scroll position after switching journal/page (#21)
  useEffect(() => {
    const key = pendingScrollRestoreKeyRef.current;
    if (!key || !hasLoadedFromDb || !scrollPrefsLoaded || loading || showingBinderIndex) return;
    if (pendingScrollSegmentId || explicitDestinationClaimedRef.current) {
      pendingScrollRestoreKeyRef.current = null;
      pendingAnchorRestoreRef.current = null;
      return;
    }
    const saved = scrollPositionsRef.current[key];
    pendingScrollRestoreKeyRef.current = null;
    if (!saved || (saved.scrollY <= 20 && !saved.segmentId)) return;

    pendingAnchorRestoreRef.current = saved;
    if (saved.segmentId) {
      const idx = items.findIndex(
        (it) => it.kind === 'segment' && it.segment.id === saved.segmentId
      );
      if (idx >= 0) {
        const nextStart = Math.max(0, idx - JOURNAL_WINDOW_OVERSCAN);
        const nextEnd = Math.min(
          items.length,
          nextStart + STREAM_WINDOW_STEP + JOURNAL_WINDOW_OVERSCAN * 2
        );
        vpSliceRef.current = { start: nextStart, end: nextEnd };
        setVpSlice(vpSliceRef.current);
      }
    }

    const timer = setTimeout(() => {
      const pending = pendingAnchorRestoreRef.current;
      if (!pending) return;
      if (pending.segmentId) {
        const anchorY = itemYRef.current.get(pending.segmentId);
        if (anchorY != null) {
          const nextY = Math.max(0, anchorY + (pending.offsetWithinSegment ?? 0));
          scrollViewRef.current?.scrollTo({ y: nextY, animated: false });
          pendingAnchorRestoreRef.current = null;
          return;
        }
      }
      if (pending.scrollY > 20) {
        scrollViewRef.current?.scrollTo({ y: pending.scrollY, animated: false });
      }
      pendingAnchorRestoreRef.current = null;
    }, 90);
    return () => clearTimeout(timer);
  }, [hasLoadedFromDb, scrollPrefsLoaded, loading, showingBinderIndex, activeJournalId, activePageId, pendingScrollSegmentId, items]);

  const handleLayoutSegmentItem = useCallback((segmentId: string, y: number, h: number) => {
    itemYRef.current.set(segmentId, y);
    if (h > 0) itemHeightRef.current.set(segmentId, h);
    const pending = pendingAnchorRestoreRef.current;
    if (pending && pending.segmentId === segmentId) {
      pendingAnchorRestoreRef.current = null;
      const nextY = Math.max(0, y + (pending.offsetWithinSegment ?? 0));
      requestAnimationFrame(() => {
        scrollViewRef.current?.scrollTo({ y: nextY, animated: false });
      });
    }
  }, []);

  const handleCloseEchoes = useCallback(() => {
    echoAbortRef.current?.abort();
    echoAbortRef.current = null;
    setEchoLoading(false);
    setEchoModalOpen(false);
  }, []);

  const handleStopEchoes = useCallback(() => {
    echoAbortRef.current?.abort();
    echoAbortRef.current = null;
    setEchoLoading(false);
  }, []);

  const handleOpenEchoCard = useCallback(
    (card: ResonanceCard) => {
      if (!card.bookId) return;
      if (card.kind === 'past_entry' || card.bookId.startsWith('journal:')) {
        const segId = card.bookId.replace(/^journal:/, '').trim();
        handleCloseEchoes();
        if (!segId) return;
        const targetSeg = segments.find((s) => s.id === segId);
        if (targetSeg) {
          const targetJid = getSegmentJournalId(targetSeg);
          if (targetJid !== activeJournalId) setActiveJournal(targetJid);
          const targetPid = getSegmentPageId(targetSeg);
          if (targetPid) setActivePage(targetPid);
        }
        setSearchVisible(false);
        clearAllSearchFilters();
        setPendingScrollSegmentId(segId);
        return;
      }
      handleCloseEchoes();
      const parsed = parseVerseRefParts(card.source);
      (navigation as { navigate: (name: string, params?: unknown) => void }).navigate(
        'Word',
        {
          bookId: card.bookId,
          chapter: parsed.chapter ?? undefined,
          verse: parsed.verse ?? undefined,
          passageId: card.passageId || undefined,
        }
      );
    },
    [
      handleCloseEchoes,
      segments,
      activeJournalId,
      setActiveJournal,
      setActivePage,
      clearAllSearchFilters,
      navigation,
    ]
  );

  const handleTriggerEchoes = useCallback(
    async (
      queryText: string,
      meta?: { segmentId?: string; segmentType?: 'text' | 'voice' | 'photo' | 'video' }
    ) => {
      echoAbortRef.current?.abort();
      const controller = new AbortController();
      echoAbortRef.current = controller;
      setEchoSourceMeta({
        segmentId: meta?.segmentId,
        segmentType: meta?.segmentType,
        queryText,
      });
      setDismissedEchoKeys(new Set());
      setEchoModalOpen(true);
      setEchoLoading(true);
      setEchoResult(null);
      try {
        const res = await findResonance(queryText, { ...meta, signal: controller.signal });
        if (!controller.signal.aborted) {
          setEchoResult(res);
        }
      } catch {
        // Non-fatal or aborted
      } finally {
        if (!controller.signal.aborted) {
          setEchoLoading(false);
        }
      }
    },
    []
  );

  const handleTogglePinEcho = useCallback(
    async (card: ResonanceCard) => {
      const key = getEchoCardKey(card);
      const existingId = pinnedEchoMap.get(key);
      if (existingId) {
        setPinnedEchoMap((prev) => {
          const next = new Map(prev);
          next.delete(key);
          return next;
        });
        await removePinnedEcho(existingId);
        notifyDurableDataChanged('pinned_echoes');
        hapticSelection();
        showToast({ message: 'Removed saved echo', durationMs: 1800 });
        return;
      }
      const parsed = parseVerseRefParts(card.source);
      const now = Date.now();
      const row: PinnedEchoRow = {
        id: `pe_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
        source_kind: echoSourceMeta.segmentType ?? 'text',
        source_id: echoSourceMeta.segmentId ?? '',
        source_excerpt: echoSourceMeta.queryText.slice(0, 240),
        target_kind: card.kind,
        target_id: key,
        target_ref: card.source,
        target_book_id: card.bookId || null,
        target_chapter: parsed.chapter ?? null,
        target_verse: parsed.verse ?? null,
        target_passage_id: card.passageId || null,
        target_text: card.text,
        why_summary: card.why ?? null,
        created_at: now,
        updated_at: now,
      };
      setPinnedEchoMap((prev) => {
        const next = new Map(prev);
        next.set(key, row.id);
        return next;
      });
      await upsertPinnedEcho(row);
      notifyDurableDataChanged('pinned_echoes');
      hapticLight();
      showToast({ message: 'Saved echo to Patterns', durationMs: 2000 });
    },
    [pinnedEchoMap, echoSourceMeta]
  );

  const handleDismissEcho = useCallback((card: ResonanceCard) => {
    const key = getEchoCardKey(card);
    setDismissedEchoKeys((prev) => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
    hapticSelection();
    void recordOfflinePatternFeedback({
      action: 'dismissed',
      surface: 'echo',
      itemId: key,
      metadata: {
        ref: card.source,
        passageId: card.passageId || undefined,
        bookId: card.bookId || undefined,
      },
    });
    showToast({ message: 'Echo dismissed · tuning future matches', durationMs: 2000 });
  }, []);

  const handleSelectMemory = useCallback(
    (item: DiaryMediaItem) => {
      const targetSeg = segments.find((s) => s.id === item.segmentId);
      if (targetSeg) {
        const targetJid = getSegmentJournalId(targetSeg);
        if (targetJid !== activeJournalId) setActiveJournal(targetJid);
        const targetPid = getSegmentPageId(targetSeg);
        if (targetPid) setActivePage(targetPid);
      }
      clearAllSearchFilters();
      setSearchVisible(false);
      setPendingScrollSegmentId(item.segmentId);
    },
    [segments, activeJournalId, setActiveJournal, setActivePage, clearAllSearchFilters]
  );

  const handleJumpToSearchHit = useCallback(
    (seg: JournalSegment) => {
      const targetJid = getSegmentJournalId(seg);
      blur();
      setSearchVisible(false);
      clearAllSearchFilters();
      if (targetJid !== activeJournalId) setActiveJournal(targetJid);
      const targetPid = getSegmentPageId(seg);
      if (targetPid) setActivePage(targetPid);
      setPendingScrollSegmentId(seg.id);
    },
    [blur, clearAllSearchFilters, activeJournalId, setActiveJournal, setActivePage]
  );

  const handleJumpToDate = useCallback(
    (isoDate: string) => {
      const targetSeg = activeJournalSegments.find(
        (s) => s.parent_date === isoDate && isCountableEntrySegment(s)
      ) ?? activeJournalSegments.find((s) => s.parent_date === isoDate);
      if (targetSeg) {
        setPendingScrollSegmentId(targetSeg.id);
      }
    },
    [activeJournalSegments]
  );

  useEffect(() => {
    if (!pendingScrollSegmentId) return;
    const targetId = pendingScrollSegmentId;
    const fullIdx = visibleSegments.findIndex((s) => s.id === targetId);
    if (fullIdx < 0) {
      // Target segment filtered out or deleted — cleanly release the jump request.
      setPendingScrollSegmentId(null);
      return;
    }
    if (fullIdx < hiddenEarlierCount) {
      setStreamWindowCount(visibleSegments.length - fullIdx + STREAM_WINDOW_STEP);
      return;
    }
    const inItems = items.some((it) => it.kind === 'segment' && it.segment.id === targetId);
    if (!inItems) return;

    const reqId = ++jumpRequestSeqRef.current;
    if (jumpTimerRef.current) {
      clearTimeout(jumpTimerRef.current);
      jumpTimerRef.current = null;
    }

    let attempts = 0;
    const MAX_ATTEMPTS = 12; // up to ~600ms waiting for delayed layout / media
    const trySettle = () => {
      if (jumpRequestSeqRef.current !== reqId) return;
      const y = itemYRef.current.get(targetId);
      if (y != null) {
        const headerH = useJournalChromeStore.getState().headerHeight || 36;
        scrollViewRef.current?.scrollTo({
          y: Math.max(0, y - headerH),
          animated: !reducedMotion,
        });
        setPendingScrollSegmentId((curr) => (curr === targetId ? null : curr));
        triggerSegmentFlash(targetId);
        return;
      }
      attempts += 1;
      if (attempts < MAX_ATTEMPTS) {
        jumpTimerRef.current = setTimeout(trySettle, 50);
      } else {
        // Never jump blindly to scrollToEnd when layout was missed.
        setPendingScrollSegmentId((curr) => (curr === targetId ? null : curr));
      }
    };

    trySettle();
    return () => {
      if (jumpTimerRef.current) {
        clearTimeout(jumpTimerRef.current);
        jumpTimerRef.current = null;
      }
    };
  }, [pendingScrollSegmentId, items, visibleSegments, hiddenEarlierCount, reducedMotion, triggerSegmentFlash]);

  const rebuildSortedDividers = useCallback(() => {
    const arr: Array<{ date: string; y: number }> = [];
    for (const [date, y] of dateDividerYRef.current.entries()) {
      arr.push({ date, y });
    }
    arr.sort((a, b) => a.y - b.y);
    sortedDividersRef.current = arr;
  }, []);

  // Prune stale Y measurements whenever the active item set changes so deleted/filtered
  // dates never leak into the pinned header.
  useEffect(() => {
    const activeDates = new Set<string>();
    const activeSegIds = new Set<string>();
    for (const it of items) {
      if (it.kind === 'date_divider') activeDates.add(it.parentDate);
      else if (it.kind === 'segment') activeSegIds.add(it.segment.id);
    }
    let divChanged = false;
    for (const dt of dateDividerYRef.current.keys()) {
      if (!activeDates.has(dt)) {
        dateDividerYRef.current.delete(dt);
        divChanged = true;
      }
    }
    for (const id of itemYRef.current.keys()) {
      if (!activeSegIds.has(id)) {
        itemYRef.current.delete(id);
        itemHeightRef.current.delete(id);
      }
    }
    if (divChanged) rebuildSortedDividers();
  }, [items, rebuildSortedDividers]);

  const handleContinueWriting = useCallback(() => {
    if (isActiveJournalArchived) return;
    const parentDate = toParentDate();
    const seg = createSegment('text', '', allActiveJournalSegments.length, parentDate, {
      journal_id: activeJournalId,
      page_id: activePage?.id ?? null,
    });
    insertSegment(seg);
    focusSegment(seg.id, 0);
    setAutoFocusSegmentId(seg.id);
  }, [
    isActiveJournalArchived,
    allActiveJournalSegments.length,
    activeJournalId,
    activePage,
    insertSegment,
    focusSegment,
  ]);

  const handleCreateAndOpenBinderPage = useCallback(
    async (opts?: { title?: string; sectionId?: string | null }) => {
      if (!activeJournal || isActiveJournalArchived) return;
      const created = await createPage(activeJournal.id, opts);
      setActivePage(created.id);
    },
    [activeJournal, isActiveJournalArchived, createPage, setActivePage]
  );

  const handleEmptyAreaPress = useCallback(() => {
    if (selectionMode || isCrossJournalSearch || isActiveJournalArchived) return;
    const nowDate = toParentDate();
    if (nowDate !== todayDate) {
      setTodayDate(nowDate);
    }
    const last = activeJournalSegments[activeJournalSegments.length - 1];
    const focusExistingOrCreate = (seg: JournalSegment | undefined) => {
      if (seg && isTextSegment(seg)) {
        focusSegment(seg.id, (seg.text ?? '').length);
        const handle = inputHandlesRef.current.get(seg.id);
        if (handle) {
          handle.focus(true);
        } else {
          setAutoFocusSegmentId(seg.id);
        }
      } else {
        handleContinueWriting();
      }
    };

    if (isBinderJournal) {
      focusExistingOrCreate(last);
      return;
    }
    const { todayTailTextSegmentId } = resolveStreamTodayState(
      activeJournalSegments,
      nowDate
    );
    if (todayTailTextSegmentId && last && last.id === todayTailTextSegmentId) {
      focusExistingOrCreate(last);
    } else {
      handleContinueWriting();
    }
  }, [
    selectionMode,
    isCrossJournalSearch,
    isActiveJournalArchived,
    todayDate,
    isBinderJournal,
    activeJournalSegments,
    focusSegment,
    handleContinueWriting,
  ]);

  // ── Template insertion (#38) ───────────────────────────────────────────
  const handlePickTemplate = useCallback(
    (tpl: JournalTemplate) => {
      const activeId = useFocusStore.getState().activeSegmentId;
      const activeSeg = activeId ? segments.find((s) => s.id === activeId) : null;
      const handle = activeId ? inputHandlesRef.current.get(activeId) : null;
      if (activeSeg && isTextSegment(activeSeg) && handle) {
        handle.insertAtCursor((activeSeg.text ?? '').trim().length > 0 ? `\n\n${tpl.body}` : tpl.body);
        return;
      }
      const emptyToday = activeJournalSegments.find(
        (s) =>
          isTextSegment(s) &&
          (s.text ?? '').trim().length === 0 &&
          (isBinderJournal || s.parent_date === todayDate)
      );
      if (emptyToday) {
        handleChangeText(emptyToday.id, tpl.body);
        focusSegment(emptyToday.id, tpl.body.length);
        setAutoFocusSegmentId(emptyToday.id);
        return;
      }
      const seg = createSegment('text', tpl.body, allActiveJournalSegments.length, todayDate, {
        journal_id: activeJournalId,
        page_id: activePage?.id ?? null,
      });
      insertSegment(seg);
      focusSegment(seg.id, tpl.body.length);
      setAutoFocusSegmentId(seg.id);
    },
    [
      segments,
      activeJournalSegments,
      isBinderJournal,
      todayDate,
      handleChangeText,
      focusSegment,
      allActiveJournalSegments.length,
      activeJournalId,
      activePage?.id,
      insertSegment,
    ]
  );

  // ── Binder page auto-title from first line (#57) ───────────────────────
  const handleBinderFirstLineCommit = useCallback(
    (_segmentId: string, text: string) => {
      if (!isBinderJournal || !activePage) return;
      const currentTitle = (activePage.title ?? '').trim().toLowerCase();
      if (currentTitle && currentTitle !== 'untitled page') return;
      const derived = deriveAutoTitle(text);
      if (derived) {
        setPageTitleDraft(derived);
        void renamePage(activePage.id, derived);
      }
    },
    [isBinderJournal, activePage, renamePage]
  );

  // ── Toggle checkbox in place (#31) ─────────────────────────────────────
  const handleToggleCheckbox = useCallback(
    (segmentId: string, lineIndex: number) => {
      const seg = useJournalStore.getState().segments.find((s) => s.id === segmentId);
      if (!seg || !isTextSegment(seg)) return;
      const nextText = toggleCheckboxAtLine(seg.text ?? '', lineIndex);
      if (nextText !== seg.text) {
        handleChangeText(segmentId, nextText);
      }
    },
    [handleChangeText]
  );

  // ── Stable callbacks for memoized JournalRichTextRow ───────────────────
  const rowCtxRef = useRef({
    selectionMode,
    isCrossJournalSearch,
    isActiveJournalArchived,
    allPeople,
    toggleSelectSegment,
    handleJumpToSearchHit,
    focusSegment,
    flushAllDrafts,
    cancelPendingCaretScroll,
    blur,
    toggleSegmentStar,
    handleSoftDeleteSegmentList,
    moveSegmentWithinGroup,
  });
  rowCtxRef.current = {
    selectionMode,
    isCrossJournalSearch,
    isActiveJournalArchived,
    allPeople,
    toggleSelectSegment,
    handleJumpToSearchHit,
    focusSegment,
    flushAllDrafts,
    cancelPendingCaretScroll,
    blur,
    toggleSegmentStar,
    handleSoftDeleteSegmentList,
    moveSegmentWithinGroup,
  };

  const handleRowPressEdit = useCallback(
    (id: string, cursorOffset?: number, tapPageY?: number) => {
      const ctx = rowCtxRef.current;
      if (ctx.selectionMode) {
        ctx.toggleSelectSegment(id);
        return;
      }
      const seg = useJournalStore.getState().segments.find((s) => s.id === id);
      if (ctx.isCrossJournalSearch && seg) {
        ctx.handleJumpToSearchHit(seg);
        return;
      }
      if (ctx.isActiveJournalArchived) return;
      const textLen = (seg?.text ?? '').length;
      const safeOffset =
        typeof cursorOffset === 'number' && Number.isFinite(cursorOffset)
          ? Math.max(0, Math.min(textLen, cursorOffset))
          : textLen;
      ctx.focusSegment(id, safeOffset, tapPageY ?? null);
      setAutoFocusSegmentId(id);
    },
    []
  );

  const handleRowLongPressMenu = useCallback((target: JournalSegment) => {
    setSegmentMenuMode('actions');
    setSegmentMenuTarget(target);
  }, []);

  const handleRowPressScriptureRef = useCallback((ref: string) => {
    setVersePreviewRef(ref);
  }, []);

  const handleRowPressTag = useCallback((tag: string) => {
    const ctx = rowCtxRef.current;
    ctx.flushAllDrafts();
    ctx.cancelPendingCaretScroll();
    setEditorFocusedSessionId(null);
    ctx.blur();
    setActiveTagFilter(tag);
    setSearchVisible(true);
  }, []);

  const handleRowPressMention = useCallback((name: string) => {
    const found = rowCtxRef.current.allPeople.find(
      (p) => p.name.toLowerCase() === name.toLowerCase()
    );
    if (found) {
      setFilterPerson(found);
      setSearchVisible(true);
    } else {
      commitSearchQuery(name, true);
      setSearchVisible(true);
    }
  }, [commitSearchQuery]);

  const handleRowToggleStar = useCallback((segmentId: string) => {
    void rowCtxRef.current.toggleSegmentStar(segmentId).then((starred) => {
      showToast({
        message: starred ? 'Starred entry' : 'Removed star',
        durationMs: 1600,
      });
    });
  }, []);

  const handleRowRequestMove = useCallback((segmentId: string) => {
    setSelectedIds(new Set([segmentId]));
    setMoveSheetOpen(true);
  }, []);

  const handleRowRequestDelete = useCallback((segmentId: string) => {
    void rowCtxRef.current.handleSoftDeleteSegmentList([segmentId]);
  }, []);

  const handleRowToggleSelect = useCallback((segmentId: string) => {
    rowCtxRef.current.toggleSelectSegment(segmentId);
  }, []);

  const handleRowMoveOrder = useCallback((segmentId: string, dir: 'up' | 'down') => {
    rowCtxRef.current.moveSegmentWithinGroup(segmentId, dir);
  }, []);

  const handleRowJumpProvenance = useCallback((seg: JournalSegment) => {
    rowCtxRef.current.handleJumpToSearchHit(seg);
  }, []);

  const updateViewportSliceForScroll = useCallback((scrollY: number, vpH: number) => {
    const list = itemsRef.current;
    const total = list.length;
    if (total <= STREAM_WINDOW_STEP + JOURNAL_WINDOW_OVERSCAN * 2) return;
    let cursor = 0;
    let firstVis = 0;
    let lastVis = total - 1;
    let foundFirst = false;
    const viewTop = Math.max(0, scrollY);
    const viewBottom = viewTop + Math.max(vpH, 600);
    for (let i = 0; i < total; i++) {
      const it = list[i];
      const h =
        it.kind === 'segment'
          ? (itemHeightRef.current.get(it.segment.id) ?? ESTIMATED_ITEM_HEIGHT)
          : it.kind === 'date_divider'
            ? 44
            : 88;
      if (!foundFirst && cursor + h >= viewTop) {
        firstVis = i;
        foundFirst = true;
      }
      cursor += h;
      if (foundFirst && cursor >= viewBottom) {
        lastVis = i;
        break;
      }
    }
    const curr = vpSliceRef.current;
    // Hysteresis: only shift the rendered window when approaching its edge.
    const nearTop = firstVis < curr.start + Math.floor(JOURNAL_WINDOW_OVERSCAN / 2) && curr.start > 0;
    const nearBottom = lastVis > curr.end - Math.floor(JOURNAL_WINDOW_OVERSCAN / 2) && curr.end < total;
    if (!nearTop && !nearBottom) return;
    const nextStart = Math.max(0, firstVis - JOURNAL_WINDOW_OVERSCAN);
    const nextEnd = Math.min(total, Math.max(lastVis + JOURNAL_WINDOW_OVERSCAN, nextStart + STREAM_WINDOW_STEP));
    if (nextStart !== curr.start || nextEnd !== curr.end) {
      const next = { start: nextStart, end: nextEnd };
      vpSliceRef.current = next;
      setVpSlice(next);
    }
  }, []);

  // ── Keyboard toolbar handlers (#5, #12, #13, #35, #42, #43) ────────────
  const getActiveHandle = useCallback((): JournalTextBlockHandle | null => {
    const id = useFocusStore.getState().activeSegmentId;
    return id ? (inputHandlesRef.current.get(id) ?? null) : null;
  }, []);

  const handleKeyboardSplit = useCallback(() => {
    const id = useFocusStore.getState().activeSegmentId;
    const handle = id ? inputHandlesRef.current.get(id) : null;
    if (!id || !handle) return;
    const parts = handle.splitAtCursor();
    if (!parts) {
      showToast({ message: 'Place cursor inside entry to split' });
      return;
    }
    handle.flushDraft();
    const created = splitSegmentAtText(id, parts.before, parts.after);
    if (created) {
      showToast({ message: 'Split into two entries' });
      focusSegment(created.id, 0);
      setAutoFocusSegmentId(created.id);
    }
  }, [splitSegmentAtText, focusSegment]);

  const handlePickAutocompleteTag = useCallback(
    (tag: string) => {
      const id = useFocusStore.getState().activeSegmentId;
      const handle = id ? inputHandlesRef.current.get(id) : null;
      if (!handle || !autocompleteToken) return;
      const clean = tag.replace(/^#/, '');
      handle.replaceRange(autocompleteToken.start, autocompleteToken.end, `#${clean} `);
      setAutocompleteToken(null);
    },
    [autocompleteToken]
  );

  const handlePickAutocompletePerson = useCallback(
    (name: string) => {
      const id = useFocusStore.getState().activeSegmentId;
      const handle = id ? inputHandlesRef.current.get(id) : null;
      if (!id || !handle || !autocompleteToken) return;
      const clean = name.replace(/^@/, '').trim();
      handle.replaceRange(autocompleteToken.start, autocompleteToken.end, `@${clean} `);
      setAutocompleteToken(null);
      void linkPersonToSegment(id, clean);
    },
    [autocompleteToken, linkPersonToSegment]
  );

  // ── Pull-to-load earlier entries (#6) ──────────────────────────────────
  const handlePullRefresh = useCallback(() => {
    hapticLight();
    if (hiddenEarlierCount > 0) {
      preExpandRef.current = {
        scrollY: scrollOffsetRef.current,
        contentH: contentHeightRef.current,
      };
      setStreamWindowCount((c) => c + STREAM_WINDOW_STEP);
      return;
    }
    setRefreshingStream(true);
    const done = () => setRefreshingStream(false);
    if (db) {
      void load(db).finally(done);
    } else {
      done();
    }
  }, [hiddenEarlierCount, db, load]);

  const activeSegmentText = useMemo(() => {
    if (!activeSegmentId) return null;
    const found = segments.find((s) => s.id === activeSegmentId);
    return found && isTextSegment(found) ? found.text : null;
  }, [activeSegmentId, segments]);

  const lastVisibleIsMedia = useMemo(() => {
    if (visibleSegments.length === 0) return false;
    return isMediaSegment(visibleSegments[visibleSegments.length - 1]);
  }, [visibleSegments]);

  const showOnThisDayBanner =
    !isBinderJournal &&
    !isSearchActive &&
    !selectionMode &&
    !zenMode &&
    onThisDaySegs.length > 0 &&
    otdDismissedDate !== todayDate;

  const canMergeSelected = useMemo(() => {
    if (selectedIds.size < 2) return false;
    const chosen = segments.filter((s) => selectedIds.has(s.id) && isTextSegment(s));
    return chosen.length >= 2;
  }, [selectedIds, segments]);

  // ── Render ──────────────────────────────────────────────────────────────

  if (loading) {
    return (
      <View style={styles.container}>
        <JournalSkeleton />
      </View>
    );
  }

  return (
    <View
      style={[
        styles.container,
        { paddingBottom: keyboardHeight > 0 ? keyboardHeight : 0 },
      ]}
    >
      {/* ── Zen Mode floating exit pill (#37) ─────────────────────── */}
      {zenMode ? (
        <View
          style={[styles.zenExitWrap, { top: Math.max(spacing.sm, insets.top + 6) }]}
          pointerEvents="box-none"
        >
          <Pressable
            onPress={() => {
              hapticSelection();
              setZenMode(false);
            }}
            style={({ pressed }) => [styles.zenExitPill, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Exit focus mode"
          >
            <Feather name="minimize-2" size={13} color={colors.textSecondary} />
            <Text style={styles.zenExitText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
              Done focusing
            </Text>
          </Pressable>
        </View>
      ) : null}

      {/* ── Archived read-only banner ─────────────────────────────── */}
      {!zenMode && isActiveJournalArchived && activeJournal ? (
        <View style={styles.archivedBanner}>
          <View style={styles.archivedBannerLeft}>
            <Feather name="archive" size={14} color={colors.textSecondary} />
            <Text style={styles.archivedBannerText}>Archived</Text>
          </View>
          <Pressable
            onPress={() => void unarchiveJournal(activeJournal.id)}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="Unarchive journal"
          >
            <Text style={styles.archivedBannerAction}>Unarchive</Text>
          </Pressable>
        </View>
      ) : null}

      {/* ── Enhanced Search & Filter Bar (#10, #19, #42, #44, #45) ── */}
      {!zenMode && (searchVisible || filterPerson || activeTagFilter) ? (
        <View style={styles.searchBarWrap}>
          {searchVisible ? (
            <View style={styles.searchInputRow}>
              <Feather name="search" size={15} color={colors.textTertiary} />
              <TextInput
                ref={searchInputRef}
                value={searchInputDraft}
                onChangeText={(text) => commitSearchQuery(text)}
                onSubmitEditing={() => {
                  commitSearchQuery(searchInputDraft, true);
                  recordRecentSearch(searchInputDraft);
                }}
                placeholder={
                  isCrossJournalSearch
                    ? 'Search all journals…'
                    : 'Search writings, voice notes, photos, #tags…'
                }
                placeholderTextColor={colors.placeholder}
                style={styles.searchInput}
                autoCapitalize="none"
                returnKeyType="search"
              />
              {semanticSearching ? (
                <ActivityIndicator size="small" color={colors.accent} />
              ) : searchInputDraft.length > 0 ? (
                <Pressable onPress={() => commitSearchQuery('', true)} hitSlop={8}>
                  <Feather name="x" size={16} color={colors.textTertiary} />
                </Pressable>
              ) : null}
            </View>
          ) : null}

          {/* Match counter & next/prev stepper (#44) */}
          {isSearchActive && visibleSegments.length > 0 ? (
            <View style={styles.matchStepperRow}>
              <Text style={styles.matchCountText} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
                {activeSearchMatchIdx + 1} of {visibleSegments.length}
              </Text>
              <View style={styles.matchArrows}>
                <Pressable
                  onPress={() => stepSearchMatch(-1)}
                  hitSlop={8}
                  style={({ pressed }) => [styles.matchArrowBtn, pressed && styles.pressed]}
                  accessibilityRole="button"
                  accessibilityLabel="Previous match"
                >
                  <Feather name="arrow-up" size={14} color={colors.textPrimary} />
                </Pressable>
                <Pressable
                  onPress={() => stepSearchMatch(1)}
                  hitSlop={8}
                  style={({ pressed }) => [styles.matchArrowBtn, pressed && styles.pressed]}
                  accessibilityRole="button"
                  accessibilityLabel="Next match"
                >
                  <Feather name="arrow-down" size={14} color={colors.textPrimary} />
                </Pressable>
              </View>
            </View>
          ) : null}

          {/* Recent searches when query empty (#19) */}
          {searchVisible && searchInputDraft.trim().length === 0 && recentSearches.length > 0 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.filterPillsRow}
            >
              {recentSearches.map((q) => (
                <Pressable
                  key={q}
                  onPress={() => {
                    hapticSelection();
                    commitSearchQuery(q, true);
                  }}
                  style={styles.recentChip}
                  accessibilityRole="button"
                >
                  <Feather name="clock" size={11} color={colors.textTertiary} />
                  <Text style={styles.recentChipText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
                    {q}
                  </Text>
                </Pressable>
              ))}
              <Pressable
                onPress={() => {
                  setRecentSearches([]);
                  void setJsonUiPref(PREF_RECENT_SEARCHES, []);
                }}
                style={styles.recentClearBtn}
                accessibilityRole="button"
              >
                <Text style={styles.recentClearText}>Clear</Text>
              </Pressable>
            </ScrollView>
          ) : null}

          {/* Journal scope toggle */}
          {searchVisible && hasSideJournals ? (
            <View style={styles.scopeRow}>
              <Pressable
                onPress={() => setSearchScope('current')}
                style={[styles.filterPill, searchScope === 'current' && styles.filterPillActive]}
                accessibilityRole="button"
                accessibilityState={{ selected: searchScope === 'current' }}
              >
                <Text
                  style={[
                    styles.filterPillText,
                    searchScope === 'current' && styles.filterPillTextActive,
                  ]}
                  maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                >
                  This journal
                </Text>
              </Pressable>
              <Pressable
                onPress={() => setSearchScope('all')}
                style={[styles.filterPill, searchScope === 'all' && styles.filterPillActive]}
                accessibilityRole="button"
                accessibilityState={{ selected: searchScope === 'all' }}
              >
                <Text
                  style={[
                    styles.filterPillText,
                    searchScope === 'all' && styles.filterPillTextActive,
                  ]}
                  maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                >
                  All journals
                </Text>
              </Pressable>
              {searchScope === 'all' && archivedJournalIds.size > 0 ? (
                <Pressable
                  onPress={() => setIncludeArchivedInSearch((v) => !v)}
                  style={[styles.filterPill, includeArchivedInSearch && styles.filterPillActive]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: includeArchivedInSearch }}
                >
                  <Text
                    style={[
                      styles.filterPillText,
                      includeArchivedInSearch && styles.filterPillTextActive,
                    ]}
                    maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                  >
                    Include archived
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}

          {/* Quick filter chips for ALL users (#19, #42) */}
          {searchVisible ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.filterPillsRow}
            >
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'starred', label: 'Starred' },
                  { id: 'text', label: 'Writing' },
                  { id: 'photo', label: 'Has photo' },
                  { id: 'voice', label: 'Has voice' },
                  { id: 'video', label: 'Videos' },
                  { id: 'week', label: 'This week' },
                  { id: 'echoes', label: 'Has echoes' },
                ] as Array<{ id: DiaryFilter; label: string }>
              ).map((f) => (
                <Pressable
                  key={f.id}
                  onPress={() => {
                    hapticSelection();
                    setActiveFilter(f.id);
                  }}
                  style={({ pressed }) => [
                    styles.filterPill,
                    activeFilter === f.id && styles.filterPillActive,
                    pressed && styles.pressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: activeFilter === f.id }}
                >
                  <Text
                    style={[
                      styles.filterPillText,
                      activeFilter === f.id && styles.filterPillTextActive,
                    ]}
                    maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                  >
                    {f.label}
                  </Text>
                </Pressable>
              ))}
              <Pressable
                onPress={() => {
                  setMemoriesInitialTab('people');
                  setMemoriesSheetOpen(true);
                }}
                style={({ pressed }) => [styles.filterPill, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel="Filter by person"
              >
                <Text style={styles.filterPillText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
                  People ▾
                </Text>
              </Pressable>
              {existingTags.slice(0, 6).map((tag) => (
                <Pressable
                  key={`tag-${tag}`}
                  onPress={() => {
                    hapticSelection();
                    setActiveTagFilter((cur) => (cur === tag ? null : tag));
                  }}
                  style={[
                    styles.filterPill,
                    activeTagFilter === tag && styles.filterPillActive,
                  ]}
                  accessibilityRole="button"
                >
                  <Text
                    style={[
                      styles.filterPillText,
                      activeTagFilter === tag && styles.filterPillTextActive,
                    ]}
                    maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                  >
                    #{tag}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          ) : null}

          {/* Date range filter chips (#45) */}
          {searchVisible ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.filterPillsRow}
            >
              {(
                [
                  { id: 'any', label: 'Any time' },
                  { id: '7d', label: 'Last 7d' },
                  { id: '30d', label: 'Last 30d' },
                  { id: 'year', label: 'This year' },
                  { id: 'custom', label: 'Custom…' },
                ] as Array<{ id: DateRangeFilter; label: string }>
              ).map((dr) => (
                <Pressable
                  key={dr.id}
                  onPress={() => {
                    hapticSelection();
                    setDateRangeFilter(dr.id);
                  }}
                  style={[
                    styles.dateRangeChip,
                    dateRangeFilter === dr.id && styles.dateRangeChipActive,
                  ]}
                  accessibilityRole="button"
                >
                  <Text
                    style={[
                      styles.dateRangeChipText,
                      dateRangeFilter === dr.id && styles.dateRangeChipTextActive,
                    ]}
                    maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                  >
                    {dr.label}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          ) : null}

          {searchVisible && dateRangeFilter === 'custom' ? (
            <View style={styles.customRangeRow}>
              <TextInput
                value={customFromDate}
                onChangeText={setCustomFromDate}
                placeholder="From YYYY-MM-DD"
                placeholderTextColor={colors.placeholder}
                style={styles.customRangeInput}
                autoCapitalize="none"
              />
              <Text style={styles.customRangeSep}>–</Text>
              <TextInput
                value={customToDate}
                onChangeText={setCustomToDate}
                placeholder="To YYYY-MM-DD"
                placeholderTextColor={colors.placeholder}
                style={styles.customRangeInput}
                autoCapitalize="none"
              />
            </View>
          ) : null}

          {activeTagFilter ? (
            <View style={styles.activePersonBanner}>
              <Feather name="hash" size={13} color={colors.accent} />
              <Text style={styles.activePersonText}>Filtered by #{activeTagFilter}</Text>
              <Pressable onPress={() => setActiveTagFilter(null)} hitSlop={10}>
                <Feather name="x" size={15} color={colors.textSecondary} />
              </Pressable>
            </View>
          ) : null}

          {filterPerson ? (
            <View style={styles.activePersonBanner}>
              <Feather name="user" size={13} color={colors.accent} />
              <Text style={styles.activePersonText}>
                Showing memories with {filterPerson.name}
              </Text>
              <Pressable
                onPress={() => setFilterPerson(null)}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel="Clear person filter"
              >
                <Feather name="x" size={15} color={colors.textSecondary} />
              </Pressable>
            </View>
          ) : null}
        </View>
      ) : null}

      {/* ── Quiet Binder Index OR Focused Page Header + Canvas ─────── */}
      {showingBinderIndex && activeJournal ? (
        <BinderIndexView
          journal={activeJournal}
          sections={activeJournalSections}
          pages={activeJournalPages}
          segments={allActiveJournalSegments}
          isArchived={isActiveJournalArchived}
          onOpenPage={(pid) => {
            blur();
            setActivePage(pid);
          }}
          onCreatePage={handleCreateAndOpenBinderPage}
          onCreateSection={async (name, parentSectionId) => {
            await createSection(activeJournal.id, name, parentSectionId);
          }}
          onRenameSection={renameSection}
          onDeleteSection={deleteSection}
          onMovePageToSection={movePageToSection}
          onRequestMovePageToJournal={(pid) => {
            setMovingPageIds([pid]);
            setMoveSheetOpen(true);
          }}
          onRequestMovePagesToJournal={(pids) => {
            setMovingPageIds(pids);
            setMoveSheetOpen(true);
          }}
          onBatchMovePagesToSection={async (pids, secId) => {
            for (const pid of pids) {
              await movePageToSection(pid, secId);
            }
          }}
          onTogglePinPage={togglePagePin}
          onDuplicatePage={async (pid) => {
            const copy = await duplicatePage(pid);
            if (copy) showToast({ message: `Duplicated "${copy.title}"` });
            return copy;
          }}
          onExportPage={(page) => {
            const pageSegs = allActiveJournalSegments.filter(
              (s) => getSegmentPageId(s) === page.id && isTextSegment(s)
            );
            setExportTarget({
              title: page.title || 'Untitled page',
              subtitle: activeJournal.name,
              bodyText: pageSegs.map((s) => s.text ?? '').join('\n\n'),
            });
          }}
          onSoftDeletePages={handleSoftDeleteBinderPages}
          onDeletePage={deletePage}
        />
      ) : (
        <>
          {!zenMode && isBinderJournal && activePage && !isCrossJournalSearch ? (
            <View style={styles.binderPageBar}>
              <View style={styles.binderPageNavRow}>
                <Pressable
                  onPress={() => {
                    persistCurrentScrollPosition();
                    flushAllDrafts();
                    Keyboard.dismiss();
                    blur();
                    setSelectedIds(new Set());
                    setActivePage(null);
                  }}
                  hitSlop={8}
                  style={({ pressed }) => [styles.binderBackBtn, pressed && styles.pressed]}
                  accessibilityRole="button"
                  accessibilityLabel="Back to binder index"
                >
                  <Feather name="chevron-left" size={16} color={colors.accent} />
                  <Text style={styles.binderBackText} numberOfLines={1}>
                    {activePageSection?.name ?? activeJournal?.name ?? 'Binder'}
                  </Text>
                </Pressable>
                {!isActiveJournalArchived ? (
                  <View style={styles.binderNavActions}>
                    <Pressable
                      onPress={() => {
                        hapticSelection();
                        void togglePagePin(activePage.id);
                      }}
                      hitSlop={8}
                      style={({ pressed }) => [styles.binderNavAction, pressed && styles.pressed]}
                      accessibilityRole="button"
                      accessibilityLabel={activePage.pinned ? 'Unpin page' : 'Pin page'}
                    >
                      <Feather
                        name="bookmark"
                        size={14}
                        color={activePage.pinned ? colors.resonance : colors.textSecondary}
                      />
                    </Pressable>
                    <Pressable
                      onPress={() => {
                        flushAllDrafts();
                        const pageSegs = activeJournalSegments.filter(isTextSegment);
                        setExportTarget({
                          title: activePage.title || 'Untitled page',
                          subtitle: activeJournal?.name,
                          bodyText: pageSegs.map((s) => s.text ?? '').join('\n\n'),
                        });
                      }}
                      hitSlop={8}
                      style={({ pressed }) => [styles.binderNavAction, pressed && styles.pressed]}
                      accessibilityRole="button"
                      accessibilityLabel="Export page"
                    >
                      <Feather name="share" size={14} color={colors.textSecondary} />
                    </Pressable>
                    <Pressable
                      onPress={() => {
                        blur();
                        setMovingPageIds([activePage.id]);
                        setMoveSheetOpen(true);
                      }}
                      hitSlop={8}
                      style={({ pressed }) => [styles.binderNavAction, pressed && styles.pressed]}
                      accessibilityRole="button"
                      accessibilityLabel="Move page to another journal"
                    >
                      <Feather name="corner-up-right" size={14} color={colors.textSecondary} />
                      <Text style={styles.binderNavActionText}>Move</Text>
                    </Pressable>
                  </View>
                ) : null}
              </View>
              <TextInput
                value={pageTitleDraft}
                onFocus={() => {
                  flushAllDrafts();
                  cancelPendingCaretScroll();
                  setEditorFocusedSessionId(null);
                  setAutocompleteToken(null);
                  blur();
                }}
                onChangeText={setPageTitleDraft}
                onBlur={() => {
                  const trimmed = pageTitleDraft.trim() || 'Untitled page';
                  if (trimmed !== activePage.title) {
                    void renamePage(activePage.id, trimmed);
                  }
                }}
                onSubmitEditing={() => {
                  const trimmed = pageTitleDraft.trim() || 'Untitled page';
                  if (trimmed !== activePage.title) {
                    void renamePage(activePage.id, trimmed);
                  }
                }}
                editable={!isActiveJournalArchived}
                placeholder="Page title…"
                placeholderTextColor={colors.placeholder}
                style={styles.binderPageTitleInput}
                returnKeyType="done"
                maxLength={80}
              />
            </View>
          ) : null}

          {(() => {
            const footerMinHeight =
              items.length <= 4
                ? Math.max(280, listHeight > 0 ? listHeight - 140 : 380)
                : 200;
            const footerBottomPad = 124;
            const canDirectEdit =
              !selectionMode && !isCrossJournalSearch && !isActiveJournalArchived;

            // Single O(N) pass for same-day counts & first-segment-by-date lookup
            const dayCounts = new Map<string, number>();
            const firstSegByDate = new Map<string, JournalSegment>();
            for (const s of windowedSegments) {
              if (!s.parent_date) continue;
              dayCounts.set(s.parent_date, (dayCounts.get(s.parent_date) ?? 0) + 1);
              if (!firstSegByDate.has(s.parent_date)) {
                firstSegByDate.set(s.parent_date, s);
              }
            }

            const handleScrollListener = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
              markUserInteraction();
              const y = e.nativeEvent.contentOffset.y;
              const contentH = e.nativeEvent.contentSize.height;
              const vpH = e.nativeEvent.layoutMeasurement.height;
              scrollOffsetRef.current = y;
              contentHeightRef.current = contentH;
              if (vpH > 0) viewportHeightRef.current = vpH;

              // O(log D) binary search over sorted dividers -> updates isolated chrome store only
              if (!omitDateDividers) {
                const divs = sortedDividersRef.current;
                let activeIdx = -1;
                if (y > 36 && divs.length > 0) {
                  const target = y + 18;
                  let lo = 0;
                  let hi = divs.length - 1;
                  while (lo <= hi) {
                    const mid = (lo + hi) >> 1;
                    if (divs[mid].y <= target) {
                      activeIdx = mid;
                      lo = mid + 1;
                    } else {
                      hi = mid - 1;
                    }
                  }
                }
                const currDiv = activeIdx >= 0 ? divs[activeIdx] : null;
                const nextDiv =
                  activeIdx >= 0 && activeIdx + 1 < divs.length
                    ? divs[activeIdx + 1]
                    : null;
                const candidate = currDiv ? currDiv.date : null;
                useJournalChromeStore.getState().updatePinned({
                  pinnedDate: candidate,
                  nextPinnedDate: nextDiv ? nextDiv.date : null,
                  nextDividerY: nextDiv ? nextDiv.y : null,
                  pinnedSummary: candidate
                    ? (dayMediaSummaryByDate.get(candidate) ?? null)
                    : null,
                });
              }

              // Floating "↓ Today" pill (#2) with separate show/hide hysteresis thresholds
              if (!isBinderJournal && !isSearchActive && vpH > 0) {
                const distFromBottom = contentH - (y + vpH);
                const showThreshold = Math.max(260, vpH * 0.9);
                const hideThreshold = Math.max(160, vpH * 0.6);
                let nextShow = todayPillShownRef.current;
                if (!nextShow && distFromBottom > showThreshold) nextShow = true;
                else if (nextShow && distFromBottom < hideThreshold) nextShow = false;
                if (nextShow !== todayPillShownRef.current) {
                  todayPillShownRef.current = nextShow;
                  useJournalChromeStore.getState().setShowJumpToToday(nextShow);
                }
              } else if (todayPillShownRef.current) {
                todayPillShownRef.current = false;
                useJournalChromeStore.getState().setShowJumpToToday(false);
              }

              // Bidirectional bounded viewport windowing
              updateViewportSliceForScroll(y, vpH);
            };

            const onNativeScroll = Animated.event(
              [{ nativeEvent: { contentOffset: { y: scrollYAnim } } }],
              { useNativeDriver: true, listener: handleScrollListener }
            );

            // Compute bounded window [winStart, winEnd] keeping active editor,
            // autoFocus target, and pending jump target always mounted.
            const totalItems = items.length;
            const shouldWindow = totalItems > STREAM_WINDOW_STEP + JOURNAL_WINDOW_OVERSCAN * 2;
            let winStart = shouldWindow ? Math.max(0, Math.min(vpSlice.start, totalItems)) : 0;
            let winEnd = shouldWindow ? Math.max(winStart, Math.min(vpSlice.end, totalItems)) : totalItems;
            if (shouldWindow) {
              const pinnedIds = [activeSegmentId, autoFocusSegmentId, pendingScrollSegmentId].filter(
                (v): v is string => Boolean(v)
              );
              for (const pid of pinnedIds) {
                const pIdx = items.findIndex((it) => it.kind === 'segment' && it.segment.id === pid);
                if (pIdx >= 0) {
                  if (pIdx < winStart) winStart = Math.max(0, pIdx - 2);
                  if (pIdx >= winEnd) winEnd = Math.min(totalItems, pIdx + 3);
                }
              }
              // Avoid splitting a consecutive photo collage across window edges.
              while (winStart > 0) {
                const prev = items[winStart - 1];
                const curr = items[winStart];
                if (
                  prev?.kind === 'segment' &&
                  curr?.kind === 'segment' &&
                  prev.segment.segment_type === 'photo' &&
                  curr.segment.segment_type === 'photo' &&
                  prev.segment.parent_date === curr.segment.parent_date
                ) {
                  winStart -= 1;
                } else {
                  break;
                }
              }
              while (winEnd < totalItems) {
                const last = items[winEnd - 1];
                const next = items[winEnd];
                if (
                  last?.kind === 'segment' &&
                  next?.kind === 'segment' &&
                  last.segment.segment_type === 'photo' &&
                  next.segment.segment_type === 'photo' &&
                  last.segment.parent_date === next.segment.parent_date
                ) {
                  winEnd += 1;
                } else {
                  break;
                }
              }
            }
            const estimateListItemHeight = (it: ListItem): number =>
              it.kind === 'segment'
                ? (itemHeightRef.current.get(it.segment.id) ?? ESTIMATED_ITEM_HEIGHT)
                : it.kind === 'date_divider'
                  ? 44
                  : 88;
            let topSpacerHeight = 0;
            let bottomSpacerHeight = 0;
            if (shouldWindow) {
              for (let i = 0; i < winStart; i++) topSpacerHeight += estimateListItemHeight(items[i]);
              for (let i = winEnd; i < totalItems; i++) bottomSpacerHeight += estimateListItemHeight(items[i]);
            }
            const renderedItems = shouldWindow ? items.slice(winStart, winEnd) : items;

            return (
              <View
                style={styles.listFlex}
                onLayout={(e) => {
                  const h = Math.round(e.nativeEvent.layout.height);
                  if (h > 0) {
                    viewportHeightRef.current = h;
                    if (Math.abs(h - listHeight) > 4) {
                      setListHeight(h);
                    }
                  }
                }}
              >
                {/* ── Quiet Saved pulse (#28) — isolated leaf component ── */}
                <JournalSaveBadge />

                {/* ── Sticky Pinned Day Header (#1, #17, #50) ────────── */}
                <JournalPinnedHeader
                  visible={!omitDateDividers && !zenMode}
                  scrollYAnim={scrollYAnim}
                  formatDateLabel={formatDateLabel}
                  onPressCalendar={() => setCalendarOpen(true)}
                />

                <Animated.ScrollView
                  ref={scrollViewRef as never}
                  style={styles.listFlex}
                  contentContainerStyle={[
                    styles.listContent,
                    zenMode && { paddingTop: Math.max(spacing.xl, insets.top + 48) },
                  ]}
                  keyboardShouldPersistTaps="handled"
                  keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'none'}
                  scrollEventThrottle={16}
                  onScroll={onNativeScroll}
                  onScrollBeginDrag={() => {
                    cancelPendingCaretScroll();
                    cancelPendingJump();
                    cancelPendingAnchorRestore();
                    closeActiveSwipeableRow();
                  }}
                  onScrollEndDrag={persistCurrentScrollPosition}
                  onMomentumScrollEnd={persistCurrentScrollPosition}
                  onContentSizeChange={(_w, h) => {
                    contentHeightRef.current = h;
                    if (preExpandRef.current) {
                      const delta = h - preExpandRef.current.contentH;
                      const nextY = Math.max(0, preExpandRef.current.scrollY + delta);
                      preExpandRef.current = null;
                      if (delta > 0) {
                        scrollViewRef.current?.scrollTo({ y: nextY, animated: false });
                      }
                    }
                  }}
                  refreshControl={
                    !isBinderJournal ? (
                      <RefreshControl
                        refreshing={refreshingStream}
                        onRefresh={handlePullRefresh}
                        tintColor={colors.accent}
                        colors={[colors.accent]}
                      />
                    ) : undefined
                  }
                  showsVerticalScrollIndicator
                >
                  {hiddenEarlierCount > 0 ? (
                    <View style={styles.loadEarlierWrap}>
                      <Pressable
                        onPress={() => {
                          preExpandRef.current = {
                            scrollY: scrollOffsetRef.current,
                            contentH: contentHeightRef.current,
                          };
                          setStreamWindowCount((c) => c + STREAM_WINDOW_STEP);
                        }}
                        style={({ pressed }) => [
                          styles.loadEarlierBtn,
                          pressed && styles.pressed,
                        ]}
                        accessibilityRole="button"
                        accessibilityLabel={`Show earlier entries, ${hiddenEarlierCount} more`}
                      >
                        <Feather name="chevron-up" size={15} color={colors.accent} />
                        <Text style={styles.loadEarlierText}>
                          Show earlier entries ({hiddenEarlierCount} more)
                        </Text>
                      </Pressable>
                    </View>
                  ) : null}

                  {/* ── On This Day Banner (#41) ────────────────────── */}
                  {showOnThisDayBanner ? (() => {
                    const first = onThisDaySegs[0];
                    const yr = Number(first.parent_date?.slice(0, 4)) || 0;
                    const yearsAgo = Math.max(1, (Number(todayDate.slice(0, 4)) || yr) - yr);
                    return (
                      <View style={styles.otdWrap}>
                        <Pressable
                          onPress={() => {
                            hapticSelection();
                            setPendingScrollSegmentId(first.id);
                          }}
                          style={({ pressed }) => [styles.otdCard, pressed && styles.pressed]}
                          accessibilityRole="button"
                        >
                          <View style={styles.otdHeader}>
                            <Text style={styles.otdLabel} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
                              On This Day · {yearsAgo} {yearsAgo === 1 ? 'year' : 'years'} ago
                            </Text>
                            <Pressable
                              onPress={(e) => {
                                e.stopPropagation();
                                setOtdDismissedDate(todayDate);
                                void setUiPref(PREF_OTD_DISMISSED, todayDate);
                              }}
                              hitSlop={10}
                              accessibilityRole="button"
                              accessibilityLabel="Dismiss memory banner"
                            >
                              <Feather name="x" size={14} color={colors.textTertiary} />
                            </Pressable>
                          </View>
                          <Text style={styles.otdSnippet} numberOfLines={2}>
                            {first.text}
                          </Text>
                        </Pressable>
                      </View>
                    );
                  })() : null}

                  {/* ── Empty search results state (#100) ───────────── */}
                  {isSearchActive && visibleSegments.length === 0 ? (
                    <EmptyState
                      icon={<Feather name="search" size={22} color={colors.accent} />}
                      title="No matching entries"
                      subtitle="Try a different keyword or clear your active filters."
                      primaryActionLabel="Clear filters"
                      onPrimaryAction={clearAllSearchFilters}
                    />
                  ) : null}

                  {topSpacerHeight > 0 ? <View style={{ height: topSpacerHeight }} /> : null}

                  {renderedItems.map((item, localIdx) => {
                    const index = winStart + localIdx;
                    if (item.kind === 'date_divider') {
                      const firstSegOfDay = firstSegByDate.get(item.parentDate);
                      const summaryBadge = dayMediaSummaryByDate.get(item.parentDate);
                      return (
                        <View
                          key={`dd-${item.parentDate}`}
                          onLayout={(e) => {
                            const y = e.nativeEvent.layout.y;
                            const prev = dateDividerYRef.current.get(item.parentDate);
                            if (prev === undefined || Math.abs(prev - y) >= 1) {
                              dateDividerYRef.current.set(item.parentDate, y);
                              rebuildSortedDividers();
                            }
                          }}
                        >
                          <Pressable
                            onPress={() => {
                              if (selectionMode) return;
                              hapticSelection();
                              setCalendarOpen(true);
                            }}
                            onLongPress={
                              firstSegOfDay && !selectionMode && !isCrossJournalSearch
                                ? () => enterSelectionMode(firstSegOfDay.id)
                                : undefined
                            }
                            delayLongPress={450}
                            style={styles.rowHorizontalPad}
                          >
                            <DateDivider
                              label={item.label}
                              summary={summaryBadge}
                              styles={styles}
                            />
                          </Pressable>
                        </View>
                      );
                    }

                    if (item.kind === 'verse_day') {
                      return (
                        <View
                          key={`vod-${item.parentDate}`}
                          style={styles.rowHorizontalPad}
                        >
                          <VerseOfDayCard
                            reference={item.ref}
                            text={item.text}
                            styles={styles}
                          />
                        </View>
                      );
                    }

                    const seg = item.segment;
                    const isSelected = selectedIds.has(seg.id);
                    const segJournalId = getSegmentJournalId(seg);
                    const provenanceLabel = isCrossJournalSearch
                      ? journalNameById.get(segJournalId) ?? 'Main Journal'
                      : null;
                    const sameDayCount = seg.parent_date ? (dayCounts.get(seg.parent_date) ?? 1) : 1;

                    const wrapProvenance = (content: ReactElement): ReactElement => {
                      if (!provenanceLabel) return content;
                      return (
                        <View style={styles.provenanceWrap}>
                          <Pressable
                            onPress={() => handleJumpToSearchHit(seg)}
                            hitSlop={6}
                            style={[
                              styles.provenanceHit,
                              selectionMode && { paddingHorizontal: 0 },
                            ]}
                            accessibilityRole="button"
                            accessibilityLabel={`Open in ${provenanceLabel}`}
                          >
                            <Text style={styles.provenanceText}>in {provenanceLabel}</Text>
                          </Pressable>
                          {content}
                        </View>
                      );
                    };

                    const wrapSelectable = (content: ReactElement): ReactElement => {
                      const withProv = wrapProvenance(content);
                      if (!selectionMode) return withProv;
                      const showReorder = isBinderJournal || sameDayCount > 1;
                      return (
                        <View style={styles.selectableRow}>
                          <Pressable
                            onPress={() => toggleSelectSegment(seg.id)}
                            hitSlop={10}
                            style={styles.checkHit}
                            accessibilityRole="checkbox"
                            accessibilityState={{ checked: isSelected }}
                          >
                            <View
                              style={[
                                styles.checkCircle,
                                isSelected && styles.checkCircleSelected,
                              ]}
                            >
                              {isSelected ? (
                                <Feather name="check" size={12} color={colors.surface} />
                              ) : null}
                            </View>
                          </Pressable>
                          <View style={styles.selectableContent}>{withProv}</View>
                          {showReorder ? (
                            <View style={styles.reorderCol}>
                              <Pressable
                                onPress={() => {
                                  hapticSelection();
                                  moveSegmentWithinGroup(seg.id, 'up');
                                }}
                                hitSlop={6}
                                style={styles.reorderTinyBtn}
                                accessibilityRole="button"
                                accessibilityLabel="Move entry up"
                              >
                                <Feather name="chevron-up" size={14} color={colors.textTertiary} />
                              </Pressable>
                              <Pressable
                                onPress={() => {
                                  hapticSelection();
                                  moveSegmentWithinGroup(seg.id, 'down');
                                }}
                                hitSlop={6}
                                style={styles.reorderTinyBtn}
                                accessibilityRole="button"
                                accessibilityLabel="Move entry down"
                              >
                                <Feather name="chevron-down" size={14} color={colors.textTertiary} />
                              </Pressable>
                            </View>
                          ) : null}
                        </View>
                      );
                    };

                    if (isMediaSegment(seg)) {
                      const mediaItem = mediaBySegmentId[seg.id];
                      if (!mediaItem) return null;

                      // Multi-photo collage (#85): group >=2 consecutive photo segments on the same day
                      if (!selectionMode && !isCrossJournalSearch && seg.segment_type === 'photo') {
                        const prevEntry = index > 0 ? items[index - 1] : null;
                        const prevIsSameDayPhoto =
                          prevEntry?.kind === 'segment' &&
                          isMediaSegment(prevEntry.segment) &&
                          prevEntry.segment.segment_type === 'photo' &&
                          prevEntry.segment.parent_date === seg.parent_date &&
                          Boolean(mediaBySegmentId[prevEntry.segment.id]);
                        if (prevIsSameDayPhoto) {
                          return null;
                        }
                        const run: Array<{ seg: JournalSegment; media: DiaryMediaItem }> = [
                          { seg, media: mediaItem },
                        ];
                        for (let j = index + 1; j < items.length; j++) {
                          const nxt = items[j];
                          if (
                            nxt.kind === 'segment' &&
                            isMediaSegment(nxt.segment) &&
                            nxt.segment.segment_type === 'photo' &&
                            nxt.segment.parent_date === seg.parent_date &&
                            mediaBySegmentId[nxt.segment.id]
                          ) {
                            run.push({ seg: nxt.segment, media: mediaBySegmentId[nxt.segment.id] });
                          } else {
                            break;
                          }
                        }
                        if (run.length >= 2) {
                          const cols = run.length === 2 || run.length === 4 ? 2 : 3;
                          const rowCount = Math.ceil(run.length / cols);
                          const rows = Array.from({ length: rowCount }, (_, r) =>
                            run.slice(r * cols, (r + 1) * cols)
                          );
                          const captionSnippet = run.find((r) => r.media.caption?.trim())?.media.caption?.trim();
                          const ocrSnippet = run.find((r) => r.media.ocrText?.trim())?.media.ocrText?.trim();
                          return (
                            <View
                              key={`collage-${seg.id}`}
                              style={[
                                styles.segmentSpacer,
                                styles.rowHorizontalPad,
                                run.some((r) => r.seg.id === flashSegmentId) && styles.segmentFlash,
                              ]}
                              onLayout={(e) => {
                                const y = e.nativeEvent.layout.y;
                                const h = e.nativeEvent.layout.height;
                                for (const entry of run) {
                                  itemYRef.current.set(entry.seg.id, y);
                                  if (h > 0) itemHeightRef.current.set(entry.seg.id, h);
                                }
                              }}
                            >
                              <View style={styles.collageCard}>
                                <View style={styles.collageGrid}>
                                  {rows.map((rowItems, rowIdx) => (
                                    <View key={`collage-row-${seg.id}-${rowIdx}`} style={styles.collageRow}>
                                      {rowItems.map(({ seg: pSeg, media: pMedia }) => (
                                        <Pressable
                                          key={pMedia.id}
                                          onPress={() => handleOpenPhotoGallery(pMedia)}
                                          onLongPress={() => enterSelectionMode(pSeg.id)}
                                          delayLongPress={240}
                                          style={({ pressed }) => [
                                            styles.collageTile,
                                            pressed && styles.pressed,
                                          ]}
                                          accessibilityRole="button"
                                          accessibilityLabel="Open photo in gallery"
                                        >
                                          <Image
                                            source={{ uri: pMedia.localUri }}
                                            style={styles.collageImage}
                                            resizeMode="cover"
                                          />
                                        </Pressable>
                                      ))}
                                      {Array.from({ length: cols - rowItems.length }, (_, spIdx) => (
                                        <View
                                          key={`collage-spacer-${seg.id}-${rowIdx}-${spIdx}`}
                                          style={styles.collageSpacer}
                                        />
                                      ))}
                                    </View>
                                  ))}
                                </View>
                                <View style={styles.collageFooter}>
                                  <Text
                                    style={styles.collageMeta}
                                    numberOfLines={1}
                                    maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                                  >
                                    {run.length} photos
                                    {captionSnippet ? ` · ${captionSnippet}` : ''}
                                  </Text>
                                  {ocrSnippet ? (
                                    <Pressable
                                      onPress={() => {
                                        hapticLight();
                                        void copyTextToClipboard(ocrSnippet).then((ok) => {
                                          showToast({
                                            message: ok ? 'OCR text copied' : 'Could not copy text',
                                            tone: ok ? 'success' : 'warning',
                                          });
                                        });
                                      }}
                                      hitSlop={6}
                                      style={styles.collageOcrPill}
                                      accessibilityRole="button"
                                    >
                                      <Feather name="copy" size={11} color={colors.accent} />
                                      <Text
                                        style={styles.collageOcrText}
                                        maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                                      >
                                        Copy OCR
                                      </Text>
                                    </Pressable>
                                  ) : null}
                                </View>
                              </View>
                            </View>
                          );
                        }
                      }

                      return (
                        <View
                          key={`seg-${seg.id}`}
                          style={[
                            styles.segmentSpacer,
                            flashSegmentId === seg.id && styles.segmentFlash,
                          ]}
                          onLayout={(e) => {
                            itemYRef.current.set(seg.id, e.nativeEvent.layout.y);
                          }}
                        >
                          {wrapSelectable(
                            <View style={selectionMode ? undefined : styles.rowHorizontalPad}>
                              <DiaryMediaCard
                                item={mediaItem}
                                onSelectPerson={(p) => {
                                  setFilterPerson(p);
                                  setSearchVisible(true);
                                }}
                                onTriggerEchoes={(txt) =>
                                  void handleTriggerEchoes(txt, {
                                    segmentId: seg.id,
                                    segmentType: mediaItem.kind,
                                  })
                                }
                                onOpenPhotoGallery={handleOpenPhotoGallery}
                                onInsertTextBelow={(txt) =>
                                  handleInsertTextBelowSegment(seg.id, txt)
                                }
                                onLongPress={() => enterSelectionMode(seg.id)}
                                selectionMode={selectionMode}
                                onToggleSelect={() => toggleSelectSegment(seg.id)}
                              />
                            </View>
                          )}
                        </View>
                      );
                    }

                    if (!isTextSegment(seg)) return null;

                    const isEditingThis =
                      canDirectEdit &&
                      (activeSegmentId === seg.id ||
                        autoFocusSegmentId === seg.id ||
                        (seg.text ?? '').trim().length === 0);

                    if (isEditingThis) {
                      return (
                        <View
                          key={`seg-${seg.id}`}
                          style={[
                            styles.segmentSpacer,
                            flashSegmentId === seg.id && styles.segmentFlash,
                          ]}
                          onLayout={(e) => {
                            itemYRef.current.set(seg.id, e.nativeEvent.layout.y);
                          }}
                        >
                          <JournalTextBlock
                            segment={seg}
                            fontSize={readingStyle.fontSize ?? 18}
                            lineHeight={readingStyle.lineHeight ?? 28}
                            colors={colors}
                            showPlaceholder={!showEmptyPrompt}
                            shouldAutoFocus={autoFocusSegmentId === seg.id}
                            initialCursorPos={
                              activeSegmentId === seg.id ? initialCursorPosition : null
                            }
                            focusSessionId={focusSessionId}
                            smartTypography={smartTypography}
                            onAutoFocusConsumed={handleAutoFocusConsumed}
                            registerHandle={registerInputHandle}
                            onSyncText={handleChangeText}
                            onFocusSegment={(id, sid) => {
                              const st = useFocusStore.getState();
                              if (st.activeSegmentId !== id) {
                                focusSegment(id, undefined);
                                setEditorFocusedSessionId(useFocusStore.getState().focusSessionId);
                              } else {
                                setEditorFocusedSessionId(sid ?? st.focusSessionId);
                              }
                            }}
                            onBlurSegment={(_id, sid) => {
                              const currentSid = useFocusStore.getState().focusSessionId;
                              if (sid !== undefined && sid !== currentSid) return;
                              cancelPendingCaretScroll();
                              setEditorFocusedSessionId(null);
                              setAutocompleteToken(null);
                              blur(sid);
                            }}
                            onBackspaceAtStart={(id) => handleBackspace(id, 0)}
                            onCaretPositionY={handleCaretPositionY}
                            onAutocompleteChange={(id, token) => {
                              if (useFocusStore.getState().activeSegmentId === id) {
                                setAutocompleteToken(token);
                              }
                            }}
                            onUndoStateChange={(id, st) => {
                              if (useFocusStore.getState().activeSegmentId === id) {
                                setActiveUndoState(st);
                              }
                            }}
                            onFirstLineCommit={handleBinderFirstLineCommit}
                          />
                        </View>
                      );
                    }

                    // Focus-gated at-rest rich renderer with swipe actions (#20, #31–#33, #39)
                    return (
                      <JournalRichTextRow
                        key={`seg-${seg.id}`}
                        segment={seg}
                        fontSize={readingStyle.fontSize ?? 18}
                        lineHeight={readingStyle.lineHeight ?? 28}
                        colors={colors}
                        showTimestamp={!isBinderJournal && sameDayCount > 1}
                        showWordCount={showWordCount}
                        collapseLong={collapseLongEntries}
                        isToday={seg.parent_date === todayDate}
                        highlightQuery={searchQuery.trim() || undefined}
                        isActiveSearchMatch={activeSearchMatchId === seg.id}
                        canDirectEdit={canDirectEdit}
                        isSelected={isSelected}
                        selectionMode={selectionMode}
                        showReorder={isBinderJournal || sameDayCount > 1}
                        provenanceLabel={provenanceLabel}
                        isFlashing={flashSegmentId === seg.id}
                        styles={styles}
                        onLayoutItem={handleLayoutSegmentItem}
                        onPressEdit={handleRowPressEdit}
                        onLongPressMenu={handleRowLongPressMenu}
                        onToggleCheckbox={handleToggleCheckbox}
                        onPressScriptureRef={handleRowPressScriptureRef}
                        onPressTag={handleRowPressTag}
                        onPressMention={handleRowPressMention}
                        onToggleStar={handleRowToggleStar}
                        onRequestMove={handleRowRequestMove}
                        onRequestDelete={handleRowRequestDelete}
                        onToggleSelect={handleRowToggleSelect}
                        onMoveOrder={handleRowMoveOrder}
                        onJumpProvenance={handleRowJumpProvenance}
                      />
                    );
                  })}

                  {bottomSpacerHeight > 0 ? <View style={{ height: bottomSpacerHeight }} /> : null}

                  {hiddenSearchResultsCount > 0 ? (
                    <View style={styles.loadEarlierWrap}>
                      <Pressable
                        onPress={() => setSearchResultCap((c) => c + SEARCH_RESULT_INITIAL_CAP)}
                        style={({ pressed }) => [
                          styles.loadEarlierBtn,
                          pressed && styles.pressed,
                        ]}
                        accessibilityRole="button"
                        accessibilityLabel={`Show more search results, ${hiddenSearchResultsCount} more`}
                      >
                        <Feather name="chevron-down" size={15} color={colors.accent} />
                        <Text style={styles.loadEarlierText}>
                          Show more results ({hiddenSearchResultsCount} more)
                        </Text>
                      </Pressable>
                    </View>
                  ) : null}

                  <Pressable
                    onPress={handleEmptyAreaPress}
                    style={[
                      styles.footerTapArea,
                      { minHeight: footerMinHeight, paddingBottom: footerBottomPad },
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel="Tap to write below the last entry"
                  >
                    {lastVisibleIsMedia && !isActiveJournalArchived ? (
                      <Text style={styles.continueWritingText}>Continue writing…</Text>
                    ) : null}
                  </Pressable>
                </Animated.ScrollView>

                {/* ── Right-edge fast-scroll date scrubber (#18) ─────── */}
                {!isBinderJournal && !selectionMode && !zenMode && !isSearchActive ? (
                  <ConnectedJournalDateScrubber
                    dates={streamDates}
                    fallbackDate={streamDates[0] ?? null}
                    onSelectDate={handleJumpToDate}
                  />
                ) : null}

                {/* ── Floating "↓ Today" pill (#2) — isolated leaf ────── */}
                <JournalTodayPill
                  allowed={!zenMode && !selectionMode && keyboardHeight === 0}
                  onPressToday={() => {
                    scrollViewRef.current?.scrollToEnd({ animated: !reducedMotion });
                  }}
                />

                {showEmptyPrompt && (
                  <View style={styles.emptyOverlay} pointerEvents="box-none">
                    <Text style={styles.emptyText} pointerEvents="none">
                      {isActiveJournalArchived
                        ? 'No entries in this archived journal.'
                        : 'Whatever is real.'}
                    </Text>
                    {!isActiveJournalArchived ? (
                      <Pressable
                        onPress={() => {
                          hapticSelection();
                          setTemplatesOpen(true);
                        }}
                        style={({ pressed }) => [styles.emptyTemplatePill, pressed && styles.pressed]}
                        accessibilityRole="button"
                      >
                        <Feather name="file-text" size={13} color={colors.accent} />
                        <Text
                          style={styles.emptyTemplateText}
                          maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                        >
                          Templates
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                )}
              </View>
            );
          })()}
        </>
      )}

      {/* ── Selection Bar OR Keyboard Formatting Bar OR Capture Bar ── */}
      <VoiceRecorderHost
        onMediaAdded={() => {
          scrollViewRef.current?.scrollToEnd({ animated: !reducedMotion });
        }}
      />

      {selectionMode ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.selectionBar}
        >
          <Pressable
            onPress={() => setMoveSheetOpen(true)}
            style={({ pressed }) => [styles.moveActionBtn, pressed && { opacity: 0.8 }]}
            accessibilityRole="button"
          >
            <Feather name="corner-up-right" size={14} color={colors.surface} />
            <Text style={styles.moveActionText}>Move</Text>
          </Pressable>
          {!isBinderJournal ? (
            <Pressable
              onPress={() => {
                const first = segments.find((s) => selectedIds.has(s.id));
                if (first) {
                  setSegmentMenuMode('date');
                  setSegmentMenuTarget(first);
                }
              }}
              style={({ pressed }) => [styles.selSecondaryBtn, pressed && styles.pressed]}
              accessibilityRole="button"
            >
              <Feather name="calendar" size={14} color={colors.textPrimary} />
              <Text style={styles.selSecondaryText}>Date</Text>
            </Pressable>
          ) : null}
          {canMergeSelected ? (
            <Pressable
              onPress={() => void handleMergeSelected()}
              style={({ pressed }) => [styles.selSecondaryBtn, pressed && styles.pressed]}
              accessibilityRole="button"
            >
              <Feather name="git-merge" size={14} color={colors.textPrimary} />
              <Text style={styles.selSecondaryText}>Merge</Text>
            </Pressable>
          ) : null}
          <Pressable
            onPress={() => void handleStarSelected()}
            style={({ pressed }) => [styles.selSecondaryBtn, pressed && styles.pressed]}
            accessibilityRole="button"
          >
            <Feather name="star" size={14} color={colors.textPrimary} />
            <Text style={styles.selSecondaryText}>Star</Text>
          </Pressable>
          <Pressable
            onPress={() => void handleCopySelected()}
            style={({ pressed }) => [styles.selSecondaryBtn, pressed && styles.pressed]}
            accessibilityRole="button"
          >
            <Feather name="copy" size={14} color={colors.textPrimary} />
            <Text style={styles.selSecondaryText}>Copy</Text>
          </Pressable>
          <Pressable
            onPress={handleDeleteSelected}
            style={({ pressed }) => [styles.deleteActionBtn, pressed && { opacity: 0.72 }]}
            accessibilityRole="button"
          >
            <Feather name="trash-2" size={14} color={colors.danger} />
            <Text style={styles.deleteActionText}>Delete</Text>
          </Pressable>
        </ScrollView>
      ) : keyboardHeight > 0 &&
        activeSegmentId &&
        editorFocusedSessionId != null &&
        !searchVisible &&
        !showingBinderIndex &&
        !isActiveJournalArchived ? (
        <JournalKeyboardBar
          canUndo={activeUndoState.canUndo}
          canRedo={activeUndoState.canRedo}
          autocompleteToken={autocompleteToken}
          existingTags={existingTags}
          people={allPeople}
          onBarHeightChange={(h) => {
            keyboardBarHeightRef.current = h;
          }}
          onUndo={() => getActiveHandle()?.undo()}
          onRedo={() => getActiveHandle()?.redo()}
          onToggleBullet={() => getActiveHandle()?.toggleLinePrefix('- ')}
          onToggleCheckbox={() => getActiveHandle()?.toggleLinePrefix('[ ] ')}
          onToggleBlockquote={() => getActiveHandle()?.toggleLinePrefix('> ')}
          onInsertTimestamp={() => getActiveHandle()?.insertAtCursor(`${formatTimeShort(Date.now())} — `)}
          onInsertHash={() => getActiveHandle()?.insertAtCursor('#')}
          onInsertAt={() => getActiveHandle()?.insertAtCursor('@')}
          onOpenTemplates={() => setTemplatesOpen(true)}
          onSplit={handleKeyboardSplit}
          onPickTag={handlePickAutocompleteTag}
          onPickPerson={handlePickAutocompletePerson}
          onDone={() => {
            flushAllDrafts();
            cancelPendingCaretScroll();
            setEditorFocusedSessionId(null);
            blur();
            setAutocompleteToken(null);
            Keyboard.dismiss();
          }}
        />
      ) : !isActiveJournalArchived && !showingBinderIndex && !zenMode ? (
        <DiaryCaptureBar
          activeEntryText={activeSegmentText}
          autoStartVoiceNonce={autoStartVoiceNonce}
          onTriggerEchoes={(txt) => void handleTriggerEchoes(txt)}
          onMediaAdded={() => {
            setTimeout(() => {
              scrollViewRef.current?.scrollToEnd({ animated: !reducedMotion });
            }, 180);
          }}
        />
      ) : null}

      <PhotoGalleryLightbox
        visible={galleryState !== null}
        photos={galleryState?.photos ?? []}
        initialIndex={galleryState?.initialIndex ?? 0}
        onClose={() => setGalleryState(null)}
        onCopyOcr={(txt) => {
          void copyTextToClipboard(txt).then((ok) => {
            showToast({
              message: ok ? 'OCR text copied' : 'Could not copy text',
              tone: ok ? 'success' : 'warning',
            });
          });
        }}
      />

      {/* ── Move-to-Journal Destination Sheet ─────────────────────── */}
      <MoveToJournalSheet
        visible={moveSheetOpen}
        onClose={() => {
          setMoveSheetOpen(false);
          setMovingPageIds([]);
        }}
        selectedCount={movingPageIds.length > 0 ? movingPageIds.length : selectedIds.size}
        titleOverride={
          movingPageIds.length > 0 ? 'Move page to journal…' : undefined
        }
        subtitleOverride={
          movingPageIds.length === 1
            ? (pages.find((p) => p.id === movingPageIds[0])?.title ?? '1 page')
            : movingPageIds.length > 1
              ? `${movingPageIds.length} pages`
              : undefined
        }
        journals={journals}
        segments={segments}
        excludeJournalId={isCrossJournalSearch ? null : activeJournalId}
        useCustomOrder={useCustomJournalOrder}
        onPickDestination={handleMoveToJournal}
        onCreateAndMove={handleCreateAndMove}
      />

      {/* ── Journals Switcher Sheet ───────────────────────────────── */}
      <JournalSwitcherSheet
        visible={switcherOpen}
        onClose={() => setSwitcherOpen(false)}
        journals={journals}
        segments={segments}
        activeJournalId={activeJournalId}
        useCustomOrder={useCustomJournalOrder}
        trashedCount={trashedCount}
        onSelectJournal={handleSelectJournal}
        onCreateJournal={createJournal}
        onRenameJournal={renameJournal}
        onArchiveJournal={archiveJournal}
        onUnarchiveJournal={unarchiveJournal}
        onDeleteJournal={deleteJournal}
        onReorderJournals={handleReorderJournals}
        onResetJournalOrder={handleResetJournalOrder}
        onUpdateAppearance={updateJournalAppearance}
        onOpenTrash={() => setTrashOpen(true)}
      />

      {/* ── Calendar & Writing Rhythm Sheet (#17, #46) ────────────── */}
      <ConnectedJournalCalendarModal
        visible={calendarOpen}
        onClose={() => setCalendarOpen(false)}
        segments={activeJournalSegments}
        todayDate={todayDate}
        onJumpToDate={handleJumpToDate}
      />

      {/* ── Templates Sheet (#38) ─────────────────────────────────── */}
      <JournalTemplatesSheet
        visible={templatesOpen}
        onClose={() => setTemplatesOpen(false)}
        onPickTemplate={handlePickTemplate}
      />

      {/* ── Trash Recovery Sheet (#47) ────────────────────────────── */}
      <TrashRecoverySheet
        visible={trashOpen}
        onClose={() => setTrashOpen(false)}
        onChanged={() => void refreshTrashCount()}
      />

      {/* ── Entry Export Sheet (#48) ──────────────────────────────── */}
      <EntryExportSheet
        visible={exportTarget !== null}
        onClose={() => setExportTarget(null)}
        title={exportTarget?.title ?? ''}
        subtitle={exportTarget?.subtitle}
        bodyText={exportTarget?.bodyText ?? ''}
      />

      {/* ── Inline Scripture Reference Popover (#33) ──────────────── */}
      <ScripturePreviewPopover
        visible={versePreviewRef !== null}
        reference={versePreviewRef}
        onClose={() => setVersePreviewRef(null)}
        onOpenInWord={(params) => {
          (navigation as { navigate: (name: string, params?: unknown) => void }).navigate(
            'Word',
            params
          );
        }}
      />

      {/* ── Segment Long-Press Action Menu (#14, #16, #35, #36, #47–#49) ─ */}
      <SegmentActionSheet
        visible={segmentMenuTarget !== null}
        segment={segmentMenuTarget}
        isBinderPage={Boolean(isBinderJournal && activePage)}
        initialMode={segmentMenuMode}
        onClose={() => setSegmentMenuTarget(null)}
        onCopy={(seg) => {
          void copyTextToClipboard(seg.text ?? '').then((ok) => {
            if (ok) showToast({ message: 'Copied to clipboard' });
          });
        }}
        onShare={(seg) => {
          void shareTextNative(seg.text ?? '', seg.parent_date ?? 'Journal entry');
        }}
        onToggleStar={(seg) => {
          void toggleSegmentStar(seg.id).then((starred) => {
            showToast({
              message: starred ? 'Starred entry' : 'Removed star',
              durationMs: 1600,
            });
          });
        }}
        onFindEchoes={(seg) => {
          void handleTriggerEchoes(seg.text ?? '', {
            segmentId: seg.id,
            segmentType: 'text',
          });
        }}
        onMoveToDate={(seg, isoDate) => {
          const ids = selectedIds.size > 0 ? Array.from(selectedIds) : [seg.id];
          const prevDate = seg.parent_date ?? todayDate;
          moveSegmentsToDate(ids, isoDate);
          setSelectedIds(new Set());
          showToast({
            message: `Moved to ${isoDate}`,
            actionLabel: 'Undo',
            durationMs: 4200,
            onAction: () => moveSegmentsToDate(ids, prevDate),
          });
        }}
        onMoveToJournal={(seg) => {
          setSelectedIds(new Set([seg.id]));
          setMoveSheetOpen(true);
        }}
        onSplit={(seg) => {
          const txt = seg.text ?? '';
          const midNl = txt.indexOf('\n', Math.floor(txt.length / 3));
          const splitAt = midNl > 0 ? midNl : Math.floor(txt.length / 2);
          const before = txt.slice(0, splitAt).trimEnd();
          const after = txt.slice(splitAt).trimStart();
          if (before && after) {
            splitSegmentAtText(seg.id, before, after);
            showToast({ message: 'Split into two entries' });
          }
        }}
        onDuplicate={(seg) => {
          const clone = duplicateSegment(seg.id);
          if (clone) showToast({ message: 'Duplicated entry' });
        }}
        onExport={(seg) => {
          setExportTarget({
            title: isMainJournal ? 'Journal Entry' : (activeJournal?.name ?? 'Journal Entry'),
            subtitle: seg.parent_date ? formatDateLabel(seg.parent_date) : undefined,
            bodyText: seg.text ?? '',
          });
        }}
        onSelectMultiple={(seg) => enterSelectionMode(seg.id)}
        onDelete={(seg) => void handleSoftDeleteSegmentList([seg.id])}
      />

      {/* ── Memories & People Hub Sheet ───────────────────────────── */}
      <MemoriesAndPeopleSheet
        visible={memoriesSheetOpen}
        initialTab={memoriesInitialTab}
        onClose={() => setMemoriesSheetOpen(false)}
        onSelectPerson={(person) => {
          setFilterPerson(person);
          setSearchVisible(true);
        }}
        onSelectMemory={handleSelectMemory}
      />

      {/* ── Quiet Echoes Modal ────────────────────────────────────── */}
      <Modal
        visible={echoModalOpen}
        animationType={reducedMotion ? 'none' : 'slide'}
        presentationStyle="pageSheet"
        onRequestClose={handleCloseEchoes}
      >
        <View
          style={[
            styles.echoSheet,
            { paddingTop: Platform.OS === 'android' ? insets.top : 0 },
          ]}
        >
          <View style={styles.echoHeader}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <View style={styles.echoTitleRow}>
                <Text style={styles.echoTitle} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
                  ✦ Echoes
                </Text>
                {isOffline ? (
                  <View style={styles.echoOfflineBadge}>
                    <Text
                      style={styles.echoOfflineBadgeText}
                      maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                    >
                      Offline
                    </Text>
                  </View>
                ) : null}
              </View>
              <Text
                style={styles.echoEngineSub}
                numberOfLines={1}
                maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
              >
                {isOffline
                  ? 'On-Device · Offline Echoes active'
                  : !developerOptionsEnabled
                    ? hasOpenRouterKey && routingMode !== 'local_only'
                      ? 'Resonance Cloud'
                      : 'On-Device (Offline)'
                    : hasOpenRouterKey && routingMode !== 'local_only'
                      ? `Cloud · DeepSeek F3 + Decision 2`
                      : 'On-Device · Voyage-4-Nano 512d'}
              </Text>
            </View>
            <Pressable
              onPress={handleCloseEchoes}
              hitSlop={10}
              style={({ pressed }) => [styles.echoCloseBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Close echoes"
            >
              <Feather name="x" size={22} color={colors.textPrimary} />
            </Pressable>
          </View>
          {echoLoading ? (
            <ScrollView contentContainerStyle={styles.echoList}>
              <View style={styles.echoLoadingRow}>
                <Text
                  style={styles.echoEngineSub}
                  maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                >
                  Finding resonant passages…
                </Text>
                <Pressable
                  onPress={handleStopEchoes}
                  style={({ pressed }) => [styles.echoStopBtn, pressed && styles.pressed]}
                  accessibilityRole="button"
                  accessibilityLabel="Stop echo search"
                >
                  <Text
                    style={styles.echoStopBtnText}
                    maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                  >
                    Stop
                  </Text>
                </Pressable>
              </View>
              <EchoCardsSkeleton count={4} />
            </ScrollView>
          ) : (() => {
            const groups = [
              { title: 'Scripture', list: echoResult?.scripture ?? [] },
              { title: 'Voices & Library', list: echoResult?.voices ?? [] },
              { title: 'Past Memories', list: echoResult?.pastEntries ?? [] },
              { title: 'Your Highlights', list: echoResult?.highlights ?? [] },
            ]
              .map((g) => ({
                ...g,
                list: g.list.filter((c) => !dismissedEchoKeys.has(getEchoCardKey(c))),
              }))
              .filter((g) => g.list.length > 0);

            if (groups.length === 0) {
              return (
                <View style={[styles.center, { flex: 1, padding: spacing.xl, gap: spacing.md }]}>
                  <Text style={styles.echoEmpty}>
                    Quiet — no strong echoes surfaced for this memory yet.
                  </Text>
                  {developerOptionsEnabled &&
                  hasOpenRouterKey &&
                  routingMode !== 'local_only' &&
                  orFeatures.embeddings &&
                  !useOpenRouterStore.getState().embeddingModel.toLowerCase().includes('voyage-4') ? (
                    <Pressable
                      onPress={() => {
                        handleCloseEchoes();
                        navigation.navigate('Settings' as never);
                      }}
                      style={({ pressed }) => [styles.echoSettingsBtn, pressed && styles.pressed]}
                    >
                      <Text style={styles.echoSettingsBtnText}>
                        Check index coverage &amp; Re-embed in Settings
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              );
            }

            return (
              <ScrollView
                contentContainerStyle={[
                  styles.echoList,
                  { paddingBottom: Math.max(spacing.xl, insets.bottom + spacing.md) },
                ]}
              >
                {groups.map((group) => (
                  <View key={group.title} style={{ gap: spacing.xs }}>
                    <Text
                      style={styles.echoGroupTitle}
                      maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                    >
                      {group.title}
                    </Text>
                    {group.list.map((card, i) => {
                      const cardKey = getEchoCardKey(card);
                      const isPinned = pinnedEchoMap.has(cardKey);
                      const isPastEntry =
                        card.kind === 'past_entry' || card.bookId?.startsWith('journal:');
                      const canOpen = Boolean(card.bookId);
                      return (
                        <View key={`${cardKey}-${i}`} style={styles.echoCard}>
                          <Pressable
                            disabled={!canOpen}
                            onPress={() => handleOpenEchoCard(card)}
                            style={({ pressed }) => [canOpen && pressed && styles.pressed, { gap: 4 }]}
                            accessibilityRole={canOpen ? 'button' : 'text'}
                            accessibilityLabel={
                              isPastEntry
                                ? `Open journal entry ${card.source}`
                                : `Read ${card.source} in Word`
                            }
                          >
                            <Text style={styles.echoCardText}>{card.text}</Text>
                            {card.why ? (
                              <Text style={styles.echoCardWhy} numberOfLines={2}>
                                {card.why}
                              </Text>
                            ) : null}
                          </Pressable>
                          <View style={styles.echoCardFooter}>
                            <Text
                              style={styles.echoCardSource}
                              numberOfLines={1}
                              maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                            >
                              {card.source}
                            </Text>
                            <View style={styles.echoCardActions}>
                              {canOpen ? (
                                <Pressable
                                  onPress={() => handleOpenEchoCard(card)}
                                  hitSlop={8}
                                  style={({ pressed }) => pressed && styles.pressed}
                                  accessibilityRole="button"
                                >
                                  <Text
                                    style={styles.echoReadLink}
                                    maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                                  >
                                    {isPastEntry ? 'Open in Journal →' : 'Read in Word →'}
                                  </Text>
                                </Pressable>
                              ) : null}
                              <Pressable
                                onPress={() => void handleTogglePinEcho(card)}
                                hitSlop={8}
                                style={({ pressed }) => [
                                  styles.echoActionIconBtn,
                                  isPinned && styles.echoActionIconBtnActive,
                                  pressed && styles.pressed,
                                ]}
                                accessibilityRole="button"
                                accessibilityLabel={isPinned ? 'Remove saved echo' : 'Save echo'}
                                accessibilityState={{ selected: isPinned }}
                              >
                                <Feather
                                  name="bookmark"
                                  size={14}
                                  color={isPinned ? colors.accent : colors.textTertiary}
                                />
                              </Pressable>
                              <Pressable
                                onPress={() => handleDismissEcho(card)}
                                hitSlop={8}
                                style={({ pressed }) => [
                                  styles.echoActionIconBtn,
                                  pressed && styles.pressed,
                                ]}
                                accessibilityRole="button"
                                accessibilityLabel={`Dismiss echo ${card.source}`}
                              >
                                <Feather name="x" size={14} color={colors.textTertiary} />
                              </Pressable>
                            </View>
                          </View>
                        </View>
                      );
                    })}
                  </View>
                ))}
              </ScrollView>
            );
          })()}
        </View>
      </Modal>
    </View>
  );
}

// ── Build items with date dividers ──────────────────────────────────────────

function useBuildItems(
  segments: JournalSegment[],
  omitDateDividers = false
): ListItem[] {
  return useMemo(() => {
    const items: ListItem[] = [];
    let lastParentDate: string | null = null;

    for (const seg of segments) {
      const segDate = seg.parent_date;

      if (!omitDateDividers && segDate && segDate !== lastParentDate) {
        items.push({
          kind: 'date_divider',
          label: formatDateLabel(segDate),
          parentDate: segDate,
        });
        lastParentDate = segDate;
      }
      items.push({ kind: 'segment', segment: seg });
    }

    return items;
  }, [segments, omitDateDividers]);
}

function formatDateLabel(parentDate: string): string {
  const [y, m, d] = parentDate.split('-').map(Number);
  const date = new Date(y, (m ?? 1) - 1, d ?? 1);
  return formatDateLong(date);
}

type JournalStyles = ReturnType<typeof createStyles>;

// ── Date divider (#50 day summary badge) ────────────────────────────────────

function DateDivider({
  label,
  summary,
  styles,
}: {
  label: string;
  summary?: string;
  styles: JournalStyles;
}): ReactNode {
  return (
    <View style={styles.dateDivider}>
      <View style={styles.dateDividerLine} />
      <View style={styles.dateDividerCenter}>
        <Text style={styles.dateDividerText} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
          {label}
        </Text>
        {summary ? (
          <Text style={styles.dateDividerSummary} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
            {summary}
          </Text>
        ) : null}
      </View>
      <View style={styles.dateDividerLine} />
    </View>
  );
}

// ── Verse of day card ───────────────────────────────────────────────────────

function VerseOfDayCard({
  reference,
  text,
  styles,
}: {
  reference: string;
  text: string;
  styles: JournalStyles;
}): ReactNode {
  return (
    <View style={styles.verseDayCard}>
      {text ? (
        <>
          <Text style={styles.verseDayText}>"{text}"</Text>
          <Text style={styles.verseDayRef}>{reference}</Text>
        </>
      ) : (
        <Text style={styles.verseDayRef}>{reference}</Text>
      )}
    </View>
  );
}

// ── Styles ──────────────────────────────────────────────────────────────────

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: colors.background,
    },
    listFlex: {
      flex: 1,
    },
    center: {
      justifyContent: 'center',
      alignItems: 'center',
    },
    pressed: {
      opacity: 0.6,
    },
    listContent: {
      flexGrow: 1,
      paddingTop: spacing.md,
    },
    rowHorizontalPad: {
      paddingHorizontal: layout.screenPaddingX,
    },
    segmentSpacer: {
      marginBottom: spacing.xs,
    },
    savedPulseWrap: {
      position: 'absolute',
      top: 6,
      right: layout.screenPaddingX,
      zIndex: 25,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: radii.pill,
      backgroundColor: colors.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    savedPulseText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 11,
      color: colors.accent,
    },
    pinnedHeaderBar: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 4,
      paddingVertical: 7,
      paddingHorizontal: layout.screenPaddingX,
      backgroundColor: colors.background,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      zIndex: 15,
    },
    pinnedHeaderText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      letterSpacing: 0.3,
      color: colors.textSecondary,
    },
    pinnedHeaderMeta: {
      fontFamily: fontFamilies.sans,
      fontSize: 11.5,
      color: colors.textTertiary,
    },
    zenExitWrap: {
      position: 'absolute',
      right: layout.screenPaddingX,
      zIndex: 40,
    },
    zenExitPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: radii.pill,
      backgroundColor: colors.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      elevation: 3,
    },
    zenExitText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.textSecondary,
    },
    jumpTodayPill: {
      position: 'absolute',
      left: layout.screenPaddingX,
      bottom: 18,
      zIndex: 20,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 13,
      paddingVertical: 9,
      borderRadius: radii.pill,
      backgroundColor: colors.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      shadowColor: '#000000',
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.08,
      shadowRadius: 6,
      elevation: 3,
    },
    jumpTodayText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12.5,
      color: colors.accent,
    },
    otdWrap: {
      paddingHorizontal: layout.screenPaddingX,
      paddingBottom: spacing.sm,
    },
    otdCard: {
      padding: spacing.md,
      borderRadius: radii.md,
      backgroundColor: colors.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      gap: 4,
    },
    otdHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    otdLabel: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 11.5,
      letterSpacing: 0.3,
      color: colors.accent,
    },
    otdSnippet: {
      ...serifText,
      fontSize: 15,
      lineHeight: 22,
      color: colors.textSecondary,
    },
    loadEarlierWrap: {
      alignItems: 'center',
      paddingHorizontal: layout.screenPaddingX,
      paddingBottom: spacing.sm,
    },
    loadEarlierBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      minHeight: 44,
      paddingHorizontal: 16,
      paddingVertical: 10,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    loadEarlierText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13,
      color: colors.accent,
    },
    footerTapArea: {
      paddingTop: spacing.md,
      paddingHorizontal: layout.screenPaddingX,
    },
    continueWritingText: {
      fontFamily: fontFamilies.serifItalic,
      fontStyle: 'italic',
      fontSize: 17,
      color: colors.placeholder,
    },
    headerTitleBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      maxWidth: 158,
      minHeight: 44,
    },
    headerTitleText: {
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 21,
      letterSpacing: 0.3,
      color: colors.textPrimary,
      flexShrink: 1,
    },
    headerChevron: {
      marginTop: 2,
      opacity: 0.85,
    },
    headerChevronSubtle: {
      marginTop: 2,
      opacity: 0.55,
    },
    archivedBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingHorizontal: layout.screenPaddingX,
      paddingVertical: 10,
      backgroundColor: colors.surface,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    archivedBannerLeft: {
      flex: 1,
      minWidth: 0,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
    },
    archivedBannerText: {
      flexShrink: 1,
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13,
      color: colors.textSecondary,
    },
    archivedBannerAction: {
      flexShrink: 0,
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13,
      color: colors.accent,
    },
    selectionHeaderRight: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      marginRight: spacing.md,
    },
    headerTextBtn: {
      minHeight: 44,
      justifyContent: 'center',
      paddingHorizontal: 4,
    },
    selectionHeaderTitle: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 16,
      color: colors.textPrimary,
    },
    headerActionText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 14,
      color: colors.accent,
    },
    headerCancelText: {
      fontFamily: fontFamilies.sans,
      fontSize: 14,
      color: colors.textSecondary,
    },
    selectableRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: spacing.sm,
      paddingHorizontal: layout.screenPaddingX,
    },
    checkHit: {
      paddingTop: 10,
      paddingRight: 2,
    },
    checkCircle: {
      width: 22,
      height: 22,
      borderRadius: 11,
      borderWidth: 1.5,
      borderColor: colors.accentMuted,
      backgroundColor: colors.surface,
      alignItems: 'center',
      justifyContent: 'center',
    },
    checkCircleSelected: {
      borderColor: colors.accent,
      backgroundColor: colors.accent,
    },
    selectableContent: {
      flex: 1,
      minWidth: 0,
    },
    reorderCol: {
      paddingTop: 4,
      gap: 2,
    },
    reorderTinyBtn: {
      width: 26,
      height: 22,
      borderRadius: radii.sm,
      backgroundColor: colors.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    selectionBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs + 2,
      paddingHorizontal: layout.screenPaddingX,
      paddingVertical: 10,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    moveActionBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 14,
      paddingVertical: 9,
      borderRadius: 999,
      backgroundColor: colors.accent,
    },
    moveActionText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13.5,
      color: colors.surface,
    },
    selSecondaryBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 12,
      paddingVertical: 9,
      borderRadius: 999,
      backgroundColor: colors.background,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    selSecondaryText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13,
      color: colors.textPrimary,
    },
    deleteActionBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 14,
      paddingVertical: 9,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: colors.dangerBorder,
      backgroundColor: colors.dangerSoft,
    },
    deleteActionText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13.5,
      color: colors.danger,
    },
    searchBarWrap: {
      paddingHorizontal: layout.screenPaddingX,
      paddingTop: spacing.sm,
      paddingBottom: spacing.xs,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.background,
      gap: spacing.xs,
    },
    searchInputRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      minHeight: 44,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: radii.sm,
      paddingHorizontal: spacing.sm,
      paddingVertical: 8,
    },
    searchInput: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.sans,
      fontSize: 14,
      color: colors.textPrimary,
      padding: 0,
    },
    matchStepperRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    matchCountText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    matchArrows: {
      flexDirection: 'row',
      gap: 6,
    },
    matchArrowBtn: {
      width: 30,
      height: 28,
      borderRadius: radii.sm,
      backgroundColor: colors.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    recentChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 999,
      backgroundColor: colors.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    recentChipText: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      color: colors.textSecondary,
    },
    recentClearBtn: {
      justifyContent: 'center',
      paddingHorizontal: 6,
    },
    recentClearText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.textTertiary,
    },
    filterPillsRow: {
      flexDirection: 'row',
      gap: 6,
      paddingBottom: 2,
    },
    scopeRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
      paddingVertical: 2,
    },
    provenanceWrap: {
      gap: 2,
    },
    provenanceHit: {
      paddingHorizontal: layout.screenPaddingX,
      paddingTop: 4,
    },
    provenanceText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 11.5,
      color: colors.textTertiary,
      letterSpacing: 0.2,
    },
    filterPill: {
      minHeight: 34,
      justifyContent: 'center',
      paddingHorizontal: 11,
      paddingVertical: 5,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    filterPillActive: {
      backgroundColor: colors.accentSoft,
      borderColor: colors.accent,
    },
    filterPillText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.textSecondary,
    },
    filterPillTextActive: {
      color: colors.accent,
    },
    dateRangeChip: {
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: 999,
      backgroundColor: colors.background,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    dateRangeChipActive: {
      backgroundColor: colors.surfaceElevated,
      borderColor: colors.accent,
    },
    dateRangeChipText: {
      fontFamily: fontFamilies.sans,
      fontSize: 11.5,
      color: colors.textTertiary,
    },
    dateRangeChipTextActive: {
      color: colors.accent,
      fontFamily: fontFamilies.sansMedium,
    },
    customRangeRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    customRangeInput: {
      flex: 1,
      minHeight: 36,
      paddingHorizontal: 10,
      borderRadius: radii.sm,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
      fontFamily: fontFamilies.sans,
      fontSize: 12.5,
      color: colors.textPrimary,
    },
    customRangeSep: {
      color: colors.textTertiary,
    },
    activePersonBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 10,
      paddingVertical: 7,
      borderRadius: radii.sm,
      backgroundColor: colors.accentSoft,
    },
    activePersonText: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.textPrimary,
    },
    dateDivider: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: spacing.lg,
      gap: spacing.md,
    },
    dateDividerLine: {
      flex: 1,
      height: StyleSheet.hairlineWidth,
      backgroundColor: colors.border,
    },
    dateDividerCenter: {
      alignItems: 'center',
      gap: 2,
    },
    dateDividerText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      letterSpacing: 0.4,
      color: colors.textTertiary,
    },
    dateDividerSummary: {
      fontFamily: fontFamilies.sans,
      fontSize: 10.5,
      color: colors.textTertiary,
      opacity: 0.85,
    },
    verseDayCard: {
      borderRadius: radii.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.surface,
      padding: spacing.lg,
      marginVertical: spacing.md,
      gap: spacing.xs,
      overflow: 'hidden',
    },
    verseDayText: {
      ...serifText,
      fontFamily: fontFamilies.serifItalic,
      fontStyle: 'italic',
      fontSize: 16.5,
      lineHeight: 25,
      color: colors.textPrimary,
    },
    verseDayRef: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.textTertiary,
      marginTop: 4,
    },
    emptyOverlay: {
      ...StyleSheet.absoluteFill,
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.md,
      paddingHorizontal: spacing.xl,
    },
    emptyText: {
      fontFamily: fontFamilies.serifItalic,
      fontStyle: 'italic',
      fontSize: 20,
      color: colors.placeholder,
      textAlign: 'center',
    },
    emptyTemplatePill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderRadius: radii.pill,
      backgroundColor: colors.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    emptyTemplateText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13,
      color: colors.accent,
    },
    binderPageBar: {
      paddingHorizontal: layout.screenPaddingX,
      paddingTop: spacing.xs,
      paddingBottom: spacing.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      gap: 4,
    },
    binderPageNavRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    binderBackBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 2,
      flexShrink: 1,
      minHeight: 36,
    },
    binderBackText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13.5,
      color: colors.accent,
    },
    binderNavActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    binderNavAction: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      minHeight: 36,
      paddingHorizontal: 4,
    },
    binderNavActionText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13,
      color: colors.textSecondary,
    },
    binderPageTitleInput: {
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 24,
      color: colors.textPrimary,
      paddingVertical: 2,
      paddingHorizontal: 0,
    },
    echoSheet: {
      flex: 1,
      backgroundColor: colors.background,
    },
    echoHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: layout.screenPaddingX,
      paddingVertical: spacing.md,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    echoTitle: {
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 22,
      color: colors.textPrimary,
    },
    echoEngineSub: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      color: colors.textTertiary,
      marginTop: 2,
    },
    echoCloseBtn: {
      width: 44,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
    },
    echoList: {
      padding: layout.screenPaddingX,
      gap: spacing.md,
    },
    echoGroupTitle: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      letterSpacing: 0.5,
      textTransform: 'uppercase',
      color: colors.textTertiary,
      marginBottom: 2,
    },
    echoCard: {
      backgroundColor: colors.surface,
      borderRadius: radii.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      padding: spacing.md,
      gap: spacing.xs,
    },
    echoCardText: {
      ...serifText,
      fontSize: 16,
      lineHeight: 24,
      color: colors.textPrimary,
    },
    echoCardFooter: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      marginTop: 4,
    },
    echoCardSource: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.textSecondary,
    },
    echoReadLink: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12.5,
      color: colors.accent,
    },
    echoEmpty: {
      fontFamily: fontFamilies.serifItalic,
      fontStyle: 'italic',
      fontSize: 16,
      color: colors.textSecondary,
      textAlign: 'center',
    },
    echoSettingsBtn: {
      paddingHorizontal: spacing.md,
      paddingVertical: 10,
      borderRadius: radii.pill,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    echoSettingsBtnText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13,
      color: colors.accent,
    },
    segmentFlash: {
      backgroundColor: colors.accentSoft,
      borderRadius: radii.md,
    },
    echoTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs + 2,
    },
    echoOfflineBadge: {
      paddingHorizontal: 8,
      paddingVertical: 2,
      borderRadius: radii.pill,
      backgroundColor: colors.accentSoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    echoOfflineBadgeText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 11,
      color: colors.accent,
    },
    echoLoadingRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      marginBottom: spacing.xs,
    },
    echoStopBtn: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: radii.pill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    echoStopBtnText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.textSecondary,
    },
    echoCardWhy: {
      fontFamily: fontFamilies.sans,
      fontStyle: 'italic',
      fontSize: 12,
      lineHeight: 17,
      color: colors.textTertiary,
    },
    echoCardActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      flexShrink: 0,
    },
    echoActionIconBtn: {
      width: 30,
      height: 30,
      borderRadius: 15,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.background,
    },
    echoActionIconBtnActive: {
      backgroundColor: colors.accentSoft,
      borderColor: colors.accent,
    },
    collageCard: {
      marginVertical: spacing.sm,
      backgroundColor: colors.surface,
      borderRadius: radii.md,
      borderWidth: 1,
      borderColor: colors.border,
      padding: spacing.xs + 2,
      gap: spacing.xs + 2,
      overflow: 'hidden',
    },
    collageGrid: {
      gap: 4,
    },
    collageRow: {
      flexDirection: 'row',
      gap: 4,
    },
    collageTile: {
      flex: 1,
      borderRadius: radii.sm,
      overflow: 'hidden',
      backgroundColor: colors.surfaceElevated,
      aspectRatio: 1,
    },
    collageSpacer: {
      flex: 1,
    },
    collageImage: {
      width: '100%',
      height: '100%',
    },
    collageFooter: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingHorizontal: 4,
      paddingBottom: 2,
    },
    collageMeta: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      color: colors.textTertiary,
    },
    collageOcrPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: 9,
      paddingVertical: 4,
      borderRadius: 999,
      backgroundColor: colors.accentSoft,
    },
    collageOcrText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 11,
      color: colors.accent,
    },
  });
