/**
 * Mobile Patterns screen — thin wrapper around the shared offline-capable
 * `@resonance/screens` PatternsScreen, backed by MobileDataLayer (local SQLite).
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { Feather } from '@expo/vector-icons';
import { DataLayerProvider } from '@resonance/core/data-layer-context';
import { PatternsScreen as SharedPatternsScreen } from '@resonance/screens/patterns/PatternsScreen';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  layout,
  radii,
  spacing,
  useThemeColors,
  type ThemeColors,
} from '@resonance/theme';
import { useShallow } from 'zustand/react/shallow';
import { MobileDataLayer } from '../data/mobileDataLayer';
import { useDiaryMediaStore } from '../diary/diaryMediaService';
import {
  HeaderEngineDownloadPill,
  HeaderSettingsButton,
  headerChromeStyles,
} from '../components/HeaderChrome';

export function PatternsScreen(): ReactNode {
  const navigation = useNavigation();
  const colors = useThemeColors();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const dataLayer = useMemo(() => new MobileDataLayer(), []);
  const [scrollToTopSignal, setScrollToTopSignal] = useState(0);

  const { totalMedia, voiceCount, photoCount, videoCount } = useDiaryMediaStore(
    useShallow((s) => {
      let voice = 0;
      let photo = 0;
      let video = 0;
      for (const m of s.allMedia) {
        if (m.kind === 'voice') voice += 1;
        else if (m.kind === 'photo') photo += 1;
        else if (m.kind === 'video') video += 1;
      }
      return {
        totalMedia: s.allMedia.length,
        voiceCount: voice,
        photoCount: photo,
        videoCount: video,
      };
    })
  );
  const people = useDiaryMediaStore((s) => s.people);

  // Re-tapping ALREADY-active Patterns tab scrolls back to top.
  // Switching TO Patterns from another tab preserves scroll position.
  useEffect(() => {
    const unsub = (
      navigation as unknown as {
        addListener?: (event: string, cb: () => void) => () => void;
      }
    ).addListener?.('tabPress', () => {
      if (!navigation.isFocused()) return;
      setScrollToTopSignal((n) => n + 1);
    });
    return () => unsub?.();
  }, [navigation]);

  useEffect(() => {
    navigation.setOptions({
      headerRight: () => (
        <View style={headerChromeStyles.headerRight}>
          <HeaderEngineDownloadPill />
          <HeaderSettingsButton
            onPress={() => navigation.navigate('Settings' as never)}
          />
        </View>
      ),
    });
  }, [navigation]);

  const handleNavigateToBook = useCallback(
    (bookId: string, chapter?: number, verse?: number, passageId?: number) => {
      (navigation as { navigate: (name: string, params?: unknown) => void }).navigate(
        'Word',
        { bookId, chapter, verse, passageId }
      );
    },
    [navigation],
  );

  const handleNavigateToJournal = useCallback(
    (focusSegmentId?: string) => {
      if (focusSegmentId) {
        (navigation as { navigate: (name: string, params?: unknown) => void }).navigate(
          'Journal',
          { focusSegmentId }
        );
      } else {
        navigation.navigate('Journal' as never);
      }
    },
    [navigation],
  );

  const handleFilterPerson = useCallback(
    (personId: string) => {
      (navigation as { navigate: (name: string, params?: unknown) => void }).navigate(
        'Journal',
        { filterPersonId: personId }
      );
    },
    [navigation]
  );

  // Unlocked for all users (local media & people directory require no cloud key)
  const peopleBanner = useMemo(
    () =>
      totalMedia > 0 || people.length > 0 ? (
        <View style={styles.peopleCard}>
          <View style={styles.peopleHeader}>
            <Text
              style={styles.peopleTitle}
              maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}
            >
              People & Moments
            </Text>
            <Text
              style={styles.peopleStats}
              maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
            >
              {voiceCount} voice · {photoCount} photos · {videoCount} videos
            </Text>
          </View>
          {people.length > 0 ? (
            <View style={styles.peopleChips}>
              {people.slice(0, 8).map((p) => (
                <Pressable
                  key={p.id}
                  onPress={() => handleFilterPerson(p.id)}
                  style={({ pressed }) => [
                    styles.personChip,
                    pressed && styles.pressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={`Filter journal by ${p.name}`}
                >
                  <Feather name="user" size={12} color={colors.accent} />
                  <Text
                    style={styles.personChipText}
                    numberOfLines={1}
                    maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                  >
                    {p.name} ({p.memoryCount ?? 0})
                  </Text>
                </Pressable>
              ))}
            </View>
          ) : (
            <Text
              style={styles.peopleHint}
              maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
            >
              Tag people on photos, videos, or voice notes in Journal to trace seasons with them.
            </Text>
          )}
        </View>
      ) : null,
    [totalMedia, voiceCount, photoCount, videoCount, people, styles, colors.accent, handleFilterPerson]
  );

  return (
    <View style={styles.container}>
      <DataLayerProvider layer={dataLayer}>
        <SharedPatternsScreen
          onNavigateToBook={handleNavigateToBook}
          onNavigateToJournal={handleNavigateToJournal}
          scrollToTopSignal={scrollToTopSignal}
          headerBanner={peopleBanner}
        />
      </DataLayerProvider>
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    pressed: {
      opacity: 0.65,
    },
    container: {
      flex: 1,
      backgroundColor: colors.background,
      paddingHorizontal: layout.screenPaddingX,
      paddingTop: spacing.md,
    },
    peopleCard: {
      backgroundColor: colors.surface,
      borderRadius: radii.md,
      borderWidth: 1,
      borderColor: colors.border,
      padding: spacing.md,
      marginBottom: spacing.md,
      gap: spacing.xs,
      overflow: 'hidden',
    },
    peopleHeader: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      gap: spacing.xs,
    },
    peopleTitle: {
      flexShrink: 1,
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 18,
      color: colors.textPrimary,
    },
    peopleStats: {
      flexShrink: 1,
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      color: colors.textTertiary,
    },
    peopleChips: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
      marginTop: 4,
    },
    personChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      maxWidth: '100%',
      minHeight: 34,
      paddingHorizontal: 11,
      paddingVertical: 6,
      borderRadius: 999,
      backgroundColor: colors.accentSoft,
      borderWidth: 1,
      borderColor: colors.border,
    },
    personChipText: {
      flexShrink: 1,
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.textPrimary,
    },
    peopleHint: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      color: colors.textSecondary,
    },
  });
