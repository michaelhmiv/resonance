/**
 * Journal screen lifecycle effects:
 *  - Device UI prefs hydration (scroll memory, recent searches, OTD, custom order)
 *  - Foreground & focus `todayDate` sync
 *  - Initial SQLite load
 *  - Deep-link params (`filterPersonId`, `focusSegmentId`) & Android shortcuts
 *  - On This Day memory banner query
 *  - Zen Focus Mode header/tab-bar visibility sync
 *  - Daily date rollover (reads via `useJournalStore.getState().segments`)
 */

import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import {
  createSegment,
  getJournalLayoutMode,
  getSegmentJournalId,
  getSegmentPageId,
  isTextSegment,
  resolveStreamTodayState,
  toParentDate,
} from '@resonance/core/segmentModel';
import {
  MAIN_JOURNAL_ID,
  type DiaryPerson,
  type JournalSegment,
} from '@resonance/core/types';
import type { ThemeColors } from '@resonance/theme';
import type { DatabaseConnection } from '../../db/database';
import { loadOnThisDaySegments } from '../../db/queries/journalQueries';
import {
  PREF_JOURNALS_CUSTOM_ORDER,
  PREF_OTD_DISMISSED,
  PREF_RECENT_SEARCHES,
  PREF_SCROLL_POSITIONS,
  getJsonUiPref,
  getUiPref,
} from '../../db/queries/uiPrefsQueries';
import { useJournalStore } from '../../journal/journalStore';
import { useFocusStore } from '../../journal/focusManager';
import { useDiaryMediaStore } from '../../diary/diaryMediaService';
import { useVoiceRecordingStore } from '../../diary/voiceRecordingStore';
import { EMPTY_SEGMENTS, type ScrollMemoryEntry } from './journalConstants';

export interface UseJournalLifecycleEffectsParams {
  db: DatabaseConnection | null;
  status: string;
  load: (db: DatabaseConnection) => Promise<void>;
  hasLoadedFromDb: boolean;
  setHasLoadedFromDb: (v: boolean) => void;
  scrollPrefsLoaded: boolean;
  setScrollPrefsLoaded: (v: boolean) => void;
  loading: boolean;
  activeJournalId: string;
  activePageId: string | null;
  activeBinderPageId: string | null;
  isBinderJournal: boolean;
  isActiveJournalArchived: boolean;
  todayDate: string;
  setTodayDate: React.Dispatch<React.SetStateAction<string>>;
  startupBehavior: string;
  zenMode: boolean;
  colors: ThemeColors;
  searchVisible: boolean;
  filterPerson: DiaryPerson | null;
  setSearchVisible: (v: boolean) => void;
  setFilterPerson: (p: DiaryPerson | null) => void;
  setRecentSearches: (list: string[]) => void;
  setOtdDismissedDate: (d: string | null) => void;
  setUseCustomJournalOrder: (v: boolean) => void;
  setOnThisDaySegs: (segs: JournalSegment[]) => void;
  setAutoFocusSegmentId: (id: string | null) => void;
  pendingScrollSegmentId: string | null;
  setPendingScrollSegmentId: (id: string | null) => void;
  pendingScrollRestoreKeyRef: React.MutableRefObject<string | null>;
  scrollPositionsRef: React.MutableRefObject<Record<string, ScrollMemoryEntry>>;
  explicitDestinationClaimedRef: React.MutableRefObject<boolean>;
  routeParams: {
    filterPersonId?: string;
    focusSegmentId?: string;
    shortcutAction?: string;
    shortcutNonce?: number;
  } | undefined;
  navigation: {
    setOptions: (opts: Record<string, unknown>) => void;
    setParams?: (p: Record<string, undefined>) => void;
    addListener: (event: string, cb: () => void) => () => void;
    getParent?: () => { setOptions?: (opts: Record<string, unknown>) => void } | undefined;
  };
}

export function useJournalLifecycleEffects({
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
  activeBinderPageId,
  isBinderJournal,
  isActiveJournalArchived,
  todayDate,
  setTodayDate,
  startupBehavior,
  zenMode,
  colors,
  searchVisible,
  filterPerson,
  setSearchVisible,
  setFilterPerson,
  setRecentSearches,
  setOtdDismissedDate,
  setUseCustomJournalOrder,
  setOnThisDaySegs,
  setAutoFocusSegmentId,
  pendingScrollSegmentId,
  setPendingScrollSegmentId,
  pendingScrollRestoreKeyRef,
  scrollPositionsRef,
  explicitDestinationClaimedRef,
  routeParams,
  navigation,
}: UseJournalLifecycleEffectsParams): void {
  const coldBootAppliedRef = useRef(false);
  const lastAutoScrolledKeyRef = useRef<string | null>(null);

  const setActiveJournal = useJournalStore((s) => s.setActiveJournal);
  const setActivePage = useJournalStore((s) => s.setActivePage);
  const insertSegment = useJournalStore((s) => s.insertSegment);
  const deleteSegment = useJournalStore((s) => s.deleteSegment);
  const focusSegment = useFocusStore((s) => s.focusSegment);

  // Load device UI prefs once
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
      .finally(() => setScrollPrefsLoaded(true));
  }, []);

  // Keep todayDate fresh on foreground resume & tab focus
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
  }, [navigation, setTodayDate]);

  // Load journal on mount
  useEffect(() => {
    if (db && status === 'ready') {
      void load(db).finally(() => setHasLoadedFromDb(true));
    }
  }, [db, status, load, setHasLoadedFromDb]);

  // Deep-link params from Patterns tab / Echo jumps
  useEffect(() => {
    const personId = routeParams?.filterPersonId;
    if (personId) {
      const found = useDiaryMediaStore.getState().people.find((p) => p.id === personId) ?? null;
      if (found) {
        explicitDestinationClaimedRef.current = true;
        setFilterPerson(found);
        setSearchVisible(true);
      }
    }
  }, [routeParams?.filterPersonId, explicitDestinationClaimedRef, setFilterPerson, setSearchVisible]);

  useEffect(() => {
    const targetSegId = routeParams?.focusSegmentId;
    if (!targetSegId || !hasLoadedFromDb) return;
    const found = useJournalStore.getState().segments.find((s) => s.id === targetSegId);
    if (!found) return;
    explicitDestinationClaimedRef.current = true;
    coldBootAppliedRef.current = true;
    pendingScrollRestoreKeyRef.current = null;
    const targetJid = getSegmentJournalId(found);
    if (targetJid !== activeJournalId) setActiveJournal(targetJid);
    const targetPid = getSegmentPageId(found);
    if (targetPid) setActivePage(targetPid);
    else if (targetJid === activeJournalId && activePageId) setActivePage(null);
    setSearchVisible(false);
    setPendingScrollSegmentId(found.id);
    navigation.setParams?.({ focusSegmentId: undefined });
  }, [
    routeParams?.focusSegmentId,
    hasLoadedFromDb,
    activeJournalId,
    activePageId,
    setActiveJournal,
    setActivePage,
    setSearchVisible,
    setPendingScrollSegmentId,
    pendingScrollRestoreKeyRef,
    explicitDestinationClaimedRef,
    navigation,
  ]);

  // Android home screen shortcut actions (#22)
  useEffect(() => {
    const action = routeParams?.shortcutAction;
    if (!action || !hasLoadedFromDb) return;
    explicitDestinationClaimedRef.current = true;
    coldBootAppliedRef.current = true;
    pendingScrollRestoreKeyRef.current = null;
    if (action === 'search') {
      setSearchVisible(true);
    } else if (action === 'record_voice') {
      useVoiceRecordingStore.getState().triggerAutoStart();
    } else if (action === 'write_today') {
      const latestState = useJournalStore.getState();
      const activeJ = latestState.journals.find((j) => j.id === activeJournalId);
      const isCurrentBinder = activeJ ? getJournalLayoutMode(activeJ) === 'binder' : false;
      const targetJournalId = isCurrentBinder ? MAIN_JOURNAL_ID : activeJournalId;
      if (targetJournalId !== activeJournalId) setActiveJournal(targetJournalId);
      if (activePageId) setActivePage(null);
      const targetSegments = latestState.segmentsByJournalId[targetJournalId] ?? EMPTY_SEGMENTS;
      const todaySeg = targetSegments.find(
        (s) => isTextSegment(s) && s.parent_date === todayDate && !s.page_id
      );
      if (todaySeg) {
        focusSegment(todaySeg.id, (todaySeg.text ?? '').length);
        setAutoFocusSegmentId(todaySeg.id);
        setPendingScrollSegmentId(todaySeg.id);
      } else {
        const fresh = createSegment('text', '', targetSegments.length, todayDate, {
          journal_id: targetJournalId,
        });
        insertSegment(fresh);
        focusSegment(fresh.id, 0);
        setAutoFocusSegmentId(fresh.id);
        setPendingScrollSegmentId(fresh.id);
      }
    }
    navigation.setParams?.({ shortcutAction: undefined, shortcutNonce: undefined });
  }, [
    routeParams?.shortcutAction,
    routeParams?.shortcutNonce,
    hasLoadedFromDb,
    activeJournalId,
    activePageId,
    todayDate,
    setActiveJournal,
    setActivePage,
    setSearchVisible,
    setAutoFocusSegmentId,
    setPendingScrollSegmentId,
    pendingScrollRestoreKeyRef,
    explicitDestinationClaimedRef,
    focusSegment,
    insertSegment,
    navigation,
  ]);

  // On This Day memory banner query (#41)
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
  }, [hasLoadedFromDb, isBinderJournal, isActiveJournalArchived, activeJournalId, todayDate, db, setOnThisDaySegs]);

  // Zen Focus Mode hides header & tab bar cleanly (#37)
  useEffect(() => {
    const parent = navigation.getParent?.();
    const tabBarStyle = zenMode
      ? { display: 'none' }
      : { backgroundColor: colors.background, borderTopColor: colors.border, borderTopWidth: 1 };
    navigation.setOptions({ headerShown: !zenMode });
    parent?.setOptions?.({ tabBarStyle });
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

  // Daily Date Check & Rollover (reads via useJournalStore.getState().segments per contract)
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

    const { hasToday, staleEmptyStubIds } = resolveStreamTodayState(latestScopedSegments, todayDate);
    const scrollKey = `${activeJournalId}:${todayDate}`;
    if (!hasToday) {
      for (const staleId of staleEmptyStubIds) deleteSegment(staleId);
      const remainingCount = Math.max(0, latestJournalSegments.length - staleEmptyStubIds.length);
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
        routeParams?.focusSegmentId ||
        routeParams?.shortcutAction ||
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
        const lastToday = [...latestScopedSegments].reverse().find((s) => s.parent_date === todayDate);
        if (lastToday) setPendingScrollSegmentId(lastToday.id);
        return;
      }
      if (savedEntry) return;
      const lastToday = [...latestScopedSegments].reverse().find((s) => s.parent_date === todayDate);
      if (lastToday) setPendingScrollSegmentId(lastToday.id);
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
    routeParams?.focusSegmentId,
    routeParams?.shortcutAction,
    pendingScrollSegmentId,
    pendingScrollRestoreKeyRef,
    scrollPositionsRef,
    explicitDestinationClaimedRef,
    setAutoFocusSegmentId,
    setPendingScrollSegmentId,
    deleteSegment,
    insertSegment,
    focusSegment,
  ]);
}
