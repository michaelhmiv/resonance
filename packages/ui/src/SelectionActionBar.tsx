/**
 * SelectionActionBar — zero-mode phrase highlighting & study action bar.
 *
 * Appears directly when the reader taps/long-presses any verse or paragraph:
 *   - Native word/sentence-snapping boundary steppers (`◀` / `▶`, Sentence, Full)
 *   - 4 curated highlight colors with subtle semantic labels + Fill/Underline toggle
 *   - Instant actions: Note, Echoes ✦, Journal, Copy Citation, Remove Highlight
 */

import { type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  highlightColorMeta,
  radii,
  spacing,
  type ReaderThemePalette,
} from '@resonance/theme';
import type { HighlightStyle } from '@resonance/core';
import {
  CopyIcon,
  JournalIcon,
  NoteIcon,
  SparklesIcon,
  TrashIcon,
  XIcon,
} from './icons';

export interface SelectionActionBarProps {
  theme: ReaderThemePalette;
  selectedPreview: string;
  activeColor: string;
  activeStyle: HighlightStyle;
  hasExistingHighlight: boolean;
  canAdjustPhrase: boolean;
  onSelectColor: (color: string) => void;
  onQuickHighlight?: () => void;
  onToggleStyle: () => void;
  onStepStartLeft: () => void;
  onStepStartRight: () => void;
  onStepEndLeft: () => void;
  onStepEndRight: () => void;
  onSelectSentence: () => void;
  onSelectFull: () => void;
  onAnnotate: () => void;
  onEchoes: () => void;
  onSendToJournal: () => void;
  onCopyCitation: () => void;
  onShareCitation?: () => void;
  onCompareTranslation?: () => void;
  compareLabel?: string;
  onDeleteHighlight?: () => void;
  onDismiss: () => void;
  copiedFeedback?: boolean;
  journalSentFeedback?: boolean;
  /** Optional bottom safe-area inset passed from mobile host. */
  bottomInset?: number;
}

export function SelectionActionBar({
  theme,
  selectedPreview,
  activeColor,
  activeStyle,
  hasExistingHighlight,
  canAdjustPhrase,
  onSelectColor,
  onQuickHighlight,
  onToggleStyle,
  onStepStartLeft,
  onStepStartRight,
  onStepEndLeft,
  onStepEndRight,
  onSelectSentence,
  onSelectFull,
  onAnnotate,
  onEchoes,
  onSendToJournal,
  onCopyCitation,
  onShareCitation,
  onCompareTranslation,
  compareLabel = 'Compare',
  onDeleteHighlight,
  onDismiss,
  copiedFeedback = false,
  journalSentFeedback = false,
  bottomInset = 0,
}: SelectionActionBarProps): ReactNode {
  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: theme.surface,
          borderTopColor: theme.border,
          paddingBottom: spacing.sm + Math.max(0, bottomInset),
        },
      ]}
    >
      {/* Top strip: selected snippet preview + dismiss */}
      <View style={styles.previewRow}>
        <Text
          style={[styles.previewText, { color: theme.textSecondary }]}
          numberOfLines={1}
        >
          “{selectedPreview.trim()}”
        </Text>
        <Pressable
          onPress={onDismiss}
          hitSlop={10}
          style={({ pressed }) => [styles.dismissBtn, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel="Clear selection"
        >
          <XIcon size={16} color={theme.textTertiary} />
        </Pressable>
      </View>

      {/* Native phrase range adjustment handles (word/sentence snapping) */}
      {canAdjustPhrase ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.horizontalScroll}
          contentContainerStyle={styles.rangeRow}
        >
          <Text style={[styles.rangeLabel, { color: theme.textTertiary }]}>Start</Text>
          <Pressable
            onPress={onStepStartLeft}
            hitSlop={4}
            style={({ pressed }) => [
              styles.rangeChip,
              { borderColor: theme.border, backgroundColor: theme.background },
              pressed && styles.pressed,
            ]}
            accessibilityRole="button"
            accessibilityLabel="Expand selection start left"
          >
            <Text style={[styles.rangeChipText, { color: theme.textPrimary }]}>◀</Text>
          </Pressable>
          <Pressable
            onPress={onStepStartRight}
            hitSlop={4}
            style={({ pressed }) => [
              styles.rangeChip,
              { borderColor: theme.border, backgroundColor: theme.background },
              pressed && styles.pressed,
            ]}
            accessibilityRole="button"
            accessibilityLabel="Shrink selection start right"
          >
            <Text style={[styles.rangeChipText, { color: theme.textPrimary }]}>▶</Text>
          </Pressable>

          <View style={[styles.rangeDivider, { backgroundColor: theme.border }]} />

          <Text style={[styles.rangeLabel, { color: theme.textTertiary }]}>End</Text>
          <Pressable
            onPress={onStepEndLeft}
            hitSlop={4}
            style={({ pressed }) => [
              styles.rangeChip,
              { borderColor: theme.border, backgroundColor: theme.background },
              pressed && styles.pressed,
            ]}
            accessibilityRole="button"
            accessibilityLabel="Shrink selection end left"
          >
            <Text style={[styles.rangeChipText, { color: theme.textPrimary }]}>◀</Text>
          </Pressable>
          <Pressable
            onPress={onStepEndRight}
            hitSlop={4}
            style={({ pressed }) => [
              styles.rangeChip,
              { borderColor: theme.border, backgroundColor: theme.background },
              pressed && styles.pressed,
            ]}
            accessibilityRole="button"
            accessibilityLabel="Expand selection end right"
          >
            <Text style={[styles.rangeChipText, { color: theme.textPrimary }]}>▶</Text>
          </Pressable>

          <View style={[styles.rangeDivider, { backgroundColor: theme.border }]} />

          <Pressable
            onPress={onSelectSentence}
            hitSlop={4}
            style={({ pressed }) => [
              styles.rangePreset,
              { borderColor: theme.border, backgroundColor: theme.background },
              pressed && styles.pressed,
            ]}
            accessibilityRole="button"
            accessibilityLabel="Select sentence"
          >
            <Text style={[styles.rangePresetText, { color: theme.textSecondary }]}>Sentence</Text>
          </Pressable>
          <Pressable
            onPress={onSelectFull}
            hitSlop={4}
            style={({ pressed }) => [
              styles.rangePreset,
              { borderColor: theme.border, backgroundColor: theme.background },
              pressed && styles.pressed,
            ]}
            accessibilityRole="button"
            accessibilityLabel="Select full passage"
          >
            <Text style={[styles.rangePresetText, { color: theme.textSecondary }]}>Full</Text>
          </Pressable>
        </ScrollView>
      ) : null}

      {/* Color swatches + Fill/Underline toggle */}
      <View style={styles.colorRow}>
        <View style={styles.swatchesGroup}>
          {highlightColorMeta.map((item) => {
            const isActive = activeColor === item.color;
            return (
              <Pressable
                key={item.color}
                onPress={() => onSelectColor(item.color)}
                style={({ pressed }) => [styles.swatchItem, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityState={{ selected: isActive }}
                accessibilityLabel={`Highlight ${item.name} (${item.meaning})`}
              >
                <View
                  style={[
                    styles.swatchCircle,
                    { backgroundColor: item.color },
                    isActive && { borderWidth: 2, borderColor: theme.textPrimary },
                  ]}
                />
                <Text
                  style={[
                    styles.swatchLabel,
                    { color: isActive ? theme.textPrimary : theme.textTertiary },
                  ]}
                  numberOfLines={1}
                >
                  {item.meaning}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <Pressable
          onPress={onToggleStyle}
          style={({ pressed }) => [
            styles.styleToggle,
            {
              borderColor: theme.border,
              backgroundColor: theme.background,
            },
            pressed && styles.pressed,
          ]}
          accessibilityRole="button"
          accessibilityLabel={`Switch highlight style (currently ${activeStyle})`}
        >
          <Text
            style={[
              styles.styleToggleText,
              {
                color: theme.textPrimary,
                textDecorationLine: activeStyle === 'underline' ? 'underline' : 'none',
              },
            ]}
          >
            {activeStyle === 'underline' ? 'U' : 'Fill'}
          </Text>
        </Pressable>
      </View>

      {/* Study Actions Row */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.horizontalScroll}
        contentContainerStyle={styles.actionsRow}
      >
        {!hasExistingHighlight && onQuickHighlight ? (
          <Pressable
            onPress={onQuickHighlight}
            style={({ pressed }) => [
              styles.actionBtn,
              { borderColor: activeColor, backgroundColor: theme.background },
              pressed && styles.pressed,
            ]}
            accessibilityRole="button"
            accessibilityLabel="Quick highlight with last used color"
          >
            <View style={[styles.quickDot, { backgroundColor: activeColor }]} />
            <Text
              style={[styles.actionText, { color: theme.textPrimary }]}
              maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
            >
              Highlight
            </Text>
          </Pressable>
        ) : null}

        <Pressable
          onPress={onAnnotate}
          style={({ pressed }) => [
            styles.actionBtn,
            { borderColor: theme.border, backgroundColor: theme.background },
            pressed && styles.pressed,
          ]}
          accessibilityRole="button"
          accessibilityLabel="Add or edit margin note"
        >
          <NoteIcon size={15} color={theme.accent} />
          <Text
            style={[styles.actionText, { color: theme.textPrimary }]}
            maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
          >
            Note
          </Text>
        </Pressable>

        <Pressable
          onPress={onEchoes}
          style={({ pressed }) => [
            styles.actionBtn,
            { borderColor: theme.accent, backgroundColor: theme.background },
            pressed && styles.pressed,
          ]}
          accessibilityRole="button"
          accessibilityLabel="Find resonant passages and journal echoes"
        >
          <SparklesIcon size={15} color={theme.accent} />
          <Text
            style={[styles.actionText, { color: theme.accent }]}
            maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
          >
            Echoes
          </Text>
        </Pressable>

        {onCompareTranslation ? (
          <Pressable
            onPress={onCompareTranslation}
            style={({ pressed }) => [
              styles.actionBtn,
              { borderColor: theme.border, backgroundColor: theme.background },
              pressed && styles.pressed,
            ]}
            accessibilityRole="button"
            accessibilityLabel={`Compare translation: ${compareLabel}`}
          >
            <Text
              style={[styles.actionText, { color: theme.textPrimary }]}
              maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
            >
              ⇄ {compareLabel}
            </Text>
          </Pressable>
        ) : null}

        <Pressable
          onPress={onSendToJournal}
          style={({ pressed }) => [
            styles.actionBtn,
            { borderColor: theme.border, backgroundColor: theme.background },
            pressed && styles.pressed,
          ]}
          accessibilityRole="button"
          accessibilityLabel="Send passage to Journal"
        >
          <JournalIcon size={15} color={theme.textSecondary} />
          <Text
            style={[styles.actionText, { color: theme.textPrimary }]}
            maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
          >
            {journalSentFeedback ? 'Sent ✓' : 'Journal'}
          </Text>
        </Pressable>

        <Pressable
          onPress={onCopyCitation}
          style={({ pressed }) => [
            styles.actionBtn,
            { borderColor: theme.border, backgroundColor: theme.background },
            pressed && styles.pressed,
          ]}
          accessibilityRole="button"
          accessibilityLabel="Copy quote with citation"
        >
          <CopyIcon size={15} color={theme.textSecondary} />
          <Text
            style={[styles.actionText, { color: theme.textPrimary }]}
            maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
          >
            {copiedFeedback ? 'Copied ✓' : 'Copy'}
          </Text>
        </Pressable>

        {onShareCitation ? (
          <Pressable
            onPress={onShareCitation}
            style={({ pressed }) => [
              styles.actionBtn,
              { borderColor: theme.border, backgroundColor: theme.background },
              pressed && styles.pressed,
            ]}
            accessibilityRole="button"
            accessibilityLabel="Share quote"
          >
            <Text
              style={[styles.actionText, { color: theme.textPrimary }]}
              maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
            >
              ↗ Share
            </Text>
          </Pressable>
        ) : null}

        {hasExistingHighlight && onDeleteHighlight ? (
          <Pressable
            onPress={onDeleteHighlight}
            style={({ pressed }) => [
              styles.actionBtn,
              { borderColor: theme.border, backgroundColor: theme.background },
              pressed && styles.pressed,
            ]}
            accessibilityRole="button"
            accessibilityLabel="Remove highlight"
          >
            <TrashIcon size={15} color={theme.textSecondary} />
            <Text
              style={[styles.actionText, { color: theme.textSecondary }]}
              maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
            >
              Remove
            </Text>
          </Pressable>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  pressed: {
    opacity: 0.6,
  },
  container: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.xs + 2,
    paddingBottom: spacing.sm,
    gap: 8,
  },
  horizontalScroll: {
    flexGrow: 0,
    flexShrink: 0,
  },
  previewRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  previewText: {
    flex: 1,
    minWidth: 0,
    fontFamily: fontFamilies.serifItalic,
    fontStyle: 'italic',
    fontSize: 13.5,
  },
  dismissBtn: {
    flexShrink: 0,
    width: 44,
    height: 44,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rangeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 2,
  },
  rangeLabel: {
    fontFamily: fontFamilies.sansMedium,
    fontSize: 10.5,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  rangeChip: {
    minWidth: 36,
    minHeight: 42,
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: radii.sm,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rangeChipText: {
    fontFamily: fontFamilies.sansMedium,
    fontSize: 12,
  },
  rangeDivider: {
    width: StyleSheet.hairlineWidth,
    height: 18,
    marginHorizontal: 3,
  },
  rangePreset: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    minHeight: 34,
    borderRadius: radii.sm,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rangePresetText: {
    fontFamily: fontFamilies.sansMedium,
    fontSize: 12,
  },
  colorRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  swatchesGroup: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.sm,
  },
  swatchItem: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
  },
  swatchCircle: {
    width: 26,
    height: 26,
    borderRadius: 13,
  },
  swatchLabel: {
    fontFamily: fontFamilies.sans,
    fontSize: 10,
  },
  styleToggle: {
    flexShrink: 0,
    minWidth: 46,
    minHeight: 42,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: radii.sm,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  styleToggleText: {
    fontFamily: fontFamilies.sansSemibold,
    fontSize: 12,
  },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  actionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 42,
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  actionText: {
    fontFamily: fontFamilies.sansMedium,
    fontSize: 12.5,
  },
  quickDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
});
