/**
 * Root navigator — bottom-tab navigation with Journal, Word, Patterns,
 * plus a stack for the Settings screen.
 *
 * (design spec §4.1: three tabs + settings icon in header, never a fourth tab)
 */

import {
  DarkTheme,
  DefaultTheme,
  NavigationContainer,
  useNavigationContainerRef,
} from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { Feather } from '@expo/vector-icons';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Linking, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { MAIN_JOURNAL_ID } from '@resonance/core/types';
import { createSegment, getSegmentJournalId, toParentDate } from '@resonance/core/segmentModel';
import { FONT_SCALE_CAPS, fontFamilies, useTheme } from '@resonance/theme';
import { ToastHost } from '@resonance/ui/ToastHost';
import { showToast } from '@resonance/ui/toastStore';
import { useDbStore } from '../db/dbStore';
import { useJournalStore } from '../journal/journalStore';
import {
  consumeInitialShare,
  subscribeIncomingShares,
  type IncomingSharePayload,
} from '../native/shareTargetBridge';
import { JournalScreen } from '../screens/JournalScreen';
import { OfflineBanner } from '../components/OfflineBanner';
import type { RootStackParamList, TabParamList } from './types';

export type { RootStackParamList, TabParamList };

const Tab = createBottomTabNavigator<TabParamList>();
const Stack = createNativeStackNavigator<RootStackParamList>();

const getWordScreen = () => require('../screens/WordScreen').WordScreen;
const getPatternsScreen = () => require('../screens/PatternsScreen').PatternsScreen;
const getSettingsScreen = () => require('../screens/SettingsScreen').SettingsScreen;

let CachedOfflineEngineSheet: (() => ReactNode) | null = null;
function LazyOfflineEngineSheet(): ReactNode {
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    let cancelled = false;
    let unsub: (() => void) | null = null;
    void import('../packages/offlineEngineManager').then(({ useOfflineEngineStore }) => {
      if (cancelled) return;
      if (useOfflineEngineStore.getState().sheetVisible) setMounted(true);
      unsub = useOfflineEngineStore.subscribe((s, prev) => {
        if (s.sheetVisible && !prev.sheetVisible) setMounted(true);
      });
    });
    return () => {
      cancelled = true;
      unsub?.();
    };
  }, []);
  if (!mounted) return null;
  if (!CachedOfflineEngineSheet) {
    CachedOfflineEngineSheet = require('../components/OfflineEngineSheet').OfflineEngineSheet;
  }
  const Comp = CachedOfflineEngineSheet!;
  return <Comp />;
}

let CachedBackgroundActivityBar: ((props: { bottomOffset: number; onOpenBook: (bookId: string) => void }) => ReactNode) | null = null;
function DeferredBackgroundActivityBar(props: { bottomOffset: number; onOpenBook: (bookId: string) => void }): ReactNode {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), 250);
    return () => clearTimeout(timer);
  }, []);
  if (!ready) return null;
  if (!CachedBackgroundActivityBar) {
    CachedBackgroundActivityBar = require('../components/BackgroundActivityBar').BackgroundActivityBar;
  }
  const Comp = CachedBackgroundActivityBar!;
  return <Comp {...props} />;
}

function TabIcon({ name, color }: { name: string; color: string }) {
  return <Feather name={name as never} size={22} color={color} />;
}

function Tabs(): ReactNode {
  const { colors } = useTheme();
  const tabScreenOptions = useMemo(
    () => ({
      lazy: true,
      freezeOnBlur: true,
      headerShown: true,
      headerTitle: 'Resonance',
      headerTitleStyle: {
        fontFamily: fontFamilies.serifSemibold,
        fontSize: 22,
        letterSpacing: 0.4,
        color: colors.textPrimary,
      },
      headerStyle: {
        backgroundColor: colors.background,
      },
      headerTintColor: colors.textPrimary,
      headerShadowVisible: false,

      tabBarHideOnKeyboard: true,
      tabBarActiveTintColor: colors.accent,
      tabBarInactiveTintColor: colors.textTertiary,
      tabBarStyle: {
        backgroundColor: colors.background,
        borderTopColor: colors.border,
        borderTopWidth: 1,
      },
      tabBarLabelStyle: {
        fontFamily: fontFamilies.sansMedium,
        fontSize: 13,
        letterSpacing: 0.4,
      },
      tabBarLabelPosition: 'below-icon' as const,
      tabBarLabel: ({ color, children }: { color: string; children: string }) => (
        <Text
          maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
          numberOfLines={1}
          style={{
            fontFamily: fontFamilies.sansMedium,
            fontSize: 12,
            letterSpacing: 0.3,
            color,
          }}
        >
          {children}
        </Text>
      ),
    }),
    [colors]
  );

  const journalOptions = useMemo(
    () => ({
      tabBarIcon: ({ color }: { color: string }) => <TabIcon name="edit-2" color={color} />,
      tabBarLabelStyle: {
        fontFamily: fontFamilies.sansMedium,
        fontSize: 12,
        letterSpacing: 0.3,
      },
      tabBarAccessibilityLabel: 'Journal',
    }),
    []
  );

  const wordOptions = useMemo(
    () => ({
      tabBarIcon: ({ color }: { color: string }) => <TabIcon name="book-open" color={color} />,
      tabBarLabelStyle: {
        fontFamily: fontFamilies.sansMedium,
        fontSize: 12,
        letterSpacing: 0.3,
      },
      tabBarAccessibilityLabel: 'Word',
    }),
    []
  );

  const patternsOptions = useMemo(
    () => ({
      tabBarIcon: ({ color }: { color: string }) => <TabIcon name="bar-chart-2" color={color} />,
      tabBarLabelStyle: {
        fontFamily: fontFamilies.sansMedium,
        fontSize: 12,
        letterSpacing: 0.3,
      },
      tabBarAccessibilityLabel: 'Patterns',
    }),
    []
  );

  return (
    <Tab.Navigator screenOptions={tabScreenOptions}>
      <Tab.Screen name="Journal" component={JournalScreen} options={journalOptions} />
      <Tab.Screen name="Word" getComponent={getWordScreen} options={wordOptions} />
      <Tab.Screen name="Patterns" getComponent={getPatternsScreen} options={patternsOptions} />
    </Tab.Navigator>
  );
}

export function RootNavigator(): ReactNode {
  const { colors, isDark } = useTheme();
  const navigationRef = useNavigationContainerRef<RootStackParamList>();
  const insets = useSafeAreaInsets();
  const [activeRouteName, setActiveRouteName] = useState<string>('Journal');
  const dbStatus = useDbStore((s) => s.status);
  const [navReady, setNavReady] = useState(false);
  const shortcutNonceRef = useRef(1);
  const pendingUrlRef = useRef<string | null>(null);

  const navTheme = useMemo(() => {
    const base = isDark ? DarkTheme : DefaultTheme;
    return {
      ...base,
      dark: isDark,
      colors: {
        ...base.colors,
        primary: colors.accent,
        background: colors.background,
        card: colors.background,
        text: colors.textPrimary,
        border: colors.border,
        notification: colors.danger,
      },
    };
  }, [isDark, colors]);

  const handleStateChange = useCallback(() => {
    const current = navigationRef.getCurrentRoute();
    if (current?.name) {
      setActiveRouteName(current.name);
    }
  }, [navigationRef]);

  const handleNavReady = useCallback(() => {
    setNavReady(true);
    handleStateChange();
  }, [handleStateChange]);

  const dispatchShortcutUrl = useCallback(
    async (rawUrl: string) => {
      if (!navigationRef.isReady()) {
        pendingUrlRef.current = rawUrl;
        return;
      }
      const lower = rawUrl.trim().toLowerCase();
      if (lower.startsWith('resonance://continue-reading')) {
        const { getLastReadingProgress } = await import('../db/queries/readingQueries');
        const last = await getLastReadingProgress();
        if (last) {
          navigationRef.navigate('Tabs', {
            screen: 'Word',
            params: {
              bookId: last.bookId,
              chapter: last.chapter,
              verse: last.verse,
              passageId: last.passageId,
            },
          });
        } else {
          navigationRef.navigate('Tabs', { screen: 'Word' });
        }
        return;
      }
      if (lower.startsWith('resonance://record')) {
        shortcutNonceRef.current += 1;
        navigationRef.navigate('Tabs', {
          screen: 'Journal',
          params: {
            shortcutAction: 'record_voice',
            shortcutNonce: shortcutNonceRef.current,
          },
        });
        return;
      }
      if (lower.startsWith('resonance://search')) {
        shortcutNonceRef.current += 1;
        navigationRef.navigate('Tabs', {
          screen: 'Journal',
          params: {
            shortcutAction: 'search',
            shortcutNonce: shortcutNonceRef.current,
          },
        });
        return;
      }
      if (lower.startsWith('resonance://today')) {
        shortcutNonceRef.current += 1;
        navigationRef.navigate('Tabs', {
          screen: 'Journal',
          params: {
            shortcutAction: 'write_today',
            shortcutNonce: shortcutNonceRef.current,
          },
        });
      }
    },
    [navigationRef]
  );

  const ingestIncomingShare = useCallback(
    async (payload: IncomingSharePayload) => {
      try {
        const today = toParentDate();
        if (payload.text) {
          const jState = useJournalStore.getState();
          const targetJournalId = MAIN_JOURNAL_ID;
          const nextPos = jState.segments.filter(
            (s) => getSegmentJournalId(s) === targetJournalId
          ).length;
          const seg = createSegment('text', payload.text, nextPos, today, {
            journal_id: targetJournalId,
          });
          jState.setActiveJournal(targetJournalId);
          jState.insertSegment(seg);
          await jState.flush().catch(() => {});
          showToast({ message: 'Shared note added to Today', tone: 'success' });
          if (navigationRef.isReady()) {
            navigationRef.navigate('Tabs', {
              screen: 'Journal',
              params: { focusSegmentId: seg.id },
            });
          }
          return;
        }
        if (payload.imageUris && payload.imageUris.length > 0) {
          useJournalStore.getState().setActiveJournal(MAIN_JOURNAL_ID);
          const { useDiaryMediaStore } = await import('../diary/diaryMediaService');
          const created = await useDiaryMediaStore.getState().addPhotos({
            assets: payload.imageUris.map((uri) => ({ uri, mimeType: 'image/jpeg' })),
            parentDate: today,
          });
          showToast({
            message:
              created.length === 1
                ? 'Shared photo added to Today'
                : `${created.length} shared photos added to Today`,
            tone: 'success',
          });
          if (navigationRef.isReady()) {
            navigationRef.navigate('Tabs', { screen: 'Journal' });
          }
        }
      } catch {
        showToast({ message: 'Could not import shared item.', tone: 'warning' });
      }
    },
    [navigationRef]
  );

  // Android home screen shortcuts & deep links (#22)
  useEffect(() => {
    if (dbStatus !== 'ready' || !navReady) return;
    let cancelled = false;
    if (pendingUrlRef.current) {
      const queued = pendingUrlRef.current;
      pendingUrlRef.current = null;
      void dispatchShortcutUrl(queued);
    } else {
      void Linking.getInitialURL().then((url) => {
        if (!cancelled && url) void dispatchShortcutUrl(url);
      });
    }
    const sub = Linking.addEventListener('url', ({ url }) => {
      if (url) void dispatchShortcutUrl(url);
    });
    return () => {
      cancelled = true;
      sub.remove();
    };
  }, [dbStatus, navReady, dispatchShortcutUrl]);

  // Android Share Sheet target ("Share to Resonance") (#91)
  useEffect(() => {
    if (dbStatus !== 'ready' || !navReady) return;
    let cancelled = false;
    void consumeInitialShare().then((payload) => {
      if (!cancelled && payload) void ingestIncomingShare(payload);
    });
    const unsub = subscribeIncomingShares((payload) => {
      void ingestIncomingShare(payload);
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, [dbStatus, navReady, ingestIncomingShare]);

  const handleOpenBook = useCallback(
    (bookId: string) => {
      if (!navigationRef.isReady()) return;
      navigationRef.navigate('Tabs', {
        screen: 'Word',
        params: { bookId },
      });
    },
    [navigationRef]
  );

  const stackScreenOptions = useMemo(
    () => ({
      freezeOnBlur: true,
      headerStyle: { backgroundColor: colors.background },
      headerTintColor: colors.textPrimary,
      headerTitleStyle: {
        fontFamily: fontFamilies.serifSemibold,
        fontSize: 20,
        color: colors.textPrimary,
      },
      headerShadowVisible: false,
    }),
    [colors]
  );

  // Position cleanly above the bottom chrome on each screen:
  //   - Settings: no tab bar (insets.bottom + 12)
  //   - Journal with DiaryCaptureBar visible: above tab bar (~54) + dock (~58) + gap = 126
  //   - Journal without DiaryCaptureBar, Word, Patterns: above tab bar (~54) + 12px gap = 66
  const barBottomOffset =
    insets.bottom +
    (activeRouteName === 'Settings'
      ? 12
      : activeRouteName === 'Journal'
        ? 126
        : 66);

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <NavigationContainer
        ref={navigationRef}
        theme={navTheme}
        onReady={handleNavReady}
        onStateChange={handleStateChange}
      >
        <Stack.Navigator screenOptions={stackScreenOptions}>
          <Stack.Screen
            name="Tabs"
            component={Tabs}
            options={{ headerShown: false }}
          />
          <Stack.Screen
            name="Settings"
            getComponent={getSettingsScreen}
            options={{ title: 'Settings' }}
          />
        </Stack.Navigator>
        <LazyOfflineEngineSheet />
      </NavigationContainer>
      <DeferredBackgroundActivityBar
        bottomOffset={barBottomOffset}
        onOpenBook={handleOpenBook}
      />
      <OfflineBanner bottomOffset={barBottomOffset + 56} />
      <ToastHost bottomOffset={barBottomOffset} />
    </View>
  );
}
