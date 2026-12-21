/**
 * Journal screen — the primary writing & Multimodal Life Diary surface.
 *
 * A continuous, auto-saving document rendered in a ScrollView of typed
 * segments using uncontrolled native JournalTextBlock inputs for flicker-free
 * 1-tap editing and automatic caret-above-keyboard scrolling.
 *
 * When a user opts into BYOK OpenRouter in Settings, the Journal quietly
 * unlocks Voice notes, Photo memories, Video memories, People tagging,
 * filter pills, a Memories & People gallery sheet, and semantic diary search.
 * Without an OpenRouter key, those controls remain completely hidden.
 */

import {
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
  Alert,
  AppState,
  Keyboard,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';

import {
  fontFamilies,
  layout,
  radii,
  serifText,
  spacing,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';
import { useDbStore } from '../db/dbStore';
import {
  MAIN_JOURNAL_ID,
  parseVerseRefParts,
  type DiaryMediaItem,
  type DiaryPerson,
  type JournalSegment,
  type ResonanceCard,
  type ResonanceResult,
  createSegment,
  getJournalLayoutMode,
  getSegmentJournalId,
  getSegmentPageId,
  resolveStreamTodayState,
  toParentDate,
  formatDateLong,
  isTextSegment,
  isMediaSegment,
} from '@resonance/core';
import { useJournalStore, type MoveUndoSnapshot } from '../journal/journalStore';
import { useFocusStore } from '../journal/focusManager';
import { useReadingTextStyle, useSettingsStore } from '../settings/settingsStore';
import { useOpenRouterStore } from '../openrouter/openrouterStore';
import {
  buildDiarySearchableText,
  useDiaryMediaStore,
} from '../diary/diaryMediaService';
import {
  findResonance,
  searchDiarySemantic,
} from '../embedding/resonanceService';
import { DiaryCaptureBar } from '../components/DiaryCaptureBar';
import {
  JournalTextBlock,
  type JournalTextBlockHandle,
} from '../components/JournalTextBlock';
import { useKeyboardHeight } from '../utils/useKeyboardHeight';
import { DiaryMediaCard } from '../components/DiaryMediaCard';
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
import type { TabParamList } from '../navigation/RootNavigator';

// ── Item types for the journal canvas ────────────────────────────────────────

type ListItem =
  | { kind: 'segment'; segment: JournalSegment }
  | { kind: 'verse_day'; ref: string; text: string; parentDate: string }
  | { kind: 'date_divider'; label: string; parentDate: string };

type DiaryFilter = 'all' | 'text' | 'voice' | 'photo' | 'video';

// ── Component ───────────────────────────────────────────────────────────────

const STREAM_WINDOW_STEP = 48;

const stylesCache = new WeakMap<ThemeColors, ReturnType<typeof createStyles>>();
function getStyles(colors: ThemeColors) {
  let cached = stylesCache.get(colors);
  if (!cached) {
    cached = createStyles(colors);
    stylesCache.set(colors, cached);
  }
  return cached;
}

export function JournalScreen(): ReactNode {
  const { colors } = useTheme();
  const styles = getStyles(colors);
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
  const loading = useJournalStore((s) => s.loading);
  const load = useJournalStore((s) => s.load);
  const setActiveJournal = useJournalStore((s) => s.setActiveJournal);
  const setActivePage = useJournalStore((s) => s.setActivePage);
  const createJournal = useJournalStore((s) => s.createJournal);
  const renameJournal = useJournalStore((s) => s.renameJournal);
  const archiveJournal = useJournalStore((s) => s.archiveJournal);
  const unarchiveJournal = useJournalStore((s) => s.unarchiveJournal);
  const deleteJournal = useJournalStore((s) => s.deleteJournal);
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

  const activeSegmentId = useFocusStore((s) => s.activeSegmentId);
  const focusSegment = useFocusStore((s) => s.focusSegment);
  const blur = useFocusStore((s) => s.blur);
  const handleChangeText = useFocusStore((s) => s.handleChangeText);
  const handleBackspace = useFocusStore((s) => s.handleBackspace);
  const keyboardHeight = useKeyboardHeight();

  const hasOpenRouterKey = useOpenRouterStore((s) => s.hasKey);
  const routingMode = useOpenRouterStore((s) => s.routingMode);
  const orFeatures = useOpenRouterStore((s) => s.features);
  const developerOptionsEnabled = useSettingsStore((s) => s.developerOptionsEnabled);
  const diaryMediaUnlocked =
    hasOpenRouterKey &&
    routingMode === 'cloud_with_fallback' &&
    (orFeatures.voice || orFeatures.photosAndVideos);

  const mediaBySegmentId = useDiaryMediaStore((s) => s.mediaBySegmentId);
  const allPeople = useDiaryMediaStore((s) => s.people);
  const deleteMediaMemory = useDiaryMediaStore((s) => s.deleteMediaMemory);

  const navigation = useNavigation();
  const route = useRoute<RouteProp<TabParamList, 'Journal'>>();
  const scrollViewRef = useRef<ScrollView>(null);
  const inputHandlesRef = useRef<Map<string, JournalTextBlockHandle>>(new Map());
  const itemYRef = useRef<Map<string, number>>(new Map());
  const scrollOffsetRef = useRef(0);
  const viewportHeightRef = useRef(0);
  const lastCaretYRef = useRef<number | null>(null);
  const [listHeight, setListHeight] = useState(0);
  const [autoFocusSegmentId, setAutoFocusSegmentId] = useState<string | null>(null);
  const [streamWindowCount, setStreamWindowCount] = useState(STREAM_WINDOW_STEP);

  const [searchVisible, setSearchVisible] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchScope, setSearchScope] = useState<'current' | 'all'>('current');
  const [includeArchivedInSearch, setIncludeArchivedInSearch] = useState(false);
  const [semanticMatchIds, setSemanticMatchIds] = useState<Set<string> | null>(null);
  const [semanticSearching, setSemanticSearching] = useState(false);
  const [activeFilter, setActiveFilter] = useState<DiaryFilter>('all');
  const [filterPerson, setFilterPerson] = useState<DiaryPerson | null>(null);

  const [switcherOpen, setSwitcherOpen] = useState(false);

  // Selection Mode & Move-to-Journal state (Req 6)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const selectionMode = selectedIds.size > 0;
  const [moveSheetOpen, setMoveSheetOpen] = useState(false);
  const [movingPageId, setMovingPageId] = useState<string | null>(null);
  const [pageTitleDraft, setPageTitleDraft] = useState('');
  const [undoToast, setUndoToast] = useState<{
    message: string;
    snapshot: MoveUndoSnapshot;
  } | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [memoriesSheetOpen, setMemoriesSheetOpen] = useState(false);
  const [memoriesInitialTab, setMemoriesInitialTab] = useState<'people' | 'gallery'>('gallery');

  // Inline Echoes sheet for multimodal memories
  const [echoModalOpen, setEchoModalOpen] = useState(false);
  const [echoLoading, setEchoLoading] = useState(false);
  const [echoResult, setEchoResult] = useState<ResonanceResult | null>(null);

  const [hasLoadedFromDb, setHasLoadedFromDb] = useState(false);
  const [todayDate, setTodayDate] = useState(() => toParentDate());
  const lastAutoScrolledKeyRef = useRef<string | null>(null);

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

  // ── Handle deep-link filter params from Patterns tab ───────────────────
  useEffect(() => {
    const personId = route.params?.filterPersonId;
    if (personId) {
      const found = allPeople.find((p) => p.id === personId) ?? null;
      if (found) {
        setFilterPerson(found);
        setSearchVisible(true);
      }
    }
  }, [route.params?.filterPersonId, allPeople]);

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

  const ensureCaretVisible = useCallback(
    (caretY: number, animated = true) => {
      lastCaretYRef.current = caretY;
      const vpH = viewportHeightRef.current;
      if (vpH <= 0) return;
      const bottomClearance = diaryMediaUnlocked ? 112 : 68;
      const topClearance = 28;
      const currentY = scrollOffsetRef.current;
      const visibleBottom = currentY + vpH - bottomClearance;
      const visibleTop = currentY + topClearance;

      if (caretY > visibleBottom) {
        const targetY = Math.max(0, caretY - (vpH - bottomClearance));
        scrollViewRef.current?.scrollTo({ y: targetY, animated });
      } else if (caretY < visibleTop) {
        const targetY = Math.max(0, caretY - topClearance);
        scrollViewRef.current?.scrollTo({ y: targetY, animated });
      }
    },
    [diaryMediaUnlocked]
  );

  const handleCaretPositionY = useCallback(
    (_segmentId: string, caretY: number) => {
      ensureCaretVisible(caretY, true);
    },
    [ensureCaretVisible]
  );

  const handleAutoFocusConsumed = useCallback((segmentId: string) => {
    setAutoFocusSegmentId((prev) => (prev === segmentId ? null : prev));
  }, []);

  useEffect(() => {
    if (keyboardHeight <= 0) return;
    const timer = setTimeout(() => {
      const activeId = useFocusStore.getState().activeSegmentId;
      const handle = activeId ? inputHandlesRef.current.get(activeId) : null;
      const caretY = handle ? handle.getCaretY() : lastCaretYRef.current;
      if (caretY != null) {
        ensureCaretVisible(caretY, true);
      }
    }, 80);
    return () => clearTimeout(timer);
  }, [keyboardHeight, ensureCaretVisible]);

  useEffect(() => {
    const appSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'background' || nextState === 'inactive') {
        flushAllDrafts();
      }
    });
    const navBlurUnsub = navigation.addListener('blur', flushAllDrafts);
    return () => {
      appSub.remove();
      navBlurUnsub();
    };
  }, [navigation, flushAllDrafts]);

  useEffect(() => {
    setStreamWindowCount(STREAM_WINDOW_STEP);
    itemYRef.current.clear();
  }, [activeJournalId, activePageId]);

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
  const isCrossJournalSearch =
    searchVisible && hasSideJournals && searchScope === 'all';

  // ── Debounced semantic diary search (scoped by journal; Req 7) ─────────
  useEffect(() => {
    const q = searchQuery.trim();
    if (q.length < 3) {
      setSemanticMatchIds(null);
      setSemanticSearching(false);
      return;
    }
    let cancelled = false;
    setSemanticSearching(true);
    const timer = setTimeout(() => {
      const searchOpts = isCrossJournalSearch
        ? !includeArchivedInSearch && archivedJournalIds.size > 0
          ? { excludeJournalIds: Array.from(archivedJournalIds) }
          : undefined
        : { journalId: activeJournalId };
      void searchDiarySemantic(q, 30, searchOpts)
        .then((hits) => {
          if (cancelled) return;
          setSemanticMatchIds(new Set(hits.map((h) => h.segmentId)));
        })
        .catch(() => {
          if (!cancelled) setSemanticMatchIds(null);
        })
        .finally(() => {
          if (!cancelled) setSemanticSearching(false);
        });
    }, 320);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    searchQuery,
    isCrossJournalSearch,
    activeJournalId,
    includeArchivedInSearch,
    archivedJournalIds,
  ]);

  const activeJournal = useMemo(
    () => journals.find((j) => j.id === activeJournalId) ?? journals[0] ?? null,
    [journals, activeJournalId]
  );
  const isMainJournal = !activeJournal || activeJournal.is_main || activeJournal.id === MAIN_JOURNAL_ID;
  const isActiveJournalArchived = Boolean(activeJournal && !isMainJournal && activeJournal.archived_at != null);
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
    !filterPerson;

  const handleSelectJournal = useCallback(
    (journalId: string) => {
      flushAllDrafts();
      Keyboard.dismiss();
      blur();
      setSelectedIds(new Set());
      setActiveJournal(journalId);
    },
    [flushAllDrafts, blur, setActiveJournal]
  );

  const enterSelectionMode = useCallback(
    (segmentId: string) => {
      flushAllDrafts();
      Keyboard.dismiss();
      blur();
      setSelectedIds(new Set([segmentId]));
    },
    [flushAllDrafts, blur]
  );

  const toggleSelectSegment = useCallback((segmentId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(segmentId)) {
        next.delete(segmentId);
      } else {
        next.add(segmentId);
      }
      return next;
    });
  }, []);

  const exitSelectionMode = useCallback(() => {
    setSelectedIds(new Set());
    setMoveSheetOpen(false);
  }, []);

  const showMoveUndoToast = useCallback(
    (count: number, targetName: string, snapshot: MoveUndoSnapshot) => {
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
      const label = count === 1 ? '1 entry' : `${count} entries`;
      setUndoToast({
        message: `Moved ${label} to ${targetName}`,
        snapshot,
      });
      undoTimerRef.current = setTimeout(() => {
        setUndoToast(null);
        undoTimerRef.current = null;
      }, 4000);
    },
    []
  );

  useEffect(() => {
    return () => {
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    };
  }, []);

  const handleMoveToJournal = useCallback(
    (targetJournalId: string) => {
      blur();
      if (movingPageId) {
        const pid = movingPageId;
        setMovingPageId(null);
        setMoveSheetOpen(false);
        void movePageToJournal(pid, targetJournalId).then((snapshot) => {
          if (snapshot) {
            const target = journals.find((j) => j.id === targetJournalId);
            const targetName =
              !target || target.is_main || target.id === MAIN_JOURNAL_ID
                ? 'Main Journal'
                : target.name;
            showMoveUndoToast(Math.max(1, snapshot.movedIds.length), targetName, snapshot);
          }
        });
        return;
      }
      const ids = Array.from(selectedIds);
      const snapshot = moveSegments(ids, targetJournalId);
      setSelectedIds(new Set());
      setMoveSheetOpen(false);
      if (snapshot) {
        const target = journals.find((j) => j.id === targetJournalId);
        const targetName =
          !target || target.is_main || target.id === MAIN_JOURNAL_ID
            ? 'Main Journal'
            : target.name;
        showMoveUndoToast(snapshot.movedIds.length, targetName, snapshot);
      }
    },
    [blur, movingPageId, movePageToJournal, selectedIds, moveSegments, journals, showMoveUndoToast]
  );

  const handleCreateAndMove = useCallback(
    async (name: string) => {
      const created = await createJournal(name);
      handleMoveToJournal(created.id);
    },
    [createJournal, handleMoveToJournal]
  );

  const handleUndoMove = useCallback(() => {
    if (!undoToast) return;
    if (undoTimerRef.current) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    restoreMoveUndo(undoToast.snapshot);
    setUndoToast(null);
  }, [undoToast, restoreMoveUndo]);

  const handleDeleteSelected = useCallback(() => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    const countLabel = ids.length === 1 ? '1 selected entry' : `${ids.length} selected entries`;
    Alert.alert(
      `Delete ${countLabel}?`,
      'This permanently removes the selected entries from this device. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            blur();
            setSelectedIds(new Set());
            setMoveSheetOpen(false);
            void (async () => {
              for (const segId of ids) {
                const media = mediaBySegmentId[segId];
                if (media) {
                  await deleteMediaMemory(media.id);
                } else {
                  deleteSegment(segId);
                }
              }
            })();
          },
        },
      ]
    );
  }, [selectedIds, blur, mediaBySegmentId, deleteMediaMemory, deleteSegment]);

  // Ref keeps Select All always aligned with the latest filtered visibleSegments
  const visibleSegmentsRef = useRef<JournalSegment[]>([]);

  // ── Wire header title switcher, settings gear, Memories & People, and search ─
  useEffect(() => {
    const headerTitleLabel = isMainJournal ? 'Resonance' : (activeJournal?.name ?? 'Resonance');

    if (selectionMode) {
      navigation.setOptions({
        headerTitle: () => (
          <Text style={styles.selectionHeaderTitle}>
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
          <Text style={styles.headerTitleText} numberOfLines={1}>
            {headerTitleLabel}
          </Text>
          <Feather
            name="chevron-down"
            size={15}
            color={colors.textTertiary}
            style={hasSideJournals ? styles.headerChevron : styles.headerChevronSubtle}
          />
        </Pressable>
      ),
      headerRight: () => (
        <View style={headerChromeStyles.headerRight}>
          <HeaderEngineDownloadPill />
          {diaryMediaUnlocked ? (
            <HeaderIconButton
              icon="grid"
              size={19}
              accessibilityLabel="Memories and People"
              onPress={() => {
                setMemoriesInitialTab('gallery');
                setMemoriesSheetOpen(true);
              }}
            />
          ) : null}
          <HeaderIconButton
            icon="search"
            active={searchVisible}
            accessibilityLabel="Search journal"
            onPress={() => {
              setSearchVisible((v) => {
                if (v) {
                  setSearchScope('current');
                  setIncludeArchivedInSearch(false);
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
    styles,
    diaryMediaUnlocked,
    searchVisible,
    isMainJournal,
    activeJournal?.name,
    hasSideJournals,
    blur,
    selectionMode,
    selectedIds.size,
    exitSelectionMode,
  ]);

  // ── Segments belonging to the currently viewed journal (or open binder page) ─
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

  // ── Initialize & Daily Date Check ──────────────────────────────────────
  //    • Quiet Binder open page: seed first text segment when empty.
  //    • Daily Stream journal: ensure a section for `todayDate` exists on open,
  //      foreground resume, or journal switch (pruning untouched blank stubs
  //      from earlier days so ghost date dividers never accumulate) and scroll
  //      directly to today's entry so a quick tap lands in the current day.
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

    // Already has today's section: scroll to today's tail once per (journal, day)
    if (
      lastAutoScrolledKeyRef.current !== scrollKey &&
      !searchVisible &&
      !filterPerson &&
      latestScopedSegments.length > 0
    ) {
      lastAutoScrolledKeyRef.current = scrollKey;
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
    searchVisible,
    filterPerson,
    deleteSegment,
    insertSegment,
    focusSegment,
  ]);

  const showEmptyPrompt = useMemo(
    () =>
      !searchVisible &&
      !filterPerson &&
      (activeJournalSegments.length === 0 ||
        (activeJournalSegments.length === 1 &&
          isTextSegment(activeJournalSegments[0]) &&
          (activeJournalSegments[0].text ?? '').length === 0)),
    [searchVisible, filterPerson, activeJournalSegments]
  );



  // ── Filter & Search segments (scoped per Req 7) ────────────────────────
  const visibleSegments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const pool = isCrossJournalSearch
      ? [...segments]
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
          })
      : activeJournalSegments;

    return pool.filter((seg) => {
      // Type filter
      if (activeFilter !== 'all' && seg.segment_type !== activeFilter) {
        return false;
      }

      const media = mediaBySegmentId[seg.id];

      // Person filter
      if (filterPerson) {
        if (media) {
          const hasPerson = media.people.some((p) => p.id === filterPerson.id);
          if (!hasPerson) return false;
        } else {
          // Also match written entries that mention the person's name
          const txt = (seg.text ?? '').toLowerCase();
          if (!txt.includes(filterPerson.name.toLowerCase())) return false;
        }
      }

      // Keyword + Semantic search
      if (q.length > 0) {
        const hay = media
          ? buildDiarySearchableText(media).toLowerCase()
          : (seg.text ?? '').toLowerCase();
        const keywordHit = hay.includes(q);
        const semanticHit = semanticMatchIds?.has(seg.id) ?? false;
        if (!keywordHit && !semanticHit) return false;
      } else if (isCrossJournalSearch) {
        // In All Journals mode with empty query, hide empty placeholder stubs
        if (isTextSegment(seg) && (seg.text ?? '').trim().length === 0) {
          return false;
        }
      }

      return true;
    });
  }, [
    isCrossJournalSearch,
    segments,
    includeArchivedInSearch,
    archivedJournalIds,
    activeJournalSegments,
    activeFilter,
    filterPerson,
    searchQuery,
    mediaBySegmentId,
    semanticMatchIds,
  ]);

  visibleSegmentsRef.current = visibleSegments;
  const isSearchActive = Boolean(
    isCrossJournalSearch || searchQuery.trim().length > 0 || filterPerson || activeFilter !== 'all'
  );
  const hiddenEarlierCount =
    !isBinderJournal && !isSearchActive && visibleSegments.length > streamWindowCount
      ? visibleSegments.length - streamWindowCount
      : 0;
  const windowedSegments = useMemo(
    () => (hiddenEarlierCount > 0 ? visibleSegments.slice(hiddenEarlierCount) : visibleSegments),
    [visibleSegments, hiddenEarlierCount]
  );
  const omitDateDividers = Boolean(isBinderJournal && activePage && !isCrossJournalSearch);
  const items: ListItem[] = useBuildItems(windowedSegments, omitDateDividers);

  const handleOpenEchoCard = useCallback(
    (card: ResonanceCard) => {
      if (!card.bookId || card.kind === 'past_entry') return;
      setEchoModalOpen(false);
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
    [navigation]
  );

  const handleTriggerEchoes = useCallback(
    async (
      queryText: string,
      meta?: { segmentId?: string; segmentType?: 'text' | 'voice' | 'photo' | 'video' }
    ) => {
      setEchoModalOpen(true);
      setEchoLoading(true);
      setEchoResult(null);
      try {
        const res = await findResonance(queryText, meta);
        setEchoResult(res);
      } finally {
        setEchoLoading(false);
      }
    },
    []
  );

  const [pendingScrollSegmentId, setPendingScrollSegmentId] = useState<string | null>(null);

  const handleSelectMemory = useCallback(
    (item: DiaryMediaItem) => {
      const targetSeg = segments.find((s) => s.id === item.segmentId);
      if (targetSeg) {
        const targetJid = getSegmentJournalId(targetSeg);
        if (targetJid !== activeJournalId) {
          setActiveJournal(targetJid);
        }
        const targetPid = getSegmentPageId(targetSeg);
        if (targetPid) {
          setActivePage(targetPid);
        }
      }
      setActiveFilter('all');
      setFilterPerson(null);
      setSearchQuery('');
      setSearchScope('current');
      setIncludeArchivedInSearch(false);
      setPendingScrollSegmentId(item.segmentId);
    },
    [segments, activeJournalId, setActiveJournal]
  );

  const handleJumpToSearchHit = useCallback(
    (seg: JournalSegment) => {
      const targetJid = getSegmentJournalId(seg);
      blur();
      setSearchVisible(false);
      setSearchQuery('');
      setSearchScope('current');
      setIncludeArchivedInSearch(false);
      if (targetJid !== activeJournalId) {
        setActiveJournal(targetJid);
      }
      const targetPid = getSegmentPageId(seg);
      if (targetPid) {
        setActivePage(targetPid);
      }
      setPendingScrollSegmentId(seg.id);
    },
    [blur, activeJournalId, setActiveJournal, setActivePage]
  );

  useEffect(() => {
    if (!pendingScrollSegmentId) return;
    const targetId = pendingScrollSegmentId;
    const fullIdx = visibleSegments.findIndex((s) => s.id === targetId);
    if (fullIdx >= 0 && fullIdx < hiddenEarlierCount) {
      setStreamWindowCount(visibleSegments.length - fullIdx + STREAM_WINDOW_STEP);
      return;
    }
    const inItems = items.some(
      (it) => it.kind === 'segment' && it.segment.id === targetId
    );
    if (inItems) {
      setPendingScrollSegmentId(null);
      setTimeout(() => {
        const y = itemYRef.current.get(targetId);
        if (y != null) {
          scrollViewRef.current?.scrollTo({ y: Math.max(0, y - 24), animated: true });
        } else {
          scrollViewRef.current?.scrollToEnd({ animated: true });
        }
      }, 100);
    }
  }, [pendingScrollSegmentId, items, visibleSegments, hiddenEarlierCount]);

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

  // Tapping the empty page area below the last entry starts writing in today's
  // section (for Daily Stream journals) or at the end of the page (for Quiet
  // Binder). If the last entry was on an earlier day or isn't text, creates a
  // fresh segment stamped with today's date so quick-tap always lands on today.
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

  const activeSegmentText = useMemo(() => {
    if (!activeSegmentId) return null;
    const found = segments.find((s) => s.id === activeSegmentId);
    return found && isTextSegment(found) ? found.text : null;
  }, [activeSegmentId, segments]);

  const lastVisibleIsMedia = useMemo(() => {
    if (visibleSegments.length === 0) return false;
    return isMediaSegment(visibleSegments[visibleSegments.length - 1]);
  }, [visibleSegments]);

  // ── Render ──────────────────────────────────────────────────────────────

  if (loading) {
    return (
      <View style={[styles.container, styles.center]}>
        <ActivityIndicator color={colors.accentMuted} />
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
      {/* ── Archived read-only banner (Req 8) ─────────────────────── */}
      {isActiveJournalArchived && activeJournal ? (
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

      {/* ── Pull-down Search & Life Diary Filter Bar ──────────────── */}
      {searchVisible || filterPerson ? (
        <View style={styles.searchBarWrap}>
          {searchVisible ? (
            <View style={styles.searchInputRow}>
              <Feather name="search" size={15} color={colors.textTertiary} />
              <TextInput
                value={searchQuery}
                onChangeText={setSearchQuery}
                placeholder={
                  isCrossJournalSearch
                    ? 'Search all journals…'
                    : diaryMediaUnlocked
                      ? 'Search writings, voice notes, photos, OCR…'
                      : 'Search your journal…'
                }
                placeholderTextColor={colors.textTertiary}
                style={styles.searchInput}
                autoCapitalize="none"
              />
              {semanticSearching ? (
                <ActivityIndicator size="small" color={colors.accent} />
              ) : searchQuery.length > 0 ? (
                <Pressable onPress={() => setSearchQuery('')} hitSlop={8}>
                  <Feather name="x" size={16} color={colors.textTertiary} />
                </Pressable>
              ) : null}
            </View>
          ) : null}

          {/* ── Journal Scope Toggle (hidden at zero side journals; Req 7) ─ */}
          {searchVisible && hasSideJournals ? (
            <View style={styles.scopeRow}>
              <Pressable
                onPress={() => setSearchScope('current')}
                style={[
                  styles.filterPill,
                  searchScope === 'current' && styles.filterPillActive,
                ]}
                accessibilityRole="button"
                accessibilityState={{ selected: searchScope === 'current' }}
              >
                <Text
                  style={[
                    styles.filterPillText,
                    searchScope === 'current' && styles.filterPillTextActive,
                  ]}
                >
                  This journal
                </Text>
              </Pressable>
              <Pressable
                onPress={() => setSearchScope('all')}
                style={[
                  styles.filterPill,
                  searchScope === 'all' && styles.filterPillActive,
                ]}
                accessibilityRole="button"
                accessibilityState={{ selected: searchScope === 'all' }}
              >
                <Text
                  style={[
                    styles.filterPillText,
                    searchScope === 'all' && styles.filterPillTextActive,
                  ]}
                >
                  All journals
                </Text>
              </Pressable>
              {searchScope === 'all' && archivedJournalIds.size > 0 ? (
                <Pressable
                  onPress={() => setIncludeArchivedInSearch((v) => !v)}
                  style={[
                    styles.filterPill,
                    includeArchivedInSearch && styles.filterPillActive,
                  ]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: includeArchivedInSearch }}
                >
                  <Text
                    style={[
                      styles.filterPillText,
                      includeArchivedInSearch && styles.filterPillTextActive,
                    ]}
                  >
                    Include archived
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}

          {diaryMediaUnlocked && searchVisible ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.filterPillsRow}
            >
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'text', label: 'Writing' },
                  { id: 'voice', label: 'Voice' },
                  { id: 'photo', label: 'Photos' },
                  { id: 'video', label: 'Videos' },
                ] as Array<{ id: DiaryFilter; label: string }>
              ).map((f) => (
                <Pressable
                  key={f.id}
                  onPress={() => setActiveFilter(f.id)}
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
                <Text style={styles.filterPillText}>People ▾</Text>
              </Pressable>
            </ScrollView>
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
          onCreateSection={async (name) => {
            await createSection(activeJournal.id, name);
          }}
          onRenameSection={renameSection}
          onDeleteSection={deleteSection}
          onMovePageToSection={movePageToSection}
          onRequestMovePageToJournal={(pid) => {
            setMovingPageId(pid);
            setMoveSheetOpen(true);
          }}
          onDeletePage={deletePage}
        />
      ) : (
        <>
          {isBinderJournal && activePage && !isCrossJournalSearch ? (
            <View style={styles.binderPageBar}>
              <View style={styles.binderPageNavRow}>
                <Pressable
                  onPress={() => {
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
                  <Pressable
                    onPress={() => {
                      blur();
                      setMovingPageId(activePage.id);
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
                ) : null}
              </View>
              <TextInput
                value={pageTitleDraft}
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
        const footerBottomPad = diaryMediaUnlocked ? 124 : 84;
        const canDirectEdit =
          !selectionMode && !isCrossJournalSearch && !isActiveJournalArchived;

        const handleScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
          scrollOffsetRef.current = e.nativeEvent.contentOffset.y;
        };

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
            <ScrollView
              ref={scrollViewRef}
              style={styles.listFlex}
              contentContainerStyle={styles.listContent}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'none'}
              scrollEventThrottle={16}
              onScroll={handleScroll}
              showsVerticalScrollIndicator
            >
              {hiddenEarlierCount > 0 ? (
                <View style={styles.loadEarlierWrap}>
                  <Pressable
                    onPress={() =>
                      setStreamWindowCount((c) => c + STREAM_WINDOW_STEP)
                    }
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

              {items.map((item, index) => {
                if (item.kind === 'date_divider') {
                  const firstSegOfDay = windowedSegments.find(
                    (s) => s.parent_date === item.parentDate
                  );
                  return (
                    <Pressable
                      key={`dd-${item.parentDate}-${index}`}
                      onLongPress={
                        firstSegOfDay && !selectionMode && !isCrossJournalSearch
                          ? () => enterSelectionMode(firstSegOfDay.id)
                          : undefined
                      }
                      delayLongPress={450}
                      style={styles.rowHorizontalPad}
                    >
                      <DateDivider label={item.label} styles={styles} />
                    </Pressable>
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
                    </View>
                  );
                };

                if (isMediaSegment(seg)) {
                  const mediaItem = mediaBySegmentId[seg.id];
                  if (!mediaItem) return null;
                  return (
                    <View
                      key={`seg-${seg.id}`}
                      style={styles.segmentSpacer}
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

                if (canDirectEdit) {
                  return (
                    <View
                      key={`seg-${seg.id}`}
                      style={styles.segmentSpacer}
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
                        onAutoFocusConsumed={handleAutoFocusConsumed}
                        registerHandle={registerInputHandle}
                        onSyncText={handleChangeText}
                        onFocusSegment={(id) => {
                          if (useFocusStore.getState().activeSegmentId !== id) {
                            focusSegment(id, undefined);
                          }
                        }}
                        onBlurSegment={() => {}}
                        onBackspaceAtStart={(id) => handleBackspace(id, 0)}
                        onCaretPositionY={handleCaretPositionY}
                      />
                    </View>
                  );
                }

                return (
                  <View
                    key={`seg-${seg.id}`}
                    style={styles.segmentSpacer}
                    onLayout={(e) => {
                      itemYRef.current.set(seg.id, e.nativeEvent.layout.y);
                    }}
                  >
                    {wrapSelectable(
                      <Pressable
                        onPress={() => {
                          if (selectionMode) {
                            toggleSelectSegment(seg.id);
                            return;
                          }
                          if (isCrossJournalSearch) {
                            handleJumpToSearchHit(seg);
                            return;
                          }
                        }}
                        onLongPress={() => enterSelectionMode(seg.id)}
                        delayLongPress={450}
                        style={({ pressed }) => [
                          styles.staticRowHit,
                          selectionMode && styles.staticRowHitSelectable,
                          pressed && styles.staticRowPressed,
                        ]}
                      >
                        <StaticSegmentText text={seg.text ?? ''} styles={styles} />
                      </Pressable>
                    )}
                  </View>
                );
              })}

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
            </ScrollView>

            {showEmptyPrompt && (
              <View style={styles.emptyOverlay} pointerEvents="none">
                <Text style={styles.emptyText}>
                  {isActiveJournalArchived
                    ? 'No entries in this archived journal.'
                    : 'Whatever is real.'}
                </Text>
              </View>
            )}
          </View>
        );
      })()}
        </>
      )}

      {/* ── Selection Mode bottom bar OR OpenRouter-gated Capture Bar ── */}
      {selectionMode ? (
        <View style={styles.selectionBar}>
          <Pressable
            onPress={() => setMoveSheetOpen(true)}
            style={({ pressed }) => [
              styles.moveActionBtn,
              pressed && { opacity: 0.8 },
            ]}
            accessibilityRole="button"
            accessibilityLabel={`Move ${selectedIds.size} selected entries to another journal`}
          >
            <Feather name="corner-up-right" size={16} color={colors.surface} />
            <Text style={styles.moveActionText}>Move to…</Text>
          </Pressable>
          <Pressable
            onPress={handleDeleteSelected}
            style={({ pressed }) => [
              styles.deleteActionBtn,
              pressed && { opacity: 0.72 },
            ]}
            accessibilityRole="button"
            accessibilityLabel={`Delete ${selectedIds.size} selected entries`}
          >
            <Feather name="trash-2" size={16} color={colors.danger} />
            <Text style={styles.deleteActionText}>Delete</Text>
          </Pressable>
        </View>
      ) : !isActiveJournalArchived && !showingBinderIndex ? (
        <DiaryCaptureBar
          activeEntryText={activeSegmentText}
          onTriggerEchoes={(txt) => void handleTriggerEchoes(txt)}
          onMediaAdded={() => {
            setTimeout(() => {
              scrollViewRef.current?.scrollToEnd({ animated: true });
            }, 180);
          }}
        />
      ) : null}

      {/* ── 4-second Undo Toast after moving entries (Req 6) ──────── */}
      {undoToast ? (
        <View style={styles.undoToastWrap} pointerEvents="box-none">
          <View style={styles.undoToast}>
            <Text style={styles.undoToastText} numberOfLines={1}>
              {undoToast.message}
            </Text>
            <Pressable
              onPress={handleUndoMove}
              hitSlop={10}
              style={({ pressed }) => pressed && styles.pressed}
              accessibilityRole="button"
              accessibilityLabel="Undo move"
            >
              <Text style={styles.undoToastAction}>Undo</Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {/* ── Move-to-Journal Destination Sheet (Req 6) ─────────────── */}
      <MoveToJournalSheet
        visible={moveSheetOpen}
        onClose={() => {
          setMoveSheetOpen(false);
          setMovingPageId(null);
        }}
        selectedCount={selectedIds.size}
        titleOverride={movingPageId ? 'Move page to journal…' : undefined}
        subtitleOverride={
          movingPageId
            ? (pages.find((p) => p.id === movingPageId)?.title ?? '1 page')
            : undefined
        }
        journals={journals}
        segments={segments}
        excludeJournalId={isCrossJournalSearch ? null : activeJournalId}
        onPickDestination={handleMoveToJournal}
        onCreateAndMove={handleCreateAndMove}
      />

      {/* ── Journals Switcher Sheet (Option A) ────────────────────── */}
      <JournalSwitcherSheet
        visible={switcherOpen}
        onClose={() => setSwitcherOpen(false)}
        journals={journals}
        segments={segments}
        activeJournalId={activeJournalId}
        onSelectJournal={handleSelectJournal}
        onCreateJournal={createJournal}
        onRenameJournal={renameJournal}
        onArchiveJournal={archiveJournal}
        onUnarchiveJournal={unarchiveJournal}
        onDeleteJournal={deleteJournal}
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

      {/* ── Quiet Echoes Modal (for Voice, Photo, Video cards) ────── */}
      <Modal
        visible={echoModalOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setEchoModalOpen(false)}
      >
        <View
          style={[
            styles.echoSheet,
            {
              paddingTop: Platform.OS === 'android' ? insets.top : 0,
            },
          ]}
        >
          <View style={styles.echoHeader}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.echoTitle}>✦ Echoes</Text>
              <Text style={styles.echoEngineSub} numberOfLines={1}>
                {!developerOptionsEnabled
                  ? hasOpenRouterKey && routingMode !== 'local_only'
                    ? 'Resonance Cloud'
                    : 'On-Device (Offline)'
                  : hasOpenRouterKey && routingMode !== 'local_only'
                    ? `Cloud · DeepSeek F3 + Decision 2`
                    : 'On-Device · Voyage-4-Nano 512d'}
              </Text>
            </View>
            <Pressable
              onPress={() => setEchoModalOpen(false)}
              hitSlop={10}
              style={({ pressed }) => [styles.echoCloseBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Close echoes"
            >
              <Feather name="x" size={22} color={colors.textPrimary} />
            </Pressable>
          </View>
          {echoLoading ? (
            <View style={[styles.center, { flex: 1 }]}>
              <ActivityIndicator color={colors.accent} />
              <Text style={styles.echoEmpty}>Listening for echoes…</Text>
            </View>
          ) : !echoResult ||
            (echoResult.scripture.length === 0 &&
              echoResult.voices.length === 0 &&
              echoResult.pastEntries.length === 0 &&
              (echoResult.highlights?.length ?? 0) === 0) ? (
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
                    setEchoModalOpen(false);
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
          ) : (
            <ScrollView
              contentContainerStyle={[
                styles.echoList,
                { paddingBottom: Math.max(spacing.xl, insets.bottom + spacing.md) },
              ]}
            >
              {[
                { title: 'Scripture', list: echoResult.scripture },
                { title: 'Voices & Library', list: echoResult.voices },
                { title: 'Past Memories', list: echoResult.pastEntries },
                { title: 'Your Highlights', list: echoResult.highlights ?? [] },
              ]
                .filter((g) => g.list.length > 0)
                .map((group) => (
                  <View key={group.title} style={{ gap: spacing.xs }}>
                    <Text style={styles.echoGroupTitle}>{group.title}</Text>
                    {group.list.map((card, i) => {
                      const canOpen = Boolean(card.bookId && card.kind !== 'past_entry');
                      return (
                        <View key={`${card.bookId}-${i}`} style={styles.echoCard}>
                          <Text style={styles.echoCardText}>{card.text}</Text>
                          <View style={styles.echoCardFooter}>
                            <Text style={styles.echoCardSource} numberOfLines={1}>
                              {card.source}
                            </Text>
                            {canOpen ? (
                              <Pressable
                                onPress={() => handleOpenEchoCard(card)}
                                hitSlop={8}
                                style={({ pressed }) => pressed && styles.pressed}
                                accessibilityRole="button"
                                accessibilityLabel={`Read ${card.source} in Word`}
                              >
                                <Text style={styles.echoReadLink}>Read in Word →</Text>
                              </Pressable>
                            ) : null}
                          </View>
                        </View>
                      );
                    })}
                  </View>
                ))}
            </ScrollView>
          )}
        </View>
      </Modal>
    </View>
  );
}

// ── Build items with date dividers and verse-of-day ────────────────────────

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

// ── Static segment text ─────────────────────────────────────────────────────

function StaticSegmentText({
  text,
  styles,
}: {
  text: string;
  styles: JournalStyles;
}): ReactNode {
  const readingStyle = useReadingTextStyle();
  if (text.length === 0) return <View style={styles.emptyStaticSpacer} />;
  return (
    <Text
      style={[
        styles.staticText,
        { fontSize: readingStyle.fontSize, lineHeight: readingStyle.lineHeight },
      ]}
    >
      {text}
    </Text>
  );
}

// ── Date divider ────────────────────────────────────────────────────────────

function DateDivider({
  label,
  styles,
}: {
  label: string;
  styles: JournalStyles;
}): ReactNode {
  return (
    <View style={styles.dateDivider}>
      <View style={styles.dateDividerLine} />
      <Text style={styles.dateDividerText}>{label}</Text>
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
    staticRowHit: {
      minHeight: 48,
      paddingVertical: 6,
      paddingHorizontal: layout.screenPaddingX,
      justifyContent: 'center',
    },
    staticRowHitSelectable: {
      paddingHorizontal: 0,
    },
    staticRowPressed: {
      opacity: 0.7,
    },
    emptyStaticSpacer: {
      minHeight: 44,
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
      gap: 5,
      maxWidth: 165,
      minHeight: 44,
    },
    headerTitleText: {
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 22,
      letterSpacing: 0.4,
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
      paddingRight: 4,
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
    selectionBar: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.sm,
      paddingHorizontal: layout.screenPaddingX,
      paddingVertical: 12,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.background,
    },
    moveActionBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: 22,
      paddingVertical: 11,
      borderRadius: 999,
      backgroundColor: colors.accent,
    },
    moveActionText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 14.5,
      color: colors.surface,
    },
    deleteActionBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
      paddingHorizontal: 18,
      paddingVertical: 11,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: colors.dangerBorder,
      backgroundColor: colors.dangerSoft,
    },
    deleteActionText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 14.5,
      color: colors.danger,
    },
    undoToastWrap: {
      position: 'absolute',
      left: layout.screenPaddingX,
      right: layout.screenPaddingX,
      bottom: 72,
      alignItems: 'center',
      zIndex: 60,
    },
    undoToast: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.md,
      paddingHorizontal: spacing.md,
      paddingVertical: 11,
      borderRadius: radii.md,
      backgroundColor: colors.textPrimary,
      width: '100%',
      maxWidth: 420,
      overflow: 'hidden',
    },
    undoToastText: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.sans,
      fontSize: 13.5,
      color: colors.background,
    },
    undoToastAction: {
      flexShrink: 0,
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 13.5,
      color: colors.resonance,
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
      minHeight: 38,
      justifyContent: 'center',
      paddingHorizontal: 12,
      paddingVertical: 6,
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
    activeInput: {
      ...serifText,
      fontSize: 18,
      lineHeight: 28,
      color: colors.textPrimary,
      paddingVertical: 6,
      paddingHorizontal: 0,
      minHeight: 44,
      includeFontPadding: false,
    },
    staticText: {
      ...serifText,
      fontSize: 18,
      lineHeight: 28,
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
    dateDividerText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      letterSpacing: 0.4,
      color: colors.textTertiary,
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
      fontFamily: fontFamilies.serifItalic,
      fontStyle: 'italic',
      fontSize: 16,
      lineHeight: 24,
      color: colors.textPrimary,
    },
    verseDayRef: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      letterSpacing: 0.3,
      color: colors.textTertiary,
      textAlign: 'right',
    },
    emptyOverlay: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      justifyContent: 'center',
      alignItems: 'center',
    },
    emptyText: {
      fontFamily: fontFamilies.serifItalic,
      fontStyle: 'italic',
      fontSize: 20,
      color: colors.placeholder,
      textAlign: 'center',
    },
    echoSheet: {
      flex: 1,
      backgroundColor: colors.background,
    },
    echoHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.md,
      borderBottomWidth: 1,
      borderColor: colors.border,
    },
    echoCloseBtn: {
      flexShrink: 0,
      width: 44,
      height: 44,
      borderRadius: 22,
      alignItems: 'center',
      justifyContent: 'center',
    },
    echoTitle: {
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 22,
      color: colors.textPrimary,
    },
    echoEngineSub: {
      fontFamily: fontFamilies.sans,
      fontSize: 11.5,
      color: colors.textTertiary,
      marginTop: 2,
    },
    echoSettingsBtn: {
      maxWidth: '100%',
      paddingHorizontal: 14,
      paddingVertical: 10,
      borderRadius: radii.sm,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    echoSettingsBtnText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13,
      color: colors.accent,
      textAlign: 'center',
      flexShrink: 1,
    },
    echoEmpty: {
      fontFamily: fontFamilies.serifItalic,
      fontStyle: 'italic',
      fontSize: 16,
      color: colors.textSecondary,
      marginTop: spacing.sm,
      textAlign: 'center',
    },
    echoList: {
      padding: spacing.lg,
      gap: spacing.lg,
    },
    echoGroupTitle: {
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 11,
      letterSpacing: 0.8,
      textTransform: 'uppercase',
      color: colors.textTertiary,
    },
    echoCard: {
      backgroundColor: colors.surface,
      borderRadius: radii.md,
      borderWidth: 1,
      borderColor: colors.border,
      padding: spacing.md,
      gap: 6,
      overflow: 'hidden',
    },
    echoCardText: {
      fontFamily: fontFamilies.serif,
      fontSize: 16,
      lineHeight: 24,
      color: colors.textPrimary,
    },
    echoCardFooter: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingTop: 2,
    },
    echoCardSource: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.accent,
    },
    echoReadLink: {
      flexShrink: 0,
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 12,
      color: colors.accent,
    },
    binderPageBar: {
      paddingHorizontal: layout.screenPaddingX,
      paddingTop: spacing.sm,
      paddingBottom: spacing.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.background,
      gap: 6,
    },
    binderPageNavRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    binderBackBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      flexShrink: 1,
      minWidth: 0,
      minHeight: 40,
      paddingVertical: 6,
    },
    binderBackText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13,
      color: colors.accent,
      flexShrink: 1,
    },
    binderNavAction: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      minHeight: 40,
      paddingHorizontal: spacing.md,
      paddingVertical: 8,
      borderRadius: radii.pill,
      backgroundColor: colors.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    binderNavActionText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.textSecondary,
    },
    binderPageTitleInput: {
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 22,
      lineHeight: 28,
      minHeight: 44,
      color: colors.textPrimary,
      paddingVertical: 8,
      paddingHorizontal: 0,
    },
  });
