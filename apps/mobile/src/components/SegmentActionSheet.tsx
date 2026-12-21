/**
 * SegmentActionSheet — calm long-press action menu for journal text segments
 * (#14, #16, #35, #36, #47, #48, #49) plus an inline "Move to date" picker.
 */

import { useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { toParentDate, type JournalSegment } from '@resonance/core';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  radii,
  spacing,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';
import { hapticSelection } from '@resonance/ui';
import { BottomSheetModal } from './BottomSheetModal';

export interface SegmentActionSheetProps {
  visible: boolean;
  segment: JournalSegment | null;
  isBinderPage: boolean;
  initialMode?: 'actions' | 'date';
  onClose: () => void;
  onCopy: (seg: JournalSegment) => void;
  onShare: (seg: JournalSegment) => void;
  onToggleStar: (seg: JournalSegment) => void;
  onFindEchoes: (seg: JournalSegment) => void;
  onMoveToDate: (seg: JournalSegment, isoDate: string) => void;
  onMoveToJournal: (seg: JournalSegment) => void;
  onSplit: (seg: JournalSegment) => void;
  onDuplicate: (seg: JournalSegment) => void;
  onExport: (seg: JournalSegment) => void;
  onSelectMultiple: (seg: JournalSegment) => void;
  onDelete: (seg: JournalSegment) => void;
}

function shiftDateIso(daysDelta: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() + daysDelta);
  return toParentDate(dt);
}

const stylesCache = new WeakMap<ThemeColors, ReturnType<typeof createStyles>>();
function getStyles(colors: ThemeColors) {
  let cached = stylesCache.get(colors);
  if (!cached) {
    cached = createStyles(colors);
    stylesCache.set(colors, cached);
  }
  return cached;
}

export function SegmentActionSheet(props: SegmentActionSheetProps): ReactNode {
  if (!props.visible || !props.segment) return null;
  return <SegmentActionSheetInner {...props} segment={props.segment} />;
}

function SegmentActionSheetInner({
  visible,
  segment,
  isBinderPage,
  initialMode = 'actions',
  onClose,
  onCopy,
  onShare,
  onToggleStar,
  onFindEchoes,
  onMoveToDate,
  onMoveToJournal,
  onSplit,
  onDuplicate,
  onExport,
  onSelectMultiple,
  onDelete,
}: SegmentActionSheetProps & { segment: JournalSegment }): ReactNode {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const [mode, setMode] = useState<'actions' | 'date'>(initialMode);
  const [customDate, setCustomDate] = useState(segment.parent_date ?? toParentDate());

  const txt = (segment.text ?? '').trim();
  const canSplit = txt.includes('\n') || txt.length > 40;

  const runAndClose = (fn: () => void) => {
    hapticSelection();
    onClose();
    fn();
  };

  const applyDate = (iso: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso.trim())) return;
    hapticSelection();
    onClose();
    onMoveToDate(segment, iso.trim());
  };

  const ActionRow = ({
    icon,
    label,
    danger = false,
    onPress,
  }: {
    icon: keyof typeof Feather.glyphMap;
    label: string;
    danger?: boolean;
    onPress: () => void;
  }) => (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.actionRow, pressed && styles.pressed]}
      accessibilityRole="button"
    >
      <Feather name={icon} size={17} color={danger ? colors.danger : colors.textSecondary} />
      <Text
        style={[styles.actionLabel, danger && styles.dangerLabel]}
        maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
      >
        {label}
      </Text>
    </Pressable>
  );

  return (
    <BottomSheetModal
      visible={visible}
      onClose={onClose}
      height={undefined}
      maxHeight="78%"
      header={
        <View style={styles.header}>
          <Text style={styles.title} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
            {mode === 'date' ? 'Move to date' : 'Entry actions'}
          </Text>
          <Pressable
            onPress={mode === 'date' && initialMode !== 'date' ? () => setMode('actions') : onClose}
            hitSlop={10}
            style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
            accessibilityRole="button"
          >
            <Feather
              name={mode === 'date' && initialMode !== 'date' ? 'chevron-left' : 'x'}
              size={20}
              color={colors.textSecondary}
            />
          </Pressable>
        </View>
      }
    >
      <ScrollView
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.body}
      >
        {mode === 'date' ? (
          <View style={styles.dateWrap}>
            {[
              { label: 'Today', iso: shiftDateIso(0) },
              { label: 'Yesterday', iso: shiftDateIso(-1) },
              { label: '2 days ago', iso: shiftDateIso(-2) },
              { label: '3 days ago', iso: shiftDateIso(-3) },
            ].map((opt) => (
              <Pressable
                key={opt.iso}
                onPress={() => applyDate(opt.iso)}
                style={({ pressed }) => [styles.datePreset, pressed && styles.pressed]}
                accessibilityRole="button"
              >
                <Text style={styles.datePresetLabel}>{opt.label}</Text>
                <Text style={styles.datePresetIso}>{opt.iso}</Text>
              </Pressable>
            ))}

            <View style={styles.customDateRow}>
              <TextInput
                value={customDate}
                onChangeText={setCustomDate}
                placeholder="YYYY-MM-DD"
                placeholderTextColor={colors.placeholder}
                style={styles.dateInput}
                autoCapitalize="none"
                returnKeyType="done"
                onSubmitEditing={() => applyDate(customDate)}
              />
              <Pressable
                onPress={() => applyDate(customDate)}
                disabled={!/^\d{4}-\d{2}-\d{2}$/.test(customDate.trim())}
                style={({ pressed }) => [
                  styles.dateApplyBtn,
                  !/^\d{4}-\d{2}-\d{2}$/.test(customDate.trim()) && styles.disabled,
                  pressed && styles.pressed,
                ]}
                accessibilityRole="button"
              >
                <Text style={styles.dateApplyText}>Move</Text>
              </Pressable>
            </View>
          </View>
        ) : (
          <View style={styles.list}>
            <ActionRow icon="copy" label="Copy" onPress={() => runAndClose(() => onCopy(segment))} />
            <ActionRow icon="share" label="Share" onPress={() => runAndClose(() => onShare(segment))} />
            <ActionRow
              icon="star"
              label={segment.starred ? 'Remove star' : 'Star entry'}
              onPress={() => runAndClose(() => onToggleStar(segment))}
            />
            {txt.length >= 12 ? (
              <ActionRow
                icon="compass"
                label="Find Echoes"
                onPress={() => runAndClose(() => onFindEchoes(segment))}
              />
            ) : null}
            <View style={styles.divider} />
            {!isBinderPage ? (
              <ActionRow
                icon="calendar"
                label="Move to another date…"
                onPress={() => setMode('date')}
              />
            ) : null}
            <ActionRow
              icon="corner-up-right"
              label="Move to journal…"
              onPress={() => runAndClose(() => onMoveToJournal(segment))}
            />
            {canSplit ? (
              <ActionRow
                icon="scissors"
                label="Split entry"
                onPress={() => runAndClose(() => onSplit(segment))}
              />
            ) : null}
            <ActionRow
              icon="layers"
              label="Duplicate"
              onPress={() => runAndClose(() => onDuplicate(segment))}
            />
            <ActionRow
              icon="download"
              label="Export (MD / PDF / Card)…"
              onPress={() => runAndClose(() => onExport(segment))}
            />
            <ActionRow
              icon="check-square"
              label="Select multiple"
              onPress={() => runAndClose(() => onSelectMultiple(segment))}
            />
            <View style={styles.divider} />
            <ActionRow
              icon="trash-2"
              label="Move to Recently Deleted"
              danger
              onPress={() => runAndClose(() => onDelete(segment))}
            />
          </View>
        )}
      </ScrollView>
    </BottomSheetModal>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingBottom: spacing.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    title: {
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 20,
      color: colors.textPrimary,
    },
    closeBtn: {
      width: 44,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
    },
    body: {
      paddingVertical: spacing.sm,
    },
    list: {
      gap: 2,
    },
    actionRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      minHeight: 46,
      paddingHorizontal: spacing.xs,
      borderRadius: radii.sm,
    },
    actionLabel: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 15,
      color: colors.textPrimary,
    },
    dangerLabel: {
      color: colors.danger,
    },
    divider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: colors.border,
      marginVertical: 6,
    },
    dateWrap: {
      gap: spacing.xs + 2,
      paddingVertical: spacing.xs,
    },
    datePreset: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      minHeight: 46,
      paddingHorizontal: spacing.md,
      borderRadius: radii.md,
      backgroundColor: colors.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    datePresetLabel: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 15,
      color: colors.textPrimary,
    },
    datePresetIso: {
      fontFamily: fontFamilies.sans,
      fontSize: 13,
      color: colors.textTertiary,
      fontVariant: ['tabular-nums'],
    },
    customDateRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      marginTop: spacing.xs,
    },
    dateInput: {
      flex: 1,
      minHeight: 44,
      paddingHorizontal: spacing.md,
      borderRadius: radii.md,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      fontFamily: fontFamilies.sans,
      fontSize: 14.5,
      color: colors.textPrimary,
    },
    dateApplyBtn: {
      minHeight: 44,
      paddingHorizontal: spacing.lg,
      borderRadius: radii.md,
      backgroundColor: colors.accent,
      justifyContent: 'center',
    },
    dateApplyText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 14,
      color: colors.surface,
    },
    disabled: {
      opacity: 0.45,
    },
    pressed: {
      opacity: 0.65,
    },
  });
}
