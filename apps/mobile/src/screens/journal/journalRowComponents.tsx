/**
 * Memoized row components, DateDivider, VerseOfDayCard, and cached
 * `useBuildItems` hook for the Journal canvas.
 */

import { memo, useCallback, useMemo, type ReactElement, type ReactNode } from 'react';
import { Image, Pressable, Text, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import type { AutocompleteToken } from '@resonance/core/editor-helpers';
import type { DiaryMediaItem, DiaryPerson, JournalSegment } from '@resonance/core/types';
import { FONT_SCALE_CAPS, type ThemeColors } from '@resonance/theme';
import { hapticSelection } from '@resonance/ui/haptics';
import {
  JournalTextBlock,
  type JournalTextBlockHandle,
} from '../../components/JournalTextBlock';
import { RichJournalSegmentView } from '../../components/RichJournalSegmentView';
import { SwipeableRow } from '../../components/SwipeableRow';
import { DiaryMediaCard } from './lazyJournalComponents';
import type { JournalStyles } from './journalScreenStyles';
import { formatDateLabel, type CollageEntry, type ListItem } from './journalConstants';

export function useBuildItems(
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

export const DateDivider = memo(function DateDivider({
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

export const VerseOfDayCard = memo(function VerseOfDayCard({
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

export interface JournalRichTextRowProps {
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

export const JournalRichTextRow = memo(function JournalRichTextRow({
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

  const leftAction = useMemo(
    () => ({
      label: segment.starred ? 'Unstar' : 'Star',
      icon: 'star' as const,
      color: colors.resonance,
      onPress: () => onToggleStar(segId),
    }),
    [segment.starred, colors.resonance, onToggleStar, segId]
  );

  const rightActions = useMemo(
    () => [
      {
        label: 'Move',
        icon: 'corner-up-right' as const,
        color: colors.accent,
        onPress: () => onRequestMove(segId),
      },
      {
        label: 'Delete',
        icon: 'trash-2' as const,
        color: colors.danger,
        onPress: () => onRequestDelete(segId),
      },
    ],
    [colors.accent, colors.danger, onRequestMove, onRequestDelete, segId]
  );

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
    <SwipeableRow leftAction={leftAction} rightActions={rightActions}>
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

export const JournalDateDividerRow = memo(function JournalDateDividerRow({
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

export const JournalVerseRow = memo(function JournalVerseRow({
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

export const JournalActiveTextRow = memo(function JournalActiveTextRow({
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

export const JournalMediaRow = memo(function JournalMediaRow({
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

export interface JournalPhotoCollageRowProps {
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

export const JournalPhotoCollageRow = memo(function JournalPhotoCollageRow({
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
