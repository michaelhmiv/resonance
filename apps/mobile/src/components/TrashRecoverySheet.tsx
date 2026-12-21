/**
 * TrashRecoverySheet — 30-day Recently Deleted recovery bin (#47).
 * Restores soft-deleted entries and Binder pages, or deletes them permanently.
 */

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import * as FileSystem from 'expo-file-system/legacy';
import {
  getSegmentPageId,
  type JournalPage,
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
import { EmptyState, hapticSuccess, hapticWarning, showToast } from '@resonance/ui';
import {
  loadTrashedItems,
  permanentlyDeleteTrashedPage,
  permanentlyDeleteTrashedSegments,
  type TrashedItems,
} from '../db/queries/journalQueries';
import { useDiaryMediaStore } from '../diary/diaryMediaService';
import { useJournalStore } from '../journal/journalStore';
import { BottomSheetModal } from './BottomSheetModal';

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export interface TrashRecoverySheetProps {
  visible: boolean;
  onClose: () => void;
  onChanged?: () => void;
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

function formatTrashAge(deletedAt: number | null | undefined): string {
  if (!deletedAt) return '30 days left';
  const elapsed = Math.max(0, Date.now() - deletedAt);
  const daysAgo = Math.floor(elapsed / (24 * 60 * 60 * 1000));
  const daysLeft = Math.max(0, Math.ceil((THIRTY_DAYS_MS - elapsed) / (24 * 60 * 60 * 1000)));
  const age = daysAgo === 0 ? 'Deleted today' : `Deleted ${daysAgo}d ago`;
  return `${age} · ${daysLeft}d left`;
}

export function TrashRecoverySheet(props: TrashRecoverySheetProps): ReactNode {
  if (!props.visible) return null;
  return <TrashRecoverySheetInner {...props} />;
}

function TrashRecoverySheetInner({
  visible,
  onClose,
  onChanged,
}: TrashRecoverySheetProps): ReactNode {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const restoreSegments = useJournalStore((s) => s.restoreSegments);
  const restorePage = useJournalStore((s) => s.restorePage);

  const [loading, setLoading] = useState(true);
  const [trashed, setTrashed] = useState<TrashedItems>({
    segments: [],
    pages: [],
    sections: [],
  });

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const data = await loadTrashedItems();
      setTrashed(data);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Exclude segments that belong to a trashed Binder page so pages appear once
  const trashedPageIdSet = new Set(trashed.pages.map((p) => p.id));
  const standaloneSegments = trashed.segments.filter((s) => {
    const pid = getSegmentPageId(s);
    return !pid || !trashedPageIdSet.has(pid);
  });

  const totalCount = trashed.pages.length + standaloneSegments.length;

  const cleanupMediaFilesForSegments = async (segIds: string[]) => {
    if (segIds.length === 0) return;
    const idSet = new Set(segIds);
    const mediaState = useDiaryMediaStore.getState();
    const doomedMedia = mediaState.allMedia.filter((m) => idSet.has(m.segmentId));
    for (const m of doomedMedia) {
      await FileSystem.deleteAsync(m.localUri, { idempotent: true }).catch(() => {});
      if (m.thumbUri && m.thumbUri !== m.localUri) {
        await FileSystem.deleteAsync(m.thumbUri, { idempotent: true }).catch(() => {});
      }
    }
    if (doomedMedia.length > 0) {
      await mediaState.loadAll();
    }
  };

  const handleRestoreSegment = async (seg: JournalSegment) => {
    await restoreSegments([seg]);
    hapticSuccess();
    showToast({ message: 'Restored from Recently Deleted', tone: 'success' });
    onChanged?.();
    await reload();
  };

  const handleDeleteSegmentForever = (seg: JournalSegment) => {
    Alert.alert('Delete permanently?', 'This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete forever',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            await cleanupMediaFilesForSegments([seg.id]);
            await permanentlyDeleteTrashedSegments([seg.id]);
            hapticWarning();
            showToast({ message: 'Deleted permanently' });
            onChanged?.();
            await reload();
          })();
        },
      },
    ]);
  };

  const handleRestorePage = async (page: JournalPage) => {
    const pageSegs = trashed.segments.filter((s) => getSegmentPageId(s) === page.id);
    await restorePage({ page, segments: pageSegs });
    hapticSuccess();
    showToast({ message: `Restored "${page.title}"`, tone: 'success' });
    onChanged?.();
    await reload();
  };

  const handleDeletePageForever = (page: JournalPage) => {
    Alert.alert(
      `Delete "${page.title}" permanently?`,
      'This removes the page and all of its entries forever.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete forever',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              const segIds = trashed.segments
                .filter((s) => getSegmentPageId(s) === page.id)
                .map((s) => s.id);
              await cleanupMediaFilesForSegments(segIds);
              await permanentlyDeleteTrashedPage(page.id);
              hapticWarning();
              showToast({ message: 'Page deleted permanently' });
              onChanged?.();
              await reload();
            })();
          },
        },
      ]
    );
  };

  const handleEmptyTrash = () => {
    if (totalCount === 0) return;
    Alert.alert(
      'Empty Recently Deleted?',
      `Permanently delete ${totalCount} ${totalCount === 1 ? 'item' : 'items'}? This cannot be undone.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Empty Trash',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              await cleanupMediaFilesForSegments(trashed.segments.map((s) => s.id));
              for (const p of trashed.pages) {
                await permanentlyDeleteTrashedPage(p.id);
              }
              if (standaloneSegments.length > 0) {
                await permanentlyDeleteTrashedSegments(standaloneSegments.map((s) => s.id));
              }
              hapticWarning();
              showToast({ message: 'Recently Deleted emptied' });
              onChanged?.();
              await reload();
            })();
          },
        },
      ]
    );
  };

  return (
    <BottomSheetModal
      visible={visible}
      onClose={onClose}
      height={undefined}
      maxHeight="84%"
      header={
        <View style={styles.header}>
          <Text style={styles.title} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
            Recently Deleted
          </Text>
          <View style={styles.headerRight}>
            {totalCount > 0 ? (
              <Pressable
                onPress={handleEmptyTrash}
                hitSlop={8}
                style={({ pressed }) => [styles.emptyBtn, pressed && styles.pressed]}
                accessibilityRole="button"
              >
                <Text style={styles.emptyBtnText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
                  Empty
                </Text>
              </Pressable>
            ) : null}
            <Pressable
              onPress={onClose}
              hitSlop={10}
              style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Close recently deleted"
            >
              <Feather name="x" size={20} color={colors.textSecondary} />
            </Pressable>
          </View>
        </View>
      }
    >
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.body}
      >
        {loading ? (
          <View style={styles.center}>
            <ActivityIndicator color={colors.accent} />
          </View>
        ) : totalCount === 0 ? (
          <EmptyState
            icon={<Feather name="trash-2" size={22} color={colors.accent} />}
            title="Recently Deleted is empty"
            subtitle="Deleted entries and Binder pages stay here for 30 days before permanent removal."
          />
        ) : (
          <>
            <Text style={styles.helperText} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
              Items are automatically removed after 30 days.
            </Text>

            {trashed.pages.map((page) => (
              <View key={page.id} style={styles.itemCard}>
                <View style={styles.itemHeader}>
                  <Feather name="file-text" size={14} color={colors.accent} />
                  <Text style={styles.itemTitle} numberOfLines={1}>
                    {page.title || 'Untitled page'}
                  </Text>
                </View>
                <Text style={styles.itemMeta} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
                  Binder page · {formatTrashAge(page.deleted_at)}
                </Text>
                <View style={styles.itemActions}>
                  <Pressable
                    onPress={() => void handleRestorePage(page)}
                    style={({ pressed }) => [styles.restoreBtn, pressed && styles.pressed]}
                    accessibilityRole="button"
                  >
                    <Feather name="rotate-ccw" size={13} color={colors.accent} />
                    <Text style={styles.restoreText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
                      Restore
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => handleDeletePageForever(page)}
                    style={({ pressed }) => [styles.deleteBtn, pressed && styles.pressed]}
                    accessibilityRole="button"
                  >
                    <Text style={styles.deleteText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
                      Delete forever
                    </Text>
                  </Pressable>
                </View>
              </View>
            ))}

            {standaloneSegments.map((seg) => {
              const snippet = (seg.text ?? '').trim() || `${seg.segment_type} entry`;
              return (
                <View key={seg.id} style={styles.itemCard}>
                  <Text style={styles.itemSnippet} numberOfLines={3}>
                    {snippet}
                  </Text>
                  <Text style={styles.itemMeta} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
                    {seg.parent_date ? `${seg.parent_date} · ` : ''}
                    {formatTrashAge(seg.deleted_at)}
                  </Text>
                  <View style={styles.itemActions}>
                    <Pressable
                      onPress={() => void handleRestoreSegment(seg)}
                      style={({ pressed }) => [styles.restoreBtn, pressed && styles.pressed]}
                      accessibilityRole="button"
                    >
                      <Feather name="rotate-ccw" size={13} color={colors.accent} />
                      <Text style={styles.restoreText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
                        Restore
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => handleDeleteSegmentForever(seg)}
                      style={({ pressed }) => [styles.deleteBtn, pressed && styles.pressed]}
                      accessibilityRole="button"
                    >
                      <Text style={styles.deleteText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
                        Delete forever
                      </Text>
                    </Pressable>
                  </View>
                </View>
              );
            })}
          </>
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
      fontSize: 21,
      color: colors.textPrimary,
    },
    headerRight: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
    },
    emptyBtn: {
      minHeight: 34,
      paddingHorizontal: 10,
      justifyContent: 'center',
      borderRadius: radii.pill,
      backgroundColor: colors.dangerSoft,
    },
    emptyBtnText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12.5,
      color: colors.danger,
    },
    closeBtn: {
      width: 44,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
    },
    body: {
      paddingVertical: spacing.md,
      gap: spacing.sm,
    },
    center: {
      paddingVertical: spacing.xl,
      alignItems: 'center',
    },
    helperText: {
      fontFamily: fontFamilies.sans,
      fontSize: 12.5,
      color: colors.textTertiary,
      marginBottom: 4,
    },
    itemCard: {
      backgroundColor: colors.surface,
      borderRadius: radii.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      padding: spacing.md,
      gap: spacing.xs,
    },
    itemHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    itemTitle: {
      flex: 1,
      fontFamily: fontFamilies.sansMedium,
      fontSize: 15,
      color: colors.textPrimary,
    },
    itemSnippet: {
      fontFamily: fontFamilies.serif,
      fontSize: 15.5,
      lineHeight: 22,
      color: colors.textPrimary,
    },
    itemMeta: {
      fontFamily: fontFamilies.sans,
      fontSize: 11.5,
      color: colors.textTertiary,
    },
    itemActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      paddingTop: 4,
    },
    restoreBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: radii.pill,
      backgroundColor: colors.accentSoft,
    },
    restoreText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12.5,
      color: colors.accent,
    },
    deleteBtn: {
      paddingVertical: 6,
      paddingHorizontal: 4,
    },
    deleteText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12.5,
      color: colors.danger,
    },
    pressed: {
      opacity: 0.65,
    },
  });
}
