/**
 * Journal screen — the primary writing & Multimodal Life Diary surface.
 *
 * A continuous, auto-saving document rendered in a ScrollView of typed
 * segments using uncontrolled native JournalTextBlock inputs for flicker-free
 * 1-tap editing and automatic caret-above-keyboard scrolling.
 *
 * Milestone 2 (Waves 3–5) brings:
 *  - Sticky pinned day header + day media summary badges (#1, #50)
 *  - Calendar month grid + 12-week writing streak heatmap (#17, #46)
 *  - Right-edge date scrubber (#18) & floating Jump to Today pill (#2)
 *  - Android BackHandler (#3), active tabPress jump (#4), pull-to-load earlier (#6)
 *  - Per-journal / per-page scroll position memory (#21) & Quiet Saved pulse (#28)
 *  - On This Day memory banner (#41)
 *  - Enhanced Search: auto-focus, match highlighting, recent queries, quick chips
 *    for ALL users, date-range filters, match counter & ↑/↓ stepper (#10, #19, #44, #45)
 *  - Focus-gated RichJournalSegmentView: interactive checkboxes, auto-links,
 *    Scripture reference pills, #tags, @mentions, timestamps/word count,
 *    stars, collapsible long entries (#15, #16, #31–#33, #39, #42, #43)
 *  - Docked JournalKeyboardBar with Undo/Redo, formatting, autocomplete & Done (#5, #12, #13)
 *  - Zen Focus Mode (#37), Templates (#38), Split/Merge/Reorder/Move-date/Duplicate (#35, #36, #40, #49)
 *  - 30-day Recently Deleted Trash Recovery (#47) & MD/PDF/Quote Card export (#48)
 *  - Header quick-switch swipe (#55), custom accent/icon (#52), Binder auto-title (#57)
 */

import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  Animated,
  AppState,
  BackHandler,
  Image,
  InteractionManager,
  Keyboard,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  TextInput,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';

import {
  MAIN_JOURNAL_ID,
  computeScrollTargetForCaret,
  createSegment,
  formatDateLong,
  getJournalLayoutMode,
  getSegmentJournalId,
  getSegmentPageId,
  isCountableEntrySegment,
  isMediaSegment,
  isTextSegment,
  parseVerseRefParts,
  resolveStreamTodayState,
  sortJournalsForSwitcher,
  toParentDate,
  toggleCheckboxAtLine,
  type AutocompleteToken,
  type DiaryMediaItem,
  type DiaryPerson,
  type JournalPage,
  type JournalSegment,
  type ResonanceCard,
} from '@resonance/core';
import {
  FONT_SCALE_CAPS,
  spacing,
  useReducedMotion,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';
import {
  EmptyState,
  JournalSkeleton,
  copyTextToClipboard,
  hapticLight,
  hapticSelection,
  hapticWarning,
  shareTextNative,
  showToast,
} from '@resonance/ui';
import { useDbStore } from '../db/dbStore';
import {
  loadOnThisDaySegments,
  loadTrashedItems,
} from '../db/queries/journalQueries';
import {
  PREF_JOURNALS_CUSTOM_ORDER,
  PREF_OTD_DISMISSED,
  PREF_RECENT_SEARCHES,
  PREF_SCROLL_POSITIONS,
  getJsonUiPref,
  getUiPref,
  loadEchoedSegmentIds,
  setJsonUiPref,
  setUiPref,
} from '../db/queries/uiPrefsQueries';
import { registerDraftDrainer, useJournalStore } from '../journal/journalStore';
import { useFocusStore } from '../journal/focusManager';
import { useReadingTextStyle, useSettingsStore } from '../settings/settingsStore';
import {
  buildDiarySearchableText,
  useDiaryMediaStore,
} from '../diary/diaryMediaService';
import { useVoiceRecordingStore } from '../diary/voiceRecordingStore';
import { searchDiarySemantic } from '../embedding/resonanceService';
import { useKeyboardHeight } from '../utils/useKeyboardHeight';
import { markUserInteraction } from '../utils/foregroundScheduler';
import { DiaryCaptureBar, VoiceRecorderHost } from '../components/DiaryCaptureBar';
import {
  JournalTextBlock,
  type JournalTextBlockHandle,
} from '../components/JournalTextBlock';
import {
  ConnectedJournalKeyboardBar,
  useJournalEditorChromeStore,
} from '../components/JournalKeyboardBar';
import { RichJournalSegmentView } from '../components/RichJournalSegmentView';
import { DiaryMediaCard } from '../components/DiaryMediaCard';
import { PhotoGalleryLightbox } from '../components/PhotoGalleryLightbox';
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
import { ScripturePreviewPopover } from '../components/ScripturePreviewPopover';
import {
  JournalTemplatesSheet,
  type JournalTemplate,
} from '../components/JournalTemplatesSheet';
import { EntryExportSheet } from '../components/EntryExportSheet';
import { TrashRecoverySheet } from '../components/TrashRecoverySheet';
import { SegmentActionSheet } from '../components/SegmentActionSheet';
import {
  ConnectedJournalCalendarModal,
  ConnectedJournalDateScrubber,
  JournalPinnedHeader,
  JournalSaveBadge,
  JournalTodayPill,
  useJournalChromeStore,
} from '../components/JournalScrollChrome';
import {
  SwipeableRow,
  closeActiveSwipeableRow,
} from '../components/SwipeableRow';
import {
  JournalEchoesModal,
  type JournalEchoRequest,
} from '../components/JournalEchoesModal';
import {
  JournalSearchBar,
  type DateRangeFilter,
  type DiaryFilter,
} from '../components/JournalSearchBar';
import { JournalSelectionBar } from '../components/JournalSelectionBar';
import {
  createJournalScreenStyles,
  type JournalStyles,
} from './journal/journalScreenStyles';
import type { TabParamList } from '../navigation/RootNavigator';

// ── Item types for the journal canvas ────────────────────────────────────────

type ListItem =
  | { kind: 'segment'; segment: JournalSegment }
  | { kind: 'verse_day'; ref: string; text: string; parentDate: string }
  | { kind: 'date_divider'; label: string; parentDate: string };

interface CollageEntry {
  seg: JournalSegment;
  media: DiaryMediaItem;
}

interface ScrollMemoryEntry {
  segmentId?: string;
  offsetWithinSegment?: number;
  scrollY: number;
  updatedAt: number;
}

const STREAM_WINDOW_STEP = 48;
const JOURNAL_WINDOW_OVERSCAN = 18;
const ESTIMATED_ITEM_HEIGHT = 96;
const SCROLL_MEMORY_MAX = 30;
const RECENT_SEARCHES_MAX = 8;
const SEARCH_RESULT_INITIAL_CAP = 60;

const EMPTY_SEGMENTS: JournalSegment[] = [];
const EMPTY_TAGS: string[] = [];
const EMPTY_DATES: string[] = [];
const EMPTY_STRING_MAP = new Map<string, string>();
const EMPTY_COLLAGE_RUNS = new Map<string, CollageEntry[]>();
const EMPTY_STRING_SET = new Set<string>();

interface JournalRichTextRowProps {
  segment: JournalSegment;
  fontSize: number;
  lineHeight: number;
  colors: ThemeColors;
  showTimestamp: boolean;
  showWordCount: boolean;
  collapseLong: boolean;
  isToday: boolean;
  highlightQuery?: string;
  isActiveSearchMatch: boolean;
  canDirectEdit: boolean;
  isSelected: boolean;
  selectionMode: boolean;
  showReorder: boolean;
  provenanceLabel: string | null;
  isFlashing: boolean;
  styles: JournalStyles;
  onLayoutItem: (segmentId: string, y: number, h: number) => void;
  onPressEdit: (segmentId: string, cursorOffset?: number, tapPageY?: number) => void;
  onLongPressMenu: (target: JournalSegment) => void;
  onToggleCheckbox: (segmentId: string, lineIndex: number) => void;
  onPressScriptureRef: (ref: string) => void;
  onPressTag: (tag: string) => void;
  onPressMention: (name: string) => void;
  onToggleStar: (segmentId: string) => void;
  onRequestMove: (segmentId: string) => void;
  onRequestDelete: (segmentId: string) => void;
  onToggleSelect: (segmentId: string) => void;
  onMoveOrder: (segmentId: string, dir: 'up' | 'down') => void;
  onJumpProvenance: (seg: JournalSegment) => void;
}

const JournalRichTextRow = memo(function JournalRichTextRow({
  segment,
  fontSize,
  lineHeight,
  colors,
  showTimestamp,
  showWordCount,
  collapseLong,
  isToday,
  highlightQuery,
  isActiveSearchMatch,
  canDirectEdit,
  isSelected,
  selectionMode,
  showReorder,
  provenanceLabel,
  isFlashing,
  styles,
  onLayoutItem,
  onPressEdit,
  onLongPressMenu,
  onToggleCheckbox,
  onPressScriptureRef,
  onPressTag,
  onPressMention,
  onToggleStar,
  onRequestMove,
  onRequestDelete,
  onToggleSelect,
  onMoveOrder,
  onJumpProvenance,
}: JournalRichTextRowProps): ReactElement {
  const segId = segment.id;

  const richNode = (
    <RichJournalSegmentView
      segment={segment}
      fontSize={fontSize}
      lineHeight={lineHeight}
      colors={colors}
      showTimestamp={showTimestamp}
      showWordCount={showWordCount}
      collapseLong={collapseLong}
      isToday={isToday}
      highlightQuery={highlightQuery}
      isActiveSearchMatch={isActiveSearchMatch}
      onPressEdit={onPressEdit}
      onLongPressMenu={onLongPressMenu}
      onToggleCheckbox={onToggleCheckbox}
      onPressScriptureRef={onPressScriptureRef}
      onPressTag={onPressTag}
      onPressMention={onPressMention}
    />
  );

  const swipeNode = canDirectEdit ? (
    <SwipeableRow
      leftAction={{
        label: segment.starred ? 'Unstar' : 'Star',
        icon: 'star',
        color: colors.resonance,
        onPress: () => onToggleStar(segId),
      }}
      rightActions={[
        {
          label: 'Move',
          icon: 'corner-up-right',
          color: colors.accent,
          onPress: () => onRequestMove(segId),
        },
        {
          label: 'Delete',
          icon: 'trash-2',
          color: colors.danger,
          onPress: () => onRequestDelete(segId),
        },
      ]}
    >
      {richNode}
    </SwipeableRow>
  ) : (
    richNode
  );

  const provNode = provenanceLabel ? (
    <View style={styles.provenanceWrap}>
      <Pressable
        onPress={() => onJumpProvenance(segment)}
        hitSlop={6}
        style={[styles.provenanceHit, selectionMode && { paddingHorizontal: 0 }]}
        accessibilityRole="button"
        accessibilityLabel={`Open in ${provenanceLabel}`}
      >
        <Text style={styles.provenanceText}>in {provenanceLabel}</Text>
      </Pressable>
      {swipeNode}
    </View>
  ) : (
    swipeNode
  );

  const content = selectionMode ? (
    <View style={styles.selectableRow}>
      <Pressable
        onPress={() => onToggleSelect(segId)}
        hitSlop={10}
        style={styles.checkHit}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: isSelected }}
      >
        <View style={[styles.checkCircle, isSelected && styles.checkCircleSelected]}>
          {isSelected ? <Feather name="check" size={12} color={colors.surface} /> : null}
        </View>
      </Pressable>
      <View style={styles.selectableContent}>{provNode}</View>
      {showReorder ? (
        <View style={styles.reorderCol}>
          <Pressable
            onPress={() => {
              hapticSelection();
              onMoveOrder(segId, 'up');
            }}
            hitSlop={6}
            style={styles.reorderTinyBtn}
            accessibilityRole="button"
            accessibilityLabel="Move entry up"
          >
            <Feather name="chevron-up" size={14} color={colors.textTertiary} />
          </Pressable>
          <Pressable
            onPress={() => {
              hapticSelection();
              onMoveOrder(segId, 'down');
            }}
            hitSlop={6}
            style={styles.reorderTinyBtn}
            accessibilityRole="button"
            accessibilityLabel="Move entry down"
          >
            <Feather name="chevron-down" size={14} color={colors.textTertiary} />
          </Pressable>
        </View>
      ) : null}
    </View>
  ) : (
    provNode
  );

  return (
    <View
      style={[styles.segmentSpacer, isFlashing && styles.segmentFlash]}
      onLayout={(e) => {
        onLayoutItem(segId, e.nativeEvent.layout.y, e.nativeEvent.layout.height);
      }}
    >
      {content}
    </View>
  );
});

const JournalDateDividerRow = memo(function JournalDateDividerRow({
  parentDate,
  label,
  summary,
  firstSegId,
  selectionMode,
  isCrossJournalSearch,
  styles,
  onLayoutDateDivider,
  onPressDateDivider,
  onLongPressDateDivider,
}: {
  parentDate: string;
  label: string;
  summary?: string;
  firstSegId?: string;
  selectionMode: boolean;
  isCrossJournalSearch: boolean;
  styles: JournalStyles;
  onLayoutDateDivider: (parentDate: string, y: number) => void;
  onPressDateDivider: () => void;
  onLongPressDateDivider: (segId: string) => void;
}): ReactElement {
  return (
    <View
      onLayout={(e) => {
        onLayoutDateDivider(parentDate, e.nativeEvent.layout.y);
      }}
    >
      <Pressable
        onPress={onPressDateDivider}
        onLongPress={
          firstSegId && !selectionMode && !isCrossJournalSearch
            ? () => onLongPressDateDivider(firstSegId)
            : undefined
        }
        delayLongPress={450}
        style={styles.rowHorizontalPad}
      >
        <DateDivider label={label} summary={summary} styles={styles} />
      </Pressable>
    </View>
  );
});

const JournalVerseRow = memo(function JournalVerseRow({
  reference,
  text,
  styles,
}: {
  reference: string;
  text: string;
  styles: JournalStyles;
}): ReactElement {
  return (
    <View style={styles.rowHorizontalPad}>
      <VerseOfDayCard reference={reference} text={text} styles={styles} />
    </View>
  );
});

const JournalActiveTextRow = memo(function JournalActiveTextRow({
  segment,
  fontSize,
  lineHeight,
  colors,
  showPlaceholder,
  shouldAutoFocus,
  initialCursorPos,
  focusSessionId,
  smartTypography,
  isFlashing,
  styles,
  onLayoutItem,
  onAutoFocusConsumed,
  registerHandle,
  onSyncText,
  onFocusSegment,
  onBlurSegment,
  onBackspaceAtStart,
  onCaretPositionY,
  onAutocompleteChange,
  onUndoStateChange,
  onFirstLineCommit,
}: {
  segment: JournalSegment;
  fontSize: number;
  lineHeight: number;
  colors: ThemeColors;
  showPlaceholder: boolean;
  shouldAutoFocus: boolean;
  initialCursorPos: number | null;
  focusSessionId: number;
  smartTypography: boolean;
  isFlashing: boolean;
  styles: JournalStyles;
  onLayoutItem: (segmentId: string, y: number, h: number) => void;
  onAutoFocusConsumed: (segmentId: string) => void;
  registerHandle: (segmentId: string, handle: JournalTextBlockHandle | null) => void;
  onSyncText: (segmentId: string, text: string) => void;
  onFocusSegment: (segmentId: string, sessionId?: number) => void;
  onBlurSegment: (segmentId: string, sessionId?: number) => void;
  onBackspaceAtStart: (segmentId: string) => void;
  onCaretPositionY: (segmentId: string, localCaretY: number, sessionId?: number) => void;
  onAutocompleteChange: (segmentId: string, token: AutocompleteToken | null) => void;
  onUndoStateChange: (
    segmentId: string,
    state: { canUndo: boolean; canRedo: boolean }
  ) => void;
  onFirstLineCommit: (segmentId: string, text: string) => void;
}): ReactElement {
  const segId = segment.id;
  return (
    <View
      style={[styles.segmentSpacer, isFlashing && styles.segmentFlash]}
      onLayout={(e) => {
        onLayoutItem(segId, e.nativeEvent.layout.y, e.nativeEvent.layout.height);
      }}
    >
      <JournalTextBlock
        segment={segment}
        fontSize={fontSize}
        lineHeight={lineHeight}
        colors={colors}
        showPlaceholder={showPlaceholder}
        shouldAutoFocus={shouldAutoFocus}
        initialCursorPos={initialCursorPos}
        focusSessionId={focusSessionId}
        smartTypography={smartTypography}
        onAutoFocusConsumed={onAutoFocusConsumed}
        registerHandle={registerHandle}
        onSyncText={onSyncText}
        onFocusSegment={onFocusSegment}
        onBlurSegment={onBlurSegment}
        onBackspaceAtStart={onBackspaceAtStart}
        onCaretPositionY={onCaretPositionY}
        onAutocompleteChange={onAutocompleteChange}
        onUndoStateChange={onUndoStateChange}
        onFirstLineCommit={onFirstLineCommit}
      />
    </View>
  );
});

const JournalMediaRow = memo(function JournalMediaRow({
  segment,
  mediaItem,
  isSelected,
  selectionMode,
  showReorder,
  provenanceLabel,
  isFlashing,
  colors,
  styles,
  onLayoutItem,
  onSelectPerson,
  onTriggerEchoes,
  onOpenPhotoGallery,
  onInsertTextBelow,
  onLongPressSegment,
  onToggleSelect,
  onMoveOrder,
  onJumpProvenance,
}: {
  segment: JournalSegment;
  mediaItem: DiaryMediaItem;
  isSelected: boolean;
  selectionMode: boolean;
  showReorder: boolean;
  provenanceLabel: string | null;
  isFlashing: boolean;
  colors: ThemeColors;
  styles: JournalStyles;
  onLayoutItem: (segmentId: string, y: number, h: number) => void;
  onSelectPerson: (person: DiaryPerson) => void;
  onTriggerEchoes: (
    txt: string,
    meta?: { segmentId?: string; segmentType?: 'text' | 'voice' | 'photo' | 'video' }
  ) => void;
  onOpenPhotoGallery: (item: DiaryMediaItem) => void;
  onInsertTextBelow: (segId: string, txt: string) => void;
  onLongPressSegment: (segId: string) => void;
  onToggleSelect: (segId: string) => void;
  onMoveOrder: (segId: string, dir: 'up' | 'down') => void;
  onJumpProvenance: (seg: JournalSegment) => void;
}): ReactElement {
  const segId = segment.id;
  const mediaKind = mediaItem.kind;

  const handleCardEchoes = useCallback(
    (txt: string) => {
      onTriggerEchoes(txt, { segmentId: segId, segmentType: mediaKind });
    },
    [onTriggerEchoes, segId, mediaKind]
  );

  const handleCardInsertText = useCallback(
    (txt: string) => {
      onInsertTextBelow(segId, txt);
    },
    [onInsertTextBelow, segId]
  );

  const handleCardLongPress = useCallback(() => {
    onLongPressSegment(segId);
  }, [onLongPressSegment, segId]);

  const handleCardToggleSelect = useCallback(() => {
    onToggleSelect(segId);
  }, [onToggleSelect, segId]);

  const cardNode = (
    <View style={selectionMode ? undefined : styles.rowHorizontalPad}>
      <DiaryMediaCard
        item={mediaItem}
        onSelectPerson={onSelectPerson}
        onTriggerEchoes={handleCardEchoes}
        onOpenPhotoGallery={onOpenPhotoGallery}
        onInsertTextBelow={handleCardInsertText}
        onLongPress={handleCardLongPress}
        selectionMode={selectionMode}
        onToggleSelect={handleCardToggleSelect}
      />
    </View>
  );

  const withProv = provenanceLabel ? (
    <View style={styles.provenanceWrap}>
      <Pressable
        onPress={() => onJumpProvenance(segment)}
        hitSlop={6}
        style={[styles.provenanceHit, selectionMode && { paddingHorizontal: 0 }]}
        accessibilityRole="button"
        accessibilityLabel={`Open in ${provenanceLabel}`}
      >
        <Text style={styles.provenanceText}>in {provenanceLabel}</Text>
      </Pressable>
      {cardNode}
    </View>
  ) : (
    cardNode
  );

  const content = selectionMode ? (
    <View style={styles.selectableRow}>
      <Pressable
        onPress={handleCardToggleSelect}
        hitSlop={10}
        style={styles.checkHit}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: isSelected }}
      >
        <View style={[styles.checkCircle, isSelected && styles.checkCircleSelected]}>
          {isSelected ? <Feather name="check" size={12} color={colors.surface} /> : null}
        </View>
      </Pressable>
      <View style={styles.selectableContent}>{withProv}</View>
      {showReorder ? (
        <View style={styles.reorderCol}>
          <Pressable
            onPress={() => {
              hapticSelection();
              onMoveOrder(segId, 'up');
            }}
            hitSlop={6}
            style={styles.reorderTinyBtn}
            accessibilityRole="button"
            accessibilityLabel="Move entry up"
          >
            <Feather name="chevron-up" size={14} color={colors.textTertiary} />
          </Pressable>
          <Pressable
            onPress={() => {
              hapticSelection();
              onMoveOrder(segId, 'down');
            }}
            hitSlop={6}
            style={styles.reorderTinyBtn}
            accessibilityRole="button"
            accessibilityLabel="Move entry down"
          >
            <Feather name="chevron-down" size={14} color={colors.textTertiary} />
          </Pressable>
        </View>
      ) : null}
    </View>
  ) : (
    withProv
  );

  return (
    <View
      style={[styles.segmentSpacer, isFlashing && styles.segmentFlash]}
      onLayout={(e) => {
        onLayoutItem(segId, e.nativeEvent.layout.y, e.nativeEvent.layout.height);
      }}
    >
      {content}
    </View>
  );
});

interface JournalPhotoCollageRowProps {
  startSegId: string;
  entries: ReadonlyArray<CollageEntry>;
  isFlashing: boolean;
  colors: ThemeColors;
  styles: JournalStyles;
  onLayoutCollage: (segIds: readonly string[], y: number, h: number) => void;
  onOpenPhotoGallery: (media: DiaryMediaItem) => void;
  onLongPressSegment: (segId: string) => void;
  onCopyOcr: (ocrText: string) => void;
}

function areCollagePropsEqual(
  prev: JournalPhotoCollageRowProps,
  next: JournalPhotoCollageRowProps
): boolean {
  return (
    prev.startSegId === next.startSegId &&
    prev.isFlashing === next.isFlashing &&
    prev.colors === next.colors &&
    prev.styles === next.styles &&
    prev.onLayoutCollage === next.onLayoutCollage &&
    prev.onOpenPhotoGallery === next.onOpenPhotoGallery &&
    prev.onLongPressSegment === next.onLongPressSegment &&
    prev.onCopyOcr === next.onCopyOcr &&
    prev.entries.length === next.entries.length &&
    prev.entries.every(
      (e, i) => e.seg === next.entries[i].seg && e.media === next.entries[i].media
    )
  );
}

const JournalPhotoCollageRow = memo(function JournalPhotoCollageRow({
  startSegId,
  entries,
  isFlashing,
  colors,
  styles,
  onLayoutCollage,
  onOpenPhotoGallery,
  onLongPressSegment,
  onCopyOcr,
}: JournalPhotoCollageRowProps): ReactElement {
  const cols = entries.length === 2 || entries.length === 4 ? 2 : 3;
  const rowCount = Math.ceil(entries.length / cols);
  const rows = Array.from({ length: rowCount }, (_, r) =>
    entries.slice(r * cols, (r + 1) * cols)
  );
  const captionSnippet = entries.find((r) => r.media.caption?.trim())?.media.caption?.trim();
  const ocrSnippet = entries.find((r) => r.media.ocrText?.trim())?.media.ocrText?.trim();

  return (
    <View
      style={[
        styles.segmentSpacer,
        styles.rowHorizontalPad,
        isFlashing && styles.segmentFlash,
      ]}
      onLayout={(e) => {
        onLayoutCollage(
          entries.map((entry) => entry.seg.id),
          e.nativeEvent.layout.y,
          e.nativeEvent.layout.height
        );
      }}
    >
      <View style={styles.collageCard}>
        <View style={styles.collageGrid}>
          {rows.map((rowItems, rowIdx) => (
            <View key={`collage-row-${startSegId}-${rowIdx}`} style={styles.collageRow}>
              {rowItems.map(({ seg: pSeg, media: pMedia }) => (
                <Pressable
                  key={pMedia.id}
                  onPress={() => onOpenPhotoGallery(pMedia)}
                  onLongPress={() => onLongPressSegment(pSeg.id)}
                  delayLongPress={240}
                  style={({ pressed }) => [styles.collageTile, pressed && styles.pressed]}
                  accessibilityRole="button"
                  accessibilityLabel="Open photo in gallery"
                >
                  <Image
                    source={{ uri: pMedia.thumbUri || pMedia.localUri }}
                    style={styles.collageImage}
                    resizeMode="cover"
                  />
                </Pressable>
              ))}
              {Array.from({ length: cols - rowItems.length }, (_, spIdx) => (
                <View
                  key={`collage-spacer-${startSegId}-${rowIdx}-${spIdx}`}
                  style={styles.collageSpacer}
                />
              ))}
            </View>
          ))}
        </View>
        <View style={styles.collageFooter}>
          <Text
            style={styles.collageMeta}
            numberOfLines={1}
            maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
          >
            {entries.length} photos
            {captionSnippet ? ` · ${captionSnippet}` : ''}
          </Text>
          {ocrSnippet ? (
            <Pressable
              onPress={() => onCopyOcr(ocrSnippet)}
              hitSlop={6}
              style={styles.collageOcrPill}
              accessibilityRole="button"
            >
              <Feather name="copy" size={11} color={colors.accent} />
              <Text
                style={styles.collageOcrText}
                maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
              >
                Copy OCR
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </View>
  );
}, areCollagePropsEqual);

const stylesCache = new WeakMap<ThemeColors, JournalStyles>();
function getStyles(colors: ThemeColors) {
  let cached = stylesCache.get(colors);
  if (!cached) {
    cached = createJournalScreenStyles(colors);
    stylesCache.set(colors, cached);
  }
  return cached;
}

function addDaysToIso(baseIso: string, delta: number): string {
  const [y, m, d] = baseIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m ?? 1) - 1, (d ?? 1) + delta));
  return dt.toISOString().slice(0, 10);
}

function formatDayMediaSummary(counts: {
  photos: number;
  voice: number;
  videos: number;
}): string {
  const parts: string[] = [];
  if (counts.photos > 0) parts.push(`${counts.photos} ${counts.photos === 1 ? 'photo' : 'photos'}`);
  if (counts.voice > 0) parts.push(`${counts.voice} voice`);
  if (counts.videos > 0) parts.push(`${counts.videos} ${counts.videos === 1 ? 'video' : 'videos'}`);
  return parts.join(' · ');
}

function formatTimeShort(ts: number): string {
  return new Date(ts).toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  });
}

function deriveAutoTitle(text: string): string | null {
  const lines = text.split(/\r?\n/);
  for (const raw of lines) {
    const cleaned = raw.replace(/^#+\s*/, '').replace(/^[-*•]\s+/, '').trim();
    if (cleaned.length >= 2) {
      return cleaned.length > 52 ? `${cleaned.slice(0, 51).trimEnd()}…` : cleaned;
    }
  }
  return null;
}

export function JournalScreen(): ReactNode {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const reducedMotion = useReducedMotion();
  const readingStyle = useReadingTextStyle();
  const insets = useSafeAreaInsets();
  const db = useDbStore((s) => s.connection);
  const status = useDbStore((s) => s.status);

  const journals = useJournalStore((s) => s.journals);
  const sections = useJournalStore((s) => s.sections);
  const pages = useJournalStore((s) => s.pages);
  const activeJournalId = useJournalStore((s) => s.activeJournalId);
  const activePageId = useJournalStore((s) => s.activePageId);
  const allActiveJournalSegments = useJournalStore(
    (s) => s.segmentsByJournalId[s.activeJournalId] ?? EMPTY_SEGMENTS
  );
  const existingTags = useJournalStore(
    (s) => s.tagsByJournalId[s.activeJournalId] ?? EMPTY_TAGS
  );
  const activeJournalDates = useJournalStore(
    (s) => s.datesByJournalId[s.activeJournalId] ?? EMPTY_DATES
  );
  const loading = useJournalStore((s) => s.loading);
  const load = useJournalStore((s) => s.load);
  const setActiveJournal = useJournalStore((s) => s.setActiveJournal);
  const setActivePage = useJournalStore((s) => s.setActivePage);
  const createJournal = useJournalStore((s) => s.createJournal);
  const renameJournal = useJournalStore((s) => s.renameJournal);
  const archiveJournal = useJournalStore((s) => s.archiveJournal);
  const unarchiveJournal = useJournalStore((s) => s.unarchiveJournal);
  const deleteJournal = useJournalStore((s) => s.deleteJournal);
  const reorderJournals = useJournalStore((s) => s.reorderJournals);
  const updateJournalAppearance = useJournalStore((s) => s.updateJournalAppearance);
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
  const toggleSegmentStar = useJournalStore((s) => s.toggleSegmentStar);
  const togglePagePin = useJournalStore((s) => s.togglePagePin);
  const softDeleteSegments = useJournalStore((s) => s.softDeleteSegments);
  const restoreSegments = useJournalStore((s) => s.restoreSegments);
  const softDeletePage = useJournalStore((s) => s.softDeletePage);
  const restorePage = useJournalStore((s) => s.restorePage);
  const moveSegmentsToDate = useJournalStore((s) => s.moveSegmentsToDate);
  const moveSegmentWithinGroup = useJournalStore((s) => s.moveSegmentWithinGroup);
  const duplicateSegment = useJournalStore((s) => s.duplicateSegment);
  const duplicatePage = useJournalStore((s) => s.duplicatePage);
  const splitSegmentAtText = useJournalStore((s) => s.splitSegmentAtText);
  const mergeTextSegments = useJournalStore((s) => s.mergeTextSegments);
  const restoreMergedSegments = useJournalStore((s) => s.restoreMergedSegments);

  const activeSegmentId = useFocusStore((s) => s.activeSegmentId);
  const focusSessionId = useFocusStore((s) => s.focusSessionId);
  const initialCursorPosition = useFocusStore((s) => s.cursorPosition);
  const focusSegment = useFocusStore((s) => s.focusSegment);
  const blur = useFocusStore((s) => s.blur);
  const handleChangeText = useFocusStore((s) => s.handleChangeText);
  const handleBackspace = useFocusStore((s) => s.handleBackspace);
  const keyboardHeight = useKeyboardHeight();
  const [editorFocusedSessionId, setEditorFocusedSessionId] = useState<number | null>(null);
  const keyboardBarHeightRef = useRef(44);
  const pendingCaretRafRef = useRef<number | null>(null);
  const pendingCaretReqRef = useRef<{
    segmentId: string;
    localCaretY: number;
    sessionId: number;
    animated: boolean;
  } | null>(null);
  const lastRequestedScrollYRef = useRef<number | null>(null);

  const smartTypography = useSettingsStore((s) => s.smartTypography);
  const showWordCount = useSettingsStore((s) => s.showWordCount);
  const collapseLongEntries = useSettingsStore((s) => s.collapseLongEntries);
  const startupBehavior = useSettingsStore((s) => s.startupBehavior);

  const mediaBySegmentId = useDiaryMediaStore((s) => s.mediaBySegmentId);
  const allPeople = useDiaryMediaStore((s) => s.people);
  const linkPersonToSegment = useDiaryMediaStore((s) => s.linkPersonToSegment);

  const navigation = useNavigation();
  const route = useRoute<RouteProp<TabParamList, 'Journal'>>();
  const scrollViewRef = useRef<ScrollView>(null);
  const searchInputRef = useRef<TextInput>(null);
  const inputHandlesRef = useRef<Map<string, JournalTextBlockHandle>>(new Map());
  const itemYRef = useRef<Map<string, number>>(new Map());
  const dateDividerYRef = useRef<Map<string, number>>(new Map());
  const scrollOffsetRef = useRef(0);
  const contentHeightRef = useRef(0);
  const viewportHeightRef = useRef(0);
  const lastCaretRef = useRef<{ segmentId: string; localCaretY: number } | null>(null);
  const preExpandRef = useRef<{ scrollY: number; contentH: number } | null>(null);
  const scrollPositionsRef = useRef<Record<string, ScrollMemoryEntry>>({});
  const coldBootAppliedRef = useRef(false);
  const scrollYAnim = useRef(new Animated.Value(0)).current;
  const sortedDividersRef = useRef<Array<{ date: string; y: number }>>([]);
  const itemHeightRef = useRef<Map<string, number>>(new Map());
  const jumpRequestSeqRef = useRef(0);
  const jumpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const todayPillShownRef = useRef(false);
  const pendingAnchorRestoreRef = useRef<ScrollMemoryEntry | null>(null);
  const vpSliceRef = useRef({ start: 0, end: STREAM_WINDOW_STEP + JOURNAL_WINDOW_OVERSCAN });
  const [vpSlice, setVpSlice] = useState({ start: 0, end: STREAM_WINDOW_STEP + JOURNAL_WINDOW_OVERSCAN });
  const itemsRef = useRef<ListItem[]>([]);

  const [listHeight, setListHeight] = useState(0);
  const [autoFocusSegmentId, setAutoFocusSegmentId] = useState<string | null>(null);
  const [streamWindowCount, setStreamWindowCount] = useState(STREAM_WINDOW_STEP);
  const [refreshingStream, setRefreshingStream] = useState(false);

  // Navigation / chrome state (pinned date, Today pill, Saved pulse live in JournalScrollChrome)
  const [zenMode, setZenMode] = useState(false);
  const [useCustomJournalOrder, setUseCustomJournalOrder] = useState(false);
  const [trashedCount, setTrashedCount] = useState(0);

  // Search & discovery state
  const [searchVisible, setSearchVisible] = useState(false);
  const [searchInputDraft, setSearchInputDraft] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [searchResultCap, setSearchResultCap] = useState(SEARCH_RESULT_INITIAL_CAP);
  const [searchScope, setSearchScope] = useState<'current' | 'all'>('current');
  const [includeArchivedInSearch, setIncludeArchivedInSearch] = useState(false);
  const [semanticState, setSemanticState] = useState<{ key: string; ids: Set<string> } | null>(null);
  const semanticSeqRef = useRef(0);
  const semanticAbortRef = useRef<AbortController | null>(null);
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

  const hasSideJournals = useMemo(
    () => journals.some((j) => !j.is_main && j.id !== MAIN_JOURNAL_ID),
    [journals]
  );
  const isCrossJournalSearch = searchVisible && hasSideJournals && searchScope === 'all';
  const needsSemanticSearch = searchQuery.trim().length >= 3;
  // Subscribe to segments / segmentsRevision ONLY when cross-journal search or semantic search is active.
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

  const mediaAddedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
      if (mediaAddedTimerRef.current) clearTimeout(mediaAddedTimerRef.current);
      semanticAbortRef.current?.abort();
      useJournalEditorChromeStore.getState().reset();
    };
  }, []);

  // On This Day
  const [onThisDaySegs, setOnThisDaySegs] = useState<JournalSegment[]>([]);
  const [otdDismissedDate, setOtdDismissedDate] = useState<string | null>(null);

  // Sheets & modals
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const [versePreviewRef, setVersePreviewRef] = useState<string | null>(null);
  const [segmentMenuTarget, setSegmentMenuTarget] = useState<JournalSegment | null>(null);
  const [segmentMenuMode, setSegmentMenuMode] = useState<'actions' | 'date'>('actions');
  const [exportTarget, setExportTarget] = useState<{
    title: string;
    subtitle?: string;
    bodyText: string;
  } | null>(null);

  // Selection Mode & Move-to-Journal state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const selectionMode = selectedIds.size > 0;
  const [moveSheetOpen, setMoveSheetOpen] = useState(false);
  const [movingPageIds, setMovingPageIds] = useState<string[]>([]);
  const [pageTitleDraft, setPageTitleDraft] = useState('');

  const [memoriesSheetOpen, setMemoriesSheetOpen] = useState(false);
  const [memoriesInitialTab, setMemoriesInitialTab] = useState<'people' | 'gallery'>('gallery');
  const [galleryState, setGalleryState] = useState<{
    photos: DiaryMediaItem[];
    initialIndex: number;
  } | null>(null);
  const [autoStartVoiceNonce] = useState(0);

  // Gated Quiet Echoes request (modal & subscriptions live inside JournalEchoesModal)
  const echoSeqRef = useRef(0);
  const [echoRequest, setEchoRequest] = useState<JournalEchoRequest | null>(null);
  const [flashSegmentId, setFlashSegmentId] = useState<string | null>(null);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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
    };
  }, []);

  const [hasLoadedFromDb, setHasLoadedFromDb] = useState(false);
  const [scrollPrefsLoaded, setScrollPrefsLoaded] = useState(false);
  const explicitDestinationClaimedRef = useRef(false);
  const [todayDate, setTodayDate] = useState(() => toParentDate());
  const lastAutoScrolledKeyRef = useRef<string | null>(null);
  const pendingScrollRestoreKeyRef = useRef<string | null>(null);
  const [pendingScrollSegmentId, setPendingScrollSegmentId] = useState<string | null>(null);

  // ── Load device UI prefs once ──────────────────────────────────────────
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
      .finally(() => {
        setScrollPrefsLoaded(true);
      });
  }, []);

  const refreshTrashCount = useCallback(async () => {
    try {
      const t = await loadTrashedItems();
      const pageIds = new Set(t.pages.map((p) => p.id));
      const standalone = t.segments.filter((s) => {
        const pid = getSegmentPageId(s);
        return !pid || !pageIds.has(pid);
      });
      setTrashedCount(t.pages.length + standalone.length);
    } catch {
      // non-fatal
    }
  }, []);

  useEffect(() => {
    if (switcherOpen || trashOpen) {
      void refreshTrashCount();
    }
  }, [switcherOpen, trashOpen, refreshTrashCount]);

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

  // ── Handle deep-link params from Patterns tab / Echo jumps ─────────────
  useEffect(() => {
    const personId = route.params?.filterPersonId;
    if (personId) {
      const found = allPeople.find((p) => p.id === personId) ?? null;
      if (found) {
        explicitDestinationClaimedRef.current = true;
        setFilterPerson(found);
        setSearchVisible(true);
      }
    }
  }, [route.params?.filterPersonId, allPeople]);

  useEffect(() => {
    const targetSegId = route.params?.focusSegmentId;
    if (!targetSegId || !hasLoadedFromDb) return;
    const found = useJournalStore.getState().segments.find((s) => s.id === targetSegId);
    if (!found) return;
    explicitDestinationClaimedRef.current = true;
    coldBootAppliedRef.current = true;
    pendingScrollRestoreKeyRef.current = null;
    const targetJid = getSegmentJournalId(found);
    if (targetJid !== activeJournalId) {
      setActiveJournal(targetJid);
    }
    const targetPid = getSegmentPageId(found);
    if (targetPid) {
      setActivePage(targetPid);
    } else if (targetJid === activeJournalId && activePageId) {
      setActivePage(null);
    }
    setSearchVisible(false);
    setPendingScrollSegmentId(found.id);
    (navigation as unknown as { setParams?: (p: Record<string, undefined>) => void }).setParams?.({
      focusSegmentId: undefined,
    });
  }, [
    route.params?.focusSegmentId,
    hasLoadedFromDb,
    activeJournalId,
    activePageId,
    setActiveJournal,
    setActivePage,
    navigation,
  ]);

  // ── Handle Android home screen shortcut actions (#22) ──────────────────
  useEffect(() => {
    const action = route.params?.shortcutAction;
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
      if (targetJournalId !== activeJournalId) {
        setActiveJournal(targetJournalId);
      }
      if (activePageId) {
        setActivePage(null);
      }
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
    (navigation as unknown as { setParams?: (p: Record<string, undefined>) => void }).setParams?.({
      shortcutAction: undefined,
      shortcutNonce: undefined,
    });
  }, [
    route.params?.shortcutAction,
    route.params?.shortcutNonce,
    hasLoadedFromDb,
    activeJournalId,
    activePageId,
    todayDate,
    setActiveJournal,
    setActivePage,
    focusSegment,
    insertSegment,
    navigation,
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
      setGalleryState({ photos: list, initialIndex: idx });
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
    [todayDate, activeJournalId, insertSegment]
  );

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

  useEffect(() => registerDraftDrainer(flushAllDrafts), [flushAllDrafts]);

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
  }, [activeJournalId, activePageId]);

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
          lineHeight: readingStyle.lineHeight ?? 28,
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
    [readingStyle.lineHeight]
  );

  const handleCaretPositionY = useCallback(
    (segmentId: string, localCaretY: number, sessionId?: number) => {
      ensureCaretVisible(segmentId, localCaretY, !reducedMotion, sessionId);
    },
    [ensureCaretVisible, reducedMotion]
  );

  const handleAutoFocusConsumed = useCallback((segmentId: string) => {
    setAutoFocusSegmentId((prev) => (prev === segmentId ? null : prev));
  }, []);

  useEffect(() => {
    if (keyboardHeight <= 0) {
      cancelPendingCaretScroll();
      return;
    }
    // Only adjust once for the currently focused editor session (never fall back
    // to a stale lastCaretRef after blur or while typing in Search/Binder title).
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

  // ── Auto-focus Search & load echoed segment IDs when Search opens ──────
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

  const cancelPendingJump = useCallback(() => {
    jumpRequestSeqRef.current += 1;
    if (jumpTimerRef.current) {
      clearTimeout(jumpTimerRef.current);
      jumpTimerRef.current = null;
    }
  }, []);

  useEffect(() => cancelPendingJump, [cancelPendingJump]);

  // ── Reset window & prepare scroll restore on journal / page change ─────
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
    useJournalChromeStore.getState().reset();
    useJournalEditorChromeStore.getState().reset();
    pendingScrollRestoreKeyRef.current = `${activeJournalId}:${activePageId ?? '__stream__'}`;
  }, [activeJournalId, activePageId, cancelPendingJump]);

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

  const hasMultipleActiveJournals = useMemo(
    () =>
      journals.filter(
        (j) => j.is_main || j.id === MAIN_JOURNAL_ID || j.archived_at == null
      ).length > 1,
    [journals]
  );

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

  // ── Debounced, cancellable semantic diary search ───────────────────────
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

    // Clear incompatible semantic matches immediately on query/scope/journal/revision change.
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
      void searchDiarySemantic(q, 30, searchOpts)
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
    !filterPerson &&
    !activeTagFilter;

  // ── On This Day memory banner query (#41) ──────────────────────────────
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
  }, [hasLoadedFromDb, isBinderJournal, isActiveJournalArchived, activeJournalId, todayDate, db]);

  // ── Zen Focus Mode hides header & tab bar cleanly (#37) ────────────────
  useEffect(() => {
    const parent = (navigation as { getParent?: () => { setOptions?: (opts: Record<string, unknown>) => void } | undefined }).getParent?.();
    if (zenMode) {
      navigation.setOptions({ headerShown: false });
      parent?.setOptions?.({ tabBarStyle: { display: 'none' } });
    } else {
      navigation.setOptions({ headerShown: true });
      parent?.setOptions?.({
        tabBarStyle: {
          backgroundColor: colors.background,
          borderTopColor: colors.border,
          borderTopWidth: 1,
        },
      });
    }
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
    setMoveSheetOpen(false);
    setMovingPageIds([]);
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

  // ── Android hardware Back unwinding (#3) — focused tab only ────────────
  const backHandlerRef = useRef<() => boolean>(() => false);
  backHandlerRef.current = () => {
    if (galleryState) {
      setGalleryState(null);
      return true;
    }
    if (zenMode) {
      setZenMode(false);
      return true;
    }
    if (
      calendarOpen ||
      templatesOpen ||
      exportTarget ||
      trashOpen ||
      segmentMenuTarget ||
      versePreviewRef ||
      echoRequest !== null ||
      moveSheetOpen ||
      switcherOpen ||
      memoriesSheetOpen
    ) {
      setCalendarOpen(false);
      setTemplatesOpen(false);
      setExportTarget(null);
      setTrashOpen(false);
      setSegmentMenuTarget(null);
      setVersePreviewRef(null);
      setEchoRequest(null);
      setMoveSheetOpen(false);
      setSwitcherOpen(false);
      setMemoriesSheetOpen(false);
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

  // ── Re-tap active Journal tab to jump to Today / unwind (#4) ───────────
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
    selectionMode,
    exitSelectionMode,
    searchVisible,
    filterPerson,
    activeTagFilter,
    clearAllSearchFilters,
    isBinderJournal,
    activePage,
    flushAllDrafts,
    setActivePage,
    reducedMotion,
  ]);

  const handleMoveToJournal = useCallback(
    (targetJournalId: string) => {
      blur();
      const target = journals.find((j) => j.id === targetJournalId);
      const targetName =
        !target || target.is_main || target.id === MAIN_JOURNAL_ID
          ? 'Main Journal'
          : target.name;

      if (movingPageIds.length > 0) {
        const pids = [...movingPageIds];
        setMovingPageIds([]);
        setMoveSheetOpen(false);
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
      setMoveSheetOpen(false);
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
    [blur, movingPageIds, movePageToJournal, selectedIds, moveSegments, journals, restoreMoveUndo]
  );

  const handleCreateAndMove = useCallback(
    async (name: string) => {
      const created = await createJournal(name);
      handleMoveToJournal(created.id);
    },
    [createJournal, handleMoveToJournal]
  );

  const handleSoftDeleteSegmentList = useCallback(
    async (ids: string[]) => {
      if (ids.length === 0) return;
      blur();
      setSelectedIds(new Set());
      setMoveSheetOpen(false);
      const snapshot = await softDeleteSegments(ids);
      if (snapshot.length > 0) {
        hapticWarning();
        const label =
          snapshot.length === 1 ? 'Moved to Recently Deleted' : `${snapshot.length} moved to Recently Deleted`;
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
    [reorderJournals]
  );

  const handleResetJournalOrder = useCallback(async () => {
    setUseCustomJournalOrder(false);
    await setUiPref(PREF_JOURNALS_CUSTOM_ORDER, 'false');
    showToast({ message: 'Sorted by most recently written' });
  }, []);

  // Ref keeps Select All always aligned with the latest filtered visibleSegments
  const visibleSegmentsRef = useRef<JournalSegment[]>([]);

  // ── Header wiring ──────────────────────────────────────────────────────
  useEffect(() => {
    const headerTitleLabel = isMainJournal
      ? 'Resonance'
      : (activeJournal?.name ?? 'Resonance');

    if (selectionMode) {
      navigation.setOptions({
        headerTitle: () => (
          <Text
            style={styles.selectionHeaderTitle}
            maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
          >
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
        <GestureDetector gesture={headerQuickSwitchGesture}>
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
            {activeJournal?.icon ? (
              <Feather
                name={activeJournal.icon as keyof typeof Feather.glyphMap}
                size={15}
                color={activeJournal.accent_color || colors.accent}
              />
            ) : activeJournal?.accent_color ? (
              <View
                style={{
                  width: 9,
                  height: 9,
                  borderRadius: 4.5,
                  backgroundColor: activeJournal.accent_color,
                }}
              />
            ) : null}
            <Text
              style={styles.headerTitleText}
              numberOfLines={1}
              maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}
            >
              {headerTitleLabel}
            </Text>
            <Feather
              name="chevron-down"
              size={15}
              color={colors.textTertiary}
              style={hasSideJournals ? styles.headerChevron : styles.headerChevronSubtle}
            />
          </Pressable>
        </GestureDetector>
      ),
      headerRight: () => (
        <View style={headerChromeStyles.headerRight}>
          <HeaderEngineDownloadPill />
          {!showingBinderIndex && !isActiveJournalArchived ? (
            <HeaderIconButton
              icon="maximize-2"
              size={17}
              accessibilityLabel="Focus mode"
              onPress={() => {
                hapticSelection();
                setZenMode(true);
              }}
            />
          ) : null}
          <HeaderIconButton
            icon="grid"
            size={18}
            accessibilityLabel="Memories and People"
            onPress={() => {
              setMemoriesInitialTab('gallery');
              setMemoriesSheetOpen(true);
            }}
          />
          <HeaderIconButton
            icon="search"
            active={searchVisible}
            accessibilityLabel="Search journal"
            onPress={() => {
              setSearchVisible((v) => {
                if (v) {
                  clearAllSearchFilters();
                } else {
                  flushAllDrafts();
                  cancelPendingCaretScroll();
                  setEditorFocusedSessionId(null);
                  useJournalEditorChromeStore.getState().setAutocompleteToken(null);
                  blur();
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
    colors.accent,
    styles,
    searchVisible,
    isMainJournal,
    activeJournal?.name,
    activeJournal?.accent_color,
    activeJournal?.icon,
    hasSideJournals,
    blur,
    flushAllDrafts,
    cancelPendingCaretScroll,
    selectionMode,
    selectedIds.size,
    exitSelectionMode,
    headerQuickSwitchGesture,
    showingBinderIndex,
    isActiveJournalArchived,
    clearAllSearchFilters,
  ]);

  // ── Segments belonging to the currently viewed journal / binder page ───
  const activeJournalSegments = useMemo(() => {
    if (isBinderJournal && activePage) {
      return allActiveJournalSegments.filter(
        (s) => getSegmentPageId(s) === activePage.id
      );
    }
    return allActiveJournalSegments;
  }, [isBinderJournal, activePage, allActiveJournalSegments]);
  const activeJournalSegmentsRef = useRef(activeJournalSegments);
  activeJournalSegmentsRef.current = activeJournalSegments;

  // Per-date media summary badges (#50)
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

  // Chronological unique dates for scrubber (O(1) incremental slice from journalStore)
  const streamDates = isBinderJournal ? EMPTY_DATES : activeJournalDates;

  // ── Daily Date Check & Rollover (MUST read via getState() per CI contract) ─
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

    if (
      lastAutoScrolledKeyRef.current !== scrollKey &&
      scrollPrefsLoaded &&
      !searchVisible &&
      !filterPerson &&
      latestScopedSegments.length > 0
    ) {
      if (
        explicitDestinationClaimedRef.current ||
        route.params?.focusSegmentId ||
        route.params?.shortcutAction ||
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
        const lastToday = [...latestScopedSegments]
          .reverse()
          .find((s) => s.parent_date === todayDate);
        if (lastToday) {
          setPendingScrollSegmentId(lastToday.id);
        }
        return;
      }

      // Under resume_last, preserve any saved scroll position (including scrollY near 0).
      if (savedEntry) {
        return;
      }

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
    scrollPrefsLoaded,
    searchVisible,
    filterPerson,
    startupBehavior,
    route.params?.focusSegmentId,
    route.params?.shortcutAction,
    pendingScrollSegmentId,
    deleteSegment,
    insertSegment,
    focusSegment,
  ]);

  const showEmptyPrompt = useMemo(
    () =>
      !searchVisible &&
      !filterPerson &&
      !activeTagFilter &&
      (activeJournalSegments.length === 0 ||
        (activeJournalSegments.length === 1 &&
          isTextSegment(activeJournalSegments[0]) &&
          (activeJournalSegments[0].text ?? '').length === 0)),
    [searchVisible, filterPerson, activeTagFilter, activeJournalSegments]
  );

  // ── Filter & Search segments (gated index + fast-path when idle) ──────────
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

  visibleSegmentsRef.current = visibleSegments;

  // Clamp active search match index (#44)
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
    [visibleSegments, reducedMotion]
  );

  const hiddenEarlierCount =
    !isBinderJournal && !isSearchActive && visibleSegments.length > streamWindowCount
      ? visibleSegments.length - streamWindowCount
      : 0;
  const hiddenSearchResultsCount =
    isSearchActive && visibleSegments.length > searchResultCap
      ? visibleSegments.length - searchResultCap
      : 0;
  const windowedSegments = useMemo(() => {
    if (hiddenEarlierCount > 0) return visibleSegments.slice(hiddenEarlierCount);
    if (hiddenSearchResultsCount > 0) return visibleSegments.slice(0, searchResultCap);
    return visibleSegments;
  }, [visibleSegments, hiddenEarlierCount, hiddenSearchResultsCount, searchResultCap]);
  const omitDateDividers = Boolean(isBinderJournal && activePage && !isCrossJournalSearch);
  const items: ListItem[] = useBuildItems(windowedSegments, omitDateDividers);
  itemsRef.current = items;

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
  }, [hasLoadedFromDb, scrollPrefsLoaded, loading, showingBinderIndex, activeJournalId, activePageId, pendingScrollSegmentId, items]);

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

  const handleCloseEchoes = useCallback(() => {
    setEchoRequest(null);
  }, []);

  const handleOpenEchoCard = useCallback(
    (card: ResonanceCard) => {
      if (!card.bookId) return;
      if (card.kind === 'past_entry' || card.bookId.startsWith('journal:')) {
        const segId = card.bookId.replace(/^journal:/, '').trim();
        handleCloseEchoes();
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
      handleCloseEchoes();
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
    [
      handleCloseEchoes,
      activeJournalId,
      setActiveJournal,
      setActivePage,
      clearAllSearchFilters,
      navigation,
    ]
  );

  const handleTriggerEchoes = useCallback(
    (
      queryText: string,
      meta?: { segmentId?: string; segmentType?: 'text' | 'voice' | 'photo' | 'video' }
    ) => {
      setEchoRequest({
        nonce: ++echoSeqRef.current,
        queryText,
        segmentId: meta?.segmentId,
        segmentType: meta?.segmentType,
      });
    },
    []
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
    [activeJournalId, setActiveJournal, setActivePage, clearAllSearchFilters]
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
    [blur, clearAllSearchFilters, activeJournalId, setActiveJournal, setActivePage]
  );

  const handleJumpToDate = useCallback((isoDate: string) => {
    const segs = activeJournalSegmentsRef.current;
    const targetSeg =
      segs.find((s) => s.parent_date === isoDate && isCountableEntrySegment(s)) ??
      segs.find((s) => s.parent_date === isoDate);
    if (targetSeg) {
      setPendingScrollSegmentId(targetSeg.id);
    }
  }, []);

  useEffect(() => {
    if (!pendingScrollSegmentId) return;
    const targetId = pendingScrollSegmentId;
    const fullIdx = visibleSegments.findIndex((s) => s.id === targetId);
    if (fullIdx < 0) {
      // Target segment filtered out or deleted — cleanly release the jump request.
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
    const MAX_ATTEMPTS = 12; // up to ~600ms waiting for delayed layout / media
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
        // Never jump blindly to scrollToEnd when layout was missed.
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

  // Prune stale Y measurements whenever the active item set changes so deleted/filtered
  // dates never leak into the pinned header.
  useEffect(() => {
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

  // ── Template insertion (#38) ───────────────────────────────────────────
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
    ]
  );

  // ── Binder page auto-title from first line (#57) ───────────────────────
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

  // ── Toggle checkbox in place (#31) ─────────────────────────────────────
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

  // ── Stable callbacks for memoized JournalRichTextRow ───────────────────
  const rowCtxRef = useRef({
    selectionMode,
    isCrossJournalSearch,
    isActiveJournalArchived,
    allPeople,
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
    allPeople,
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
    []
  );

  const handleRowLongPressMenu = useCallback((target: JournalSegment) => {
    setSegmentMenuMode('actions');
    setSegmentMenuTarget(target);
  }, []);

  const handleRowPressScriptureRef = useCallback((ref: string) => {
    setVersePreviewRef(ref);
  }, []);

  const handleRowPressTag = useCallback((tag: string) => {
    const ctx = rowCtxRef.current;
    ctx.flushAllDrafts();
    ctx.cancelPendingCaretScroll();
    setEditorFocusedSessionId(null);
    ctx.blur();
    setActiveTagFilter(tag);
    setSearchVisible(true);
  }, []);

  const handleRowPressMention = useCallback((name: string) => {
    const found = rowCtxRef.current.allPeople.find(
      (p) => p.name.toLowerCase() === name.toLowerCase()
    );
    if (found) {
      setFilterPerson(found);
      setSearchVisible(true);
    } else {
      commitSearchQuery(name, true);
      setSearchVisible(true);
    }
  }, [commitSearchQuery]);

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
    setMoveSheetOpen(true);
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
    // Hysteresis: only shift the rendered window when approaching its edge.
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

  // ── Keyboard toolbar handlers (#5, #12, #13, #35, #42, #43) ────────────
  const getActiveHandle = useCallback((): JournalTextBlockHandle | null => {
    const id = useFocusStore.getState().activeSegmentId;
    return id ? (inputHandlesRef.current.get(id) ?? null) : null;
  }, []);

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
  }, [splitSegmentAtText, focusSegment]);

  const handlePickAutocompleteTag = useCallback((tag: string) => {
    const token = useJournalEditorChromeStore.getState().autocompleteToken;
    const id = useFocusStore.getState().activeSegmentId;
    const handle = id ? inputHandlesRef.current.get(id) : null;
    if (!handle || !token) return;
    const clean = tag.replace(/^#/, '');
    handle.replaceRange(token.start, token.end, `#${clean} `);
    useJournalEditorChromeStore.getState().setAutocompleteToken(null);
  }, []);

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
    [linkPersonToSegment]
  );

  // ── Pull-to-load earlier entries (#6) ──────────────────────────────────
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

  const isKeyboardBarVisible = Boolean(
    !selectionMode &&
      keyboardHeight > 0 &&
      activeSegmentId &&
      editorFocusedSessionId != null &&
      !searchVisible &&
      !showingBinderIndex &&
      !isActiveJournalArchived
  );

  const activeSegmentText = useMemo(() => {
    if (isKeyboardBarVisible || !activeSegmentId) return null;
    const found = activeJournalSegments.find((s) => s.id === activeSegmentId);
    return found && isTextSegment(found) ? found.text : null;
  }, [isKeyboardBarVisible, activeSegmentId, activeJournalSegments]);

  const lastVisibleIsMedia = useMemo(() => {
    if (visibleSegments.length === 0) return false;
    return isMediaSegment(visibleSegments[visibleSegments.length - 1]);
  }, [visibleSegments]);

  const showOnThisDayBanner =
    !isBinderJournal &&
    !isSearchActive &&
    !selectionMode &&
    !zenMode &&
    onThisDaySegs.length > 0 &&
    otdDismissedDate !== todayDate;

  const canMergeSelected = useMemo(() => {
    if (selectedIds.size < 2) return false;
    const chosen = useJournalStore
      .getState()
      .segments.filter((s) => selectedIds.has(s.id) && isTextSegment(s));
    return chosen.length >= 2;
  }, [selectedIds]);

  // ── Hoisted canvas memos & stable scroll/row/chrome callbacks ──────────
  const { dayCounts, firstSegIdByDate } = useMemo(() => {
    const counts = new Map<string, number>();
    const firstIds = new Map<string, string>();
    for (const s of windowedSegments) {
      if (!s.parent_date) continue;
      counts.set(s.parent_date, (counts.get(s.parent_date) ?? 0) + 1);
      if (!firstIds.has(s.parent_date)) {
        firstIds.set(s.parent_date, s.id);
      }
    }
    return { dayCounts: counts, firstSegIdByDate: firstIds };
  }, [windowedSegments]);

  const collageLayout = useMemo(() => {
    if (selectionMode || isCrossJournalSearch) {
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
        for (let k = 1; k < run.length; k++) {
          skippedIds.add(run[k].seg.id);
        }
      }
    }
    return { runsByStartId, skippedIds };
  }, [items, mediaBySegmentId, selectionMode, isCrossJournalSearch]);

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

      // O(log D) binary search over sorted dividers -> updates isolated chrome store only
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

      // Floating "↓ Today" pill (#2) with separate show/hide hysteresis thresholds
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

      // Bidirectional bounded viewport windowing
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

  const handleLoadMoreSearchResults = useCallback(() => {
    setSearchResultCap((c) => c + SEARCH_RESULT_INITIAL_CAP);
  }, []);

  const handleOpenCalendar = useCallback(() => {
    setCalendarOpen(true);
  }, []);

  const handlePressToday = useCallback(() => {
    scrollViewRef.current?.scrollToEnd({ animated: !reducedMotion });
  }, [reducedMotion]);

  const handleOpenTemplates = useCallback(() => {
    setTemplatesOpen(true);
  }, []);

  const handleOpenSettings = useCallback(() => {
    navigation.navigate('Settings' as never);
  }, [navigation]);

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
    if (rowCtxRef.current.selectionMode) return;
    hapticSelection();
    setCalendarOpen(true);
  }, []);

  const handleLongPressDateDivider = useCallback(
    (segId: string) => {
      enterSelectionMode(segId);
    },
    [enterSelectionMode]
  );

  const handleLayoutCollage = useCallback(
    (segIds: readonly string[], y: number, h: number) => {
      for (const segId of segIds) {
        itemYRef.current.set(segId, y);
        if (h > 0) itemHeightRef.current.set(segId, h);
      }
    },
    []
  );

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
  }, []);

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
    [focusSegment]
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
    [cancelPendingCaretScroll, blur]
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

  const handleKeyboardBarHeightChange = useCallback((h: number) => {
    keyboardBarHeightRef.current = h;
  }, []);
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
  }, [flushAllDrafts, cancelPendingCaretScroll, blur]);

  const handleVoiceMediaAdded = useCallback(() => {
    scrollViewRef.current?.scrollToEnd({ animated: !reducedMotion });
  }, [reducedMotion]);

  const handleCaptureMediaAdded = useCallback(() => {
    if (mediaAddedTimerRef.current) clearTimeout(mediaAddedTimerRef.current);
    mediaAddedTimerRef.current = setTimeout(() => {
      mediaAddedTimerRef.current = null;
      scrollViewRef.current?.scrollToEnd({ animated: !reducedMotion });
    }, 180);
  }, [reducedMotion]);

  const handleCaptureTriggerEchoes = useCallback(
    (txt: string) => {
      handleTriggerEchoes(txt);
    },
    [handleTriggerEchoes]
  );

  // Search bar & selection bar stable callbacks
  const handleClearRecentSearches = useCallback(() => {
    setRecentSearches([]);
    void setJsonUiPref(PREF_RECENT_SEARCHES, []);
  }, []);
  const handleToggleIncludeArchived = useCallback(() => {
    setIncludeArchivedInSearch((v) => !v);
  }, []);
  const handleOpenPeoplePicker = useCallback(() => {
    setMemoriesInitialTab('people');
    setMemoriesSheetOpen(true);
  }, []);
  const handleToggleTagFilter = useCallback((tag: string) => {
    setActiveTagFilter((cur) => (cur === tag ? null : tag));
  }, []);
  const handleClearTagFilter = useCallback(() => setActiveTagFilter(null), []);
  const handleClearPersonFilter = useCallback(() => setFilterPerson(null), []);

  const handleOpenMoveSheet = useCallback(() => setMoveSheetOpen(true), []);
  const handleOpenSelectionDate = useCallback(() => {
    const first = useJournalStore
      .getState()
      .segments.find((s) => selectedIds.has(s.id));
    if (first) {
      setSegmentMenuMode('date');
      setSegmentMenuTarget(first);
    }
  }, [selectedIds]);

  // BinderIndexView stable callbacks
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
    setMovingPageIds([pid]);
    setMoveSheetOpen(true);
  }, []);
  const handleBinderRequestMovePages = useCallback((pids: string[]) => {
    setMovingPageIds(pids);
    setMoveSheetOpen(true);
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
      setExportTarget({
        title: page.title || 'Untitled page',
        subtitle: activeJournal.name,
        bodyText: pageSegs.map((s) => s.text ?? '').join('\n\n'),
      });
    },
    [activeJournal]
  );

  // Bounded viewport window computation (hoisted out of JSX IIFE)
  const footerMinHeight =
    items.length <= 4
      ? Math.max(280, listHeight > 0 ? listHeight - 140 : 380)
      : 200;
  const footerBottomPad = 124;
  const canDirectEdit =
    !selectionMode && !isCrossJournalSearch && !isActiveJournalArchived;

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
  const estimateListItemHeight = (it: ListItem): number =>
    it.kind === 'segment'
      ? (itemHeightRef.current.get(it.segment.id) ?? ESTIMATED_ITEM_HEIGHT)
      : it.kind === 'date_divider'
        ? 44
        : 88;
  let topSpacerHeight = 0;
  let bottomSpacerHeight = 0;
  if (shouldWindow) {
    for (let i = 0; i < winStart; i++) topSpacerHeight += estimateListItemHeight(items[i]);
    for (let i = winEnd; i < totalItems; i++) bottomSpacerHeight += estimateListItemHeight(items[i]);
  }
  const renderedItems = shouldWindow ? items.slice(winStart, winEnd) : items;

  // ── Render ──────────────────────────────────────────────────────────────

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
      {/* ── Zen Mode floating exit pill (#37) ─────────────────────── */}
      {zenMode ? (
        <View
          style={[styles.zenExitWrap, { top: Math.max(spacing.sm, insets.top + 6) }]}
          pointerEvents="box-none"
        >
          <Pressable
            onPress={() => {
              hapticSelection();
              setZenMode(false);
            }}
            style={({ pressed }) => [styles.zenExitPill, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Exit focus mode"
          >
            <Feather name="minimize-2" size={13} color={colors.textSecondary} />
            <Text style={styles.zenExitText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
              Done focusing
            </Text>
          </Pressable>
        </View>
      ) : null}

      {/* ── Archived read-only banner ─────────────────────────────── */}
      {!zenMode && isActiveJournalArchived && activeJournal ? (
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

      {/* ── Enhanced Search & Filter Bar (#10, #19, #42, #44, #45) ── */}
      {!zenMode && (searchVisible || filterPerson || activeTagFilter) ? (
        <JournalSearchBar
          searchVisible={searchVisible}
          searchInputRef={searchInputRef}
          searchInputDraft={searchInputDraft}
          isCrossJournalSearch={isCrossJournalSearch}
          semanticSearching={semanticSearching}
          isSearchActive={isSearchActive}
          matchCount={visibleSegments.length}
          activeSearchMatchIdx={activeSearchMatchIdx}
          recentSearches={recentSearches}
          hasSideJournals={hasSideJournals}
          searchScope={searchScope}
          hasArchivedJournals={archivedJournalIds.size > 0}
          includeArchivedInSearch={includeArchivedInSearch}
          activeFilter={activeFilter}
          existingTags={existingTags}
          activeTagFilter={activeTagFilter}
          dateRangeFilter={dateRangeFilter}
          customFromDate={customFromDate}
          customToDate={customToDate}
          filterPerson={filterPerson}
          colors={colors}
          styles={styles}
          onCommitSearchQuery={commitSearchQuery}
          onRecordRecentSearch={recordRecentSearch}
          onStepSearchMatch={stepSearchMatch}
          onClearRecentSearches={handleClearRecentSearches}
          onSetSearchScope={setSearchScope}
          onToggleIncludeArchived={handleToggleIncludeArchived}
          onSetActiveFilter={setActiveFilter}
          onOpenPeoplePicker={handleOpenPeoplePicker}
          onToggleTagFilter={handleToggleTagFilter}
          onClearTagFilter={handleClearTagFilter}
          onSetDateRangeFilter={setDateRangeFilter}
          onSetCustomFromDate={setCustomFromDate}
          onSetCustomToDate={setCustomToDate}
          onClearPersonFilter={handleClearPersonFilter}
        />
      ) : null}

      {/* ── Quiet Binder Index OR Focused Page Header + Canvas ─────── */}
      {showingBinderIndex && activeJournal ? (
        <BinderIndexView
          journal={activeJournal}
          sections={activeJournalSections}
          pages={activeJournalPages}
          segments={allActiveJournalSegments}
          isArchived={isActiveJournalArchived}
          onOpenPage={handleBinderOpenPage}
          onCreatePage={handleCreateAndOpenBinderPage}
          onCreateSection={handleBinderCreateSection}
          onRenameSection={renameSection}
          onDeleteSection={deleteSection}
          onMovePageToSection={movePageToSection}
          onRequestMovePageToJournal={handleBinderRequestMovePage}
          onRequestMovePagesToJournal={handleBinderRequestMovePages}
          onBatchMovePagesToSection={handleBinderBatchMovePages}
          onTogglePinPage={togglePagePin}
          onDuplicatePage={handleBinderDuplicatePage}
          onExportPage={handleBinderExportPage}
          onSoftDeletePages={handleSoftDeleteBinderPages}
          onDeletePage={deletePage}
        />
      ) : (
        <>
          {!zenMode && isBinderJournal && activePage && !isCrossJournalSearch ? (
            <View style={styles.binderPageBar}>
              <View style={styles.binderPageNavRow}>
                <Pressable
                  onPress={() => {
                    persistCurrentScrollPosition();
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
                  <View style={styles.binderNavActions}>
                    <Pressable
                      onPress={() => {
                        hapticSelection();
                        void togglePagePin(activePage.id);
                      }}
                      hitSlop={8}
                      style={({ pressed }) => [styles.binderNavAction, pressed && styles.pressed]}
                      accessibilityRole="button"
                      accessibilityLabel={activePage.pinned ? 'Unpin page' : 'Pin page'}
                    >
                      <Feather
                        name="bookmark"
                        size={14}
                        color={activePage.pinned ? colors.resonance : colors.textSecondary}
                      />
                    </Pressable>
                    <Pressable
                      onPress={() => {
                        flushAllDrafts();
                        const pageSegs = activeJournalSegments.filter(isTextSegment);
                        setExportTarget({
                          title: activePage.title || 'Untitled page',
                          subtitle: activeJournal?.name,
                          bodyText: pageSegs.map((s) => s.text ?? '').join('\n\n'),
                        });
                      }}
                      hitSlop={8}
                      style={({ pressed }) => [styles.binderNavAction, pressed && styles.pressed]}
                      accessibilityRole="button"
                      accessibilityLabel="Export page"
                    >
                      <Feather name="share" size={14} color={colors.textSecondary} />
                    </Pressable>
                    <Pressable
                      onPress={() => {
                        blur();
                        setMovingPageIds([activePage.id]);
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
                  </View>
                ) : null}
              </View>
              <TextInput
                value={pageTitleDraft}
                onFocus={() => {
                  flushAllDrafts();
                  cancelPendingCaretScroll();
                  setEditorFocusedSessionId(null);
                  useJournalEditorChromeStore.getState().setAutocompleteToken(null);
                  blur();
                }}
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

          <View style={styles.listFlex} onLayout={handleListLayout}>
            {/* ── Quiet Saved pulse (#28) — isolated leaf component ── */}
            <JournalSaveBadge />

            {/* ── Sticky Pinned Day Header (#1, #17, #50) ────────── */}
            <JournalPinnedHeader
              visible={!omitDateDividers && !zenMode}
              scrollYAnim={scrollYAnim}
              formatDateLabel={formatDateLabel}
              onPressCalendar={handleOpenCalendar}
            />

            <Animated.ScrollView
              ref={scrollViewRef as never}
              style={styles.listFlex}
              contentContainerStyle={[
                styles.listContent,
                zenMode && { paddingTop: Math.max(spacing.xl, insets.top + 48) },
              ]}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'none'}
              scrollEventThrottle={16}
              onScroll={onNativeScroll}
              onScrollBeginDrag={handleScrollBeginDrag}
              onScrollEndDrag={persistCurrentScrollPosition}
              onMomentumScrollEnd={persistCurrentScrollPosition}
              onContentSizeChange={handleContentSizeChange}
              refreshControl={
                !isBinderJournal ? (
                  <RefreshControl
                    refreshing={refreshingStream}
                    onRefresh={handlePullRefresh}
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
                    onPress={handleLoadEarlier}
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

              {/* ── On This Day Banner (#41) ────────────────────── */}
              {showOnThisDayBanner ? (() => {
                const first = onThisDaySegs[0];
                const yr = Number(first.parent_date?.slice(0, 4)) || 0;
                const yearsAgo = Math.max(1, (Number(todayDate.slice(0, 4)) || yr) - yr);
                return (
                  <View style={styles.otdWrap}>
                    <Pressable
                      onPress={() => {
                        hapticSelection();
                        setPendingScrollSegmentId(first.id);
                      }}
                      style={({ pressed }) => [styles.otdCard, pressed && styles.pressed]}
                      accessibilityRole="button"
                    >
                      <View style={styles.otdHeader}>
                        <Text style={styles.otdLabel} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
                          On This Day · {yearsAgo} {yearsAgo === 1 ? 'year' : 'years'} ago
                        </Text>
                        <Pressable
                          onPress={(e) => {
                            e.stopPropagation();
                            setOtdDismissedDate(todayDate);
                            void setUiPref(PREF_OTD_DISMISSED, todayDate);
                          }}
                          hitSlop={10}
                          accessibilityRole="button"
                          accessibilityLabel="Dismiss memory banner"
                        >
                          <Feather name="x" size={14} color={colors.textTertiary} />
                        </Pressable>
                      </View>
                      <Text style={styles.otdSnippet} numberOfLines={2}>
                        {first.text}
                      </Text>
                    </Pressable>
                  </View>
                );
              })() : null}

              {/* ── Empty search results state (#100) ───────────── */}
              {isSearchActive && visibleSegments.length === 0 ? (
                <EmptyState
                  icon={<Feather name="search" size={22} color={colors.accent} />}
                  title="No matching entries"
                  subtitle="Try a different keyword or clear your active filters."
                  primaryActionLabel="Clear filters"
                  onPrimaryAction={clearAllSearchFilters}
                />
              ) : null}

              {topSpacerHeight > 0 ? <View style={{ height: topSpacerHeight }} /> : null}

              {renderedItems.map((item) => {
                if (item.kind === 'date_divider') {
                  return (
                    <JournalDateDividerRow
                      key={`dd-${item.parentDate}`}
                      parentDate={item.parentDate}
                      label={item.label}
                      summary={dayMediaSummaryByDate.get(item.parentDate)}
                      firstSegId={firstSegIdByDate.get(item.parentDate)}
                      selectionMode={selectionMode}
                      isCrossJournalSearch={isCrossJournalSearch}
                      styles={styles}
                      onLayoutDateDivider={handleLayoutDateDivider}
                      onPressDateDivider={handlePressDateDivider}
                      onLongPressDateDivider={handleLongPressDateDivider}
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
                const isSelected = selectedIds.has(seg.id);
                const segJournalId = getSegmentJournalId(seg);
                const provenanceLabel = isCrossJournalSearch
                  ? (journalNameById.get(segJournalId) ?? 'Main Journal')
                  : null;
                const sameDayCount = seg.parent_date ? (dayCounts.get(seg.parent_date) ?? 1) : 1;

                if (isMediaSegment(seg)) {
                  const mediaItem = mediaBySegmentId[seg.id];
                  if (!mediaItem) return null;
                  if (collageLayout.skippedIds.has(seg.id)) return null;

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
                        onLayoutCollage={handleLayoutCollage}
                        onOpenPhotoGallery={handleOpenPhotoGallery}
                        onLongPressSegment={enterSelectionMode}
                        onCopyOcr={handleCopyOcr}
                      />
                    );
                  }

                  return (
                    <JournalMediaRow
                      key={`seg-${seg.id}`}
                      segment={seg}
                      mediaItem={mediaItem}
                      isSelected={isSelected}
                      selectionMode={selectionMode}
                      showReorder={isBinderJournal || sameDayCount > 1}
                      provenanceLabel={provenanceLabel}
                      isFlashing={flashSegmentId === seg.id}
                      colors={colors}
                      styles={styles}
                      onLayoutItem={handleLayoutSegmentItem}
                      onSelectPerson={handleMediaSelectPerson}
                      onTriggerEchoes={handleTriggerEchoes}
                      onOpenPhotoGallery={handleOpenPhotoGallery}
                      onInsertTextBelow={handleInsertTextBelowSegment}
                      onLongPressSegment={enterSelectionMode}
                      onToggleSelect={handleRowToggleSelect}
                      onMoveOrder={handleRowMoveOrder}
                      onJumpProvenance={handleRowJumpProvenance}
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
                      initialCursorPos={
                        activeSegmentId === seg.id ? initialCursorPosition : null
                      }
                      focusSessionId={focusSessionId}
                      smartTypography={smartTypography}
                      isFlashing={flashSegmentId === seg.id}
                      styles={styles}
                      onLayoutItem={handleLayoutSegmentItem}
                      onAutoFocusConsumed={handleAutoFocusConsumed}
                      registerHandle={registerInputHandle}
                      onSyncText={handleChangeText}
                      onFocusSegment={handleTextBlockFocus}
                      onBlurSegment={handleTextBlockBlur}
                      onBackspaceAtStart={handleTextBlockBackspaceAtStart}
                      onCaretPositionY={handleCaretPositionY}
                      onAutocompleteChange={handleTextBlockAutocompleteChange}
                      onUndoStateChange={handleTextBlockUndoStateChange}
                      onFirstLineCommit={handleBinderFirstLineCommit}
                    />
                  );
                }

                // Focus-gated at-rest rich renderer with swipe actions (#20, #31–#33, #39)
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
                    highlightQuery={searchQuery.trim() || undefined}
                    isActiveSearchMatch={activeSearchMatchId === seg.id}
                    canDirectEdit={canDirectEdit}
                    isSelected={isSelected}
                    selectionMode={selectionMode}
                    showReorder={isBinderJournal || sameDayCount > 1}
                    provenanceLabel={provenanceLabel}
                    isFlashing={flashSegmentId === seg.id}
                    styles={styles}
                    onLayoutItem={handleLayoutSegmentItem}
                    onPressEdit={handleRowPressEdit}
                    onLongPressMenu={handleRowLongPressMenu}
                    onToggleCheckbox={handleToggleCheckbox}
                    onPressScriptureRef={handleRowPressScriptureRef}
                    onPressTag={handleRowPressTag}
                    onPressMention={handleRowPressMention}
                    onToggleStar={handleRowToggleStar}
                    onRequestMove={handleRowRequestMove}
                    onRequestDelete={handleRowRequestDelete}
                    onToggleSelect={handleRowToggleSelect}
                    onMoveOrder={handleRowMoveOrder}
                    onJumpProvenance={handleRowJumpProvenance}
                  />
                );
              })}

              {bottomSpacerHeight > 0 ? <View style={{ height: bottomSpacerHeight }} /> : null}

              {hiddenSearchResultsCount > 0 ? (
                <View style={styles.loadEarlierWrap}>
                  <Pressable
                    onPress={handleLoadMoreSearchResults}
                    style={({ pressed }) => [
                      styles.loadEarlierBtn,
                      pressed && styles.pressed,
                    ]}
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
            </Animated.ScrollView>

            {/* ── Right-edge fast-scroll date scrubber (#18) ─────── */}
            {!isBinderJournal && !selectionMode && !zenMode && !isSearchActive ? (
              <ConnectedJournalDateScrubber
                dates={streamDates}
                fallbackDate={streamDates[0] ?? null}
                onSelectDate={handleJumpToDate}
              />
            ) : null}

            {/* ── Floating "↓ Today" pill (#2) — isolated leaf ────── */}
            <JournalTodayPill
              allowed={!zenMode && !selectionMode && keyboardHeight === 0}
              onPressToday={handlePressToday}
            />

            {showEmptyPrompt && (
              <View style={styles.emptyOverlay} pointerEvents="box-none">
                <Text style={styles.emptyText} pointerEvents="none">
                  {isActiveJournalArchived
                    ? 'No entries in this archived journal.'
                    : 'Whatever is real.'}
                </Text>
                {!isActiveJournalArchived ? (
                  <Pressable
                    onPress={() => {
                      hapticSelection();
                      setTemplatesOpen(true);
                    }}
                    style={({ pressed }) => [styles.emptyTemplatePill, pressed && styles.pressed]}
                    accessibilityRole="button"
                  >
                    <Feather name="file-text" size={13} color={colors.accent} />
                    <Text
                      style={styles.emptyTemplateText}
                      maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                    >
                      Templates
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            )}
          </View>
        </>
      )}

      {/* ── Selection Bar OR Keyboard Formatting Bar OR Capture Bar ── */}
      <VoiceRecorderHost onMediaAdded={handleVoiceMediaAdded} />

      {selectionMode ? (
        <JournalSelectionBar
          isBinderJournal={isBinderJournal}
          canMergeSelected={canMergeSelected}
          colors={colors}
          styles={styles}
          onMove={handleOpenMoveSheet}
          onChangeDate={handleOpenSelectionDate}
          onMerge={handleMergeSelected}
          onStar={handleStarSelected}
          onCopy={handleCopySelected}
          onDelete={handleDeleteSelected}
        />
      ) : isKeyboardBarVisible ? (
        <ConnectedJournalKeyboardBar
          onBarHeightChange={handleKeyboardBarHeightChange}
          onUndo={handleKeyboardUndo}
          onRedo={handleKeyboardRedo}
          onToggleBullet={handleKeyboardBullet}
          onToggleCheckbox={handleKeyboardCheckbox}
          onToggleBlockquote={handleKeyboardBlockquote}
          onInsertTimestamp={handleKeyboardTimestamp}
          onInsertHash={handleKeyboardHash}
          onInsertAt={handleKeyboardAt}
          onOpenTemplates={handleOpenTemplates}
          onSplit={handleKeyboardSplit}
          onPickTag={handlePickAutocompleteTag}
          onPickPerson={handlePickAutocompletePerson}
          onDone={handleKeyboardDone}
        />
      ) : !isActiveJournalArchived && !showingBinderIndex && !zenMode ? (
        <DiaryCaptureBar
          activeEntryText={activeSegmentText}
          autoStartVoiceNonce={autoStartVoiceNonce}
          onTriggerEchoes={handleCaptureTriggerEchoes}
          onMediaAdded={handleCaptureMediaAdded}
        />
      ) : null}

      {galleryState !== null ? (
        <PhotoGalleryLightbox
          visible
          photos={galleryState.photos}
          initialIndex={galleryState.initialIndex}
          onClose={() => setGalleryState(null)}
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

      {/* ── Move-to-Journal Destination Sheet ─────────────────────── */}
      {moveSheetOpen ? (
        <MoveToJournalSheet
          visible
          onClose={() => {
            setMoveSheetOpen(false);
            setMovingPageIds([]);
          }}
          selectedCount={movingPageIds.length > 0 ? movingPageIds.length : selectedIds.size}
          titleOverride={
            movingPageIds.length > 0 ? 'Move page to journal…' : undefined
          }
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
          onPickDestination={handleMoveToJournal}
          onCreateAndMove={handleCreateAndMove}
        />
      ) : null}

      {/* ── Journals Switcher Sheet ───────────────────────────────── */}
      {switcherOpen ? (
        <JournalSwitcherSheet
          visible
          onClose={() => setSwitcherOpen(false)}
          journals={journals}
          activeJournalId={activeJournalId}
          useCustomOrder={useCustomJournalOrder}
          trashedCount={trashedCount}
          onSelectJournal={handleSelectJournal}
          onCreateJournal={createJournal}
          onRenameJournal={renameJournal}
          onArchiveJournal={archiveJournal}
          onUnarchiveJournal={unarchiveJournal}
          onDeleteJournal={deleteJournal}
          onReorderJournals={handleReorderJournals}
          onResetJournalOrder={handleResetJournalOrder}
          onUpdateAppearance={updateJournalAppearance}
          onOpenTrash={() => setTrashOpen(true)}
        />
      ) : null}

      {/* ── Calendar & Writing Rhythm Sheet (#17, #46) ────────────── */}
      {calendarOpen ? (
        <ConnectedJournalCalendarModal
          visible
          onClose={() => setCalendarOpen(false)}
          segments={activeJournalSegments}
          todayDate={todayDate}
          onJumpToDate={handleJumpToDate}
        />
      ) : null}

      {/* ── Templates Sheet (#38) ─────────────────────────────────── */}
      {templatesOpen ? (
        <JournalTemplatesSheet
          visible
          onClose={() => setTemplatesOpen(false)}
          onPickTemplate={handlePickTemplate}
        />
      ) : null}

      {/* ── Trash Recovery Sheet (#47) ────────────────────────────── */}
      {trashOpen ? (
        <TrashRecoverySheet
          visible
          onClose={() => setTrashOpen(false)}
          onChanged={() => void refreshTrashCount()}
        />
      ) : null}

      {/* ── Entry Export Sheet (#48) ──────────────────────────────── */}
      {exportTarget !== null ? (
        <EntryExportSheet
          visible
          onClose={() => setExportTarget(null)}
          title={exportTarget.title}
          subtitle={exportTarget.subtitle}
          bodyText={exportTarget.bodyText}
        />
      ) : null}

      {/* ── Inline Scripture Reference Popover (#33) ──────────────── */}
      {versePreviewRef !== null ? (
        <ScripturePreviewPopover
          visible
          reference={versePreviewRef}
          onClose={() => setVersePreviewRef(null)}
          onOpenInWord={(params) => {
            (navigation as { navigate: (name: string, params?: unknown) => void }).navigate(
              'Word',
              params
            );
          }}
        />
      ) : null}

      {/* ── Segment Long-Press Action Menu (#14, #16, #35, #36, #47–#49) ─ */}
      {segmentMenuTarget !== null ? (
        <SegmentActionSheet
          visible
          segment={segmentMenuTarget}
          isBinderPage={Boolean(isBinderJournal && activePage)}
          initialMode={segmentMenuMode}
          onClose={() => setSegmentMenuTarget(null)}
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
            handleTriggerEchoes(seg.text ?? '', {
              segmentId: seg.id,
              segmentType: 'text',
            });
          }}
          onMoveToDate={(seg, isoDate) => {
            const ids = selectedIds.size > 0 ? Array.from(selectedIds) : [seg.id];
            const prevDate = seg.parent_date ?? todayDate;
            moveSegmentsToDate(ids, isoDate);
            setSelectedIds(new Set());
            showToast({
              message: `Moved to ${isoDate}`,
              actionLabel: 'Undo',
              durationMs: 4200,
              onAction: () => moveSegmentsToDate(ids, prevDate),
            });
          }}
          onMoveToJournal={(seg) => {
            setSelectedIds(new Set([seg.id]));
            setMoveSheetOpen(true);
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
            setExportTarget({
              title: isMainJournal ? 'Journal Entry' : (activeJournal?.name ?? 'Journal Entry'),
              subtitle: seg.parent_date ? formatDateLabel(seg.parent_date) : undefined,
              bodyText: seg.text ?? '',
            });
          }}
          onSelectMultiple={(seg) => enterSelectionMode(seg.id)}
          onDelete={(seg) => void handleSoftDeleteSegmentList([seg.id])}
        />
      ) : null}

      {/* ── Memories & People Hub Sheet ───────────────────────────── */}
      {memoriesSheetOpen ? (
        <MemoriesAndPeopleSheet
          visible
          initialTab={memoriesInitialTab}
          onClose={() => setMemoriesSheetOpen(false)}
          onSelectPerson={(person) => {
            setFilterPerson(person);
            setSearchVisible(true);
          }}
          onSelectMemory={handleSelectMemory}
        />
      ) : null}

      {/* ── Quiet Echoes Modal (gated subcomponent) ───────────────── */}
      {echoRequest !== null ? (
        <JournalEchoesModal
          visible
          request={echoRequest}
          onClose={handleCloseEchoes}
          onOpenCard={handleOpenEchoCard}
          onOpenSettings={handleOpenSettings}
        />
      ) : null}
    </View>
  );
}

// ── Build items with date dividers ──────────────────────────────────────────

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

// ── Date divider (#50 day summary badge) ────────────────────────────────────

const DateDivider = memo(function DateDivider({
  label,
  summary,
  styles,
}: {
  label: string;
  summary?: string;
  styles: JournalStyles;
}): ReactNode {
  return (
    <View style={styles.dateDivider}>
      <View style={styles.dateDividerLine} />
      <View style={styles.dateDividerCenter}>
        <Text style={styles.dateDividerText} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
          {label}
        </Text>
        {summary ? (
          <Text style={styles.dateDividerSummary} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
            {summary}
          </Text>
        ) : null}
      </View>
      <View style={styles.dateDividerLine} />
    </View>
  );
});

// ── Verse of day card ───────────────────────────────────────────────────────

const VerseOfDayCard = memo(function VerseOfDayCard({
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
});
