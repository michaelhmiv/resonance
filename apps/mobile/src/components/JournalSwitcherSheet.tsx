/**
 * JournalSwitcherSheet — calm BottomSheetModal for switching between and
 * managing Journals (Option A + Wave 5 power-ups: custom ordering #51, accent
 * color & Feather icon picker #52, polished Archived count badge #59, and
 * Recently Deleted recovery entry #47).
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
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  radii,
  spacing,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';
import { hapticSelection } from '@resonance/ui';
import { useJournalStore } from '../journal/journalStore';
import { BottomSheetModal } from './BottomSheetModal';
import { JOURNAL_ACCENT_PALETTE, JOURNAL_ICON_OPTIONS } from './journalAppearance';

export interface JournalSwitcherSheetProps {
  visible: boolean;
  onClose: () => void;
  journals: Journal[];
  segments?: JournalSegment[];
  activeJournalId: string;
  useCustomOrder?: boolean;
  trashedCount?: number;
  onSelectJournal: (journalId: string) => void;
  onCreateJournal: (
    name: string,
    layoutMode?: JournalLayoutMode,
    appearance?: { accent_color?: string | null; icon?: string | null }
  ) => Promise<Journal>;
  onRenameJournal: (journalId: string, name: string) => Promise<void>;
  onChangeLayoutMode?: (
    journalId: string,
    layoutMode: JournalLayoutMode
  ) => Promise<void>;
  onArchiveJournal: (journalId: string) => Promise<void>;
  onUnarchiveJournal: (journalId: string) => Promise<void>;
  onDeleteJournal: (journalId: string) => Promise<void>;
  onReorderJournals?: (orderedIds: string[]) => Promise<void>;
  onResetJournalOrder?: () => Promise<void>;
  onUpdateAppearance?: (
    journalId: string,
    patch: { accent_color?: string | null; icon?: string | null }
  ) => Promise<void>;
  onOpenTrash?: () => void;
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

function AppearanceGlyph({
  journal,
  colors,
}: {
  journal: Journal;
  colors: ThemeColors;
}): ReactNode {
  const accent = journal.accent_color || null;
  const icon = journal.icon as keyof typeof Feather.glyphMap | null;
  if (icon) {
    return (
      <Feather
        name={icon}
        size={14}
        color={accent || colors.textSecondary}
        style={{ width: 18 }}
      />
    );
  }
  if (accent) {
    return (
      <View
        style={{
          width: 10,
          height: 10,
          borderRadius: 5,
          backgroundColor: accent,
          marginHorizontal: 4,
        }}
      />
    );
  }
  return null;
}

function JournalSwitcherSheetInner({
  visible,
  onClose,
  journals,
  segments,
  activeJournalId,
  useCustomOrder = false,
  trashedCount = 0,
  onSelectJournal,
  onCreateJournal,
  onRenameJournal,
  onChangeLayoutMode,
  onArchiveJournal,
  onUnarchiveJournal,
  onDeleteJournal,
  onReorderJournals,
  onResetJournalOrder,
  onUpdateAppearance,
  onOpenTrash,
}: JournalSwitcherSheetProps): ReactNode {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const storeSegments = useJournalStore((s) => s.segments);
  const resolvedSegments = segments ?? storeSegments;
  const scrollRef = useRef<ScrollView>(null);

  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newLayoutMode, setNewLayoutMode] = useState<JournalLayoutMode>('binder');
  const [newColor, setNewColor] = useState<string | null>(null);
  const [newIcon, setNewIcon] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');
  const [appearanceId, setAppearanceId] = useState<string | null>(null);
  const [reordering, setReordering] = useState(false);

  const [menuJournalId, setMenuJournalId] = useState<string | null>(null);
  const [archivedExpanded, setArchivedExpanded] = useState(false);

  useEffect(() => {
    if (!creating) return;
    let scrolled = false;
    const scrollOnce = () => {
      if (scrolled) return;
      scrolled = true;
      requestAnimationFrame(() => {
        scrollRef.current?.scrollToEnd({ animated: false });
      });
    };
    const kbSub = Keyboard.addListener('keyboardDidShow', scrollOnce);
    return () => {
      kbSub.remove();
    };
  }, [creating]);

  const { activeJournals, archivedJournals, entryCounts } = useMemo(() => {
    const active = sortJournalsForSwitcher(
      journals.filter((j) => j.is_main || j.id === MAIN_JOURNAL_ID || j.archived_at == null),
      resolvedSegments,
      useCustomOrder
    );
    const archived = sortJournalsForSwitcher(
      journals.filter((j) => !j.is_main && j.id !== MAIN_JOURNAL_ID && j.archived_at != null),
      resolvedSegments,
      useCustomOrder
    );
    const counts = new Map<string, number>();
    for (const j of journals) {
      counts.set(j.id, countJournalEntries(resolvedSegments, j.id));
    }
    return { activeJournals: active, archivedJournals: archived, entryCounts: counts };
  }, [journals, resolvedSegments, useCustomOrder]);

  const handleMoveOrder = useCallback(
    (journalId: string, direction: 'up' | 'down') => {
      if (!onReorderJournals) return;
      const nonMain = activeJournals.filter((j) => !j.is_main && j.id !== MAIN_JOURNAL_ID);
      const idx = nonMain.findIndex((j) => j.id === journalId);
      if (idx < 0) return;
      const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (swapIdx < 0 || swapIdx >= nonMain.length) return;
      hapticSelection();
      const next = [...nonMain];
      const temp = next[idx];
      next[idx] = next[swapIdx];
      next[swapIdx] = temp;
      void onReorderJournals(next.map((j) => j.id));
    },
    [activeJournals, onReorderJournals]
  );

  const handleCreate = useCallback(async () => {
    const trimmed = newName.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    setErrorText(null);
    try {
      const created = await onCreateJournal(trimmed, newLayoutMode, {
        accent_color: newColor,
        icon: newIcon,
      });
      setNewName('');
      setNewLayoutMode('binder');
      setNewColor(null);
      setNewIcon(null);
      setCreating(false);
      Keyboard.dismiss();
      onClose();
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
  }, [newName, newLayoutMode, newColor, newIcon, submitting, onCreateJournal, onSelectJournal, onClose]);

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

  const storeSetJournalLayoutMode = useJournalStore((s) => s.setJournalLayoutMode);
  const effectiveChangeLayoutMode = onChangeLayoutMode ?? storeSetJournalLayoutMode;

  const handleRequestLayoutSwitch = useCallback(
    (journal: Journal) => {
      setMenuJournalId(null);
      setErrorText(null);
      const currentMode = getJournalLayoutMode(journal);
      const targetMode: JournalLayoutMode = currentMode === 'binder' ? 'stream' : 'binder';
      const count = entryCounts.get(journal.id) ?? 0;

      const runConvert = () => {
        void effectiveChangeLayoutMode(journal.id, targetMode).catch((err) => {
          setErrorText(
            err instanceof Error ? err.message : 'Could not change journal layout.'
          );
        });
      };

      if (count === 0 && targetMode === 'binder') {
        runConvert();
        return;
      }

      const title =
        targetMode === 'binder'
          ? `Switch “${journal.name}” to Quiet Binder?`
          : `Switch “${journal.name}” to Daily Stream?`;
      const message =
        targetMode === 'binder'
          ? `Your existing ${count === 1 ? 'entry' : `${count} entries`} will be organized into Loose Pages by date so you can file them into sections. Nothing will be deleted.`
          : 'Your pages and sections will be flattened into a chronological daily stream by date. All of your writing and media will be kept.';

      Alert.alert(title, message, [
        { text: 'Cancel', style: 'cancel' },
        {
          text: targetMode === 'binder' ? 'Switch to Binder' : 'Switch to Stream',
          onPress: runConvert,
        },
      ]);
    },
    [entryCounts, effectiveChangeLayoutMode]
  );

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
            { text: 'Delete', style: 'destructive', onPress: runDelete },
          ]
        );
        return;
      }

      const entryWord = count === 1 ? 'entry' : 'entries';
      const isAlreadyArchived = journal.archived_at != null;
      const buttons = isAlreadyArchived
        ? [
            { text: 'Cancel', style: 'cancel' as const },
            { text: 'Delete & move entries', style: 'destructive' as const, onPress: runDelete },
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
            { text: 'Delete & move entries', style: 'destructive' as const, onPress: runDelete },
          ];

      Alert.alert(
        `Delete "${journal.name}"?`,
        `Its ${count} ${entryWord} will move to your Main Journal. Nothing you wrote will be lost.`,
        buttons
      );
    },
    [entryCounts, onArchiveJournal, onDeleteJournal]
  );

  const renderAppearancePicker = (
    selectedColor: string | null,
    selectedIcon: string | null,
    onPickColor: (c: string | null) => void,
    onPickIcon: (i: string | null) => void
  ) => (
    <View style={styles.appearanceWrap}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.swatchRow}
      >
        <Pressable
          onPress={() => {
            hapticSelection();
            onPickColor(null);
          }}
          style={[styles.swatchCircle, styles.swatchNone, !selectedColor && styles.swatchActive]}
          accessibilityRole="button"
          accessibilityLabel="Default color"
        >
          <Feather name="slash" size={11} color={colors.textTertiary} />
        </Pressable>
        {JOURNAL_ACCENT_PALETTE.map((hex) => (
          <Pressable
            key={hex}
            onPress={() => {
              hapticSelection();
              onPickColor(hex);
            }}
            style={[
              styles.swatchCircle,
              { backgroundColor: hex },
              selectedColor === hex && styles.swatchActive,
            ]}
            accessibilityRole="button"
            accessibilityLabel={`Color ${hex}`}
          />
        ))}
      </ScrollView>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.swatchRow}
      >
        <Pressable
          onPress={() => {
            hapticSelection();
            onPickIcon(null);
          }}
          style={[styles.iconChip, !selectedIcon && styles.iconChipActive]}
          accessibilityRole="button"
          accessibilityLabel="No icon"
        >
          <Text style={styles.iconChipNone}>Dot</Text>
        </Pressable>
        {JOURNAL_ICON_OPTIONS.map((ic) => (
          <Pressable
            key={ic}
            onPress={() => {
              hapticSelection();
              onPickIcon(ic);
            }}
            style={[styles.iconChip, selectedIcon === ic && styles.iconChipActive]}
            accessibilityRole="button"
            accessibilityLabel={`Icon ${ic}`}
          >
            <Feather
              name={ic}
              size={14}
              color={
                selectedIcon === ic
                  ? selectedColor || colors.accent
                  : colors.textSecondary
              }
            />
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );

  const nonMainActiveCount = activeJournals.filter(
    (j) => !j.is_main && j.id !== MAIN_JOURNAL_ID
  ).length;

  const renderJournalRow = (journal: Journal, isArchivedRow: boolean, nonMainIdx: number) => {
    const isMain = journal.is_main || journal.id === MAIN_JOURNAL_ID;
    const isActive = journal.id === activeJournalId;
    const count = entryCounts.get(journal.id) ?? 0;
    const isRenaming = renamingId === journal.id;
    const menuOpen = menuJournalId === journal.id;
    const appearanceOpen = appearanceId === journal.id;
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
            if (reordering) return;
            setMenuJournalId(null);
            setAppearanceId(null);
            onSelectJournal(journal.id);
            onClose();
          }}
          style={({ pressed }) => [
            styles.journalRow,
            isActive && styles.journalRowActive,
            pressed && !reordering && styles.rowPressed,
          ]}
          accessibilityRole="button"
          accessibilityLabel={`${displayName}, ${count} ${count === 1 ? 'entry' : 'entries'}`}
          accessibilityState={{ selected: isActive }}
        >
          <View style={styles.rowLeft}>
            <View style={styles.checkSlot}>
              {isActive && !reordering ? (
                <Feather name="check" size={16} color={colors.accent} />
              ) : null}
            </View>
            <AppearanceGlyph journal={journal} colors={colors} />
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
                <Text style={styles.binderBadgeText} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
                  Binder
                </Text>
              </View>
            ) : null}
          </View>

          <View style={styles.rowRight}>
            {reordering && !isMain && !isArchivedRow ? (
              <View style={styles.reorderBtns}>
                <Pressable
                  disabled={nonMainIdx <= 0}
                  onPress={() => handleMoveOrder(journal.id, 'up')}
                  style={({ pressed }) => [
                    styles.reorderBtn,
                    nonMainIdx <= 0 && styles.reorderDisabled,
                    pressed && styles.rowPressed,
                  ]}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel={`Move ${displayName} up`}
                >
                  <Feather name="chevron-up" size={17} color={colors.textSecondary} />
                </Pressable>
                <Pressable
                  disabled={nonMainIdx >= nonMainActiveCount - 1}
                  onPress={() => handleMoveOrder(journal.id, 'down')}
                  style={({ pressed }) => [
                    styles.reorderBtn,
                    nonMainIdx >= nonMainActiveCount - 1 && styles.reorderDisabled,
                    pressed && styles.rowPressed,
                  ]}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel={`Move ${displayName} down`}
                >
                  <Feather name="chevron-down" size={17} color={colors.textSecondary} />
                </Pressable>
              </View>
            ) : (
              <>
                <Text style={styles.countText}>{count}</Text>
                {!isMain ? (
                  <Pressable
                    onPress={(e) => {
                      e.stopPropagation();
                      setAppearanceId(null);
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
                ) : onUpdateAppearance ? (
                  <Pressable
                    onPress={(e) => {
                      e.stopPropagation();
                      setAppearanceId((cur) => (cur === journal.id ? null : journal.id));
                    }}
                    hitSlop={8}
                    style={({ pressed }) => [
                      styles.moreBtn,
                      appearanceOpen && styles.moreBtnOpen,
                      pressed && styles.rowPressed,
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel="Customize Main Journal appearance"
                  >
                    <Feather
                      name="droplet"
                      size={15}
                      color={appearanceOpen ? colors.accent : colors.textTertiary}
                    />
                  </Pressable>
                ) : (
                  <View style={styles.moreBtnSpacer} />
                )}
              </>
            )}
          </View>
        </Pressable>

        {menuOpen && !isMain && !reordering ? (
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
              onPress={() => handleRequestLayoutSwitch(journal)}
              style={({ pressed }) => [styles.trayBtn, pressed && styles.rowPressed]}
              accessibilityRole="button"
              accessibilityLabel={
                getJournalLayoutMode(journal) === 'binder'
                  ? `Switch ${displayName} to Daily Stream`
                  : `Switch ${displayName} to Quiet Binder`
              }
            >
              <Feather
                name={getJournalLayoutMode(journal) === 'binder' ? 'align-left' : 'folder'}
                size={14}
                color={colors.textSecondary}
              />
              <Text style={styles.trayBtnText}>
                {getJournalLayoutMode(journal) === 'binder' ? 'Use Stream' : 'Use Binder'}
              </Text>
            </Pressable>

            {onUpdateAppearance ? (
              <Pressable
                onPress={() => {
                  setMenuJournalId(null);
                  setAppearanceId((cur) => (cur === journal.id ? null : journal.id));
                }}
                style={({ pressed }) => [styles.trayBtn, pressed && styles.rowPressed]}
                accessibilityRole="button"
                accessibilityLabel={`Style ${displayName}`}
              >
                <Feather name="droplet" size={14} color={colors.textSecondary} />
                <Text style={styles.trayBtnText}>Style</Text>
              </Pressable>
            ) : null}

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

        {appearanceOpen && onUpdateAppearance
          ? renderAppearancePicker(
              journal.accent_color ?? null,
              journal.icon ?? null,
              (c) => void onUpdateAppearance(journal.id, { accent_color: c }),
              (ic) => void onUpdateAppearance(journal.id, { icon: ic })
            )
          : null}
      </View>
    );
  };

  let nonMainCursor = 0;

  return (
    <BottomSheetModal
      visible={visible}
      onClose={onClose}
      height={undefined}
      maxHeight="84%"
      header={
        <View style={styles.header}>
          <Text style={styles.headerTitle} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
            Journals
          </Text>
          <View style={styles.headerRight}>
            {activeJournals.length > 2 && onReorderJournals ? (
              <Pressable
                onPress={() => {
                  hapticSelection();
                  setMenuJournalId(null);
                  setAppearanceId(null);
                  setReordering((v) => !v);
                }}
                hitSlop={8}
                style={({ pressed }) => [styles.reorderToggle, pressed && styles.rowPressed]}
                accessibilityRole="button"
              >
                <Text style={styles.reorderToggleText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
                  {reordering ? 'Done' : 'Reorder'}
                </Text>
              </Pressable>
            ) : null}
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

        {reordering && useCustomOrder && onResetJournalOrder ? (
          <Pressable
            onPress={() => {
              hapticSelection();
              void onResetJournalOrder();
              setReordering(false);
            }}
            style={styles.resetOrderBtn}
            accessibilityRole="button"
          >
            <Feather name="rotate-ccw" size={13} color={colors.accent} />
            <Text style={styles.resetOrderText}>Reset to most recently written</Text>
          </Pressable>
        ) : null}

        <View style={styles.listCard}>
          {activeJournals.map((j, idx) => {
            const isMain = j.is_main || j.id === MAIN_JOURNAL_ID;
            const currentNonMainIdx = isMain ? -1 : nonMainCursor++;
            return (
              <View key={j.id}>
                {idx > 0 ? <View style={styles.rowDivider} /> : null}
                {renderJournalRow(j, false, currentNonMainIdx)}
              </View>
            );
          })}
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
                  setNewLayoutMode('binder');
                  setNewColor(null);
                  setNewIcon(null);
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
            </View>
            {renderAppearancePicker(newColor, newIcon, setNewColor, setNewIcon)}
          </View>
        ) : (
          <Pressable
            onPress={() => {
              setMenuJournalId(null);
              setAppearanceId(null);
              setReordering(false);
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

        {/* ── Collapsible Archived section (#59) ───────────────────────── */}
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
              <Text style={styles.archivedHeaderText} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
                Archived
              </Text>
              <View style={styles.countBadge}>
                <Text style={styles.countBadgeText} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
                  {archivedJournals.length}
                </Text>
              </View>
            </Pressable>

            {archivedExpanded ? (
              <View style={styles.listCard}>
                {archivedJournals.map((j, idx) => (
                  <View key={j.id}>
                    {idx > 0 ? <View style={styles.rowDivider} /> : null}
                    {renderJournalRow(j, true, -1)}
                  </View>
                ))}
              </View>
            ) : null}
          </View>
        ) : null}

        {/* ── Recently Deleted (30-day Trash bin #47) ──────────────────── */}
        {onOpenTrash ? (
          <Pressable
            onPress={() => {
              hapticSelection();
              onClose();
              InteractionManager.runAfterInteractions(() => {
                onOpenTrash();
              });
            }}
            style={({ pressed }) => [styles.trashRow, pressed && styles.rowPressed]}
            accessibilityRole="button"
            accessibilityLabel="Open Recently Deleted"
          >
            <Feather name="trash-2" size={15} color={colors.textTertiary} />
            <Text style={styles.trashRowText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
              Recently Deleted
            </Text>
            {trashedCount > 0 ? (
              <View style={styles.countBadge}>
                <Text style={styles.countBadgeText} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
                  {trashedCount}
                </Text>
              </View>
            ) : null}
          </Pressable>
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
    headerRight: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
    },
    reorderToggle: {
      minHeight: 34,
      paddingHorizontal: 10,
      borderRadius: radii.pill,
      backgroundColor: colors.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      justifyContent: 'center',
    },
    reorderToggleText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12.5,
      color: colors.accent,
    },
    closeBtn: {
      width: 44,
      height: 44,
      borderRadius: 20,
      alignItems: 'center',
      justifyContent: 'center',
    },
    scrollContent: {
      paddingTop: spacing.md,
      paddingBottom: spacing.lg,
      gap: spacing.md,
    },
    resetOrderBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      alignSelf: 'flex-start',
      gap: 6,
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radii.pill,
      backgroundColor: colors.accentSoft,
    },
    resetOrderText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.accent,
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
      gap: spacing.xs + 2,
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
    reorderBtns: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 2,
    },
    reorderBtn: {
      width: 36,
      height: 36,
      borderRadius: radii.sm,
      backgroundColor: colors.surfaceElevated,
      alignItems: 'center',
      justifyContent: 'center',
    },
    reorderDisabled: {
      opacity: 0.3,
    },
    countText: {
      fontFamily: fontFamilies.sans,
      fontSize: 13,
      color: colors.textTertiary,
      minWidth: 20,
      textAlign: 'right',
    },
    moreBtn: {
      width: 44,
      height: 44,
      borderRadius: 18,
      alignItems: 'center',
      justifyContent: 'center',
    },
    moreBtnOpen: {
      backgroundColor: colors.accentSoft,
    },
    moreBtnSpacer: {
      width: 44,
    },
    actionTray: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: spacing.xs,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
      backgroundColor: colors.background,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    trayBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      minHeight: 40,
      paddingVertical: 5,
      paddingHorizontal: 8,
      borderRadius: radii.sm,
    },
    trayBtnText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13,
      color: colors.textSecondary,
    },
    appearanceWrap: {
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs + 2,
      gap: spacing.xs + 2,
      backgroundColor: colors.background,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    swatchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: 4,
    },
    swatchCircle: {
      width: 24,
      height: 24,
      borderRadius: 12,
      borderWidth: 2,
      borderColor: 'transparent',
    },
    swatchNone: {
      backgroundColor: colors.surface,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    swatchActive: {
      borderColor: colors.textPrimary,
      transform: [{ scale: 1.1 }],
    },
    iconChip: {
      minWidth: 34,
      height: 30,
      paddingHorizontal: 8,
      borderRadius: radii.sm,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.surface,
      alignItems: 'center',
      justifyContent: 'center',
    },
    iconChipActive: {
      borderColor: colors.accent,
      backgroundColor: colors.accentSoft,
    },
    iconChipNone: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 11,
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
      marginLeft: 4,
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
      minHeight: 42,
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
      width: 42,
      height: 42,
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
    countBadge: {
      paddingHorizontal: 7,
      paddingVertical: 1,
      borderRadius: radii.pill,
      backgroundColor: colors.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    countBadgeText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 11,
      color: colors.textSecondary,
    },
    trashRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      minHeight: 42,
      paddingHorizontal: spacing.xs,
      paddingTop: spacing.xs,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    trashRowText: {
      flex: 1,
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13.5,
      color: colors.textSecondary,
    },
  });
}
