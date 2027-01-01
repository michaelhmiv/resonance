/**
 * Scroll position memory, bidirectional viewport windowing, Layer 1 caret
 * visibility orchestration (`computeScrollTargetForCaret`), and divider layout
 * tracking for JournalScreen.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  AppState,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollView,
} from 'react-native';
import { computeScrollTargetForCaret } from '@resonance/core/editor-helpers';
import { isCountableEntrySegment } from '@resonance/core/segmentModel';
import type { JournalSegment } from '@resonance/core/types';
import { hapticLight, hapticSelection } from '@resonance/ui/haptics';
import type { DatabaseConnection } from '../../db/database';
import { PREF_SCROLL_POSITIONS, setJsonUiPref } from '../../db/queries/uiPrefsQueries';
import { useFocusStore } from '../../journal/focusManager';
import { useJournalEditorChromeStore } from '../../journal/editorChromeStore';
import { useJournalChromeStore } from '../../components/JournalScrollChrome';
import { closeActiveSwipeableRow } from '../../components/SwipeableRow';
import type { JournalTextBlockHandle } from '../../components/JournalTextBlock';
import { markUserInteraction } from '../../utils/foregroundScheduler';
import {
  ESTIMATED_ITEM_HEIGHT,
  JOURNAL_WINDOW_OVERSCAN,
  SCROLL_MEMORY_MAX,
  STREAM_WINDOW_STEP,
  type ListItem,
  type ScrollMemoryEntry,
} from './journalConstants';
import { useJournalModalsStore } from './useJournalModalsStore';

export interface UseJournalScrollAndCaretParams {
  activeJournalId: string;
  activePageId: string | null;
  isBinderJournal: boolean;
  isSearchActive: boolean;
  omitDateDividers: boolean;
  showingBinderIndex: boolean;
  hasLoadedFromDb: boolean;
  scrollPrefsLoaded: boolean;
  loading: boolean;
  keyboardHeight: number;
  editorFocusedSessionId: number | null;
  reducedMotion: boolean;
  lineHeight: number;
  dayMediaSummaryByDate: Map<string, string>;
  activeJournalSegmentsRef: React.MutableRefObject<JournalSegment[]>;
  items: ListItem[];
  visibleSegments: JournalSegment[];
  hiddenEarlierCount: number;
  streamWindowCount: number;
  setStreamWindowCount: React.Dispatch<React.SetStateAction<number>>;
  activeSegmentId: string | null;
  autoFocusSegmentId: string | null;
  navigation: {
    addListener: (event: string, cb: () => void) => () => void;
  };
  db: DatabaseConnection | null;
  load: (db: DatabaseConnection) => Promise<void>;
  flushAllDrafts: () => void;
  triggerSegmentFlash: (segId: string) => void;
  selectionModeRef: React.MutableRefObject<boolean>;
  scrollPositionsRef: React.MutableRefObject<Record<string, ScrollMemoryEntry>>;
  explicitDestinationClaimedRef: React.MutableRefObject<boolean>;
}

export function useJournalScrollAndCaret({
  activeJournalId,
  activePageId,
  isBinderJournal,
  isSearchActive,
  omitDateDividers,
  showingBinderIndex,
  hasLoadedFromDb,
  scrollPrefsLoaded,
  loading,
  keyboardHeight,
  editorFocusedSessionId,
  reducedMotion,
  lineHeight,
  dayMediaSummaryByDate,
  activeJournalSegmentsRef,
  items,
  visibleSegments,
  hiddenEarlierCount,
  streamWindowCount,
  setStreamWindowCount,
  activeSegmentId,
  autoFocusSegmentId,
  navigation,
  db,
  load,
  flushAllDrafts,
  triggerSegmentFlash,
  selectionModeRef,
  scrollPositionsRef,
  explicitDestinationClaimedRef,
}: UseJournalScrollAndCaretParams) {
  const scrollViewRef = useRef<ScrollView>(null);
  const inputHandlesRef = useRef<Map<string, JournalTextBlockHandle>>(new Map());
  const itemYRef = useRef<Map<string, number>>(new Map());
  const itemHeightRef = useRef<Map<string, number>>(new Map());
  const dateDividerYRef = useRef<Map<string, number>>(new Map());
  const sortedDividersRef = useRef<Array<{ date: string; y: number }>>([]);
  const scrollOffsetRef = useRef(0);
  const contentHeightRef = useRef(0);
  const viewportHeightRef = useRef(0);
  const lastCaretRef = useRef<{ segmentId: string; localCaretY: number } | null>(null);
  const preExpandRef = useRef<{ scrollY: number; contentH: number } | null>(null);
  const keyboardBarHeightRef = useRef(44);
  const pendingCaretRafRef = useRef<number | null>(null);
  const pendingCaretReqRef = useRef<{
    segmentId: string;
    localCaretY: number;
    sessionId: number;
    animated: boolean;
  } | null>(null);
  const lastRequestedScrollYRef = useRef<number | null>(null);
  const jumpRequestSeqRef = useRef(0);
  const jumpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const todayPillShownRef = useRef(false);
  const pendingAnchorRestoreRef = useRef<ScrollMemoryEntry | null>(null);
  const pendingScrollRestoreKeyRef = useRef<string | null>(null);
  const lastPersistedKeyAndYRef = useRef<{ key: string; y: number; segId?: string } | null>(null);
  const vpSliceRef = useRef({ start: 0, end: STREAM_WINDOW_STEP + JOURNAL_WINDOW_OVERSCAN });
  const itemsRef = useRef<ListItem[]>([]);
  itemsRef.current = items;
  const lastPrunedKeySetRef = useRef<string>('');

  const [vpSlice, setVpSlice] = useState({
    start: 0,
    end: STREAM_WINDOW_STEP + JOURNAL_WINDOW_OVERSCAN,
  });
  const [listHeight, setListHeight] = useState(0);
  const [refreshingStream, setRefreshingStream] = useState(false);
  const [pendingScrollSegmentId, setPendingScrollSegmentId] = useState<string | null>(null);
  const scrollYAnim = useRef(new Animated.Value(0)).current;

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
    const prev = lastPersistedKeyAndYRef.current;
    if (prev && prev.key === key && prev.y === y && prev.segId === anchorSegId) {
      return;
    }
    lastPersistedKeyAndYRef.current = { key, y, segId: anchorSegId };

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
  }, [activeJournalId, activePageId, scrollPositionsRef]);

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
          lineHeight,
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
    [lineHeight]
  );

  const handleCaretPositionY = useCallback(
    (segmentId: string, localCaretY: number, sessionId?: number) => {
      ensureCaretVisible(segmentId, localCaretY, !reducedMotion, sessionId);
    },
    [ensureCaretVisible, reducedMotion]
  );

  useEffect(() => {
    if (keyboardHeight <= 0) {
      cancelPendingCaretScroll();
      return;
    }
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

  const cancelPendingJump = useCallback(() => {
    jumpRequestSeqRef.current += 1;
    if (jumpTimerRef.current) {
      clearTimeout(jumpTimerRef.current);
      jumpTimerRef.current = null;
    }
  }, []);

  useEffect(() => cancelPendingJump, [cancelPendingJump]);

  // Reset window & prepare scroll restore on journal / page change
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
    lastPersistedKeyAndYRef.current = null;
    lastPrunedKeySetRef.current = '';
    useJournalChromeStore.getState().reset();
    useJournalEditorChromeStore.getState().reset();
    pendingScrollRestoreKeyRef.current = `${activeJournalId}:${activePageId ?? '__stream__'}`;
  }, [activeJournalId, activePageId, cancelPendingJump]);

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
  }, [
    hasLoadedFromDb,
    scrollPrefsLoaded,
    loading,
    showingBinderIndex,
    activeJournalId,
    activePageId,
    pendingScrollSegmentId,
    items,
    scrollPositionsRef,
    explicitDestinationClaimedRef,
  ]);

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

  const handleJumpToDate = useCallback((isoDate: string) => {
    const segs = activeJournalSegmentsRef.current;
    const targetSeg =
      segs.find((s) => s.parent_date === isoDate && isCountableEntrySegment(s)) ??
      segs.find((s) => s.parent_date === isoDate);
    if (targetSeg) {
      setPendingScrollSegmentId(targetSeg.id);
    }
  }, [activeJournalSegmentsRef]);

  useEffect(() => {
    if (!pendingScrollSegmentId) return;
    const targetId = pendingScrollSegmentId;
    const fullIdx = visibleSegments.findIndex((s) => s.id === targetId);
    if (fullIdx < 0) {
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
    const MAX_ATTEMPTS = 12;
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

  // ID-gated Y-map pruning: skip full-Set rebuild when item membership is unchanged
  useEffect(() => {
    const len = items.length;
    const firstItem = len > 0 ? items[0] : null;
    const lastItem = len > 0 ? items[len - 1] : null;
    const firstId = firstItem ? (firstItem.kind === 'segment' ? firstItem.segment.id : firstItem.parentDate) : '';
    const lastId = lastItem ? (lastItem.kind === 'segment' ? lastItem.segment.id : lastItem.parentDate) : '';
    const sig = `${len}:${firstId}:${lastId}`;
    if (sig === lastPrunedKeySetRef.current) return;
    lastPrunedKeySetRef.current = sig;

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

  const scrollCtxRef = useRef({
    omitDateDividers,
    dayMediaSummaryByDate,
    isBinderJournal,
    isSearchActive,
  });
  scrollCtxRef.current = {
    omitDateDividers,
    dayMediaSummaryByDate,
    isBinderJournal,
    isSearchActive,
  };

  const handleScrollListener = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      markUserInteraction();
      const ctx = scrollCtxRef.current;
      const y = e.nativeEvent.contentOffset.y;
      const contentH = e.nativeEvent.contentSize.height;
      const vpH = e.nativeEvent.layoutMeasurement.height;
      scrollOffsetRef.current = y;
      contentHeightRef.current = contentH;
      if (vpH > 0) viewportHeightRef.current = vpH;

      if (!ctx.omitDateDividers) {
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
            ? (ctx.dayMediaSummaryByDate.get(candidate) ?? null)
            : null,
        });
      }

      if (!ctx.isBinderJournal && !ctx.isSearchActive && vpH > 0) {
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

      updateViewportSliceForScroll(y, vpH);
    },
    [updateViewportSliceForScroll]
  );

  const onNativeScroll = useMemo(
    () =>
      Animated.event(
        [{ nativeEvent: { contentOffset: { y: scrollYAnim } } }],
        { useNativeDriver: true, listener: handleScrollListener }
      ),
    [scrollYAnim, handleScrollListener]
  );

  const handleListLayout = useCallback((e: { nativeEvent: { layout: { height: number } } }) => {
    const h = Math.round(e.nativeEvent.layout.height);
    if (h > 0) {
      viewportHeightRef.current = h;
      setListHeight((prev) => (Math.abs(h - prev) > 4 ? h : prev));
    }
  }, []);

  const handleScrollBeginDrag = useCallback(() => {
    cancelPendingCaretScroll();
    cancelPendingJump();
    cancelPendingAnchorRestore();
    closeActiveSwipeableRow();
  }, [cancelPendingCaretScroll, cancelPendingJump, cancelPendingAnchorRestore]);

  const handleContentSizeChange = useCallback((_w: number, h: number) => {
    contentHeightRef.current = h;
    if (preExpandRef.current) {
      const delta = h - preExpandRef.current.contentH;
      const nextY = Math.max(0, preExpandRef.current.scrollY + delta);
      preExpandRef.current = null;
      if (delta > 0) {
        scrollViewRef.current?.scrollTo({ y: nextY, animated: false });
      }
    }
  }, []);

  const handleLoadEarlier = useCallback(() => {
    preExpandRef.current = {
      scrollY: scrollOffsetRef.current,
      contentH: contentHeightRef.current,
    };
    setStreamWindowCount((c) => c + STREAM_WINDOW_STEP);
  }, []);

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

  const handlePressToday = useCallback(() => {
    scrollViewRef.current?.scrollToEnd({ animated: !reducedMotion });
  }, [reducedMotion]);

  const handleLayoutDateDivider = useCallback(
    (parentDate: string, y: number) => {
      const prev = dateDividerYRef.current.get(parentDate);
      if (prev === undefined || Math.abs(prev - y) >= 1) {
        dateDividerYRef.current.set(parentDate, y);
        rebuildSortedDividers();
      }
    },
    [rebuildSortedDividers]
  );

  const handlePressDateDivider = useCallback(() => {
    if (selectionModeRef.current) return;
    hapticSelection();
    useJournalModalsStore.getState().setCalendarOpen(true);
  }, [selectionModeRef]);

  const handleLayoutCollage = useCallback(
    (segIds: readonly string[], y: number, h: number) => {
      for (const segId of segIds) {
        itemYRef.current.set(segId, y);
        if (h > 0) itemHeightRef.current.set(segId, h);
      }
    },
    []
  );

  const handleKeyboardBarHeightChange = useCallback((h: number) => {
    keyboardBarHeightRef.current = h;
  }, []);

  // Memoized bidirectional windowing & spacer heights
  const windowGeometry = useMemo(() => {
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
    const estimateHeight = (it: ListItem): number =>
      it.kind === 'segment'
        ? (itemHeightRef.current.get(it.segment.id) ?? ESTIMATED_ITEM_HEIGHT)
        : it.kind === 'date_divider'
          ? 44
          : 88;
    let topSpacerHeight = 0;
    let bottomSpacerHeight = 0;
    if (shouldWindow) {
      for (let i = 0; i < winStart; i++) topSpacerHeight += estimateHeight(items[i]);
      for (let i = winEnd; i < totalItems; i++) bottomSpacerHeight += estimateHeight(items[i]);
    }
    return {
      topSpacerHeight,
      bottomSpacerHeight,
      renderedItems: shouldWindow ? items.slice(winStart, winEnd) : items,
    };
  }, [items, vpSlice.start, vpSlice.end, activeSegmentId, autoFocusSegmentId, pendingScrollSegmentId]);

  return {
    scrollViewRef,
    inputHandlesRef,
    itemYRef,
    scrollYAnim,
    listHeight,
    streamWindowCount,
    refreshingStream,
    pendingScrollSegmentId,
    setPendingScrollSegmentId,
    pendingScrollRestoreKeyRef,
    topSpacerHeight: windowGeometry.topSpacerHeight,
    bottomSpacerHeight: windowGeometry.bottomSpacerHeight,
    renderedItems: windowGeometry.renderedItems,
    registerInputHandle,
    persistCurrentScrollPosition,
    cancelPendingCaretScroll,
    handleCaretPositionY,
    cancelPendingJump,
    handleLayoutSegmentItem,
    handleJumpToDate,
    onNativeScroll,
    handleListLayout,
    handleScrollBeginDrag,
    handleContentSizeChange,
    handleLoadEarlier,
    handlePullRefresh,
    handlePressToday,
    handleLayoutDateDivider,
    handlePressDateDivider,
    handleLayoutCollage,
    handleKeyboardBarHeightChange,
  };
}
