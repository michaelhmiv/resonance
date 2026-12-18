/**
 * JournalSwitcherSheet — calm BottomSheetModal for switching between and
 * managing Journals (Option A, locked spec §3).
 *
 * Layout & posture:
 *  - Uses the app's real `BottomSheetModal` and `@resonance/theme` tokens only.
 *  - `Main Journal` is pinned first, followed by active user journals ordered
 *    by most-recently-written (`sortJournalsForSwitcher`).
 *  - Each row shows a quiet muted entry count and an accent checkmark on the
 *    active journal. No timestamps, previews, or unread badges.
 *  - Inline `+ New journal` input (just a name — zero organization ceremony).
 *  - Per-journal `···` actions for non-main journals: Rename, Archive, Delete
 *    (non-destructive delete with `"Archive instead"` option when non-empty).
 *  - Collapsible `Archived (N)` disclosure section at the bottom (rendered only
 *    when ≥1 archived journal exists).
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Alert,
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
  type JournalLayoutMode,
  type JournalSegment,
} from '@resonance/core';
import { fontFamilies, radii, spacing, useTheme, type ThemeColors } from '@resonance/theme';
import { BottomSheetModal } from './BottomSheetModal';

export interface JournalSwitcherSheetProps {
  visible: boolean;
  onClose: () => void;
  journals: Journal[];
  segments: JournalSegment[];
  activeJournalId: string;
  onSelectJournal: (journalId: string) => void;
  onCreateJournal: (name: string, layoutMode?: JournalLayoutMode) => Promise<Journal>;
  onRenameJournal: (journalId: string, name: string) => Promise<void>;
  onArchiveJournal: (journalId: string) => Promise<void>;
  onUnarchiveJournal: (journalId: string) => Promise<void>;
  onDeleteJournal: (journalId: string) => Promise<void>;
}

export function JournalSwitcherSheet({
  visible,
  onClose,
  journals,
  segments,
  activeJournalId,
  onSelectJournal,
  onCreateJournal,
  onRenameJournal,
  onArchiveJournal,
  onUnarchiveJournal,
  onDeleteJournal,
}: JournalSwitcherSheetProps): ReactNode {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newLayoutMode, setNewLayoutMode] = useState<JournalLayoutMode>('stream');
  const [submitting, setSubmitting] = useState(false);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');

  const [menuJournalId, setMenuJournalId] = useState<string | null>(null);
  const [archivedExpanded, setArchivedExpanded] = useState(false);

  // Reset transient UI state whenever sheet opens/closes
  useEffect(() => {
    if (!visible) {
      setCreating(false);
      setNewName('');
      setNewLayoutMode('stream');
      setRenamingId(null);
      setRenameText('');
      setMenuJournalId(null);
      setSubmitting(false);
    }
  }, [visible]);

  const { activeJournals, archivedJournals, entryCounts } = useMemo(() => {
    const active = sortJournalsForSwitcher(
      journals.filter((j) => j.is_main || j.id === MAIN_JOURNAL_ID || j.archived_at == null),
      segments
    );
    const archived = sortJournalsForSwitcher(
      journals.filter((j) => !j.is_main && j.id !== MAIN_JOURNAL_ID && j.archived_at != null),
      segments
    );
    const counts = new Map<string, number>();
    for (const j of journals) {
      counts.set(j.id, countJournalEntries(segments, j.id));
    }
    return { activeJournals: active, archivedJournals: archived, entryCounts: counts };
  }, [journals, segments]);

  const handleCreate = useCallback(async () => {
    const trimmed = newName.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    try {
      const created = await onCreateJournal(trimmed, newLayoutMode);
      setNewName('');
      setNewLayoutMode('stream');
      setCreating(false);
      onSelectJournal(created.id);
      onClose();
    } finally {
      setSubmitting(false);
    }
  }, [newName, newLayoutMode, submitting, onCreateJournal, onSelectJournal, onClose]);

  const handleConfirmRename = useCallback(async () => {
    if (!renamingId || submitting) return;
    const trimmed = renameText.trim();
    if (!trimmed) {
      setRenamingId(null);
      return;
    }
    setSubmitting(true);
    try {
      await onRenameJournal(renamingId, trimmed);
      setRenamingId(null);
      setRenameText('');
    } finally {
      setSubmitting(false);
    }
  }, [renamingId, renameText, submitting, onRenameJournal]);

  const handleRequestDelete = useCallback(
    (journal: Journal) => {
      setMenuJournalId(null);
      const count = entryCounts.get(journal.id) ?? 0;
      if (count === 0) {
        Alert.alert(
          `Delete "${journal.name}"?`,
          'This journal has no entries.',
          [
            { text: 'Cancel', style: 'cancel' },
            {
              text: 'Delete',
              style: 'destructive',
              onPress: () => void onDeleteJournal(journal.id),
            },
          ]
        );
        return;
      }

      const entryWord = count === 1 ? 'entry' : 'entries';
      const isAlreadyArchived = journal.archived_at != null;
      const buttons = isAlreadyArchived
        ? [
            { text: 'Cancel', style: 'cancel' as const },
            {
              text: 'Delete & move entries',
              style: 'destructive' as const,
              onPress: () => void onDeleteJournal(journal.id),
            },
          ]
        : [
            { text: 'Cancel', style: 'cancel' as const },
            {
              text: 'Archive instead',
              onPress: () => void onArchiveJournal(journal.id),
            },
            {
              text: 'Delete & move entries',
              style: 'destructive' as const,
              onPress: () => void onDeleteJournal(journal.id),
            },
          ];

      Alert.alert(
        `Delete "${journal.name}"?`,
        `Its ${count} ${entryWord} will move to your Main Journal. Nothing you wrote will be lost.`,
        buttons
      );
    },
    [entryCounts, onArchiveJournal, onDeleteJournal]
  );

  const renderJournalRow = (journal: Journal, isArchivedRow: boolean) => {
    const isMain = journal.is_main || journal.id === MAIN_JOURNAL_ID;
    const isActive = journal.id === activeJournalId;
    const count = entryCounts.get(journal.id) ?? 0;
    const isRenaming = renamingId === journal.id;
    const menuOpen = menuJournalId === journal.id;
    const displayName = isMain ? 'Main Journal' : journal.name;

    if (isRenaming) {
      return (
        <View key={journal.id} style={styles.inlineFormRow}>
          <TextInput
            value={renameText}
            onChangeText={setRenameText}
            placeholder="Journal name"
            placeholderTextColor={colors.placeholder}
            style={styles.inlineInput}
            autoFocus
            maxLength={48}
            returnKeyType="done"
            onSubmitEditing={() => void handleConfirmRename()}
          />
          <Pressable
            onPress={() => void handleConfirmRename()}
            style={({ pressed }) => [styles.inlineSaveBtn, pressed && styles.rowPressed]}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Save journal name"
          >
            <Text style={styles.inlineSaveText}>Save</Text>
          </Pressable>
          <Pressable
            onPress={() => setRenamingId(null)}
            hitSlop={8}
            style={({ pressed }) => [styles.iconCancelBtn, pressed && styles.rowPressed]}
            accessibilityRole="button"
            accessibilityLabel="Cancel rename"
          >
            <Feather name="x" size={17} color={colors.textTertiary} />
          </Pressable>
        </View>
      );
    }

    return (
      <View key={journal.id} style={styles.rowContainer}>
        <Pressable
          onPress={() => {
            setMenuJournalId(null);
            onSelectJournal(journal.id);
            onClose();
          }}
          style={({ pressed }) => [
            styles.journalRow,
            isActive && styles.journalRowActive,
            pressed && styles.rowPressed,
          ]}
          accessibilityRole="button"
          accessibilityLabel={`${displayName}, ${count} ${count === 1 ? 'entry' : 'entries'}`}
          accessibilityState={{ selected: isActive }}
        >
          <View style={styles.rowLeft}>
            <View style={styles.checkSlot}>
              {isActive ? (
                <Feather name="check" size={16} color={colors.accent} />
              ) : null}
            </View>
            <Text
              style={[
                styles.journalName,
                isActive && styles.journalNameActive,
                isArchivedRow && styles.journalNameArchived,
              ]}
              numberOfLines={1}
            >
              {displayName}
            </Text>
            {!isMain && getJournalLayoutMode(journal) === 'binder' ? (
              <View style={styles.binderBadge}>
                <Text style={styles.binderBadgeText}>Binder</Text>
              </View>
            ) : null}
          </View>

          <View style={styles.rowRight}>
            <Text style={styles.countText}>{count}</Text>
            {!isMain ? (
              <Pressable
                onPress={(e) => {
                  e.stopPropagation();
                  setMenuJournalId((cur) => (cur === journal.id ? null : journal.id));
                }}
                hitSlop={8}
                style={({ pressed }) => [
                  styles.moreBtn,
                  menuOpen && styles.moreBtnOpen,
                  pressed && styles.rowPressed,
                ]}
                accessibilityRole="button"
                accessibilityLabel={`Actions for ${displayName}`}
              >
                <Feather
                  name="more-horizontal"
                  size={18}
                  color={menuOpen ? colors.accent : colors.textTertiary}
                />
              </Pressable>
            ) : (
              <View style={styles.moreBtnSpacer} />
            )}
          </View>
        </Pressable>

        {menuOpen && !isMain ? (
          <View style={styles.actionTray}>
            <Pressable
              onPress={() => {
                setMenuJournalId(null);
                setRenamingId(journal.id);
                setRenameText(journal.name);
              }}
              style={({ pressed }) => [styles.trayBtn, pressed && styles.rowPressed]}
              accessibilityRole="button"
              accessibilityLabel={`Rename ${displayName}`}
            >
              <Feather name="edit-2" size={14} color={colors.textSecondary} />
              <Text style={styles.trayBtnText}>Rename</Text>
            </Pressable>

            <Pressable
              onPress={() => {
                setMenuJournalId(null);
                if (isArchivedRow) {
                  void onUnarchiveJournal(journal.id);
                } else {
                  void onArchiveJournal(journal.id);
                }
              }}
              style={({ pressed }) => [styles.trayBtn, pressed && styles.rowPressed]}
              accessibilityRole="button"
              accessibilityLabel={`${isArchivedRow ? 'Unarchive' : 'Archive'} ${displayName}`}
            >
              <Feather
                name={isArchivedRow ? 'rotate-ccw' : 'archive'}
                size={14}
                color={colors.textSecondary}
              />
              <Text style={styles.trayBtnText}>
                {isArchivedRow ? 'Unarchive' : 'Archive'}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => handleRequestDelete(journal)}
              style={({ pressed }) => [styles.trayBtn, pressed && styles.rowPressed]}
              accessibilityRole="button"
              accessibilityLabel={`Delete ${displayName}`}
            >
              <Feather name="trash-2" size={14} color={colors.danger} />
              <Text style={[styles.trayBtnText, { color: colors.danger }]}>Delete</Text>
            </Pressable>
          </View>
        ) : null}
      </View>
    );
  };

  return (
    <BottomSheetModal
      visible={visible}
      onClose={onClose}
      height={undefined}
      maxHeight="82%"
      header={
        <View style={styles.header}>
          <Text style={styles.headerTitle}>Journals</Text>
          <Pressable
            onPress={onClose}
            hitSlop={10}
            style={({ pressed }) => [styles.closeBtn, pressed && styles.rowPressed]}
            accessibilityRole="button"
            accessibilityLabel="Close journals"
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
        <View style={styles.listCard}>
          {activeJournals.map((j, idx) => (
            <View key={j.id}>
              {idx > 0 ? <View style={styles.rowDivider} /> : null}
              {renderJournalRow(j, false)}
            </View>
          ))}
        </View>

        {/* ── Inline + New journal ─────────────────────────────────────── */}
        {creating ? (
          <View style={styles.newJournalCardWrap}>
            <View style={styles.newJournalCard}>
              <TextInput
                value={newName}
                onChangeText={setNewName}
                placeholder="Journal name…"
                placeholderTextColor={colors.placeholder}
                style={styles.inlineInput}
                autoFocus
                maxLength={48}
                returnKeyType="done"
                onSubmitEditing={() => void handleCreate()}
              />
              <Pressable
                onPress={() => void handleCreate()}
                disabled={!newName.trim() || submitting}
                style={({ pressed }) => [
                  styles.inlineSaveBtn,
                  (!newName.trim() || submitting) && styles.inlineSaveBtnDisabled,
                  pressed && styles.rowPressed,
                ]}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="Create journal"
              >
                <Text style={styles.inlineSaveText}>Create</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  setCreating(false);
                  setNewName('');
                  setNewLayoutMode('stream');
                }}
                hitSlop={8}
                style={({ pressed }) => [styles.iconCancelBtn, pressed && styles.rowPressed]}
                accessibilityRole="button"
                accessibilityLabel="Cancel new journal"
              >
                <Feather name="x" size={17} color={colors.textTertiary} />
              </Pressable>
            </View>
            <View style={styles.layoutToggleRow}>
              <Pressable
                onPress={() => setNewLayoutMode('stream')}
                style={[
                  styles.layoutToggleOption,
                  newLayoutMode === 'stream' && styles.layoutToggleOptionActive,
                ]}
                accessibilityRole="radio"
                accessibilityState={{ selected: newLayoutMode === 'stream' }}
              >
                <Text
                  style={[
                    styles.layoutToggleText,
                    newLayoutMode === 'stream' && styles.layoutToggleTextActive,
                  ]}
                >
                  Daily Stream
                </Text>
              </Pressable>
              <Pressable
                onPress={() => setNewLayoutMode('binder')}
                style={[
                  styles.layoutToggleOption,
                  newLayoutMode === 'binder' && styles.layoutToggleOptionActive,
                ]}
                accessibilityRole="radio"
                accessibilityState={{ selected: newLayoutMode === 'binder' }}
              >
                <Text
                  style={[
                    styles.layoutToggleText,
                    newLayoutMode === 'binder' && styles.layoutToggleTextActive,
                  ]}
                >
                  Quiet Binder
                </Text>
              </Pressable>
            </View>
          </View>
        ) : (
          <Pressable
            onPress={() => {
              setMenuJournalId(null);
              setCreating(true);
            }}
            style={({ pressed }) => [styles.newJournalBtn, pressed && styles.rowPressed]}
            accessibilityRole="button"
            accessibilityLabel="New journal"
          >
            <Feather name="plus" size={16} color={colors.accent} />
            <Text style={styles.newJournalText}>New journal</Text>
          </Pressable>
        )}

        {/* ── Collapsible Archived (N) section ─────────────────────────── */}
        {archivedJournals.length > 0 ? (
          <View style={styles.archivedSection}>
            <Pressable
              onPress={() => setArchivedExpanded((v) => !v)}
              style={({ pressed }) => [styles.archivedHeader, pressed && styles.rowPressed]}
              accessibilityRole="button"
              accessibilityLabel={`Archived journals, ${archivedJournals.length}`}
            >
              <Feather
                name={archivedExpanded ? 'chevron-down' : 'chevron-right'}
                size={15}
                color={colors.textTertiary}
              />
              <Text style={styles.archivedHeaderText}>
                Archived ({archivedJournals.length})
              </Text>
            </Pressable>

            {archivedExpanded ? (
              <View style={styles.listCard}>
                {archivedJournals.map((j, idx) => (
                  <View key={j.id}>
                    {idx > 0 ? <View style={styles.rowDivider} /> : null}
                    {renderJournalRow(j, true)}
                  </View>
                ))}
              </View>
            ) : null}
          </View>
        ) : null}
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
      fontSize: 22,
      color: colors.textPrimary,
      letterSpacing: 0.3,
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
    rowContainer: {
      backgroundColor: colors.surface,
    },
    rowDivider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: colors.border,
      marginLeft: spacing.lg,
    },
    journalRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      minHeight: 48,
      paddingVertical: 10,
      paddingLeft: spacing.md,
      paddingRight: spacing.sm,
    },
    journalRowActive: {
      backgroundColor: colors.accentSoft,
    },
    rowPressed: {
      opacity: 0.72,
    },
    rowLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      flex: 1,
      minWidth: 0,
      gap: spacing.sm,
      paddingRight: spacing.sm,
    },
    checkSlot: {
      width: 18,
      alignItems: 'center',
      justifyContent: 'center',
    },
    journalName: {
      fontFamily: fontFamilies.sans,
      fontSize: 15.5,
      color: colors.textPrimary,
      flexShrink: 1,
    },
    journalNameActive: {
      fontFamily: fontFamilies.sansMedium,
      color: colors.accent,
    },
    journalNameArchived: {
      color: colors.textSecondary,
    },
    rowRight: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
    },
    countText: {
      fontFamily: fontFamilies.sans,
      fontSize: 13,
      color: colors.textTertiary,
      minWidth: 20,
      textAlign: 'right',
    },
    moreBtn: {
      width: 36,
      height: 36,
      borderRadius: 18,
      alignItems: 'center',
      justifyContent: 'center',
    },
    moreBtnOpen: {
      backgroundColor: colors.accentSoft,
    },
    moreBtnSpacer: {
      width: 36,
    },
    actionTray: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: spacing.xs + 2,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
      backgroundColor: colors.background,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    trayBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      minHeight: 38,
      paddingVertical: 6,
      paddingHorizontal: 8,
      borderRadius: radii.sm,
    },
    trayBtnText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13,
      color: colors.textSecondary,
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
      letterSpacing: 0.2,
    },
    newJournalCardWrap: {
      borderRadius: radii.md,
      borderWidth: 1,
      borderColor: colors.accentMuted,
      backgroundColor: colors.surface,
      overflow: 'hidden',
    },
    newJournalCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingVertical: 8,
      paddingHorizontal: spacing.md,
    },
    layoutToggleRow: {
      flexDirection: 'row',
      gap: 6,
      paddingHorizontal: spacing.sm,
      paddingBottom: spacing.sm,
      paddingTop: 2,
    },
    layoutToggleOption: {
      flex: 1,
      paddingVertical: 6,
      borderRadius: radii.sm,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    layoutToggleOptionActive: {
      backgroundColor: colors.accent,
      borderColor: colors.accent,
    },
    layoutToggleText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12.5,
      color: colors.textSecondary,
    },
    layoutToggleTextActive: {
      color: colors.surface,
    },
    inlineFormRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingVertical: 8,
      paddingHorizontal: spacing.md,
      backgroundColor: colors.background,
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
    archivedSection: {
      gap: spacing.xs,
      marginTop: spacing.xs,
    },
    archivedHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      minHeight: 36,
      paddingVertical: spacing.xs,
      paddingHorizontal: 2,
    },
    archivedHeaderText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13,
      color: colors.textTertiary,
    },
  });
}
