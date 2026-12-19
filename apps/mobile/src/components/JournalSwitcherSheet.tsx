/**
 * JournalSwitcherSheet — calm BottomSheetModal for switching between and
 * managing Journals (Option A, locked spec §3).
 *
 * Layout & posture:
 *  - Unmounts completely when `visible={false}` so closed sheets never recompute
 *    journal counts or sorting while typing.
 *  - Uses the app's real `BottomSheetModal` and `@resonance/theme` tokens only.
 *  - `Main Journal` is pinned first, followed by active user journals ordered
 *    by most-recently-written (`sortJournalsForSwitcher`).
 *  - Each row shows a quiet muted entry count and an accent checkmark on the
 *    active journal. No timestamps, previews, or unread badges.
 *  - Inline `+ New journal` input with Daily Stream / Quiet Binder toggle,
 *    auto-scroll into view above the keyboard, loading indicator, and inline
 *    error reporting.
 *  - Per-journal `···` actions for non-main journals: Rename, Archive, Delete
 *    (non-destructive delete with `"Archive instead"` option when non-empty).
 *  - Collapsible `Archived (N)` disclosure section at the bottom (rendered only
 *    when ≥1 archived journal exists).
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Alert,
  InteractionManager,
  Keyboard,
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

const stylesCache = new WeakMap<ThemeColors, ReturnType<typeof createStyles>>();
function getStyles(colors: ThemeColors) {
  let cached = stylesCache.get(colors);
  if (!cached) {
    cached = createStyles(colors);
    stylesCache.set(colors, cached);
  }
  return cached;
}

export function JournalSwitcherSheet(props: JournalSwitcherSheetProps): ReactNode {
  if (!props.visible) return null;
  return <JournalSwitcherSheetInner {...props} />;
}

function JournalSwitcherSheetInner({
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
  const styles = getStyles(colors);
  const scrollRef = useRef<ScrollView>(null);

  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newLayoutMode, setNewLayoutMode] = useState<JournalLayoutMode>('stream');
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');

  const [menuJournalId, setMenuJournalId] = useState<string | null>(null);
  const [archivedExpanded, setArchivedExpanded] = useState(false);

  // Keep the inline "+ New journal" form + Create button scrolled above the keyboard
  useEffect(() => {
    if (!creating) return;
    const scrollToBottom = () => {
      scrollRef.current?.scrollToEnd({ animated: true });
    };
    const t1 = setTimeout(scrollToBottom, 60);
    const t2 = setTimeout(scrollToBottom, 260);
    const kbSub = Keyboard.addListener('keyboardDidShow', scrollToBottom);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      kbSub.remove();
    };
  }, [creating]);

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
    setErrorText(null);
    try {
      const created = await onCreateJournal(trimmed, newLayoutMode);
      setNewName('');
      setNewLayoutMode('stream');
      setCreating(false);
      Keyboard.dismiss();
      onClose();
      // Defer switching until the modal teardown completes so Android doesn't
      // swallow the new journal's initial TextInput.focus().
      InteractionManager.runAfterInteractions(() => {
        onSelectJournal(created.id);
      });
    } catch (err) {
      setErrorText(
        err instanceof Error ? err.message : 'Could not create journal. Please try again.'
      );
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
    setErrorText(null);
    try {
      await onRenameJournal(renamingId, trimmed);
      setRenamingId(null);
      setRenameText('');
    } catch (err) {
      setErrorText(
        err instanceof Error ? err.message : 'Could not rename journal. Please try again.'
      );
    } finally {
      setSubmitting(false);
    }
  }, [renamingId, renameText, submitting, onRenameJournal]);

  const handleRequestDelete = useCallback(
    (journal: Journal) => {
      setMenuJournalId(null);
      const runDelete = () => {
        setErrorText(null);
        void onDeleteJournal(journal.id).catch((err) => {
          setErrorText(
            err instanceof Error ? err.message : 'Could not delete journal. Please try again.'
          );
        });
      };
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
              onPress: runDelete,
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
              onPress: runDelete,
            },
          ]
        : [
            { text: 'Cancel', style: 'cancel' as const },
            {
              text: 'Archive instead',
              onPress: () => {
                setErrorText(null);
                void onArchiveJournal(journal.id).catch((err) => {
                  setErrorText(
                    err instanceof Error ? err.message : 'Could not archive journal.'
                  );
                });
              },
            },
            {
              text: 'Delete & move entries',
              style: 'destructive' as const,
              onPress: runDelete,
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
            onChangeText={(txt) => {
              setRenameText(txt);
              if (errorText) setErrorText(null);
            }}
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
            disabled={submitting}
            style={({ pressed }) => [
              styles.inlineSaveBtn,
              submitting && styles.inlineSaveBtnDisabled,
              pressed && styles.rowPressed,
            ]}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Save journal name"
          >
            {submitting ? (
              <ActivityIndicator size="small" color={colors.surface} />
            ) : (
              <Text style={styles.inlineSaveText}>Save</Text>
            )}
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
                setErrorText(null);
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
                setErrorText(null);
                const action = isArchivedRow
                  ? onUnarchiveJournal(journal.id)
                  : onArchiveJournal(journal.id);
                void action.catch((err) => {
                  setErrorText(
                    err instanceof Error ? err.message : 'Could not update journal.'
                  );
                });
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
        ref={scrollRef}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.scrollContent}
      >
        {errorText ? (
          <View style={styles.errorBox}>
            <Feather name="alert-circle" size={14} color={colors.danger} />
            <Text style={styles.errorText}>{errorText}</Text>
          </View>
        ) : null}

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
                onChangeText={(txt) => {
                  setNewName(txt);
                  if (errorText) setErrorText(null);
                }}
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
                {submitting ? (
                  <ActivityIndicator size="small" color={colors.surface} />
                ) : (
                  <Text style={styles.inlineSaveText}>Create</Text>
                )}
              </Pressable>
              <Pressable
                onPress={() => {
                  setCreating(false);
                  setNewName('');
                  setNewLayoutMode('stream');
                  setErrorText(null);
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
                disabled={submitting}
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
                disabled={submitting}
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
              setErrorText(null);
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
    errorBox: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs + 2,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      borderRadius: radii.sm,
      backgroundColor: colors.dangerSoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.dangerBorder,
    },
    errorText: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.sans,
      fontSize: 12.5,
      lineHeight: 17,
      color: colors.danger,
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
      minWidth: 0,
      fontFamily: fontFamilies.sans,
      fontSize: 15,
      color: colors.textPrimary,
      paddingVertical: 4,
      paddingHorizontal: 0,
    },
    inlineSaveBtn: {
      minWidth: 64,
      minHeight: 34,
      paddingHorizontal: 14,
      paddingVertical: 6,
      borderRadius: radii.sm,
      backgroundColor: colors.accent,
      alignItems: 'center',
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
