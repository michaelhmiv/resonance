/**
 * Cached Metro-safe synchronous lazy wrappers for JournalScreen's conditional
 * modals, sheets, Binder view, media cards, search/selection bars, and keyboard
 * toolbar. Keeps initial Journal cold-start evaluation minimal with zero
 * `<Suspense>` flicker while preserving static string literals for Metro.
 */

import type { ComponentProps, ComponentType } from 'react';
import type { PhotoGalleryLightboxProps } from '../../components/PhotoGalleryLightbox';
import type { JournalEchoRequest } from '../../components/JournalEchoesModal';
import type { JournalTemplate } from '../../components/JournalTemplatesSheet';
import type { DateRangeFilter, DiaryFilter } from '../../components/JournalSearchBar';

export type { JournalEchoRequest, JournalTemplate, DateRangeFilter, DiaryFilter };

function createCachedLazy<P extends object>(loader: () => ComponentType<P>): ComponentType<P> {
  let Cached: ComponentType<P> | null = null;
  return function LazyComponent(props: P) {
    if (!Cached) {
      Cached = loader();
    }
    const Comp = Cached;
    return <Comp {...props} />;
  };
}

export const PhotoGalleryLightbox = createCachedLazy<PhotoGalleryLightboxProps>(
  () => require('../../components/PhotoGalleryLightbox').PhotoGalleryLightbox
);

export const MoveToJournalSheet = createCachedLazy<
  ComponentProps<typeof import('../../components/MoveToJournalSheet').MoveToJournalSheet>
>(() => require('../../components/MoveToJournalSheet').MoveToJournalSheet);

export const JournalSwitcherSheet = createCachedLazy<
  ComponentProps<typeof import('../../components/JournalSwitcherSheet').JournalSwitcherSheet>
>(() => require('../../components/JournalSwitcherSheet').JournalSwitcherSheet);

export const ConnectedJournalCalendarModal = createCachedLazy<
  ComponentProps<typeof import('../../components/JournalScrollChrome').ConnectedJournalCalendarModal>
>(() => require('../../components/JournalScrollChrome').ConnectedJournalCalendarModal);

export const JournalTemplatesSheet = createCachedLazy<
  ComponentProps<typeof import('../../components/JournalTemplatesSheet').JournalTemplatesSheet>
>(() => require('../../components/JournalTemplatesSheet').JournalTemplatesSheet);

export const TrashRecoverySheet = createCachedLazy<
  ComponentProps<typeof import('../../components/TrashRecoverySheet').TrashRecoverySheet>
>(() => require('../../components/TrashRecoverySheet').TrashRecoverySheet);

export const EntryExportSheet = createCachedLazy<
  ComponentProps<typeof import('../../components/EntryExportSheet').EntryExportSheet>
>(() => require('../../components/EntryExportSheet').EntryExportSheet);

export const ScripturePreviewPopover = createCachedLazy<
  ComponentProps<typeof import('../../components/ScripturePreviewPopover').ScripturePreviewPopover>
>(() => require('../../components/ScripturePreviewPopover').ScripturePreviewPopover);

export const SegmentActionSheet = createCachedLazy<
  ComponentProps<typeof import('../../components/SegmentActionSheet').SegmentActionSheet>
>(() => require('../../components/SegmentActionSheet').SegmentActionSheet);

export const MemoriesAndPeopleSheet = createCachedLazy<
  ComponentProps<typeof import('../../components/MemoriesAndPeopleSheet').MemoriesAndPeopleSheet>
>(() => require('../../components/MemoriesAndPeopleSheet').MemoriesAndPeopleSheet);

export const JournalEchoesModal = createCachedLazy<
  ComponentProps<typeof import('../../components/JournalEchoesModal').JournalEchoesModal>
>(() => require('../../components/JournalEchoesModal').JournalEchoesModal);

export const BinderIndexView = createCachedLazy<
  ComponentProps<typeof import('../../components/BinderIndexView').BinderIndexView>
>(() => require('../../components/BinderIndexView').BinderIndexView);

export const DiaryMediaCard = createCachedLazy<
  ComponentProps<typeof import('../../components/DiaryMediaCard').DiaryMediaCard>
>(() => require('../../components/DiaryMediaCard').DiaryMediaCard);

export const JournalSearchBar = createCachedLazy<
  ComponentProps<typeof import('../../components/JournalSearchBar').JournalSearchBar>
>(() => require('../../components/JournalSearchBar').JournalSearchBar);

export const JournalSelectionBar = createCachedLazy<
  ComponentProps<typeof import('../../components/JournalSelectionBar').JournalSelectionBar>
>(() => require('../../components/JournalSelectionBar').JournalSelectionBar);

export const ConnectedJournalKeyboardBar = createCachedLazy<
  ComponentProps<typeof import('../../components/JournalKeyboardBar').ConnectedJournalKeyboardBar>
>(() => require('../../components/JournalKeyboardBar').ConnectedJournalKeyboardBar);
