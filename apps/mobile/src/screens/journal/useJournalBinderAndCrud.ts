/**
 * Journal Binder navigation, multi-select CRUD, keyboard toolbar actions,
 * row action callbacks, and Android Back / tabPress unwinding.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler, Keyboard } from 'react-native';
import { Gesture } from 'react-native-gesture-handler';
import {
  createSegment,
  getSegmentJournalId,
  getSegmentPageId,
  isMediaSegment,
  isTextSegment,
  resolveStreamTodayState,
  sortJournalsForSwitcher,
  toParentDate,
} from '@resonance/core/segmentModel';
import { toggleCheckboxAtLine, type AutocompleteToken } from '@resonance/core/editor-helpers';
import { parseVerseRefParts } from '@resonance/core/text-utils';
import {
  MAIN_JOURNAL_ID,
  type DiaryMediaItem,
  type DiaryPerson,
  type Journal,
  type JournalPage,
  type JournalSegment,
  type ResonanceCard,
} from '@resonance/core/types';
import { copyTextToClipboard } from '@resonance/ui/clipboard';
import { hapticLight, hapticSelection, hapticWarning } from '@resonance/ui/haptics';
import { showToast } from '@resonance/ui/toastStore';
import { PREF_JOURNALS_CUSTOM_ORDER, setUiPref } from '../../db/queries/uiPrefsQueries';
import { useJournalStore } from '../../journal/journalStore';
import { useFocusStore } from '../../journal/focusManager';
import { useJournalEditorChromeStore } from '../../journal/editorChromeStore';
import { useDiaryMediaStore } from '../../diary/diaryMediaService';
import type { JournalTextBlockHandle } from '../../components/JournalTextBlock';
import type { JournalTemplate } from './lazyJournalComponents';
import { EMPTY_SEGMENTS, deriveAutoTitle, formatTimeShort } from './journalConstants';
import { useJournalModalsStore } from './useJournalModalsStore';

export interface UseJournalBinderAndCrudParams {
  journals: Journal[];
  activeJournalId: string;
  activeJournal: Journal | null;
  activePage: JournalPage | null;
  activeJournalSegments: JournalSegment[];
  allActiveJournalSegmentsLength: number;
  isBinderJournal: boolean;
  isActiveJournalArchived: boolean;
  hasMultipleActiveJournals: boolean;
  isCrossJournalSearch: boolean;
  searchVisible: boolean;
  filterPerson: DiaryPerson | null;
  activeTagFilter: string | null;
  zenMode: boolean;
  setZenMode: (v: boolean) => void;
  useCustomJournalOrder: boolean;
  setUseCustomJournalOrder: (v: boolean) => void;
  todayDate: string;
  setTodayDate: (d: string) => void;
  reducedMotion: boolean;
  inputHandlesRef: React.MutableRefObject<Map<string, JournalTextBlockHandle>>;
  scrollViewRef: React.RefObject<{ scrollToEnd: (opts: { animated: boolean }) => void } | null>;
  visibleSegmentsRef: React.MutableRefObject<JournalSegment[]>;
  setSearchVisible: (v: boolean | ((p: boolean) => boolean)) => void;
  setActiveTagFilter: (t: string | null) => void;
  setFilterPerson: (p: DiaryPerson | null) => void;
  commitSearchQuery: (q: string, immediate?: boolean) => void;
  clearAllSearchFilters: () => void;
  setAutoFocusSegmentId: (id: string | null) => void;
  setPendingScrollSegmentId: (id: string | null) => void;
  setEditorFocusedSessionId: (sid: number | null) => void;
  flushAllDrafts: () => void;
  persistCurrentScrollPosition: () => void;
  cancelPendingCaretScroll: () => void;
  navigation: {
    isFocused: () => boolean;
    addListener: (event: string, cb: () => void) => () => void;
    navigate: (name: string, params?: unknown) => void;
  };
}

export function useJournalBinderAndCrud({
  journals,
  activeJournalId,
  activeJournal,
  activePage,
  activeJournalSegments,
  allActiveJournalSegmentsLength,
  isBinderJournal,
  isActiveJournalArchived,
  hasMultipleActiveJournals,
  isCrossJournalSearch,
  searchVisible,
  filterPerson,
  activeTagFilter,
  zenMode,
  setZenMode,
  useCustomJournalOrder,
  setUseCustomJournalOrder,
  todayDate,
  setTodayDate,
  reducedMotion,
  inputHandlesRef,
  scrollViewRef,
  visibleSegmentsRef,
  setSearchVisible,
  setActiveTagFilter,
  setFilterPerson,
  commitSearchQuery,
  clearAllSearchFilters,
  setAutoFocusSegmentId,
  setPendingScrollSegmentId,
  setEditorFocusedSessionId,
  flushAllDrafts,
  persistCurrentScrollPosition,
  cancelPendingCaretScroll,
  navigation,
}: UseJournalBinderAndCrudParams) {
  const setActiveJournal = useJournalStore((s) => s.setActiveJournal);
  const setActivePage = useJournalStore((s) => s.setActivePage);
  const createJournal = useJournalStore((s) => s.createJournal);
  const reorderJournals = useJournalStore((s) => s.reorderJournals);
  const createSection = useJournalStore((s) => s.createSection);
  const renamePage = useJournalStore((s) => s.renamePage);
  const movePageToSection = useJournalStore((s) => s.movePageToSection);
  const movePageToJournal = useJournalStore((s) => s.movePageToJournal);
  const moveSegments = useJournalStore((s) => s.moveSegments);
  const restoreMoveUndo = useJournalStore((s) => s.restoreMoveUndo);
  const insertSegment = useJournalStore((s) => s.insertSegment);
  const toggleSegmentStar = useJournalStore((s) => s.toggleSegmentStar);
  const softDeleteSegments = useJournalStore((s) => s.softDeleteSegments);
  const restoreSegments = useJournalStore((s) => s.restoreSegments);
  const softDeletePage = useJournalStore((s) => s.softDeletePage);
  const restorePage = useJournalStore((s) => s.restorePage);
  const moveSegmentWithinGroup = useJournalStore((s) => s.moveSegmentWithinGroup);
  const duplicatePage = useJournalStore((s) => s.duplicatePage);
  const splitSegmentAtText = useJournalStore((s) => s.splitSegmentAtText);
  const mergeTextSegments = useJournalStore((s) => s.mergeTextSegments);
  const restoreMergedSegments = useJournalStore((s) => s.restoreMergedSegments);
  const createPage = useJournalStore((s) => s.createPage);

  const focusSegment = useFocusStore((s) => s.focusSegment);
  const blur = useFocusStore((s) => s.blur);
  const handleChangeText = useFocusStore((s) => s.handleChangeText);
  const handleBackspace = useFocusStore((s) => s.handleBackspace);
  const linkPersonToSegment = useDiaryMediaStore((s) => s.linkPersonToSegment);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const selectionMode = selectedIds.size > 0;
  const selectionModeRef = useRef(selectionMode);
  selectionModeRef.current = selectionMode;
  const [pageTitleDraft, setPageTitleDraft] = useState('');

  useEffect(() => {
    setPageTitleDraft(activePage?.title ?? '');
  }, [activePage?.id, activePage?.title]);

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
      const sorted = sortJournalsForSwitcher(
        journals.filter(
          (j) => j.is_main || j.id === MAIN_JOURNAL_ID || j.archived_at == null
        ),
        useJournalStore.getState().segments,
        useCustomJournalOrder
      );
      if (sorted.length < 2) return;
      const curIdx = sorted.findIndex((j) => j.id === activeJournalId);
      const nextIdx = (curIdx + delta + sorted.length) % sorted.length;
      const target = sorted[nextIdx];
      if (!target || target.id === activeJournalId) return;
      hapticSelection();
      handleSelectJournal(target.id);
      const name =
        target.is_main || target.id === MAIN_JOURNAL_ID ? 'Main Journal' : target.name;
      showToast({ message: name, durationMs: 1600 });
    },
    [journals, useCustomJournalOrder, activeJournalId, handleSelectJournal]
  );

  const headerQuickSwitchGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(!selectionMode && hasMultipleActiveJournals)
        .activeOffsetX([-20, 20])
        .failOffsetY([-12, 12])
        .runOnJS(true)
        .onEnd((evt) => {
          if (evt.translationX < -32) cycleJournalByDelta(1);
          else if (evt.translationX > 32) cycleJournalByDelta(-1);
        }),
    [selectionMode, hasMultipleActiveJournals, cycleJournalByDelta]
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
    useJournalModalsStore.getState().closeMoveSheet();
  }, []);

  const handleSelectAll = useCallback(() => {
    const allIds = visibleSegmentsRef.current
      .filter((s) => isTextSegment(s) || isMediaSegment(s))
      .map((s) => s.id);
    setSelectedIds(new Set(allIds));
  }, [visibleSegmentsRef]);

  const handleClearSelectedIds = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  // Android hardware Back unwinding (#3) — focused tab only
  const backHandlerRef = useRef<() => boolean>(() => false);
  backHandlerRef.current = () => {
    if (useJournalModalsStore.getState().dismissTopModal()) {
      return true;
    }
    if (zenMode) {
      setZenMode(false);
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

  // Re-tap active Journal tab to jump to Today / unwind (#4)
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
    setZenMode,
    selectionMode,
    exitSelectionMode,
    searchVisible,
    setSearchVisible,
    filterPerson,
    activeTagFilter,
    clearAllSearchFilters,
    isBinderJournal,
    activePage,
    flushAllDrafts,
    setActivePage,
    scrollViewRef,
    reducedMotion,
  ]);

  const handleOpenPhotoGallery = useCallback(
    (target: DiaryMediaItem) => {
      const allSegs = useJournalStore.getState().segments;
      const mediaMap = useDiaryMediaStore.getState().mediaBySegmentId;
      const targetSeg = allSegs.find((s) => s.id === target.segmentId);
      const targetDate = targetSeg?.parent_date ?? null;
      const targetJournalId = targetSeg ? getSegmentJournalId(targetSeg) : activeJournalId;
      const targetPageId = targetSeg ? getSegmentPageId(targetSeg) : null;
      const dayPhotos: DiaryMediaItem[] = [];
      for (const s of allSegs) {
        if (!isMediaSegment(s) || s.segment_type !== 'photo') continue;
        if (getSegmentJournalId(s) !== targetJournalId) continue;
        if (targetPageId && getSegmentPageId(s) !== targetPageId) continue;
        if (targetDate && s.parent_date !== targetDate) continue;
        const m = mediaMap[s.id];
        if (m) dayPhotos.push(m);
      }
      const list = dayPhotos.length > 0 ? dayPhotos : [target];
      const idx = Math.max(0, list.findIndex((p) => p.id === target.id));
      useJournalModalsStore.getState().setGalleryState({ photos: list, initialIndex: idx });
    },
    [activeJournalId]
  );

  const handleInsertTextBelowSegment = useCallback(
    (anchorSegId: string, text: string) => {
      const cleaned = text.trim();
      if (!cleaned) return;
      const allSegs = useJournalStore.getState().segments;
      const anchorIdx = allSegs.findIndex((s) => s.id === anchorSegId);
      const anchor = anchorIdx >= 0 ? allSegs[anchorIdx] : null;
      const dateStr = anchor?.parent_date ?? todayDate;
      const journalId = anchor ? getSegmentJournalId(anchor) : activeJournalId;
      const pageId = anchor ? getSegmentPageId(anchor) : null;
      const newSeg = createSegment('text', cleaned, anchorIdx >= 0 ? anchorIdx + 1 : allSegs.length, dateStr, {
        journal_id: journalId,
        page_id: pageId,
      });
      insertSegment(newSeg, anchorIdx >= 0 ? anchorIdx + 1 : undefined);
      showToast({ message: 'Inserted into journal', tone: 'success' });
      setPendingScrollSegmentId(newSeg.id);
    },
    [todayDate, activeJournalId, insertSegment, setPendingScrollSegmentId]
  );

  const handleMoveToJournal = useCallback(
    (targetJournalId: string, movingPageIds: string[]) => {
      blur();
      const target = journals.find((j) => j.id === targetJournalId);
      const targetName =
        !target || target.is_main || target.id === MAIN_JOURNAL_ID
          ? 'Main Journal'
          : target.name;

      if (movingPageIds.length > 0) {
        const pids = [...movingPageIds];
        useJournalModalsStore.getState().closeMoveSheet();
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
      useJournalModalsStore.getState().closeMoveSheet();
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
    [blur, movePageToJournal, selectedIds, moveSegments, journals, restoreMoveUndo]
  );

  const handleCreateAndMove = useCallback(
    async (name: string, movingPageIds: string[]) => {
      const created = await createJournal(name);
      handleMoveToJournal(created.id, movingPageIds);
    },
    [createJournal, handleMoveToJournal]
  );

  const handleSoftDeleteSegmentList = useCallback(
    async (ids: string[]) => {
      if (ids.length === 0) return;
      blur();
      setSelectedIds(new Set());
      useJournalModalsStore.getState().closeMoveSheet();
      const snapshot = await softDeleteSegments(ids);
      if (snapshot.length > 0) {
        hapticWarning();
        const label =
          snapshot.length === 1
            ? 'Moved to Recently Deleted'
            : `${snapshot.length} moved to Recently Deleted`;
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
    const text = useJournalStore
      .getState()
      .segments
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
  }, [selectedIds]);

  const handleReorderJournals = useCallback(
    async (orderedIds: string[]) => {
      setUseCustomJournalOrder(true);
      await setUiPref(PREF_JOURNALS_CUSTOM_ORDER, 'true');
      await reorderJournals(orderedIds);
    },
    [setUseCustomJournalOrder, reorderJournals]
  );

  const handleResetJournalOrder = useCallback(async () => {
    setUseCustomJournalOrder(false);
    await setUiPref(PREF_JOURNALS_CUSTOM_ORDER, 'false');
    showToast({ message: 'Sorted by most recently written' });
  }, [setUseCustomJournalOrder]);

  const handleContinueWriting = useCallback(() => {
    if (isActiveJournalArchived) return;
    const parentDate = toParentDate();
    const seg = createSegment('text', '', allActiveJournalSegmentsLength, parentDate, {
      journal_id: activeJournalId,
      page_id: activePage?.id ?? null,
    });
    insertSegment(seg);
    focusSegment(seg.id, 0);
    setAutoFocusSegmentId(seg.id);
  }, [
    isActiveJournalArchived,
    allActiveJournalSegmentsLength,
    activeJournalId,
    activePage,
    insertSegment,
    focusSegment,
    setAutoFocusSegmentId,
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
    setTodayDate,
    isBinderJournal,
    activeJournalSegments,
    focusSegment,
    inputHandlesRef,
    setAutoFocusSegmentId,
    handleContinueWriting,
  ]);

  const handlePickTemplate = useCallback(
    (tpl: JournalTemplate) => {
      const state = useJournalStore.getState();
      const activeId = useFocusStore.getState().activeSegmentId;
      const journalSegs = state.segmentsByJournalId[activeJournalId] ?? EMPTY_SEGMENTS;
      const scopedSegs =
        isBinderJournal && activePage?.id
          ? journalSegs.filter((s) => getSegmentPageId(s) === activePage.id)
          : journalSegs;
      const activeSeg = activeId ? state.segments.find((s) => s.id === activeId) : null;
      const handle = activeId ? inputHandlesRef.current.get(activeId) : null;
      if (activeSeg && isTextSegment(activeSeg) && handle) {
        handle.insertAtCursor((activeSeg.text ?? '').trim().length > 0 ? `\n\n${tpl.body}` : tpl.body);
        return;
      }
      const emptyToday = scopedSegs.find(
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
      const seg = createSegment('text', tpl.body, journalSegs.length, todayDate, {
        journal_id: activeJournalId,
        page_id: activePage?.id ?? null,
      });
      insertSegment(seg);
      focusSegment(seg.id, tpl.body.length);
      setAutoFocusSegmentId(seg.id);
    },
    [
      isBinderJournal,
      todayDate,
      handleChangeText,
      focusSegment,
      activeJournalId,
      activePage?.id,
      insertSegment,
      inputHandlesRef,
      setAutoFocusSegmentId,
    ]
  );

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
    [blur, setSearchVisible, clearAllSearchFilters, activeJournalId, setActiveJournal, setActivePage, setPendingScrollSegmentId]
  );

  const handleOpenEchoCard = useCallback(
    (card: ResonanceCard) => {
      if (!card.bookId) return;
      if (card.kind === 'past_entry' || card.bookId.startsWith('journal:')) {
        const segId = card.bookId.replace(/^journal:/, '').trim();
        useJournalModalsStore.getState().closeEchoes();
        if (!segId) return;
        const targetSeg = useJournalStore.getState().segments.find((s) => s.id === segId);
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
      useJournalModalsStore.getState().closeEchoes();
      const parsed = parseVerseRefParts(card.source);
      navigation.navigate('Word', {
        bookId: card.bookId,
        chapter: parsed.chapter ?? undefined,
        verse: parsed.verse ?? undefined,
        passageId: card.passageId || undefined,
      });
    },
    [activeJournalId, setActiveJournal, setActivePage, setSearchVisible, clearAllSearchFilters, setPendingScrollSegmentId, navigation]
  );

  const handleSelectMemory = useCallback(
    (item: DiaryMediaItem) => {
      const targetSeg = useJournalStore
        .getState()
        .segments.find((s) => s.id === item.segmentId);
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
    [activeJournalId, setActiveJournal, setActivePage, clearAllSearchFilters, setSearchVisible, setPendingScrollSegmentId]
  );

  const handleTriggerEchoes = useCallback(
    (
      queryText: string,
      meta?: { segmentId?: string; segmentType?: 'text' | 'voice' | 'photo' | 'video' }
    ) => {
      useJournalModalsStore.getState().openEchoes(queryText, meta);
    },
    []
  );

  // Stable callbacks for memoized row components
  const rowCtxRef = useRef({
    selectionMode,
    isCrossJournalSearch,
    isActiveJournalArchived,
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
    [setAutoFocusSegmentId]
  );

  const handleRowLongPressMenu = useCallback((target: JournalSegment) => {
    useJournalModalsStore.getState().openSegmentMenu(target, 'actions');
  }, []);
  const handleRowPressScriptureRef = useCallback((ref: string) => {
    useJournalModalsStore.getState().setVersePreviewRef(ref);
  }, []);
  const handleRowPressTag = useCallback((tag: string) => {
    const ctx = rowCtxRef.current;
    ctx.flushAllDrafts();
    ctx.cancelPendingCaretScroll();
    setEditorFocusedSessionId(null);
    ctx.blur();
    setActiveTagFilter(tag);
    setSearchVisible(true);
  }, [setEditorFocusedSessionId, setActiveTagFilter, setSearchVisible]);
  const handleRowPressMention = useCallback(
    (name: string) => {
      const found = useDiaryMediaStore
        .getState()
        .people.find((p) => p.name.toLowerCase() === name.toLowerCase());
      if (found) {
        setFilterPerson(found);
        setSearchVisible(true);
      } else {
        commitSearchQuery(name, true);
        setSearchVisible(true);
      }
    },
    [setFilterPerson, setSearchVisible, commitSearchQuery]
  );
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
    useJournalModalsStore.getState().openMoveSheet([]);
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

  const handleCopyOcr = useCallback((ocrText: string) => {
    hapticLight();
    void copyTextToClipboard(ocrText).then((ok) => {
      showToast({
        message: ok ? 'OCR text copied' : 'Could not copy text',
        tone: ok ? 'success' : 'warning',
      });
    });
  }, []);

  const handleMediaSelectPerson = useCallback((p: DiaryPerson) => {
    setFilterPerson(p);
    setSearchVisible(true);
  }, [setFilterPerson, setSearchVisible]);

  const handleTextBlockFocus = useCallback(
    (id: string, sid?: number) => {
      const st = useFocusStore.getState();
      if (st.activeSegmentId !== id) {
        focusSegment(id, undefined);
        setEditorFocusedSessionId(useFocusStore.getState().focusSessionId);
      } else {
        setEditorFocusedSessionId(sid ?? st.focusSessionId);
      }
    },
    [focusSegment, setEditorFocusedSessionId]
  );

  const handleTextBlockBlur = useCallback(
    (_id: string, sid?: number) => {
      const currentSid = useFocusStore.getState().focusSessionId;
      if (sid !== undefined && sid !== currentSid) return;
      cancelPendingCaretScroll();
      setEditorFocusedSessionId(null);
      useJournalEditorChromeStore.getState().setAutocompleteToken(null);
      blur(sid);
    },
    [cancelPendingCaretScroll, setEditorFocusedSessionId, blur]
  );

  const handleTextBlockBackspaceAtStart = useCallback(
    (id: string) => {
      handleBackspace(id, 0);
    },
    [handleBackspace]
  );

  const handleTextBlockAutocompleteChange = useCallback(
    (id: string, token: AutocompleteToken | null) => {
      if (useFocusStore.getState().activeSegmentId === id) {
        useJournalEditorChromeStore.getState().setAutocompleteToken(token);
      }
    },
    []
  );

  const handleTextBlockUndoStateChange = useCallback(
    (id: string, st: { canUndo: boolean; canRedo: boolean }) => {
      if (useFocusStore.getState().activeSegmentId === id) {
        useJournalEditorChromeStore.getState().setUndoState(st);
      }
    },
    []
  );

  const getActiveHandle = useCallback((): JournalTextBlockHandle | null => {
    const id = useFocusStore.getState().activeSegmentId;
    return id ? (inputHandlesRef.current.get(id) ?? null) : null;
  }, [inputHandlesRef]);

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
  }, [inputHandlesRef, splitSegmentAtText, focusSegment, setAutoFocusSegmentId]);

  const handlePickAutocompleteTag = useCallback((tag: string) => {
    const token = useJournalEditorChromeStore.getState().autocompleteToken;
    const id = useFocusStore.getState().activeSegmentId;
    const handle = id ? inputHandlesRef.current.get(id) : null;
    if (!handle || !token) return;
    const clean = tag.replace(/^#/, '');
    handle.replaceRange(token.start, token.end, `#${clean} `);
    useJournalEditorChromeStore.getState().setAutocompleteToken(null);
  }, [inputHandlesRef]);

  const handlePickAutocompletePerson = useCallback(
    (name: string) => {
      const token = useJournalEditorChromeStore.getState().autocompleteToken;
      const id = useFocusStore.getState().activeSegmentId;
      const handle = id ? inputHandlesRef.current.get(id) : null;
      if (!id || !handle || !token) return;
      const clean = name.replace(/^@/, '').trim();
      handle.replaceRange(token.start, token.end, `@${clean} `);
      useJournalEditorChromeStore.getState().setAutocompleteToken(null);
      void linkPersonToSegment(id, clean);
    },
    [inputHandlesRef, linkPersonToSegment]
  );

  const handleKeyboardUndo = useCallback(() => getActiveHandle()?.undo(), [getActiveHandle]);
  const handleKeyboardRedo = useCallback(() => getActiveHandle()?.redo(), [getActiveHandle]);
  const handleKeyboardBullet = useCallback(
    () => getActiveHandle()?.toggleLinePrefix('- '),
    [getActiveHandle]
  );
  const handleKeyboardCheckbox = useCallback(
    () => getActiveHandle()?.toggleLinePrefix('[ ] '),
    [getActiveHandle]
  );
  const handleKeyboardBlockquote = useCallback(
    () => getActiveHandle()?.toggleLinePrefix('> '),
    [getActiveHandle]
  );
  const handleKeyboardTimestamp = useCallback(
    () => getActiveHandle()?.insertAtCursor(`${formatTimeShort(Date.now())} — `),
    [getActiveHandle]
  );
  const handleKeyboardHash = useCallback(
    () => getActiveHandle()?.insertAtCursor('#'),
    [getActiveHandle]
  );
  const handleKeyboardAt = useCallback(
    () => getActiveHandle()?.insertAtCursor('@'),
    [getActiveHandle]
  );
  const handleKeyboardDone = useCallback(() => {
    flushAllDrafts();
    cancelPendingCaretScroll();
    setEditorFocusedSessionId(null);
    blur();
    useJournalEditorChromeStore.getState().setAutocompleteToken(null);
    Keyboard.dismiss();
  }, [flushAllDrafts, cancelPendingCaretScroll, setEditorFocusedSessionId, blur]);

  const handleOpenMoveSheet = useCallback(() => {
    useJournalModalsStore.getState().openMoveSheet([]);
  }, []);
  const handleOpenSelectionDate = useCallback(() => {
    const first = useJournalStore
      .getState()
      .segments.find((s) => selectedIds.has(s.id));
    if (first) {
      useJournalModalsStore.getState().openSegmentMenu(first, 'date');
    }
  }, [selectedIds]);

  const handleBinderOpenPage = useCallback(
    (pid: string) => {
      blur();
      setActivePage(pid);
    },
    [blur, setActivePage]
  );
  const handleBinderCreateSection = useCallback(
    async (name: string, parentSectionId?: string | null) => {
      if (!activeJournal) return;
      await createSection(activeJournal.id, name, parentSectionId);
    },
    [activeJournal, createSection]
  );
  const handleBinderRequestMovePage = useCallback((pid: string) => {
    blur();
    useJournalModalsStore.getState().openMoveSheet([pid]);
  }, [blur]);
  const handleBinderRequestMovePages = useCallback((pids: string[]) => {
    useJournalModalsStore.getState().openMoveSheet(pids);
  }, []);
  const handleBinderBatchMovePages = useCallback(
    async (pids: string[], secId: string | null) => {
      for (const pid of pids) {
        await movePageToSection(pid, secId);
      }
    },
    [movePageToSection]
  );
  const handleBinderDuplicatePage = useCallback(
    async (pid: string) => {
      const copy = await duplicatePage(pid);
      if (copy) showToast({ message: `Duplicated "${copy.title}"` });
      return copy;
    },
    [duplicatePage]
  );
  const handleBinderExportPage = useCallback(
    (page: JournalPage) => {
      if (!activeJournal) return;
      const journalSegs =
        useJournalStore.getState().segmentsByJournalId[activeJournal.id] ?? EMPTY_SEGMENTS;
      const pageSegs = journalSegs.filter(
        (s) => getSegmentPageId(s) === page.id && isTextSegment(s)
      );
      useJournalModalsStore.getState().setExportTarget({
        title: page.title || 'Untitled page',
        subtitle: activeJournal.name,
        bodyText: pageSegs.map((s) => s.text ?? '').join('\n\n'),
      });
    },
    [activeJournal]
  );

  return {
    selectedIds,
    selectionMode,
    selectionModeRef,
    pageTitleDraft,
    setPageTitleDraft,
    headerQuickSwitchGesture,
    enterSelectionMode,
    exitSelectionMode,
    handleSelectAll,
    handleClearSelectedIds,
    handleSelectJournal,
    handleOpenPhotoGallery,
    handleInsertTextBelowSegment,
    handleMoveToJournal,
    handleCreateAndMove,
    handleSoftDeleteSegmentList,
    handleSoftDeleteBinderPages,
    handleDeleteSelected,
    handleMergeSelected,
    handleStarSelected,
    handleCopySelected,
    handleReorderJournals,
    handleResetJournalOrder,
    handleEmptyAreaPress,
    handleCreateAndOpenBinderPage,
    handlePickTemplate,
    handleBinderFirstLineCommit,
    handleToggleCheckbox,
    handleOpenEchoCard,
    handleSelectMemory,
    handleTriggerEchoes,
    handleRowPressEdit,
    handleRowLongPressMenu,
    handleRowPressScriptureRef,
    handleRowPressTag,
    handleRowPressMention,
    handleRowToggleStar,
    handleRowRequestMove,
    handleRowRequestDelete,
    handleRowToggleSelect,
    handleRowMoveOrder,
    handleRowJumpProvenance,
    handleCopyOcr,
    handleMediaSelectPerson,
    handleTextBlockFocus,
    handleTextBlockBlur,
    handleTextBlockBackspaceAtStart,
    handleTextBlockAutocompleteChange,
    handleTextBlockUndoStateChange,
    handleKeyboardSplit,
    handlePickAutocompleteTag,
    handlePickAutocompletePerson,
    handleKeyboardUndo,
    handleKeyboardRedo,
    handleKeyboardBullet,
    handleKeyboardCheckbox,
    handleKeyboardBlockquote,
    handleKeyboardTimestamp,
    handleKeyboardHash,
    handleKeyboardAt,
    handleKeyboardDone,
    handleOpenMoveSheet,
    handleOpenSelectionDate,
    handleBinderOpenPage,
    handleBinderCreateSection,
    handleBinderRequestMovePage,
    handleBinderRequestMovePages,
    handleBinderBatchMovePages,
    handleBinderDuplicatePage,
    handleBinderExportPage,
  };
}
