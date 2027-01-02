/**
 * Journal screen — thin composition shell over modular hooks & isolated hosts
 * under `./journal/`:
 *   - `useJournalModalsStore.ts` + `JournalModalsHost.tsx` (0 screen re-renders on sheet toggle)
 *   - `journalRowComponents.tsx` (memoized row renderers + cached date labels)
 *   - `useJournalScrollAndCaret.ts` (scroll memory, Layer 1 caret visibility & windowing)
 *   - `useJournalSearch.ts` (search/filters + cancellable lazy semantic search)
 *   - `useJournalBinderAndCrud.ts` (Binder nav, CRUD, keyboard bar & back/tab unwinding)
 *   - `JournalChromeViews.tsx` (Zen pill, archived banner, Binder bar, On This Day, header)
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, Keyboard, Platform, Pressable, RefreshControl, Text, View } from 'react-native';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';

import {
  getJournalLayoutMode,
  getSegmentJournalId,
  getSegmentPageId,
  isMediaSegment,
  isTextSegment,
  toParentDate,
} from '@resonance/core/segmentModel';
import { MAIN_JOURNAL_ID, type JournalSegment } from '@resonance/core/types';
import { spacing, useReducedMotion, useTheme } from '@resonance/theme';
import { EmptyState } from '@resonance/ui/EmptyState';
import { JournalSkeleton } from '@resonance/ui/PaperSkeleton';
import { useDbStore } from '../db/dbStore';
import { registerDraftDrainer, useJournalStore } from '../journal/journalStore';
import { useFocusStore } from '../journal/focusManager';
import { useJournalEditorChromeStore } from '../journal/editorChromeStore';
import { useReadingTextStyle, useSettingsStore } from '../settings/settingsStore';
import { useDiaryMediaStore } from '../diary/diaryMediaService';
import { useKeyboardHeight } from '../utils/useKeyboardHeight';
import { DiaryCaptureBar, VoiceRecorderHost } from '../components/DiaryCaptureBar';
import {
  ConnectedJournalDateScrubber,
  JournalPinnedHeader,
  JournalSaveBadge,
  JournalTodayPill,
} from '../components/JournalScrollChrome';
import {
  BinderIndexView,
  ConnectedJournalKeyboardBar,
  JournalSearchBar,
  JournalSelectionBar,
} from './journal/lazyJournalComponents';
import {
  EMPTY_COLLAGE_RUNS,
  EMPTY_DATES,
  EMPTY_PAGES,
  EMPTY_SECTIONS,
  EMPTY_SEGMENTS,
  EMPTY_STRING_SET,
  STREAM_WINDOW_STEP,
  formatDateLabel,
  formatDayMediaSummary,
  getJournalStyles,
  type CollageEntry,
  type ListItem,
  type ScrollMemoryEntry,
} from './journal/journalConstants';
import {
  JournalActiveTextRow,
  JournalDateDividerRow,
  JournalMediaRow,
  JournalPhotoCollageRow,
  JournalRichTextRow,
  JournalVerseRow,
  useBuildItems,
} from './journal/journalRowComponents';
import {
  JournalArchivedBanner,
  JournalBinderPageBar,
  JournalEmptyOverlay,
  JournalOnThisDayBanner,
  JournalZenExitPill,
  useJournalHeader,
} from './journal/JournalChromeViews';
import { JournalModalsHost } from './journal/JournalModalsHost';
import { useJournalModalsStore } from './journal/useJournalModalsStore';
import { useJournalScrollAndCaret } from './journal/useJournalScrollAndCaret';
import { useJournalSearch } from './journal/useJournalSearch';
import { useJournalBinderAndCrud } from './journal/useJournalBinderAndCrud';
import { useJournalLifecycleEffects } from './journal/useJournalLifecycleEffects';
import type { TabParamList } from '../navigation/types';

export function JournalScreen(): ReactNode {
  const { colors } = useTheme();
  const styles = getJournalStyles(colors);
  const reducedMotion = useReducedMotion();
  const readingStyle = useReadingTextStyle();
  const insets = useSafeAreaInsets();
  const db = useDbStore((s) => s.connection);
  const status = useDbStore((s) => s.status);

  const journals = useJournalStore((s) => s.journals);
  const activeJournalId = useJournalStore((s) => s.activeJournalId);
  const activePageId = useJournalStore((s) => s.activePageId);
  const allActiveJournalSegments = useJournalStore(
    (s) => s.segmentsByJournalId[s.activeJournalId] ?? EMPTY_SEGMENTS
  );
  const activeJournalDates = useJournalStore(
    (s) => s.datesByJournalId[s.activeJournalId] ?? EMPTY_DATES
  );
  const loading = useJournalStore((s) => s.loading);
  const load = useJournalStore((s) => s.load);
  const setActivePage = useJournalStore((s) => s.setActivePage);
  const unarchiveJournal = useJournalStore((s) => s.unarchiveJournal);
  const renameSection = useJournalStore((s) => s.renameSection);
  const deleteSection = useJournalStore((s) => s.deleteSection);
  const renamePage = useJournalStore((s) => s.renamePage);
  const movePageToSection = useJournalStore((s) => s.movePageToSection);
  const deletePage = useJournalStore((s) => s.deletePage);
  const togglePagePin = useJournalStore((s) => s.togglePagePin);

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

  // Gate sections/pages subscriptions strictly to binder journals
  const sections = useJournalStore((s) => (isBinderJournal ? s.sections : EMPTY_SECTIONS));
  const pages = useJournalStore((s) => (isBinderJournal ? s.pages : EMPTY_PAGES));

  const activeJournalSections = useMemo(
    () => (isBinderJournal ? sections.filter((s) => s.journal_id === activeJournalId) : EMPTY_SECTIONS),
    [isBinderJournal, sections, activeJournalId]
  );
  const activeJournalPages = useMemo(
    () => (isBinderJournal ? pages.filter((p) => p.journal_id === activeJournalId) : EMPTY_PAGES),
    [isBinderJournal, pages, activeJournalId]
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

  const activeSegmentId = useFocusStore((s) => s.activeSegmentId);
  const focusSessionId = useFocusStore((s) => s.focusSessionId);
  const initialCursorPosition = useFocusStore((s) => s.cursorPosition);
  const blur = useFocusStore((s) => s.blur);
  const handleChangeText = useFocusStore((s) => s.handleChangeText);

  const smartTypography = useSettingsStore((s) => s.smartTypography);
  const showWordCount = useSettingsStore((s) => s.showWordCount);
  const collapseLongEntries = useSettingsStore((s) => s.collapseLongEntries);
  const startupBehavior = useSettingsStore((s) => s.startupBehavior);
  const mediaBySegmentId = useDiaryMediaStore((s) => s.mediaBySegmentId);
  const keyboardHeight = useKeyboardHeight();

  const navigation = useNavigation();
  const route = useRoute<RouteProp<TabParamList, 'Journal'>>();

  const [editorFocusedSessionId, setEditorFocusedSessionId] = useState<number | null>(null);
  const [autoFocusSegmentId, setAutoFocusSegmentId] = useState<string | null>(null);
  const [zenMode, setZenMode] = useState(false);
  const [useCustomJournalOrder, setUseCustomJournalOrder] = useState(false);
  const [onThisDaySegs, setOnThisDaySegs] = useState<JournalSegment[]>([]);
  const [otdDismissedDate, setOtdDismissedDate] = useState<string | null>(null);
  const [hasLoadedFromDb, setHasLoadedFromDb] = useState(false);
  const [scrollPrefsLoaded, setScrollPrefsLoaded] = useState(false);
  const [todayDate, setTodayDate] = useState(() => toParentDate());
  const [autoStartVoiceNonce] = useState(0);
  const [flashSegmentId, setFlashSegmentId] = useState<string | null>(null);

  const scrollPositionsRef = useRef<Record<string, ScrollMemoryEntry>>({});
  const explicitDestinationClaimedRef = useRef(false);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mediaAddedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const visibleSegmentsRef = useRef<JournalSegment[]>([]);
  const selectionModeRef = useRef(false);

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
      if (mediaAddedTimerRef.current) clearTimeout(mediaAddedTimerRef.current);
      useJournalEditorChromeStore.getState().reset();
      useJournalModalsStore.getState().reset();
    };
  }, []);

  const hasSideJournals = useMemo(
    () => journals.some((j) => !j.is_main && j.id !== MAIN_JOURNAL_ID),
    [journals]
  );
  const archivedJournalIds = useMemo(() => {
    const set = new Set<string>();
    for (const j of journals) {
      if (!j.is_main && j.id !== MAIN_JOURNAL_ID && j.archived_at != null) set.add(j.id);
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
  const hasMultipleActiveJournals = useMemo(
    () =>
      journals.filter(
        (j) => j.is_main || j.id === MAIN_JOURNAL_ID || j.archived_at == null
      ).length > 1,
    [journals]
  );

  const activeJournalSegments = useMemo(() => {
    if (isBinderJournal && activePage) {
      return allActiveJournalSegments.filter((s) => getSegmentPageId(s) === activePage.id);
    }
    return allActiveJournalSegments;
  }, [isBinderJournal, activePage, allActiveJournalSegments]);
  const activeJournalSegmentsRef = useRef(activeJournalSegments);
  activeJournalSegmentsRef.current = activeJournalSegments;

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

  const itemYBridgeRef = useRef<Map<string, number>>(new Map());
  const scrollViewBridgeRef = useRef<import('react-native').ScrollView | null>(null);
  const search = useJournalSearch({
    activeJournalId,
    activeJournalSegments,
    archivedJournalIds,
    hasSideJournals,
    mediaBySegmentId,
    todayDate,
    reducedMotion,
    itemYRef: itemYBridgeRef,
    scrollViewRef: scrollViewBridgeRef,
  });
  visibleSegmentsRef.current = search.visibleSegments;

  const showingBinderIndex =
    isBinderJournal &&
    !activePage &&
    !search.isCrossJournalSearch &&
    !search.searchVisible &&
    !search.filterPerson &&
    !search.activeTagFilter;

  const omitDateDividers = Boolean(isBinderJournal && activePage && !search.isCrossJournalSearch);

  const [streamWindowCount, setStreamWindowCount] = useState(STREAM_WINDOW_STEP);
  const hiddenEarlierCount =
    !isBinderJournal && !search.isSearchActive && search.visibleSegments.length > streamWindowCount
      ? search.visibleSegments.length - streamWindowCount
      : 0;
  const hiddenSearchResultsCount =
    search.isSearchActive && search.visibleSegments.length > search.searchResultCap
      ? search.visibleSegments.length - search.searchResultCap
      : 0;
  const windowedSegments = useMemo(() => {
    if (hiddenEarlierCount > 0) return search.visibleSegments.slice(hiddenEarlierCount);
    if (hiddenSearchResultsCount > 0) return search.visibleSegments.slice(0, search.searchResultCap);
    return search.visibleSegments;
  }, [search.visibleSegments, hiddenEarlierCount, hiddenSearchResultsCount, search.searchResultCap]);
  const items: ListItem[] = useBuildItems(windowedSegments, omitDateDividers);

  const flushAllDraftsRef = useRef<() => void>(() => {});
  const scroll = useJournalScrollAndCaret({
    activeJournalId,
    activePageId,
    isBinderJournal,
    isSearchActive: search.isSearchActive,
    omitDateDividers,
    showingBinderIndex,
    hasLoadedFromDb,
    scrollPrefsLoaded,
    loading,
    keyboardHeight,
    editorFocusedSessionId,
    reducedMotion,
    lineHeight: readingStyle.lineHeight ?? 28,
    dayMediaSummaryByDate,
    activeJournalSegmentsRef,
    items,
    visibleSegments: search.visibleSegments,
    hiddenEarlierCount,
    streamWindowCount,
    setStreamWindowCount,
    activeSegmentId,
    autoFocusSegmentId,
    navigation: navigation as unknown as { addListener: (event: string, cb: () => void) => () => void },
    db,
    load,
    flushAllDrafts: () => flushAllDraftsRef.current(),
    triggerSegmentFlash,
    selectionModeRef,
    scrollPositionsRef,
    explicitDestinationClaimedRef,
  });
  itemYBridgeRef.current = scroll.itemYRef.current;
  scrollViewBridgeRef.current = scroll.scrollViewRef.current;

  const flushAllDrafts = useCallback(() => {
    for (const handle of scroll.inputHandlesRef.current.values()) {
      handle.flushDraft();
    }
  }, [scroll.inputHandlesRef]);
  flushAllDraftsRef.current = flushAllDrafts;

  useEffect(() => registerDraftDrainer(flushAllDrafts), [flushAllDrafts]);

  const renderedItems = scroll.renderedItems;
  const { dayCounts, firstSegIdByDate } = useMemo(() => {
    const counts = new Map<string, number>();
    const firstIds = new Map<string, string>();
    for (const s of windowedSegments) {
      if (!s.parent_date) continue;
      counts.set(s.parent_date, (counts.get(s.parent_date) ?? 0) + 1);
      if (!firstIds.has(s.parent_date)) firstIds.set(s.parent_date, s.id);
    }
    return { dayCounts: counts, firstSegIdByDate: firstIds };
  }, [windowedSegments]);

  const actions = useJournalBinderAndCrud({
    journals,
    activeJournalId,
    activeJournal,
    activePage,
    activeJournalSegments,
    allActiveJournalSegmentsLength: allActiveJournalSegments.length,
    isBinderJournal,
    isActiveJournalArchived,
    hasMultipleActiveJournals,
    isCrossJournalSearch: search.isCrossJournalSearch,
    searchVisible: search.searchVisible,
    filterPerson: search.filterPerson,
    activeTagFilter: search.activeTagFilter,
    zenMode,
    setZenMode,
    useCustomJournalOrder,
    setUseCustomJournalOrder,
    todayDate,
    setTodayDate,
    reducedMotion,
    inputHandlesRef: scroll.inputHandlesRef,
    scrollViewRef: scroll.scrollViewRef,
    visibleSegmentsRef,
    setSearchVisible: search.setSearchVisible,
    setActiveTagFilter: search.setActiveTagFilter,
    setFilterPerson: search.setFilterPerson,
    commitSearchQuery: search.commitSearchQuery,
    clearAllSearchFilters: search.clearAllSearchFilters,
    setAutoFocusSegmentId,
    setPendingScrollSegmentId: scroll.setPendingScrollSegmentId,
    setEditorFocusedSessionId,
    flushAllDrafts,
    persistCurrentScrollPosition: scroll.persistCurrentScrollPosition,
    cancelPendingCaretScroll: scroll.cancelPendingCaretScroll,
    navigation: navigation as unknown as {
      isFocused: () => boolean;
      addListener: (event: string, cb: () => void) => () => void;
      navigate: (name: string, params?: unknown) => void;
    },
  });
  selectionModeRef.current = actions.selectionMode;

  const collageLayout = useMemo(() => {
    if (actions.selectionMode || search.isCrossJournalSearch) {
      return { runsByStartId: EMPTY_COLLAGE_RUNS, skippedIds: EMPTY_STRING_SET };
    }
    const runsByStartId = new Map<string, CollageEntry[]>();
    const skippedIds = new Set<string>();
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.kind !== 'segment') continue;
      const seg = it.segment;
      if (!isMediaSegment(seg) || seg.segment_type !== 'photo') continue;
      if (skippedIds.has(seg.id)) continue;
      const media = mediaBySegmentId[seg.id];
      if (!media) continue;
      const run: CollageEntry[] = [{ seg, media }];
      for (let j = i + 1; j < items.length; j++) {
        const nxt = items[j];
        if (
          nxt.kind === 'segment' &&
          isMediaSegment(nxt.segment) &&
          nxt.segment.segment_type === 'photo' &&
          nxt.segment.parent_date === seg.parent_date
        ) {
          const nxtMedia = mediaBySegmentId[nxt.segment.id];
          if (nxtMedia) {
            run.push({ seg: nxt.segment, media: nxtMedia });
            continue;
          }
        }
        break;
      }
      if (run.length >= 2) {
        runsByStartId.set(seg.id, run);
        for (let k = 1; k < run.length; k++) skippedIds.add(run[k].seg.id);
      }
    }
    return { runsByStartId, skippedIds };
  }, [items, mediaBySegmentId, actions.selectionMode, search.isCrossJournalSearch]);

  useJournalLifecycleEffects({
    db,
    status,
    load,
    hasLoadedFromDb,
    setHasLoadedFromDb,
    scrollPrefsLoaded,
    setScrollPrefsLoaded,
    loading,
    activeJournalId,
    activePageId,
    activeBinderPageId: isBinderJournal ? (activePage?.id ?? null) : null,
    isBinderJournal,
    isActiveJournalArchived,
    todayDate,
    setTodayDate,
    startupBehavior,
    zenMode,
    colors,
    searchVisible: search.searchVisible,
    filterPerson: search.filterPerson,
    setSearchVisible: search.setSearchVisible,
    setFilterPerson: search.setFilterPerson,
    setRecentSearches: search.setRecentSearches,
    setOtdDismissedDate,
    setUseCustomJournalOrder,
    setOnThisDaySegs,
    setAutoFocusSegmentId,
    pendingScrollSegmentId: scroll.pendingScrollSegmentId,
    setPendingScrollSegmentId: scroll.setPendingScrollSegmentId,
    pendingScrollRestoreKeyRef: scroll.pendingScrollRestoreKeyRef,
    scrollPositionsRef,
    explicitDestinationClaimedRef,
    routeParams: route.params,
    navigation: navigation as unknown as {
      setOptions: (opts: Record<string, unknown>) => void;
      setParams?: (p: Record<string, undefined>) => void;
      addListener: (event: string, cb: () => void) => () => void;
      getParent?: () => { setOptions?: (opts: Record<string, unknown>) => void } | undefined;
    },
  });

  const handleToggleSearch = useCallback(() => {
    search.setSearchVisible((v) => {
      if (v) {
        search.clearAllSearchFilters();
      } else {
        flushAllDrafts();
        scroll.cancelPendingCaretScroll();
        setEditorFocusedSessionId(null);
        blur();
      }
      return !v;
    });
  }, [search.setSearchVisible, search.clearAllSearchFilters, flushAllDrafts, scroll.cancelPendingCaretScroll, blur]);

  const handleEnterZenMode = useCallback(() => setZenMode(true), []);
  const handleOpenSettings = useCallback(() => navigation.navigate('Settings' as never), [navigation]);
  const handleOpenWord = useCallback(
    (params: Record<string, unknown>) =>
      (navigation as { navigate: (name: string, params?: unknown) => void }).navigate('Word', params),
    [navigation]
  );
  const handleAutoFocusConsumed = useCallback((segId: string) => {
    setAutoFocusSegmentId((prev) => (prev === segId ? null : prev));
  }, []);
  const handleOpenCalendar = useCallback(() => useJournalModalsStore.getState().setCalendarOpen(true), []);
  const handleOpenTemplates = useCallback(() => useJournalModalsStore.getState().setTemplatesOpen(true), []);
  const handleOpenPeoplePicker = useCallback(() => useJournalModalsStore.getState().openMemoriesSheet('people'), []);
  const handleVoiceMediaAdded = useCallback(() => {
    scroll.scrollViewRef.current?.scrollToEnd({ animated: !reducedMotion });
  }, [scroll.scrollViewRef, reducedMotion]);
  const handleCaptureMediaAdded = useCallback(() => {
    if (mediaAddedTimerRef.current) clearTimeout(mediaAddedTimerRef.current);
    mediaAddedTimerRef.current = setTimeout(() => {
      mediaAddedTimerRef.current = null;
      scroll.scrollViewRef.current?.scrollToEnd({ animated: !reducedMotion });
    }, 180);
  }, [scroll.scrollViewRef, reducedMotion]);
  const handleCaptureTriggerEchoes = useCallback(
    (txt: string) => actions.handleTriggerEchoes(txt),
    [actions.handleTriggerEchoes]
  );

  useJournalHeader({
    navigation: navigation as unknown as { setOptions: (opts: Record<string, unknown>) => void },
    colors,
    styles,
    searchVisible: search.searchVisible,
    isMainJournal,
    activeJournal,
    hasSideJournals,
    selectionMode: actions.selectionMode,
    selectedCount: actions.selectedIds.size,
    showingBinderIndex,
    isActiveJournalArchived,
    headerQuickSwitchGesture: actions.headerQuickSwitchGesture,
    onSelectAll: actions.handleSelectAll,
    onExitSelectionMode: actions.exitSelectionMode,
    onToggleSearch: handleToggleSearch,
    onEnterZenMode: handleEnterZenMode,
    onOpenSettings: handleOpenSettings,
    flushAllDrafts,
    blur,
  });

  const streamDates = isBinderJournal ? EMPTY_DATES : activeJournalDates;
  const showEmptyPrompt = useMemo(
    () =>
      !search.searchVisible &&
      !search.filterPerson &&
      !search.activeTagFilter &&
      (activeJournalSegments.length === 0 ||
        (activeJournalSegments.length === 1 &&
          isTextSegment(activeJournalSegments[0]) &&
          (activeJournalSegments[0].text ?? '').length === 0)),
    [search.searchVisible, search.filterPerson, search.activeTagFilter, activeJournalSegments]
  );
  const isKeyboardBarVisible = Boolean(
    !actions.selectionMode &&
      keyboardHeight > 0 &&
      activeSegmentId &&
      editorFocusedSessionId != null &&
      !search.searchVisible &&
      !showingBinderIndex &&
      !isActiveJournalArchived
  );
  const activeSegmentText = useMemo(() => {
    if (isKeyboardBarVisible || !activeSegmentId) return null;
    const found = activeJournalSegments.find((s) => s.id === activeSegmentId);
    return found && isTextSegment(found) ? found.text : null;
  }, [isKeyboardBarVisible, activeSegmentId, activeJournalSegments]);
  const lastVisibleIsMedia = useMemo(() => {
    if (search.visibleSegments.length === 0) return false;
    return isMediaSegment(search.visibleSegments[search.visibleSegments.length - 1]);
  }, [search.visibleSegments]);
  const canMergeSelected = useMemo(() => {
    if (actions.selectedIds.size < 2) return false;
    return (
      useJournalStore
        .getState()
        .segments.filter((s) => actions.selectedIds.has(s.id) && isTextSegment(s)).length >= 2
    );
  }, [actions.selectedIds]);
  const showOnThisDayBanner =
    !isBinderJournal &&
    !search.isSearchActive &&
    !actions.selectionMode &&
    !zenMode &&
    onThisDaySegs.length > 0 &&
    otdDismissedDate !== todayDate;
  const canDirectEdit =
    !actions.selectionMode && !search.isCrossJournalSearch && !isActiveJournalArchived;
  const footerMinHeight =
    items.length <= 4 ? Math.max(280, scroll.listHeight > 0 ? scroll.listHeight - 140 : 380) : 200;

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
      {zenMode ? (
        <JournalZenExitPill
          topInset={insets.top}
          colors={colors}
          styles={styles}
          onExit={() => setZenMode(false)}
        />
      ) : null}

      {!zenMode && isActiveJournalArchived && activeJournal ? (
        <JournalArchivedBanner
          journalId={activeJournal.id}
          colors={colors}
          styles={styles}
          onUnarchive={unarchiveJournal}
        />
      ) : null}

      {!zenMode && (search.searchVisible || search.filterPerson || search.activeTagFilter) ? (
        <JournalSearchBar
          searchVisible={search.searchVisible}
          searchInputRef={search.searchInputRef}
          searchInputDraft={search.searchInputDraft}
          isCrossJournalSearch={search.isCrossJournalSearch}
          semanticSearching={search.semanticSearching}
          isSearchActive={search.isSearchActive}
          matchCount={search.visibleSegments.length}
          activeSearchMatchIdx={search.activeSearchMatchIdx}
          recentSearches={search.recentSearches}
          hasSideJournals={hasSideJournals}
          searchScope={search.searchScope}
          hasArchivedJournals={archivedJournalIds.size > 0}
          includeArchivedInSearch={search.includeArchivedInSearch}
          activeFilter={search.activeFilter}
          existingTags={search.existingTags}
          activeTagFilter={search.activeTagFilter}
          dateRangeFilter={search.dateRangeFilter}
          customFromDate={search.customFromDate}
          customToDate={search.customToDate}
          filterPerson={search.filterPerson}
          colors={colors}
          styles={styles}
          onCommitSearchQuery={search.commitSearchQuery}
          onRecordRecentSearch={search.recordRecentSearch}
          onStepSearchMatch={search.stepSearchMatch}
          onClearRecentSearches={search.handleClearRecentSearches}
          onSetSearchScope={search.setSearchScope}
          onToggleIncludeArchived={search.handleToggleIncludeArchived}
          onSetActiveFilter={search.setActiveFilter}
          onOpenPeoplePicker={handleOpenPeoplePicker}
          onToggleTagFilter={search.handleToggleTagFilter}
          onClearTagFilter={search.handleClearTagFilter}
          onSetDateRangeFilter={search.setDateRangeFilter}
          onSetCustomFromDate={search.setCustomFromDate}
          onSetCustomToDate={search.setCustomToDate}
          onClearPersonFilter={search.handleClearPersonFilter}
        />
      ) : null}

      {showingBinderIndex && activeJournal ? (
        <BinderIndexView
          journal={activeJournal}
          sections={activeJournalSections}
          pages={activeJournalPages}
          segments={allActiveJournalSegments}
          isArchived={isActiveJournalArchived}
          onOpenPage={actions.handleBinderOpenPage}
          onCreatePage={actions.handleCreateAndOpenBinderPage}
          onCreateSection={actions.handleBinderCreateSection}
          onRenameSection={renameSection}
          onDeleteSection={deleteSection}
          onMovePageToSection={movePageToSection}
          onRequestMovePageToJournal={actions.handleBinderRequestMovePage}
          onRequestMovePagesToJournal={actions.handleBinderRequestMovePages}
          onBatchMovePagesToSection={actions.handleBinderBatchMovePages}
          onTogglePinPage={togglePagePin}
          onDuplicatePage={actions.handleBinderDuplicatePage}
          onExportPage={actions.handleBinderExportPage}
          onSoftDeletePages={actions.handleSoftDeleteBinderPages}
          onDeletePage={deletePage}
        />
      ) : (
        <>
          {!zenMode && isBinderJournal && activePage && !search.isCrossJournalSearch ? (
            <JournalBinderPageBar
              activeJournal={activeJournal}
              activePage={activePage}
              activePageSection={activePageSection}
              activeJournalSegments={activeJournalSegments}
              isActiveJournalArchived={isActiveJournalArchived}
              pageTitleDraft={actions.pageTitleDraft}
              colors={colors}
              styles={styles}
              onChangeTitleDraft={actions.setPageTitleDraft}
              onBackToIndex={() => {
                scroll.persistCurrentScrollPosition();
                flushAllDrafts();
                Keyboard.dismiss();
                blur();
                actions.handleClearSelectedIds();
                setActivePage(null);
              }}
              onTogglePagePin={togglePagePin}
              onRenamePage={renamePage}
              onFocusTitle={() => {
                flushAllDrafts();
                scroll.cancelPendingCaretScroll();
                setEditorFocusedSessionId(null);
                useJournalEditorChromeStore.getState().setAutocompleteToken(null);
                blur();
              }}
              onRequestMovePage={actions.handleBinderRequestMovePage}
            />
          ) : null}

          <View style={styles.listFlex} onLayout={scroll.handleListLayout}>
            <JournalSaveBadge />
            <JournalPinnedHeader
              visible={!omitDateDividers && !zenMode}
              scrollYAnim={scroll.scrollYAnim}
              formatDateLabel={formatDateLabel}
              onPressCalendar={handleOpenCalendar}
            />

            <Animated.ScrollView
              ref={scroll.scrollViewRef as never}
              style={styles.listFlex}
              contentContainerStyle={[
                styles.listContent,
                zenMode && { paddingTop: Math.max(spacing.xl, insets.top + 48) },
              ]}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'none'}
              scrollEventThrottle={16}
              onScroll={scroll.onNativeScroll}
              onScrollBeginDrag={scroll.handleScrollBeginDrag}
              onScrollEndDrag={scroll.persistCurrentScrollPosition}
              onMomentumScrollEnd={scroll.persistCurrentScrollPosition}
              onContentSizeChange={scroll.handleContentSizeChange}
              refreshControl={
                !isBinderJournal ? (
                  <RefreshControl
                    refreshing={scroll.refreshingStream}
                    onRefresh={scroll.handlePullRefresh}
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
                    onPress={scroll.handleLoadEarlier}
                    style={({ pressed }) => [styles.loadEarlierBtn, pressed && styles.pressed]}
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

              {showOnThisDayBanner ? (
                <JournalOnThisDayBanner
                  first={onThisDaySegs[0]}
                  todayDate={todayDate}
                  colors={colors}
                  styles={styles}
                  onPressEntry={(id) => scroll.setPendingScrollSegmentId(id)}
                  onDismiss={setOtdDismissedDate}
                />
              ) : null}

              {search.isSearchActive && search.visibleSegments.length === 0 ? (
                <EmptyState
                  icon={<Feather name="search" size={22} color={colors.accent} />}
                  title="No matching entries"
                  subtitle="Try a different keyword or clear your active filters."
                  primaryActionLabel="Clear filters"
                  onPrimaryAction={search.clearAllSearchFilters}
                />
              ) : null}

              {scroll.topSpacerHeight > 0 ? <View style={{ height: scroll.topSpacerHeight }} /> : null}

              {renderedItems.map((item) => {
                if (item.kind === 'date_divider') {
                  return (
                    <JournalDateDividerRow
                      key={`dd-${item.parentDate}`}
                      parentDate={item.parentDate}
                      label={item.label}
                      summary={dayMediaSummaryByDate.get(item.parentDate)}
                      firstSegId={firstSegIdByDate.get(item.parentDate)}
                      selectionMode={actions.selectionMode}
                      isCrossJournalSearch={search.isCrossJournalSearch}
                      styles={styles}
                      onLayoutDateDivider={scroll.handleLayoutDateDivider}
                      onPressDateDivider={scroll.handlePressDateDivider}
                      onLongPressDateDivider={actions.enterSelectionMode}
                    />
                  );
                }

                if (item.kind === 'verse_day') {
                  return (
                    <JournalVerseRow
                      key={`vod-${item.parentDate}`}
                      reference={item.ref}
                      text={item.text}
                      styles={styles}
                    />
                  );
                }

                const seg = item.segment;
                const isSelected = actions.selectedIds.has(seg.id);
                const provenanceLabel = search.isCrossJournalSearch
                  ? (journalNameById.get(getSegmentJournalId(seg)) ?? 'Main Journal')
                  : null;
                const sameDayCount = seg.parent_date ? (dayCounts.get(seg.parent_date) ?? 1) : 1;

                if (isMediaSegment(seg)) {
                  const mediaItem = mediaBySegmentId[seg.id];
                  if (!mediaItem || collageLayout.skippedIds.has(seg.id)) return null;
                  const collageRun = collageLayout.runsByStartId.get(seg.id);
                  if (collageRun) {
                    return (
                      <JournalPhotoCollageRow
                        key={`collage-${seg.id}`}
                        startSegId={seg.id}
                        entries={collageRun}
                        isFlashing={
                          flashSegmentId !== null &&
                          collageRun.some((r) => r.seg.id === flashSegmentId)
                        }
                        colors={colors}
                        styles={styles}
                        onLayoutCollage={scroll.handleLayoutCollage}
                        onOpenPhotoGallery={actions.handleOpenPhotoGallery}
                        onLongPressSegment={actions.enterSelectionMode}
                        onCopyOcr={actions.handleCopyOcr}
                      />
                    );
                  }
                  return (
                    <JournalMediaRow
                      key={`seg-${seg.id}`}
                      segment={seg}
                      mediaItem={mediaItem}
                      isSelected={isSelected}
                      selectionMode={actions.selectionMode}
                      showReorder={isBinderJournal || sameDayCount > 1}
                      provenanceLabel={provenanceLabel}
                      isFlashing={flashSegmentId === seg.id}
                      colors={colors}
                      styles={styles}
                      onLayoutItem={scroll.handleLayoutSegmentItem}
                      onSelectPerson={actions.handleMediaSelectPerson}
                      onTriggerEchoes={actions.handleTriggerEchoes}
                      onOpenPhotoGallery={actions.handleOpenPhotoGallery}
                      onInsertTextBelow={actions.handleInsertTextBelowSegment}
                      onLongPressSegment={actions.enterSelectionMode}
                      onToggleSelect={actions.handleRowToggleSelect}
                      onMoveOrder={actions.handleRowMoveOrder}
                      onJumpProvenance={actions.handleRowJumpProvenance}
                    />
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
                    <JournalActiveTextRow
                      key={`seg-${seg.id}`}
                      segment={seg}
                      fontSize={readingStyle.fontSize ?? 18}
                      lineHeight={readingStyle.lineHeight ?? 28}
                      colors={colors}
                      showPlaceholder={!showEmptyPrompt}
                      shouldAutoFocus={autoFocusSegmentId === seg.id}
                      initialCursorPos={activeSegmentId === seg.id ? initialCursorPosition : null}
                      focusSessionId={focusSessionId}
                      smartTypography={smartTypography}
                      isFlashing={flashSegmentId === seg.id}
                      styles={styles}
                      onLayoutItem={scroll.handleLayoutSegmentItem}
                      onAutoFocusConsumed={handleAutoFocusConsumed}
                      registerHandle={scroll.registerInputHandle}
                      onSyncText={handleChangeText}
                      onFocusSegment={actions.handleTextBlockFocus}
                      onBlurSegment={actions.handleTextBlockBlur}
                      onBackspaceAtStart={actions.handleTextBlockBackspaceAtStart}
                      onCaretPositionY={scroll.handleCaretPositionY}
                      onAutocompleteChange={actions.handleTextBlockAutocompleteChange}
                      onUndoStateChange={actions.handleTextBlockUndoStateChange}
                      onFirstLineCommit={actions.handleBinderFirstLineCommit}
                    />
                  );
                }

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
                    highlightQuery={search.searchQuery.trim() || undefined}
                    isActiveSearchMatch={search.activeSearchMatchId === seg.id}
                    canDirectEdit={canDirectEdit}
                    isSelected={isSelected}
                    selectionMode={actions.selectionMode}
                    showReorder={isBinderJournal || sameDayCount > 1}
                    provenanceLabel={provenanceLabel}
                    isFlashing={flashSegmentId === seg.id}
                    styles={styles}
                    onLayoutItem={scroll.handleLayoutSegmentItem}
                    onPressEdit={actions.handleRowPressEdit}
                    onLongPressMenu={actions.handleRowLongPressMenu}
                    onToggleCheckbox={actions.handleToggleCheckbox}
                    onPressScriptureRef={actions.handleRowPressScriptureRef}
                    onPressTag={actions.handleRowPressTag}
                    onPressMention={actions.handleRowPressMention}
                    onToggleStar={actions.handleRowToggleStar}
                    onRequestMove={actions.handleRowRequestMove}
                    onRequestDelete={actions.handleRowRequestDelete}
                    onToggleSelect={actions.handleRowToggleSelect}
                    onMoveOrder={actions.handleRowMoveOrder}
                    onJumpProvenance={actions.handleRowJumpProvenance}
                  />
                );
              })}

              {scroll.bottomSpacerHeight > 0 ? <View style={{ height: scroll.bottomSpacerHeight }} /> : null}

              {hiddenSearchResultsCount > 0 ? (
                <View style={styles.loadEarlierWrap}>
                  <Pressable
                    onPress={search.handleLoadMoreSearchResults}
                    style={({ pressed }) => [styles.loadEarlierBtn, pressed && styles.pressed]}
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
                onPress={actions.handleEmptyAreaPress}
                style={[styles.footerTapArea, { minHeight: footerMinHeight, paddingBottom: 124 }]}
                accessibilityRole="button"
                accessibilityLabel="Tap to write below the last entry"
              >
                {lastVisibleIsMedia && !isActiveJournalArchived ? (
                  <Text style={styles.continueWritingText}>Continue writing…</Text>
                ) : null}
              </Pressable>
            </Animated.ScrollView>

            {!isBinderJournal && !actions.selectionMode && !zenMode && !search.isSearchActive ? (
              <ConnectedJournalDateScrubber
                dates={streamDates}
                fallbackDate={streamDates[0] ?? null}
                onSelectDate={scroll.handleJumpToDate}
              />
            ) : null}

            <JournalTodayPill
              allowed={!zenMode && !actions.selectionMode && keyboardHeight === 0}
              onPressToday={scroll.handlePressToday}
            />

            {showEmptyPrompt ? (
              <JournalEmptyOverlay
                isActiveJournalArchived={isActiveJournalArchived}
                colors={colors}
                styles={styles}
              />
            ) : null}
          </View>
        </>
      )}

      <VoiceRecorderHost onMediaAdded={handleVoiceMediaAdded} />

      {actions.selectionMode ? (
        <JournalSelectionBar
          isBinderJournal={isBinderJournal}
          canMergeSelected={canMergeSelected}
          colors={colors}
          styles={styles}
          onMove={actions.handleOpenMoveSheet}
          onChangeDate={actions.handleOpenSelectionDate}
          onMerge={actions.handleMergeSelected}
          onStar={actions.handleStarSelected}
          onCopy={actions.handleCopySelected}
          onDelete={actions.handleDeleteSelected}
        />
      ) : isKeyboardBarVisible ? (
        <ConnectedJournalKeyboardBar
          onBarHeightChange={scroll.handleKeyboardBarHeightChange}
          onUndo={actions.handleKeyboardUndo}
          onRedo={actions.handleKeyboardRedo}
          onToggleBullet={actions.handleKeyboardBullet}
          onToggleCheckbox={actions.handleKeyboardCheckbox}
          onToggleBlockquote={actions.handleKeyboardBlockquote}
          onInsertTimestamp={actions.handleKeyboardTimestamp}
          onInsertHash={actions.handleKeyboardHash}
          onInsertAt={actions.handleKeyboardAt}
          onOpenTemplates={handleOpenTemplates}
          onSplit={actions.handleKeyboardSplit}
          onPickTag={actions.handlePickAutocompleteTag}
          onPickPerson={actions.handlePickAutocompletePerson}
          onDone={actions.handleKeyboardDone}
        />
      ) : !isActiveJournalArchived && !showingBinderIndex && !zenMode ? (
        <DiaryCaptureBar
          activeEntryText={activeSegmentText}
          autoStartVoiceNonce={autoStartVoiceNonce}
          onTriggerEchoes={handleCaptureTriggerEchoes}
          onMediaAdded={handleCaptureMediaAdded}
        />
      ) : null}

      <JournalModalsHost
        journals={journals}
        pages={pages}
        activeJournalId={activeJournalId}
        activeJournal={activeJournal}
        activeJournalSegments={activeJournalSegments}
        activePage={activePage}
        isMainJournal={isMainJournal}
        isBinderJournal={isBinderJournal}
        isCrossJournalSearch={search.isCrossJournalSearch}
        useCustomJournalOrder={useCustomJournalOrder}
        selectedIds={actions.selectedIds}
        todayDate={todayDate}
        onSelectJournal={actions.handleSelectJournal}
        onReorderJournals={actions.handleReorderJournals}
        onResetJournalOrder={actions.handleResetJournalOrder}
        onMoveToJournal={actions.handleMoveToJournal}
        onCreateAndMove={actions.handleCreateAndMove}
        onJumpToDate={scroll.handleJumpToDate}
        onPickTemplate={actions.handlePickTemplate}
        onOpenWord={handleOpenWord}
        onClearSelectedIds={actions.handleClearSelectedIds}
        onEnterSelectionMode={actions.enterSelectionMode}
        onSoftDeleteSegmentList={actions.handleSoftDeleteSegmentList}
        onTriggerEchoes={actions.handleTriggerEchoes}
        onOpenEchoCard={actions.handleOpenEchoCard}
        onOpenSettings={handleOpenSettings}
        onSelectPersonFilter={actions.handleMediaSelectPerson}
        onSelectMemory={actions.handleSelectMemory}
      />
    </View>
  );
}
