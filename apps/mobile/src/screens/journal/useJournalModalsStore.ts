/**
 * Isolated Zustand store owning all Journal modal & sheet states so opening or
 * closing any sheet/popover/lightbox triggers ZERO re-renders of JournalScreen
 * or any journal row.
 */

import { create } from 'zustand';
import type { DiaryMediaItem, JournalSegment } from '@resonance/core/types';
import { getSegmentPageId } from '@resonance/core/segmentModel';
import { loadTrashedItems } from '../../db/queries/journalQueries';
import type { JournalEchoRequest } from './journalConstants';

export interface JournalExportTarget {
  title: string;
  subtitle?: string;
  bodyText: string;
}

export interface JournalGalleryState {
  photos: DiaryMediaItem[];
  initialIndex: number;
}

export interface JournalModalsState {
  switcherOpen: boolean;
  calendarOpen: boolean;
  templatesOpen: boolean;
  trashOpen: boolean;
  trashedCount: number;
  versePreviewRef: string | null;
  segmentMenuTarget: JournalSegment | null;
  segmentMenuMode: 'actions' | 'date';
  exportTarget: JournalExportTarget | null;
  moveSheetOpen: boolean;
  movingPageIds: string[];
  memoriesSheetOpen: boolean;
  memoriesInitialTab: 'people' | 'gallery';
  galleryState: JournalGalleryState | null;
  echoRequest: JournalEchoRequest | null;
  echoSeq: number;

  setSwitcherOpen: (open: boolean) => void;
  setCalendarOpen: (open: boolean) => void;
  setTemplatesOpen: (open: boolean) => void;
  setTrashOpen: (open: boolean) => void;
  setTrashedCount: (count: number) => void;
  setVersePreviewRef: (ref: string | null) => void;
  openSegmentMenu: (target: JournalSegment, mode?: 'actions' | 'date') => void;
  closeSegmentMenu: () => void;
  setExportTarget: (target: JournalExportTarget | null) => void;
  openMoveSheet: (pageIds?: string[]) => void;
  closeMoveSheet: () => void;
  openMemoriesSheet: (tab?: 'people' | 'gallery') => void;
  closeMemoriesSheet: () => void;
  setGalleryState: (state: JournalGalleryState | null) => void;
  openEchoes: (
    queryText: string,
    meta?: { segmentId?: string; segmentType?: 'text' | 'voice' | 'photo' | 'video' }
  ) => void;
  closeEchoes: () => void;
  refreshTrashCount: () => Promise<void>;
  dismissTopModal: () => boolean;
  reset: () => void;
}

const INITIAL_MODAL_FIELDS = {
  switcherOpen: false,
  calendarOpen: false,
  templatesOpen: false,
  trashOpen: false,
  trashedCount: 0,
  versePreviewRef: null as string | null,
  segmentMenuTarget: null as JournalSegment | null,
  segmentMenuMode: 'actions' as 'actions' | 'date',
  exportTarget: null as JournalExportTarget | null,
  moveSheetOpen: false,
  movingPageIds: [] as string[],
  memoriesSheetOpen: false,
  memoriesInitialTab: 'gallery' as 'people' | 'gallery',
  galleryState: null as JournalGalleryState | null,
  echoRequest: null as JournalEchoRequest | null,
  echoSeq: 0,
};

export const useJournalModalsStore = create<JournalModalsState>((set, get) => ({
  ...INITIAL_MODAL_FIELDS,

  setSwitcherOpen: (open) => set({ switcherOpen: open }),
  setCalendarOpen: (open) => set({ calendarOpen: open }),
  setTemplatesOpen: (open) => set({ templatesOpen: open }),
  setTrashOpen: (open) => set({ trashOpen: open }),
  setTrashedCount: (count) => set({ trashedCount: count }),
  setVersePreviewRef: (ref) => set({ versePreviewRef: ref }),
  openSegmentMenu: (target, mode = 'actions') =>
    set({ segmentMenuTarget: target, segmentMenuMode: mode }),
  closeSegmentMenu: () => set({ segmentMenuTarget: null }),
  setExportTarget: (target) => set({ exportTarget: target }),
  openMoveSheet: (pageIds = []) => set({ moveSheetOpen: true, movingPageIds: pageIds }),
  closeMoveSheet: () => set({ moveSheetOpen: false, movingPageIds: [] }),
  openMemoriesSheet: (tab = 'gallery') =>
    set({ memoriesSheetOpen: true, memoriesInitialTab: tab }),
  closeMemoriesSheet: () => set({ memoriesSheetOpen: false }),
  setGalleryState: (state) => set({ galleryState: state }),
  openEchoes: (queryText, meta) => {
    const nextNonce = get().echoSeq + 1;
    set({
      echoSeq: nextNonce,
      echoRequest: {
        nonce: nextNonce,
        queryText,
        segmentId: meta?.segmentId,
        segmentType: meta?.segmentType,
      },
    });
  },
  closeEchoes: () => set({ echoRequest: null }),

  refreshTrashCount: async () => {
    try {
      const t = await loadTrashedItems();
      const pageIds = new Set(t.pages.map((p) => p.id));
      const standalone = t.segments.filter((s) => {
        const pid = getSegmentPageId(s);
        return !pid || !pageIds.has(pid);
      });
      set({ trashedCount: t.pages.length + standalone.length });
    } catch {
      // non-fatal
    }
  },

  dismissTopModal: () => {
    const s = get();
    if (s.galleryState) {
      set({ galleryState: null });
      return true;
    }
    if (
      s.calendarOpen ||
      s.templatesOpen ||
      s.exportTarget ||
      s.trashOpen ||
      s.segmentMenuTarget ||
      s.versePreviewRef ||
      s.echoRequest !== null ||
      s.moveSheetOpen ||
      s.switcherOpen ||
      s.memoriesSheetOpen
    ) {
      set({
        calendarOpen: false,
        templatesOpen: false,
        exportTarget: null,
        trashOpen: false,
        segmentMenuTarget: null,
        versePreviewRef: null,
        echoRequest: null,
        moveSheetOpen: false,
        movingPageIds: [],
        switcherOpen: false,
        memoriesSheetOpen: false,
      });
      return true;
    }
    return false;
  },

  reset: () => set({ ...INITIAL_MODAL_FIELDS }),
}));
