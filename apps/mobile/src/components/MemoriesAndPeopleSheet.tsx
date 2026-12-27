/**
 * MemoriesAndPeopleSheet — browsable Life Diary hub accessible from the Journal
 * header (and linked from Patterns' People & Moments card).
 *
 * Unmounts completely when `visible={false}` so closed sheets never subscribe
 * to `useDiaryMediaStore` or recompute gallery filters while typing.
 *
 * Two quiet tabs:
 *   - People: every tagged person with memory counts → tap to filter Journal
 *   - Gallery: Photos, Videos, and Voice archive → tap to jump to that memory
 */

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Image,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { DiaryMediaItem, DiaryMediaKind, DiaryPerson } from '@resonance/core';
import {
  fontFamilies,
  radii,
  spacing,
  useReducedMotion,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';
import { useDiaryMediaStore } from '../diary/diaryMediaService';

interface Props {
  visible: boolean;
  initialTab?: 'people' | 'gallery';
  onClose: () => void;
  onSelectPerson: (person: DiaryPerson) => void;
  onSelectMemory: (item: DiaryMediaItem) => void;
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

export function MemoriesAndPeopleSheet(props: Props): ReactNode {
  if (!props.visible) return null;
  return <MemoriesAndPeopleSheetInner {...props} />;
}

function MemoriesAndPeopleSheetInner({
  visible,
  initialTab = 'gallery',
  onClose,
  onSelectPerson,
  onSelectMemory,
}: Props): ReactNode {
  const { colors } = useTheme();
  const reducedMotion = useReducedMotion();
  const styles = getStyles(colors);
  const insets = useSafeAreaInsets();

  const allMedia = useDiaryMediaStore((s) => s.allMedia);
  const people = useDiaryMediaStore((s) => s.people);

  const [tab, setTab] = useState<'people' | 'gallery'>(initialTab);
  const [kindFilter, setKindFilter] = useState<'all' | DiaryMediaKind>('all');

  useEffect(() => {
    if (visible) {
      setTab(initialTab);
    }
  }, [visible, initialTab]);

  const filteredMedia = useMemo(() => {
    if (kindFilter === 'all') return allMedia;
    return allMedia.filter((m) => m.kind === kindFilter);
  }, [allMedia, kindFilter]);

  const capturedDateById = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of filteredMedia) {
      map.set(
        m.id,
        new Date(m.capturedAt).toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
        })
      );
    }
    return map;
  }, [filteredMedia]);

  return (
    <Modal
      visible={visible}
      animationType={reducedMotion ? 'none' : 'slide'}
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <View
        style={[
          styles.screen,
          { paddingTop: Platform.OS === 'android' ? insets.top : 0 },
        ]}
      >
        <View style={styles.header}>
          <Text style={styles.title}>Memories & People</Text>
          <Pressable
            onPress={onClose}
            hitSlop={8}
            style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Close Memories and People"
          >
            <Feather name="x" size={20} color={colors.textPrimary} />
          </Pressable>
        </View>

        {/* Tabs */}
        <View style={styles.tabsRow}>
          <Pressable
            onPress={() => setTab('gallery')}
            style={({ pressed }) => [
              styles.tabBtn,
              tab === 'gallery' && styles.tabBtnActive,
              pressed && styles.pressed,
            ]}
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === 'gallery' }}
          >
            <Text style={[styles.tabText, tab === 'gallery' && styles.tabTextActive]}>
              Gallery ({allMedia.length})
            </Text>
          </Pressable>
          <Pressable
            onPress={() => setTab('people')}
            style={({ pressed }) => [
              styles.tabBtn,
              tab === 'people' && styles.tabBtnActive,
              pressed && styles.pressed,
            ]}
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === 'people' }}
          >
            <Text style={[styles.tabText, tab === 'people' && styles.tabTextActive]}>
              People ({people.length})
            </Text>
          </Pressable>
        </View>

        {tab === 'people' ? (
          <ScrollView
            contentContainerStyle={[
              styles.listBody,
              { paddingBottom: Math.max(insets.bottom, spacing.lg) + spacing.md },
            ]}
          >
            {people.length === 0 ? (
              <Text style={styles.emptyText}>
                No people tagged yet. Tap "+ Person" on any photo, video, or voice note in your
                journal to build your People timeline.
              </Text>
            ) : (
              people.map((person) => (
                <Pressable
                  key={person.id}
                  onPress={() => {
                    onSelectPerson(person);
                    onClose();
                  }}
                  style={({ pressed }) => [styles.personRow, pressed && styles.pressed]}
                  accessibilityRole="button"
                >
                  <View style={styles.avatar}>
                    <Text style={styles.avatarLetter}>
                      {person.name.charAt(0).toUpperCase()}
                    </Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.personName}>{person.name}</Text>
                    <Text style={styles.personMeta}>
                      {person.memoryCount ?? 0}{' '}
                      {(person.memoryCount ?? 0) === 1 ? 'memory' : 'memories'}
                      {person.relationship ? ` · ${person.relationship}` : ''}
                    </Text>
                  </View>
                  <Feather name="chevron-right" size={16} color={colors.textTertiary} />
                </Pressable>
              ))
            )}
          </ScrollView>
        ) : (
          <>
            <View style={styles.filterRow}>
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'photo', label: 'Photos' },
                  { id: 'video', label: 'Videos' },
                  { id: 'voice', label: 'Voice' },
                ] as Array<{ id: 'all' | DiaryMediaKind; label: string }>
              ).map((f) => (
                <Pressable
                  key={f.id}
                  onPress={() => setKindFilter(f.id)}
                  style={({ pressed }) => [
                    styles.filterPill,
                    kindFilter === f.id && styles.filterPillActive,
                    pressed && styles.pressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: kindFilter === f.id }}
                >
                  <Text
                    style={[
                      styles.filterPillText,
                      kindFilter === f.id && styles.filterPillTextActive,
                    ]}
                  >
                    {f.label}
                  </Text>
                </Pressable>
              ))}
            </View>

            <ScrollView
              contentContainerStyle={[
                styles.gridBody,
                { paddingBottom: Math.max(insets.bottom, spacing.lg) + spacing.md },
              ]}
            >
              {filteredMedia.length === 0 ? (
                <Text style={styles.emptyText}>
                  No memories captured here yet. Use the Voice, Photo, or Video bar in your
                  Journal to save moments.
                </Text>
              ) : (
                <View style={styles.grid}>
                  {filteredMedia.map((item) => (
                    <Pressable
                      key={item.id}
                      onPress={() => {
                        onSelectMemory(item);
                        onClose();
                      }}
                      style={({ pressed }) => [styles.tile, pressed && styles.pressed]}
                      accessibilityRole="button"
                    >
                      {item.kind === 'photo' || (item.kind === 'video' && item.thumbUri) ? (
                        <Image
                          source={{ uri: item.thumbUri ?? item.localUri }}
                          style={styles.tileImg}
                          resizeMode="cover"
                        />
                      ) : (
                        <View style={styles.tileVoice}>
                          <Feather
                            name={item.kind === 'voice' ? 'mic' : 'video'}
                            size={22}
                            color={colors.accent}
                          />
                          <Text style={styles.tileVoiceSnippet} numberOfLines={3}>
                            {item.transcript || item.caption || 'Voice note'}
                          </Text>
                        </View>
                      )}
                      {item.kind === 'video' ? (
                        <View style={styles.tileVideoBadge}>
                          <Feather name="play" size={11} color="#ffffff" />
                        </View>
                      ) : null}
                      <Text style={styles.tileDate} numberOfLines={1}>
                        {capturedDateById.get(item.id) ?? ''}
                        {item.people.length > 0 ? ` · ${item.people[0].name}` : ''}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              )}
            </ScrollView>
          </>
        )}
      </View>
    </Modal>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    screen: {
      flex: 1,
      backgroundColor: colors.background,
    },
    pressed: {
      opacity: 0.65,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.md,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    title: {
      flex: 1,
      minWidth: 0,
      marginRight: spacing.sm,
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 22,
      color: colors.textPrimary,
    },
    closeBtn: {
      width: 40,
      height: 40,
      borderRadius: 20,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    tabsRow: {
      flexDirection: 'row',
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.sm,
      gap: spacing.sm,
    },
    tabBtn: {
      flex: 1,
      minWidth: 0,
      minHeight: 40,
      paddingVertical: 9,
      paddingHorizontal: 6,
      borderRadius: radii.sm,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
      alignItems: 'center',
      justifyContent: 'center',
    },
    tabBtnActive: {
      backgroundColor: colors.accent,
      borderColor: colors.accent,
    },
    tabText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13,
      color: colors.textPrimary,
    },
    tabTextActive: {
      color: colors.surface,
    },
    filterRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.sm,
      gap: 6,
    },
    filterPill: {
      minHeight: 32,
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
      justifyContent: 'center',
    },
    filterPillActive: {
      backgroundColor: colors.accentSoft,
      borderColor: colors.accent,
    },
    filterPillText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.textSecondary,
    },
    filterPillTextActive: {
      color: colors.accent,
    },
    listBody: {
      padding: spacing.lg,
      gap: spacing.sm,
    },
    gridBody: {
      padding: spacing.lg,
    },
    grid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 10,
    },
    tile: {
      width: '48%',
      backgroundColor: colors.surface,
      borderRadius: radii.md,
      borderWidth: 1,
      borderColor: colors.border,
      overflow: 'hidden',
    },
    tileImg: {
      width: '100%',
      height: 130,
      backgroundColor: colors.surfaceElevated,
    },
    tileVoice: {
      height: 130,
      padding: spacing.sm,
      justifyContent: 'center',
      alignItems: 'center',
      gap: 6,
      backgroundColor: colors.surfaceElevated,
    },
    tileVoiceSnippet: {
      fontFamily: fontFamilies.serif,
      fontSize: 13,
      color: colors.textPrimary,
      textAlign: 'center',
    },
    tileVideoBadge: {
      position: 'absolute',
      top: 8,
      right: 8,
      width: 24,
      height: 24,
      borderRadius: 12,
      backgroundColor: 'rgba(28, 25, 21, 0.7)',
      alignItems: 'center',
      justifyContent: 'center',
    },
    tileDate: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 11,
      color: colors.textSecondary,
      paddingHorizontal: 8,
      paddingVertical: 6,
    },
    personRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      minHeight: 56,
      padding: spacing.md,
      backgroundColor: colors.surface,
      borderRadius: radii.md,
      borderWidth: 1,
      borderColor: colors.border,
    },
    avatar: {
      width: 38,
      height: 38,
      borderRadius: 19,
      backgroundColor: colors.accentSoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    avatarLetter: {
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 18,
      color: colors.accent,
    },
    personName: {
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 15,
      color: colors.textPrimary,
    },
    personMeta: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      color: colors.textSecondary,
      marginTop: 2,
    },
    emptyText: {
      fontFamily: fontFamilies.sans,
      fontSize: 14,
      lineHeight: 21,
      color: colors.textSecondary,
      textAlign: 'center',
      paddingVertical: spacing.xl,
    },
  });
}
