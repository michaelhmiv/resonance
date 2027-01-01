/**
 * Search, filtering, debounced cancellable semantic diary search, and match
 * stepping state for JournalScreen.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { InteractionManager, type ScrollView, type TextInput } from 'react-native';
import { getSegmentJournalId, isTextSegment } from '@resonance/core/segmentModel';
import type { DiaryMediaItem, DiaryPerson, JournalSegment } from '@resonance/core/types';
import { hapticSelection } from '@resonance/ui/haptics';
import {
  PREF_RECENT_SEARCHES,
  loadEchoedSegmentIds,
  setJsonUiPref,
} from '../../db/queries/uiPrefsQueries';
import { useJournalStore } from '../../journal/journalStore';
import { buildDiarySearchableText } from '../../diary/diaryMediaService';
import type { DateRangeFilter, DiaryFilter } from './lazyJournalComponents';
import {
  EMPTY_SEGMENTS,
  EMPTY_STRING_MAP,
  EMPTY_TAGS,
  RECENT_SEARCHES_MAX,
  SEARCH_RESULT_INITIAL_CAP,
  addDaysToIso,
} from './journalConstants';

export interface UseJournalSearchParams {
  activeJournalId: string;
  activeJournalSegments: JournalSegment[];
  archivedJournalIds: Set<string>;
  hasSideJournals: boolean;
  mediaBySegmentId: Record<string, DiaryMediaItem>;
  todayDate: string;
  reducedMotion: boolean;
  itemYRef: React.MutableRefObject<Map<string, number>>;
  scrollViewRef: React.RefObject<ScrollView | null>;
}

export function useJournalSearch({
  activeJournalId,
  activeJournalSegments,
  archivedJournalIds,
  hasSideJournals,
  mediaBySegmentId,
  todayDate,
  reducedMotion,
  itemYRef,
  scrollViewRef,
}: UseJournalSearchParams) {
  const searchInputRef = useRef<TextInput>(null);
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const semanticSeqRef = useRef(0);
  const semanticAbortRef = useRef<AbortController | null>(null);

  const [searchVisible, setSearchVisible] = useState(false);
  const [searchInputDraft, setSearchInputDraft] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResultCap, setSearchResultCap] = useState(SEARCH_RESULT_INITIAL_CAP);
  const [searchScope, setSearchScope] = useState<'current' | 'all'>('current');
  const [includeArchivedInSearch, setIncludeArchivedInSearch] = useState(false);
  const [semanticState, setSemanticState] = useState<{ key: string; ids: Set<string> } | null>(null);
  const [semanticSearching, setSemanticSearching] = useState(false);

  const [activeFilter, setActiveFilter] = useState<DiaryFilter>('all');
  const [activeTagFilter, setActiveTagFilter] = useState<string | null>(null);
  const [dateRangeFilter, setDateRangeFilter] = useState<DateRangeFilter>('any');
  const [customFromDate, setCustomFromDate] = useState('');
  const [customToDate, setCustomToDate] = useState('');
  const [recentSearches, setRecentSearches] = useState<string[]>([]);
  const [echoedSegmentIds, setEchoedSegmentIds] = useState<Set<string>>(() => new Set());
  const [activeSearchMatchIdx, setActiveSearchMatchIdx] = useState(0);
  const [filterPerson, setFilterPerson] = useState<DiaryPerson | null>(null);

  // Gate tag subscription so idle typing never re-renders JournalScreen for tag churn
  const existingTags = useJournalStore((s) =>
    searchVisible ? (s.tagsByJournalId[s.activeJournalId] ?? EMPTY_TAGS) : EMPTY_TAGS
  );

  const isCrossJournalSearch = searchVisible && hasSideJournals && searchScope === 'all';
  const needsSemanticSearch = searchQuery.trim().length >= 3;
  const semanticSegmentsRevision = useJournalStore((s) =>
    needsSemanticSearch ? s.segmentsRevision : 0
  );
  const crossJournalAllSegments = useJournalStore((s) =>
    isCrossJournalSearch ? s.segments : EMPTY_SEGMENTS
  );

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

  // Auto-focus Search & load echoed segment IDs when Search opens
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

  const semanticQueryKey = useMemo(() => {
    const q = searchQuery.trim();
    if (q.length < 3) return '';
    return `${q}|${isCrossJournalSearch ? 'all' : activeJournalId}|${includeArchivedInSearch ? '1' : '0'}|${semanticSegmentsRevision}`;
  }, [
    searchQuery,
    isCrossJournalSearch,
    activeJournalId,
    includeArchivedInSearch,
    semanticSegmentsRevision,
  ]);

  const semanticMatchIds = useMemo(
    () => (semanticQueryKey && semanticState?.key === semanticQueryKey ? semanticState.ids : null),
    [semanticQueryKey, semanticState]
  );

  // Debounced, cancellable semantic diary search (lazy-imports resonanceService)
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
      void import('../../embedding/resonanceService')
        .then(({ searchDiarySemantic }) => searchDiarySemantic(q, 30, searchOpts))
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

  const isSearchActive = Boolean(
    isCrossJournalSearch ||
      searchQuery.trim().length > 0 ||
      filterPerson ||
      activeTagFilter ||
      activeFilter !== 'all' ||
      dateRangeFilter !== 'any'
  );
  const needsSearchTextIndex = Boolean(
    searchQuery.trim().length > 0 || activeTagFilter || filterPerson
  );

  const crossJournalSegmentsSorted = useMemo(() => {
    if (!isCrossJournalSearch) return EMPTY_SEGMENTS;
    return [...crossJournalAllSegments]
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
  }, [
    isCrossJournalSearch,
    crossJournalAllSegments,
    includeArchivedInSearch,
    archivedJournalIds,
  ]);

  const normalizedSearchTextById = useMemo(() => {
    if (!needsSearchTextIndex) return EMPTY_STRING_MAP;
    const pool = isCrossJournalSearch ? crossJournalSegmentsSorted : activeJournalSegments;
    const map = new Map<string, string>();
    for (const seg of pool) {
      const media = mediaBySegmentId[seg.id];
      map.set(
        seg.id,
        media
          ? buildDiarySearchableText(media).toLowerCase()
          : (seg.text ?? '').toLowerCase()
      );
    }
    return map;
  }, [
    needsSearchTextIndex,
    isCrossJournalSearch,
    crossJournalSegmentsSorted,
    activeJournalSegments,
    mediaBySegmentId,
  ]);

  const visibleSegments = useMemo(() => {
    if (!isSearchActive) return activeJournalSegments;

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
    isSearchActive,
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
    [visibleSegments, reducedMotion, itemYRef, scrollViewRef]
  );

  const handleLoadMoreSearchResults = useCallback(() => {
    setSearchResultCap((c) => c + SEARCH_RESULT_INITIAL_CAP);
  }, []);
  const handleClearRecentSearches = useCallback(() => {
    setRecentSearches([]);
    void setJsonUiPref(PREF_RECENT_SEARCHES, []);
  }, []);
  const handleToggleIncludeArchived = useCallback(() => {
    setIncludeArchivedInSearch((v) => !v);
  }, []);
  const handleToggleTagFilter = useCallback((tag: string) => {
    setActiveTagFilter((cur) => (cur === tag ? null : tag));
  }, []);
  const handleClearTagFilter = useCallback(() => setActiveTagFilter(null), []);
  const handleClearPersonFilter = useCallback(() => setFilterPerson(null), []);

  return {
    searchInputRef,
    searchVisible,
    setSearchVisible,
    searchInputDraft,
    searchQuery,
    searchResultCap,
    searchScope,
    setSearchScope,
    includeArchivedInSearch,
    semanticSearching,
    activeFilter,
    setActiveFilter,
    activeTagFilter,
    setActiveTagFilter,
    dateRangeFilter,
    setDateRangeFilter,
    customFromDate,
    setCustomFromDate,
    customToDate,
    setCustomToDate,
    recentSearches,
    setRecentSearches,
    activeSearchMatchIdx,
    activeSearchMatchId,
    filterPerson,
    setFilterPerson,
    existingTags,
    isCrossJournalSearch,
    isSearchActive,
    visibleSegments,
    commitSearchQuery,
    recordRecentSearch,
    clearAllSearchFilters,
    stepSearchMatch,
    handleLoadMoreSearchResults,
    handleClearRecentSearches,
    handleToggleIncludeArchived,
    handleToggleTagFilter,
    handleClearTagFilter,
    handleClearPersonFilter,
  };
}
