/**
 * JournalSelectionBar — memoized horizontal action bar shown only when one or
 * more segments are selected in JournalScreen.
 */

import { memo, type ReactNode } from 'react';
import { Pressable, ScrollView, Text } from 'react-native';
import { Feather } from '@expo/vector-icons';
import type { ThemeColors } from '@resonance/theme';
import type { JournalStyles } from '../screens/journal/journalScreenStyles';

export interface JournalSelectionBarProps {
  isBinderJournal: boolean;
  canMergeSelected: boolean;
  colors: ThemeColors;
  styles: JournalStyles;
  onMove: () => void;
  onChangeDate: () => void;
  onMerge: () => void;
  onStar: () => void;
  onCopy: () => void;
  onDelete: () => void;
}

export const JournalSelectionBar = memo(function JournalSelectionBar({
  isBinderJournal,
  canMergeSelected,
  colors,
  styles,
  onMove,
  onChangeDate,
  onMerge,
  onStar,
  onCopy,
  onDelete,
}: JournalSelectionBarProps): ReactNode {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.selectionBar}
    >
      <Pressable
        onPress={onMove}
        style={({ pressed }) => [styles.moveActionBtn, pressed && { opacity: 0.8 }]}
        accessibilityRole="button"
      >
        <Feather name="corner-up-right" size={14} color={colors.surface} />
        <Text style={styles.moveActionText}>Move</Text>
      </Pressable>
      {!isBinderJournal ? (
        <Pressable
          onPress={onChangeDate}
          style={({ pressed }) => [styles.selSecondaryBtn, pressed && styles.pressed]}
          accessibilityRole="button"
        >
          <Feather name="calendar" size={14} color={colors.textPrimary} />
          <Text style={styles.selSecondaryText}>Date</Text>
        </Pressable>
      ) : null}
      {canMergeSelected ? (
        <Pressable
          onPress={onMerge}
          style={({ pressed }) => [styles.selSecondaryBtn, pressed && styles.pressed]}
          accessibilityRole="button"
        >
          <Feather name="git-merge" size={14} color={colors.textPrimary} />
          <Text style={styles.selSecondaryText}>Merge</Text>
        </Pressable>
      ) : null}
      <Pressable
        onPress={onStar}
        style={({ pressed }) => [styles.selSecondaryBtn, pressed && styles.pressed]}
        accessibilityRole="button"
      >
        <Feather name="star" size={14} color={colors.textPrimary} />
        <Text style={styles.selSecondaryText}>Star</Text>
      </Pressable>
      <Pressable
        onPress={onCopy}
        style={({ pressed }) => [styles.selSecondaryBtn, pressed && styles.pressed]}
        accessibilityRole="button"
      >
        <Feather name="copy" size={14} color={colors.textPrimary} />
        <Text style={styles.selSecondaryText}>Copy</Text>
      </Pressable>
      <Pressable
        onPress={onDelete}
        style={({ pressed }) => [styles.deleteActionBtn, pressed && { opacity: 0.72 }]}
        accessibilityRole="button"
      >
        <Feather name="trash-2" size={14} color={colors.danger} />
        <Text style={styles.deleteActionText}>Delete</Text>
      </Pressable>
    </ScrollView>
  );
});
