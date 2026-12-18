/**
 * MoveToJournalSheet — compact BottomSheetModal destination picker for single
 * and bulk entry moves (locked spec §3 Req 1 & Req 6).
 *
 * Lists active journals (excluding the current journal if all selected entries
 * belong to it) plus an inline `+ New journal…` row so users can create a
 * destination and move in one smooth flow.
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import {
  MAIN_JOURNAL_ID,
  countJournalEntries,
  getJournalLayoutMode,
  sortJournalsForSwitcher,
  type Journal,
  type JournalSegment,
} from '@resonance/core';
import { fontFamilies, radii, spacing, useTheme, type ThemeColors } from '@resonance/theme';
import { BottomSheetModal } from './BottomSheetModal';

export interface MoveToJournalSheetProps {
  visible: boolean;
  onClose: () => void;
  selectedCount: number;
  titleOverride?: string;
  subtitleOverride?: string;
  journals: Journal[];
  segments: JournalSegment[];
  /** Excluded from destinations (typically the currently viewed journal). */
  excludeJournalId: string | null;
  onPickDestination: (targetJournalId: string) => void;
  onCreateAndMove: (name: string) => Promise<void>;
}

export function MoveToJournalSheet({
  visible,
  onClose,
  selectedCount,
  titleOverride,
  subtitleOverride,
  journals,
  segments,
  excludeJournalId,
  onPickDestination,
  onCreateAndMove,
}: MoveToJournalSheetProps): ReactNode {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!visible) {
      setCreating(false);
      setNewName('');
      setSubmitting(false);
    }
  }, [visible]);

  const { destinations, counts } = useMemo(() => {
    const active = sortJournalsForSwitcher(
      journals.filter(
        (j) =>
          (j.is_main || j.id === MAIN_JOURNAL_ID || j.archived_at == null) &&
          j.id !== excludeJournalId
      ),
      segments
    );
    const map = new Map<string, number>();
    for (const j of active) {
      map.set(j.id, countJournalEntries(segments, j.id));
    }
    return { destinations: active, counts: map };
  }, [journals, segments, excludeJournalId]);

  const handleCreateAndMove = useCallback(async () => {
    const trimmed = newName.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    try {
      await onCreateAndMove(trimmed);
      setNewName('');
      setCreating(false);
      onClose();
    } finally {
      setSubmitting(false);
    }
  }, [newName, submitting, onCreateAndMove, onClose]);

  const entryLabel = selectedCount === 1 ? '1 entry' : `${selectedCount} entries`;

  return (
    <BottomSheetModal
      visible={visible}
      onClose={onClose}
      height={undefined}
      maxHeight="72%"
      header={
        <View style={styles.header}>
          <View style={{ flex: 1, minWidth: 0, marginRight: spacing.sm }}>
            <Text style={styles.headerTitle}>{titleOverride ?? 'Move to journal…'}</Text>
            <Text style={styles.headerSubtitle}>{subtitleOverride ?? entryLabel}</Text>
          </View>
          <Pressable
            onPress={onClose}
            hitSlop={10}
            style={({ pressed }) => [styles.closeBtn, pressed && styles.rowPressed]}
            accessibilityRole="button"
            accessibilityLabel="Cancel move"
          >
            <Feather name="x" size={20} color={colors.textSecondary} />
          </Pressable>
        </View>
      }
    >
      <ScrollView
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.scrollContent}
      >
        {destinations.length > 0 ? (
          <View style={styles.listCard}>
            {destinations.map((j, idx) => {
              const isMain = j.is_main || j.id === MAIN_JOURNAL_ID;
              const displayName = isMain ? 'Main Journal' : j.name;
              const count = counts.get(j.id) ?? 0;
              return (
                <View key={j.id}>
                  {idx > 0 ? <View style={styles.rowDivider} /> : null}
                  <Pressable
                    onPress={() => {
                      onPickDestination(j.id);
                      onClose();
                    }}
                    style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
                    accessibilityRole="button"
                    accessibilityLabel={`Move to ${displayName}`}
                  >
                    <View style={styles.rowNameWrap}>
                      <Text style={styles.rowName} numberOfLines={1}>
                        {displayName}
                      </Text>
                      {!isMain && getJournalLayoutMode(j) === 'binder' ? (
                        <View style={styles.binderBadge}>
                          <Text style={styles.binderBadgeText}>Binder</Text>
                        </View>
                      ) : null}
                    </View>
                    <Text style={styles.rowCount}>{count}</Text>
                  </Pressable>
                </View>
              );
            })}
          </View>
        ) : (
          <Text style={styles.emptyHint}>
            Create a new journal below to move {entryLabel} into it.
          </Text>
        )}

        {creating ? (
          <View style={styles.newJournalCard}>
            <TextInput
              value={newName}
              onChangeText={setNewName}
              placeholder="New journal name…"
              placeholderTextColor={colors.placeholder}
              style={styles.inlineInput}
              autoFocus
              maxLength={48}
              returnKeyType="done"
              onSubmitEditing={() => void handleCreateAndMove()}
            />
            <Pressable
              onPress={() => void handleCreateAndMove()}
              disabled={!newName.trim() || submitting}
              style={({ pressed }) => [
                styles.inlineSaveBtn,
                (!newName.trim() || submitting) && styles.inlineSaveBtnDisabled,
                pressed && styles.rowPressed,
              ]}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Create journal and move"
            >
              <Text style={styles.inlineSaveText}>Move</Text>
            </Pressable>
            <Pressable
              onPress={() => {
                setCreating(false);
                setNewName('');
              }}
              hitSlop={8}
              style={({ pressed }) => [styles.iconCancelBtn, pressed && styles.rowPressed]}
              accessibilityRole="button"
              accessibilityLabel="Cancel new journal"
            >
              <Feather name="x" size={17} color={colors.textTertiary} />
            </Pressable>
          </View>
        ) : (
          <Pressable
            onPress={() => setCreating(true)}
            style={({ pressed }) => [styles.newJournalBtn, pressed && styles.rowPressed]}
            accessibilityRole="button"
            accessibilityLabel="New journal"
          >
            <Feather name="plus" size={16} color={colors.accent} />
            <Text style={styles.newJournalText}>New journal…</Text>
          </Pressable>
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
    headerTitle: {
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 21,
      color: colors.textPrimary,
      letterSpacing: 0.2,
    },
    headerSubtitle: {
      fontFamily: fontFamilies.sans,
      fontSize: 12.5,
      color: colors.textTertiary,
      marginTop: 2,
    },
    closeBtn: {
      width: 40,
      height: 40,
      borderRadius: 20,
      alignItems: 'center',
      justifyContent: 'center',
    },
    scrollContent: {
      paddingTop: spacing.md,
      paddingBottom: spacing.lg,
      gap: spacing.md,
    },
    listCard: {
      backgroundColor: colors.surface,
      borderRadius: radii.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      overflow: 'hidden',
    },
    rowDivider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: colors.border,
      marginLeft: spacing.md,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      minHeight: 48,
      paddingVertical: 13,
      paddingHorizontal: spacing.md,
    },
    rowPressed: {
      opacity: 0.72,
    },
    rowNameWrap: {
      flex: 1,
      minWidth: 0,
      flexDirection: 'row',
      alignItems: 'center',
      paddingRight: spacing.sm,
    },
    rowName: {
      fontFamily: fontFamilies.sans,
      fontSize: 15.5,
      color: colors.textPrimary,
      flexShrink: 1,
    },
    binderBadge: {
      marginLeft: 6,
      paddingHorizontal: 6,
      paddingVertical: 1.5,
      borderRadius: radii.pill,
      backgroundColor: colors.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    binderBadgeText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 10.5,
      color: colors.textTertiary,
    },
    rowCount: {
      fontFamily: fontFamilies.sans,
      fontSize: 13,
      color: colors.textTertiary,
    },
    emptyHint: {
      fontFamily: fontFamilies.sans,
      fontSize: 13.5,
      color: colors.textSecondary,
      textAlign: 'center',
      paddingVertical: spacing.sm,
    },
    newJournalBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      minHeight: 46,
      paddingVertical: 12,
      paddingHorizontal: spacing.md,
      borderRadius: radii.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    newJournalText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 14.5,
      color: colors.accent,
    },
    newJournalCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingVertical: 8,
      paddingHorizontal: spacing.md,
      borderRadius: radii.md,
      borderWidth: 1,
      borderColor: colors.accentMuted,
      backgroundColor: colors.surface,
    },
    inlineInput: {
      flex: 1,
      fontFamily: fontFamilies.sans,
      fontSize: 15,
      color: colors.textPrimary,
      paddingVertical: 4,
      paddingHorizontal: 0,
    },
    inlineSaveBtn: {
      minHeight: 34,
      paddingHorizontal: 14,
      paddingVertical: 6,
      borderRadius: radii.sm,
      backgroundColor: colors.accent,
      justifyContent: 'center',
    },
    inlineSaveBtnDisabled: {
      opacity: 0.45,
    },
    inlineSaveText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13,
      color: colors.surface,
    },
    iconCancelBtn: {
      width: 34,
      height: 34,
      alignItems: 'center',
      justifyContent: 'center',
    },
  });
}
