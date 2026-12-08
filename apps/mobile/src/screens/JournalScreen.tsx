/**
 * Journal screen — the primary writing & Multimodal Life Diary surface.
 *
 * A continuous, auto-saving document rendered as a FlashList of typed
 * segments. Only one text segment is editable at a time; all others are
 * static rendered cells.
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
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { FlashList, type FlashListRef } from '@shopify/flash-list';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import { Feather } from '@expo/vector-icons';

import {
  colors,
  fontFamilies,
  layout,
  radii,
  serifText,
  spacing,
} from '@resonance/theme';
import { useDbStore } from '../db/dbStore';
import {
  MAIN_JOURNAL_ID,
  type DiaryMediaItem,
  type DiaryPerson,
  type JournalSegment,
  type ResonanceResult,
  createSegment,
  getSegmentJournalId,
  toParentDate,
  formatDateLong,
  isTextSegment,
  isMediaSegment,
} from '@resonance/core';
import { useJournalStore, type MoveUndoSnapshot } from '../journal/journalStore';
import { useFocusStore } from '../journal/focusManager';
import { useReadingTextStyle } from '../settings/settingsStore';
import { useOfflineEngineStore } from '../packages/offlineEngineManager';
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
import { DiaryMediaCard } from '../components/DiaryMediaCard';
import { JournalSwitcherSheet } from '../components/JournalSwitcherSheet';
import { MemoriesAndPeopleSheet } from '../components/MemoriesAndPeopleSheet';
import { MoveToJournalSheet } from '../components/MoveToJournalSheet';
import type { TabParamList } from '../navigation/RootNavigator';

// ── Item types for the FlashList ─────────────────────────────────────────────

type ListItem =
  | { kind: 'segment'; segment: JournalSegment }
  | { kind: 'verse_day'; ref: string; text: string; parentDate: string }
  | { kind: 'date_divider'; label: string; parentDate: string };

type DiaryFilter = 'all' | 'text' | 'voice' | 'photo' | 'video';

// ── Component ───────────────────────────────────────────────────────────────

export function JournalScreen(): ReactNode {
  const { connection: db, status } = useDbStore();
  const {
    journals,
    activeJournalId,
    segments,
    loading,
    load,
    setActiveJournal,
    createJournal,
    renameJournal,
    archiveJournal,
    unarchiveJournal,
    deleteJournal,
    moveSegments,
    restoreMoveUndo,
    insertSegment,
  } = useJournalStore();
  const {
    activeSegmentId,
    keyboardHeight,
    focusSegment,
    blur,
    handleChangeText,
    handleBackspace,
    handleReturn,
    initKeyboardListeners,
  } = useFocusStore();

  const enginePhase = useOfflineEngineStore((s) => s.phase);
  const downloadedBytes = useOfflineEngineStore((s) => s.downloadedBytes);
  const totalBytes = useOfflineEngineStore((s) => s.totalBytes);
  const setEngineSheetVisible = useOfflineEngineStore((s) => s.setSheetVisible);

  const hasOpenRouterKey = useOpenRouterStore((s) => s.hasKey);
  const routingMode = useOpenRouterStore((s) => s.routingMode);
  const orFeatures = useOpenRouterStore((s) => s.features);
  const diaryMediaUnlocked =
    hasOpenRouterKey &&
    routingMode === 'cloud_with_fallback' &&
    (orFeatures.voice || orFeatures.photosAndVideos);

  const mediaBySegmentId = useDiaryMediaStore((s) => s.mediaBySegmentId);
  const allPeople = useDiaryMediaStore((s) => s.people);

  const navigation = useNavigation();
  const route = useRoute<RouteProp<TabParamList, 'Journal'>>();
  const listRef = useRef<FlashListRef<ListItem>>(null);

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

  // ── Keyboard listeners ─────────────────────────────────────────────────
  useEffect(() => {
    const unsub = initKeyboardListeners();
    return unsub;
  }, [initKeyboardListeners]);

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

  const handleSelectJournal = useCallback(
    (journalId: string) => {
      blur();
      setSelectedIds(new Set());
      setActiveJournal(journalId);
    },
    [blur, setActiveJournal]
  );

  const enterSelectionMode = useCallback(
    (segmentId: string) => {
      // Mid-edit safety (Req 6): blur active TextInput before entering selection mode
      blur();
      setSelectedIds(new Set([segmentId]));
    },
    [blur]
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
    [blur, selectedIds, moveSegments, journals, showMoveUndoToast]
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

  // ── Wire header title switcher, settings gear, Memories & People, and search ─
  useEffect(() => {
    const showPill = enginePhase === 'downloading' || enginePhase === 'paused';
    const pct =
      totalBytes > 0 ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)) : 0;
    const headerTitleLabel = isMainJournal ? 'Resonance' : (activeJournal?.name ?? 'Resonance');

    if (selectionMode) {
      navigation.setOptions({
        headerTitle: () => (
          <Text style={styles.selectionHeaderTitle}>
            {selectedIds.size} selected
          </Text>
        ),
        headerRight: () => (
          <View style={styles.headerRight}>
            <Pressable
              onPress={() => {
                const allIds = visibleSegments
                  .filter((s) => isTextSegment(s) || isMediaSegment(s))
                  .map((s) => s.id);
                setSelectedIds(new Set(allIds));
              }}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="Select all entries"
            >
              <Text style={styles.headerActionText}>Select all</Text>
            </Pressable>
            <Pressable
              onPress={exitSelectionMode}
              hitSlop={10}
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
            blur();
            setSwitcherOpen(true);
          }}
          hitSlop={10}
          style={({ pressed }) => [styles.headerTitleBtn, pressed && { opacity: 0.7 }]}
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
        <View style={styles.headerRight}>
          {showPill ? (
            <Pressable
              onPress={() => setEngineSheetVisible(true)}
              hitSlop={8}
              style={styles.downloadPill}
              accessibilityRole="button"
              accessibilityLabel={`Offline engine download ${pct}%`}
            >
              <Text style={styles.downloadPillText}>
                {enginePhase === 'paused' ? `❚❚ ${pct}%` : `↓ ${pct}%`}
              </Text>
            </Pressable>
          ) : null}
          {diaryMediaUnlocked ? (
            <Pressable
              onPress={() => {
                setMemoriesInitialTab('gallery');
                setMemoriesSheetOpen(true);
              }}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="Memories and People"
            >
              <Feather name="grid" size={19} color={colors.textSecondary} />
            </Pressable>
          ) : null}
          <Pressable
            onPress={() => {
              setSearchVisible((v) => {
                if (v) {
                  setSearchScope('current');
                  setIncludeArchivedInSearch(false);
                }
                return !v;
              });
            }}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="Search journal"
          >
            <Feather
              name="search"
              size={20}
              color={searchVisible ? colors.accent : colors.textSecondary}
            />
          </Pressable>
          <Pressable
            onPress={() => navigation.navigate('Settings' as never)}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="Settings"
          >
            <Feather name="settings" size={20} color={colors.textSecondary} />
          </Pressable>
        </View>
      ),
    });
  }, [
    navigation,
    enginePhase,
    downloadedBytes,
    totalBytes,
    setEngineSheetVisible,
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

  // ── Segments belonging to the currently viewed journal ─────────────────
  const activeJournalSegments = useMemo(
    () => segments.filter((s) => getSegmentJournalId(s) === activeJournalId),
    [segments, activeJournalId]
  );

  // ── Initialize: create first text segment if active non-archived journal is empty ─
  useEffect(() => {
    if (
      hasLoadedFromDb &&
      !loading &&
      !isActiveJournalArchived &&
      activeJournalSegments.length === 0
    ) {
      const parentDate = toParentDate();
      const seg = createSegment('text', '', 0, parentDate, {
        journal_id: activeJournalId,
      });
      insertSegment(seg);
      setTimeout(() => focusSegment(seg.id, 0), 100);
    }
  }, [
    hasLoadedFromDb,
    loading,
    isActiveJournalArchived,
    activeJournalId,
    activeJournalSegments.length,
    insertSegment,
    focusSegment,
  ]);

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

  const items: ListItem[] = useBuildItems(visibleSegments);

  const handleTriggerEchoes = useCallback(async (queryText: string) => {
    setEchoModalOpen(true);
    setEchoLoading(true);
    setEchoResult(null);
    try {
      const res = await findResonance(queryText);
      setEchoResult(res);
    } finally {
      setEchoLoading(false);
    }
  }, []);

  const [pendingScrollSegmentId, setPendingScrollSegmentId] = useState<string | null>(null);

  const handleSelectMemory = useCallback(
    (item: DiaryMediaItem) => {
      const targetSeg = segments.find((s) => s.id === item.segmentId);
      if (targetSeg) {
        const targetJid = getSegmentJournalId(targetSeg);
        if (targetJid !== activeJournalId) {
          setActiveJournal(targetJid);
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
      setPendingScrollSegmentId(seg.id);
    },
    [blur, activeJournalId, setActiveJournal]
  );

  useEffect(() => {
    if (!pendingScrollSegmentId) return;
    const idx = items.findIndex(
      (it) => it.kind === 'segment' && it.segment.id === pendingScrollSegmentId
    );
    if (idx >= 0) {
      setPendingScrollSegmentId(null);
      setTimeout(() => {
        try {
          listRef.current?.scrollToIndex({ index: idx, animated: true });
        } catch {
          // ignore out-of-range scroll during rapid list update
        }
      }, 120);
    }
  }, [pendingScrollSegmentId, items]);

  const handleContinueWriting = useCallback(() => {
    if (isActiveJournalArchived) return;
    const parentDate = toParentDate();
    const seg = createSegment('text', '', activeJournalSegments.length, parentDate, {
      journal_id: activeJournalId,
    });
    insertSegment(seg);
    setTimeout(() => focusSegment(seg.id, 0), 80);
  }, [
    isActiveJournalArchived,
    activeJournalSegments.length,
    activeJournalId,
    insertSegment,
    focusSegment,
  ]);

  // Tapping the empty page area below the last entry starts writing there:
  // focus the journal's last text segment at its end, or fall back to
  // continue-writing (creates a fresh segment) when the last entry isn't text.
  const handleEmptyAreaPress = useCallback(() => {
    if (selectionMode || isCrossJournalSearch || isActiveJournalArchived) return;
    const last = activeJournalSegments[activeJournalSegments.length - 1];
    if (last && isTextSegment(last)) {
      focusSegment(last.id, (last.text ?? '').length);
    } else {
      handleContinueWriting();
    }
  }, [
    selectionMode,
    isCrossJournalSearch,
    isActiveJournalArchived,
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
        { paddingBottom: Platform.OS === 'ios' && keyboardHeight > 0 ? keyboardHeight : 0 },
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
                  style={[
                    styles.filterPill,
                    activeFilter === f.id && styles.filterPillActive,
                  ]}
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
                style={styles.filterPill}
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
              <Pressable onPress={() => setFilterPerson(null)} hitSlop={8}>
                <Feather name="x" size={15} color={colors.textSecondary} />
              </Pressable>
            </View>
          ) : null}
        </View>
      ) : null}

      <View style={styles.listFlex}>
        <FlashList
          ref={listRef}
          data={items}
          extraData={{
            activeSegmentId,
            mediaBySegmentId,
            selectedIds,
            selectionMode,
            isCrossJournalSearch,
            journalNameById,
          }}
          keyExtractor={(item, index) => {
            if (item.kind === 'segment') return `seg-${item.segment.id}`;
            if (item.kind === 'verse_day') return `vod-${item.parentDate}`;
            return `dd-${item.parentDate}-${index}`;
          }}
          getItemType={(item) => {
            // Keep recycled cells homogeneous: the active TextInput must never
            // be recycled into (or out of) a static/card row — on Android that
            // recycling race drops the focus() call and the tap goes nowhere.
            if (item.kind === 'date_divider') return 'date_divider';
            if (item.kind === 'verse_day') return 'verse_day';
            const seg = item.segment;
            if (isMediaSegment(seg)) return 'media';
            const isActiveSeg =
              !selectionMode &&
              !isCrossJournalSearch &&
              !isActiveJournalArchived &&
              seg.id === activeSegmentId;
            return isActiveSeg ? 'text_active' : 'text_static';
          }}
          contentContainerStyle={styles.listContent}
          renderItem={({ item }) => {
            if (item.kind === 'date_divider') {
              return <DateDivider label={item.label} />;
            }
            if (item.kind === 'verse_day') {
              return <VerseOfDayCard reference={item.ref} text={item.text} />;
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

            // Multimodal Life Diary cards (Voice, Photo, Video)
            if (isMediaSegment(seg)) {
              const mediaItem = mediaBySegmentId[seg.id];
              if (!mediaItem) return null;
              return wrapSelectable(
                <DiaryMediaCard
                  item={mediaItem}
                  onSelectPerson={(p) => {
                    setFilterPerson(p);
                    setSearchVisible(true);
                  }}
                  onTriggerEchoes={(txt) => void handleTriggerEchoes(txt)}
                  onLongPress={() => enterSelectionMode(seg.id)}
                  selectionMode={selectionMode}
                  onToggleSelect={() => toggleSelectSegment(seg.id)}
                />
              );
            }

            if (!isTextSegment(seg)) return null;

            const isActive =
              !selectionMode &&
              !isCrossJournalSearch &&
              !isActiveJournalArchived &&
              seg.id === activeSegmentId;
            if (isActive) {
              return (
                <ActiveSegmentInput
                  segment={seg}
                  onChangeText={(text) => handleChangeText(seg.id, text)}
                  onKeyPress={(e) => {
                    if (
                      e.nativeEvent.key === 'Backspace' &&
                      useFocusStore.getState().getCursorPosition() === 0
                    ) {
                      handleBackspace(
                        seg.id,
                        useFocusStore.getState().getCursorPosition()
                      );
                    }
                    if (e.nativeEvent.key === 'Enter') {
                      handleReturn(
                        seg.id,
                        useFocusStore.getState().getCursorPosition()
                      );
                    }
                  }}
                  onFocus={() => focusSegment(seg.id, undefined)}
                />
              );
            }

            return wrapSelectable(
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
                  if (isActiveJournalArchived) return;
                  focusSegment(seg.id, (seg.text ?? '').length);
                }}
                onLongPress={() => enterSelectionMode(seg.id)}
                delayLongPress={240}
              >
                <StaticSegmentText text={seg.text ?? ''} />
              </Pressable>
            );
          }}
          ItemSeparatorComponent={() => <View style={{ height: spacing.sm }} />}
          ListFooterComponent={
            <Pressable
              onPress={handleEmptyAreaPress}
              style={styles.footerTapArea}
              accessibilityRole="button"
              accessibilityLabel="Tap to write below the last entry"
            >
              {lastVisibleIsMedia && !isActiveJournalArchived ? (
                <Text style={styles.continueWritingText}>Continue writing…</Text>
              ) : null}
            </Pressable>
          }
        />

        {/* ── Empty state placeholder ────────────────────────────────── */}
        {(activeJournalSegments.length === 0 ||
          (activeJournalSegments.length === 1 &&
            isTextSegment(activeJournalSegments[0]) &&
            (activeJournalSegments[0].text ?? '').length === 0)) && (
          <View style={styles.emptyOverlay} pointerEvents="none">
            <Text style={styles.emptyText}>
              {isActiveJournalArchived ? 'No entries in this archived journal.' : 'Whatever is real.'}
            </Text>
          </View>
        )}
      </View>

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
        </View>
      ) : !isActiveJournalArchived ? (
        <DiaryCaptureBar
          activeEntryText={activeSegmentText}
          onTriggerEchoes={(txt) => void handleTriggerEchoes(txt)}
          onMediaAdded={() => {
            setTimeout(() => {
              listRef.current?.scrollToEnd({ animated: true });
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
        onClose={() => setMoveSheetOpen(false)}
        selectedCount={selectedIds.size}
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
        <View style={styles.echoSheet}>
          <View style={styles.echoHeader}>
            <View style={{ flex: 1 }}>
              <Text style={styles.echoTitle}>✦ Echoes</Text>
              <Text style={styles.echoEngineSub} numberOfLines={1}>
                {hasOpenRouterKey && routingMode !== 'local_only' && orFeatures.embeddings
                  ? `OpenRouter · ${useOpenRouterStore.getState().embeddingModel}${
                      routingMode === 'cloud_with_fallback' && orFeatures.reranking
                        ? ` + ${useOpenRouterStore.getState().rerankerModel.split('/').pop()}`
                        : ''
                    }`
                  : 'On-Device · Voyage-4-Nano 512d'}
              </Text>
            </View>
            <Pressable onPress={() => setEchoModalOpen(false)} hitSlop={10}>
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
              {hasOpenRouterKey &&
              routingMode !== 'local_only' &&
              orFeatures.embeddings &&
              !useOpenRouterStore.getState().embeddingModel.toLowerCase().includes('voyage-4') ? (
                <Pressable
                  onPress={() => {
                    setEchoModalOpen(false);
                    navigation.navigate('Settings' as never);
                  }}
                  style={styles.echoSettingsBtn}
                >
                  <Text style={styles.echoSettingsBtnText}>
                    Check index coverage &amp; Re-embed in Settings
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ) : (
            <ScrollView contentContainerStyle={styles.echoList}>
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
                    {group.list.map((card, i) => (
                      <View key={`${card.bookId}-${i}`} style={styles.echoCard}>
                        <Text style={styles.echoCardText}>{card.text}</Text>
                        <Text style={styles.echoCardSource}>{card.source}</Text>
                      </View>
                    ))}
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

function useBuildItems(segments: JournalSegment[]): ListItem[] {
  return useMemo(() => {
    const items: ListItem[] = [];
    let lastParentDate: string | null = null;

    for (const seg of segments) {
      const segDate = seg.parent_date;

      if (segDate && segDate !== lastParentDate) {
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
  }, [segments]);
}

function formatDateLabel(parentDate: string): string {
  const [y, m, d] = parentDate.split('-').map(Number);
  const date = new Date(y, (m ?? 1) - 1, d ?? 1);
  return formatDateLong(date);
}

// ── Active segment input ───────────────────────────────────────────────────

interface ActiveSegmentInputProps {
  segment: JournalSegment;
  onChangeText: (text: string) => void;
  onKeyPress: (e: { nativeEvent: { key: string } }) => void;
  onFocus: () => void;
}

function ActiveSegmentInput({
  segment,
  onChangeText,
  onKeyPress,
  onFocus,
}: ActiveSegmentInputProps): ReactNode {
  const inputRef = useRef<TextInput>(null);
  const hasFocusedRef = useRef(false);
  const readingStyle = useReadingTextStyle();

  // Focus must be reliable on Android: a freshly mounted (or FlashList-recycled)
  // TextInput silently drops a focus() call that lands before its native view
  // is ready. Retry on mount (immediate + animation frame + short timeout) and
  // on layout, stopping as soon as onFocus confirms the input took focus.
  useEffect(() => {
    hasFocusedRef.current = false;
    const tryFocus = () => {
      if (!hasFocusedRef.current) inputRef.current?.focus();
    };
    tryFocus();
    const raf = requestAnimationFrame(tryFocus);
    const timer = setTimeout(tryFocus, 150);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(timer);
    };
  }, []);

  return (
    <TextInput
      ref={inputRef}
      style={[
        styles.activeInput,
        { fontSize: readingStyle.fontSize, lineHeight: readingStyle.lineHeight },
      ]}
      value={segment.text ?? ''}
      onChangeText={onChangeText}
      onKeyPress={onKeyPress as never}
      onFocus={() => {
        hasFocusedRef.current = true;
        onFocus();
      }}
      onLayout={() => {
        if (!hasFocusedRef.current) inputRef.current?.focus();
      }}
      multiline
      placeholder="…"
      placeholderTextColor={colors.placeholder}
      autoCapitalize="sentences"
      autoCorrect
      scrollEnabled={false}
    />
  );
}

// ── Static segment text ─────────────────────────────────────────────────────

function StaticSegmentText({ text }: { text: string }): ReactNode {
  const readingStyle = useReadingTextStyle();
  if (text.length === 0) return <View style={{ height: 1 }} />;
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

function DateDivider({ label }: { label: string }): ReactNode {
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
}: {
  reference: string;
  text: string;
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

const styles = StyleSheet.create({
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
  listContent: {
    flexGrow: 1,
    paddingHorizontal: layout.screenPaddingX,
    paddingTop: spacing.lg,
    paddingBottom: 78,
  },
  footerTapArea: {
    flex: 1,
    minHeight: spacing.xl,
    paddingVertical: spacing.md,
    paddingHorizontal: 2,
    marginTop: spacing.xs,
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
    maxWidth: 210,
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
    paddingHorizontal: layout.screenPaddingX,
    paddingVertical: 10,
    backgroundColor: colors.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  archivedBannerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  archivedBannerText: {
    fontFamily: fontFamilies.sansMedium,
    fontSize: 13,
    color: colors.textSecondary,
  },
  archivedBannerAction: {
    fontFamily: fontFamilies.sansMedium,
    fontSize: 13,
    color: colors.accent,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginRight: spacing.md,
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
  },
  checkHit: {
    paddingTop: 5,
  },
  checkCircle: {
    width: 20,
    height: 20,
    borderRadius: 10,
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
  },
  selectionBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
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
    paddingVertical: 10,
    borderRadius: 999,
    backgroundColor: colors.accent,
  },
  moveActionText: {
    fontFamily: fontFamilies.sansMedium,
    fontSize: 14.5,
    color: colors.surface,
  },
  undoToastWrap: {
    position: 'absolute',
    left: layout.screenPaddingX,
    right: layout.screenPaddingX,
    bottom: 72,
    alignItems: 'center',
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
  },
  undoToastText: {
    flex: 1,
    fontFamily: fontFamilies.sans,
    fontSize: 13.5,
    color: colors.surface,
  },
  undoToastAction: {
    fontFamily: fontFamilies.sansSemibold,
    fontSize: 13.5,
    color: colors.resonance,
  },
  downloadPill: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: '#f3ede2',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  downloadPillText: {
    fontFamily: fontFamilies.sansMedium,
    fontSize: 11.5,
    color: colors.accent,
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
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: 8,
  },
  searchInput: {
    flex: 1,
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
  provenanceText: {
    fontFamily: fontFamilies.sansMedium,
    fontSize: 11.5,
    color: colors.textTertiary,
    letterSpacing: 0.2,
  },
  filterPill: {
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  filterPillActive: {
    backgroundColor: '#f1ece2',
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
    paddingVertical: 6,
    borderRadius: radii.sm,
    backgroundColor: '#f3ede2',
  },
  activePersonText: {
    flex: 1,
    fontFamily: fontFamilies.sansMedium,
    fontSize: 12,
    color: colors.textPrimary,
  },
  activeInput: {
    ...serifText,
    fontSize: 18,
    lineHeight: 28,
    color: colors.textPrimary,
    padding: 0,
    minHeight: 28,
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
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderColor: colors.border,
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
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: radii.sm,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  echoSettingsBtnText: {
    fontFamily: fontFamilies.sansMedium,
    fontSize: 13,
    color: colors.accent,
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
  },
  echoCardText: {
    fontFamily: fontFamilies.serif,
    fontSize: 16,
    lineHeight: 24,
    color: colors.textPrimary,
  },
  echoCardSource: {
    fontFamily: fontFamilies.sansMedium,
    fontSize: 12,
    color: colors.accent,
  },
});
