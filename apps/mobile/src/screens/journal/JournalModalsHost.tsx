/**
 * Isolated host mounting all 11 lazy-loaded, state-gated Journal modals & sheets.
 * Subscribes exclusively to `useJournalModalsStore` so toggling any modal or
 * sheet causes ZERO re-renders of JournalScreen or any journal row.
 */

import { useEffect, type ReactNode } from 'react';
import type {
  DiaryMediaItem,
  DiaryPerson,
  Journal,
  JournalPage,
  JournalSegment,
  ResonanceCard,
} from '@resonance/core/types';
import { copyTextToClipboard, shareTextNative } from '@resonance/ui/clipboard';
import { showToast } from '@resonance/ui/toastStore';
import { useJournalStore } from '../../journal/journalStore';
import { ConnectedJournalCalendarModal } from '../../components/JournalScrollChrome';
import {
  EntryExportSheet,
  JournalEchoesModal,
  JournalSwitcherSheet,
  JournalTemplatesSheet,
  MemoriesAndPeopleSheet,
  MoveToJournalSheet,
  PhotoGalleryLightbox,
  ScripturePreviewPopover,
  SegmentActionSheet,
  TrashRecoverySheet,
  type JournalTemplate,
} from './lazyJournalComponents';
import { formatDateLabel } from './journalConstants';
import { useJournalModalsStore } from './useJournalModalsStore';

export interface JournalModalsHostProps {
  journals: Journal[];
  pages: JournalPage[];
  activeJournalId: string;
  activeJournal: Journal | null;
  activeJournalSegments: JournalSegment[];
  activePage: JournalPage | null;
  isMainJournal: boolean;
  isBinderJournal: boolean;
  isCrossJournalSearch: boolean;
  useCustomJournalOrder: boolean;
  selectedIds: Set<string>;
  todayDate: string;
  onSelectJournal: (journalId: string) => void;
  onReorderJournals: (orderedIds: string[]) => Promise<void>;
  onResetJournalOrder: () => Promise<void>;
  onMoveToJournal: (targetJournalId: string, movingPageIds: string[]) => void;
  onCreateAndMove: (name: string, movingPageIds: string[]) => Promise<void>;
  onJumpToDate: (isoDate: string) => void;
  onPickTemplate: (tpl: JournalTemplate) => void;
  onOpenWord: (params: Record<string, unknown>) => void;
  onClearSelectedIds: () => void;
  onEnterSelectionMode: (segId: string) => void;
  onSoftDeleteSegmentList: (ids: string[]) => Promise<void>;
  onTriggerEchoes: (
    text: string,
    meta?: { segmentId?: string; segmentType?: 'text' | 'voice' | 'photo' | 'video' }
  ) => void;
  onOpenEchoCard: (card: ResonanceCard) => void;
  onOpenSettings: () => void;
  onSelectPersonFilter: (person: DiaryPerson) => void;
  onSelectMemory: (item: DiaryMediaItem) => void;
}

export function JournalModalsHost({
  journals,
  pages,
  activeJournalId,
  activeJournal,
  activeJournalSegments,
  activePage,
  isMainJournal,
  isBinderJournal,
  isCrossJournalSearch,
  useCustomJournalOrder,
  selectedIds,
  todayDate,
  onSelectJournal,
  onReorderJournals,
  onResetJournalOrder,
  onMoveToJournal,
  onCreateAndMove,
  onJumpToDate,
  onPickTemplate,
  onOpenWord,
  onClearSelectedIds,
  onEnterSelectionMode,
  onSoftDeleteSegmentList,
  onTriggerEchoes,
  onOpenEchoCard,
  onOpenSettings,
  onSelectPersonFilter,
  onSelectMemory,
}: JournalModalsHostProps): ReactNode {
  const galleryState = useJournalModalsStore((s) => s.galleryState);
  const moveSheetOpen = useJournalModalsStore((s) => s.moveSheetOpen);
  const movingPageIds = useJournalModalsStore((s) => s.movingPageIds);
  const switcherOpen = useJournalModalsStore((s) => s.switcherOpen);
  const trashedCount = useJournalModalsStore((s) => s.trashedCount);
  const calendarOpen = useJournalModalsStore((s) => s.calendarOpen);
  const templatesOpen = useJournalModalsStore((s) => s.templatesOpen);
  const trashOpen = useJournalModalsStore((s) => s.trashOpen);
  const exportTarget = useJournalModalsStore((s) => s.exportTarget);
  const versePreviewRef = useJournalModalsStore((s) => s.versePreviewRef);
  const segmentMenuTarget = useJournalModalsStore((s) => s.segmentMenuTarget);
  const segmentMenuMode = useJournalModalsStore((s) => s.segmentMenuMode);
  const memoriesSheetOpen = useJournalModalsStore((s) => s.memoriesSheetOpen);
  const memoriesInitialTab = useJournalModalsStore((s) => s.memoriesInitialTab);
  const echoRequest = useJournalModalsStore((s) => s.echoRequest);

  const createJournal = useJournalStore((s) => s.createJournal);
  const renameJournal = useJournalStore((s) => s.renameJournal);
  const archiveJournal = useJournalStore((s) => s.archiveJournal);
  const unarchiveJournal = useJournalStore((s) => s.unarchiveJournal);
  const deleteJournal = useJournalStore((s) => s.deleteJournal);
  const updateJournalAppearance = useJournalStore((s) => s.updateJournalAppearance);
  const toggleSegmentStar = useJournalStore((s) => s.toggleSegmentStar);
  const moveSegmentsToDate = useJournalStore((s) => s.moveSegmentsToDate);
  const splitSegmentAtText = useJournalStore((s) => s.splitSegmentAtText);
  const duplicateSegment = useJournalStore((s) => s.duplicateSegment);

  useEffect(() => {
    if (switcherOpen || trashOpen) {
      void useJournalModalsStore.getState().refreshTrashCount();
    }
  }, [switcherOpen, trashOpen]);

  const modals = useJournalModalsStore.getState;

  return (
    <>
      {galleryState !== null ? (
        <PhotoGalleryLightbox
          visible
          photos={galleryState.photos}
          initialIndex={galleryState.initialIndex}
          onClose={() => modals().setGalleryState(null)}
          onCopyOcr={(txt) => {
            void copyTextToClipboard(txt).then((ok) => {
              showToast({
                message: ok ? 'OCR text copied' : 'Could not copy text',
                tone: ok ? 'success' : 'warning',
              });
            });
          }}
        />
      ) : null}

      {moveSheetOpen ? (
        <MoveToJournalSheet
          visible
          onClose={() => modals().closeMoveSheet()}
          selectedCount={movingPageIds.length > 0 ? movingPageIds.length : selectedIds.size}
          titleOverride={movingPageIds.length > 0 ? 'Move page to journal…' : undefined}
          subtitleOverride={
            movingPageIds.length === 1
              ? (pages.find((p) => p.id === movingPageIds[0])?.title ?? '1 page')
              : movingPageIds.length > 1
                ? `${movingPageIds.length} pages`
                : undefined
          }
          journals={journals}
          excludeJournalId={isCrossJournalSearch ? null : activeJournalId}
          useCustomOrder={useCustomJournalOrder}
          onPickDestination={(targetId) => onMoveToJournal(targetId, movingPageIds)}
          onCreateAndMove={(name) => onCreateAndMove(name, movingPageIds)}
        />
      ) : null}

      {switcherOpen ? (
        <JournalSwitcherSheet
          visible
          onClose={() => modals().setSwitcherOpen(false)}
          journals={journals}
          activeJournalId={activeJournalId}
          useCustomOrder={useCustomJournalOrder}
          trashedCount={trashedCount}
          onSelectJournal={onSelectJournal}
          onCreateJournal={createJournal}
          onRenameJournal={renameJournal}
          onArchiveJournal={archiveJournal}
          onUnarchiveJournal={unarchiveJournal}
          onDeleteJournal={deleteJournal}
          onReorderJournals={onReorderJournals}
          onResetJournalOrder={onResetJournalOrder}
          onUpdateAppearance={updateJournalAppearance}
          onOpenTrash={() => modals().setTrashOpen(true)}
        />
      ) : null}

      {calendarOpen ? (
        <ConnectedJournalCalendarModal
          visible
          onClose={() => modals().setCalendarOpen(false)}
          segments={activeJournalSegments}
          todayDate={todayDate}
          onJumpToDate={onJumpToDate}
        />
      ) : null}

      {templatesOpen ? (
        <JournalTemplatesSheet
          visible
          onClose={() => modals().setTemplatesOpen(false)}
          onPickTemplate={onPickTemplate}
        />
      ) : null}

      {trashOpen ? (
        <TrashRecoverySheet
          visible
          onClose={() => modals().setTrashOpen(false)}
          onChanged={() => void modals().refreshTrashCount()}
        />
      ) : null}

      {exportTarget !== null ? (
        <EntryExportSheet
          visible
          onClose={() => modals().setExportTarget(null)}
          title={exportTarget.title}
          subtitle={exportTarget.subtitle}
          bodyText={exportTarget.bodyText}
        />
      ) : null}

      {versePreviewRef !== null ? (
        <ScripturePreviewPopover
          visible
          reference={versePreviewRef}
          onClose={() => modals().setVersePreviewRef(null)}
          onOpenInWord={onOpenWord}
        />
      ) : null}

      {segmentMenuTarget !== null ? (
        <SegmentActionSheet
          visible
          segment={segmentMenuTarget}
          isBinderPage={Boolean(isBinderJournal && activePage)}
          initialMode={segmentMenuMode}
          onClose={() => modals().closeSegmentMenu()}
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
            onTriggerEchoes(seg.text ?? '', {
              segmentId: seg.id,
              segmentType: 'text',
            });
          }}
          onMoveToDate={(seg, isoDate) => {
            const ids = selectedIds.size > 0 ? Array.from(selectedIds) : [seg.id];
            const prevDate = seg.parent_date ?? todayDate;
            moveSegmentsToDate(ids, isoDate);
            onClearSelectedIds();
            showToast({
              message: `Moved to ${isoDate}`,
              actionLabel: 'Undo',
              durationMs: 4200,
              onAction: () => moveSegmentsToDate(ids, prevDate),
            });
          }}
          onMoveToJournal={(seg) => {
            onEnterSelectionMode(seg.id);
            modals().openMoveSheet([]);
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
            modals().setExportTarget({
              title: isMainJournal ? 'Journal Entry' : (activeJournal?.name ?? 'Journal Entry'),
              subtitle: seg.parent_date ? formatDateLabel(seg.parent_date) : undefined,
              bodyText: seg.text ?? '',
            });
          }}
          onSelectMultiple={(seg) => onEnterSelectionMode(seg.id)}
          onDelete={(seg) => void onSoftDeleteSegmentList([seg.id])}
        />
      ) : null}

      {memoriesSheetOpen ? (
        <MemoriesAndPeopleSheet
          visible
          initialTab={memoriesInitialTab}
          onClose={() => modals().closeMemoriesSheet()}
          onSelectPerson={onSelectPersonFilter}
          onSelectMemory={onSelectMemory}
        />
      ) : null}

      {echoRequest !== null ? (
        <JournalEchoesModal
          visible
          request={echoRequest}
          onClose={() => modals().closeEchoes()}
          onOpenCard={onOpenEchoCard}
          onOpenSettings={onOpenSettings}
        />
      ) : null}
    </>
  );
}
