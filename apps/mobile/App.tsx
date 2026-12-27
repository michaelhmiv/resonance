/**
 * Resonance — Root App component.
 *
 * Loads fonts, opens the database, and mounts the root navigator.
 * (design spec §4.1, implementation plan Task 1.1)
 */

import { memo, useEffect, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  AppState,
  InteractionManager,
  Text,
  View,
  StyleSheet,
  useColorScheme,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import * as SystemUI from 'expo-system-ui';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import {
  useFonts,
  CormorantGaramond_400Regular,
  CormorantGaramond_500Medium,
  CormorantGaramond_600SemiBold,
  CormorantGaramond_400Regular_Italic,
} from '@expo-google-fonts/cormorant-garamond';
import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
} from '@expo-google-fonts/inter';

import { ThemeProvider, fontFamilies, spacing, useTheme } from '@resonance/theme';
import { resolveScheduledTheme } from '@resonance/core';
import { openDatabase } from './src/db/database';
import { useDbStore } from './src/db/dbStore';
import { useSettingsStore } from './src/settings/settingsStore';
import { useOfflineEngineStore } from './src/packages/offlineEngineManager';
import { usePersonalLibraryStore } from './src/personal/personalLibraryService';
import { useOpenRouterStore } from './src/openrouter/openrouterStore';
import {
  replayUnfinishedPurchasesOnLaunch,
  syncCreditBalanceIfNeeded,
} from './src/openrouter/creditsService';
import { useReembedStore } from './src/openrouter/reembedService';
import { useDiaryMediaStore } from './src/diary/diaryMediaService';
import { backfillUnembeddedHighlights } from './src/embedding/highlightEmbeddingService';
import { useJournalStore } from './src/journal/journalStore';
import { registerOnDurableDataChanged } from './src/backup/backupDirtyNotifier';
import { useBackupStore } from './src/backup/backupStore';
import { useMarkdownMirrorStore } from './src/export/markdownMirrorService';
import { RootNavigator } from './src/navigation/RootNavigator';
import { AppLockGate } from './src/components/AppLockGate';
import { useNetworkStore } from './src/utils/networkStore';
import { cancelAllQuietWork, scheduleQuietWork } from './src/utils/foregroundScheduler';
import { purgeExpiredTrash } from './src/db/queries/journalQueries';
import { setPrivacyScreenNative } from './src/native/privacyScreenBridge';

// Keep the native splash up until fonts + database are ready, then hide
// it from the effects below (issue #53, P1-15).
void SplashScreen.preventAutoHideAsync();

const AppContent = memo(function AppContent(): ReactNode {
  const { colors, isDark } = useTheme();
  const [fontsLoaded] = useFonts({
    CormorantGaramond_400Regular,
    CormorantGaramond_500Medium,
    CormorantGaramond_600SemiBold,
    CormorantGaramond_400Regular_Italic,
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
  });

  const status = useDbStore((s) => s.status);
  const setLoading = useDbStore((s) => s.setLoading);
  const setReady = useDbStore((s) => s.setReady);
  const setError = useDbStore((s) => s.setError);
  const settingsLoaded = useSettingsStore((s) => s.loaded);
  const privacyScreenEnabled = useSettingsStore((s) => s.privacyScreenEnabled);

  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(colors.background).catch(() => {});
  }, [colors.background]);

  useEffect(() => {
    void setPrivacyScreenNative(privacyScreenEnabled);
  }, [privacyScreenEnabled]);

  useEffect(() => {
    return useNetworkStore.getState().startListening();
  }, []);

  useEffect(() => {
    if (!fontsLoaded) return;

    let cancelled = false;
    let bootInteractionHandle: ReturnType<typeof InteractionManager.runAfterInteractions> | null = null;
    let cancelBootWork: (() => void) | null = null;

    setLoading();
    openDatabase()
      .then((db) => {
        if (cancelled) return db;
        setReady(db);
        // Load persisted user preferences & encrypted OpenRouter key before background work
        // so routing mode, auto-embed, theme, and App Lock take effect from first paint.
        void Promise.all([
          useSettingsStore.getState().load(),
          useOpenRouterStore.getState().load(),
          useDiaryMediaStore.getState().loadAll(),
          useBackupStore.getState().load(),
          useMarkdownMirrorStore.getState().load(),
        ]).finally(() => {
          if (cancelled) return;
          void useOfflineEngineStore.getState().initialize();
          void usePersonalLibraryStore.getState().initialize();
          // Defer non-critical background queues until first-paint interactions settle
          // so cold boot never contends with SQLite or stalls journal taps.
          bootInteractionHandle = InteractionManager.runAfterInteractions(() => {
            bootInteractionHandle = null;
            if (cancelled) return;
            cancelBootWork = scheduleQuietWork(
              () => {
                if (cancelled) return;
                void useReembedStore.getState().resumePendingReembed();
                void useDiaryMediaStore.getState().processPendingMediaQueue();
                void purgeExpiredTrash(Date.now() - 30 * 24 * 60 * 60 * 1000).catch(() => {});
                void replayUnfinishedPurchasesOnLaunch();
                void syncCreditBalanceIfNeeded();
              },
              1500,
              { shouldDefer: () => usePersonalLibraryStore.getState().batchImporting }
            );
          });
        });
        return db;
      })
      .catch((err) => {
        if (cancelled) return;
        console.error('[App] database open failed:', err);
        setError(
          'Could not open the journal database. Please restart the app.'
        );
      });

    return () => {
      cancelled = true;
      bootInteractionHandle?.cancel();
      cancelBootWork?.();
    };
  }, [fontsLoaded, setLoading, setReady, setError]);

  // Keep downloads, catalog syncs, personal batch imports, embeddings, queued
  // diary media, auto-backup, and live Markdown folder mirror resilient across
  // edits, backgrounding, and foregrounding — staggering foreground work so
  // returning to the app stays immediately responsive.
  useEffect(() => {
    if (status !== 'ready') return;
    const foregroundCancels: Array<() => void> = [];
    const clearForegroundTimers = () => {
      while (foregroundCancels.length > 0) {
        foregroundCancels.pop()?.();
      }
      cancelAllQuietWork();
    };

    const unsubReady = useOfflineEngineStore.getState().registerOnReady(() => {
      void backfillUnembeddedHighlights();
    });
    const unsubDurable = registerOnDurableDataChanged((reason) => {
      useBackupStore.getState().markDirtyAndScheduleAutoBackup();
      // Live Markdown mirror reflects user-authored text/highlights/bookmarks/books/media
      if (reason !== 'reading_progress' && reason !== 'settings') {
        useMarkdownMirrorStore.getState().markDirtyAndScheduleMirror();
      }
    });
    const sub = AppState.addEventListener('change', (nextState) => {
      useOfflineEngineStore.getState().handleAppStateChange(nextState);
      if (nextState === 'background' || nextState === 'inactive') {
        clearForegroundTimers();
        // Always flush pending debounced keystrokes immediately before backgrounding!
        void useJournalStore
          .getState()
          .flush()
          .catch(() => {})
          .finally(() => {
            // Avoid SQLite/SAF contention while personal books are actively importing
            if (!usePersonalLibraryStore.getState().batchImporting) {
              void useBackupStore.getState().runAutoBackupIfDue();
              void useMarkdownMirrorStore.getState().runAutoMirrorIfDue();
            }
          });
      } else if (nextState === 'active') {
        clearForegroundTimers();
        const interactionHandle = InteractionManager.runAfterInteractions(() => {
          const isImporting = () => usePersonalLibraryStore.getState().batchImporting;
          foregroundCancels.push(
            scheduleQuietWork(
              () => {
                void usePersonalLibraryStore.getState().resumeBackgroundWork();
                void useReembedStore.getState().resumePendingReembed();
              },
              250,
              { shouldDefer: isImporting }
            ),
            scheduleQuietWork(
              () => {
                void useDiaryMediaStore.getState().processPendingMediaQueue();
                void syncCreditBalanceIfNeeded();
              },
              750,
              { shouldDefer: isImporting }
            ),
            scheduleQuietWork(
              () => {
                void usePersonalLibraryStore
                  .getState()
                  .runAutoScanIfDue({ trigger: 'foreground' });
                void backfillUnembeddedHighlights();
              },
              1300,
              { shouldDefer: isImporting }
            ),
            scheduleQuietWork(
              () => {
                if (!isImporting()) {
                  void useBackupStore.getState().runAutoBackupIfDue();
                  void useMarkdownMirrorStore.getState().runAutoMirrorIfDue();
                }
              },
              2000,
              { shouldDefer: isImporting }
            )
          );
        });
        foregroundCancels.push(() => interactionHandle.cancel());
      }
    });
    return () => {
      clearForegroundTimers();
      unsubReady();
      unsubDurable();
      sub.remove();
    };
  }, [status]);

  const appReadyToReveal =
    fontsLoaded && (status === 'error' || (status === 'ready' && settingsLoaded));

  useEffect(() => {
    if (appReadyToReveal) {
      void SplashScreen.hideAsync();
    }
  }, [appReadyToReveal]);

  if (!fontsLoaded) {
    return (
      <View style={[styles.loading, { backgroundColor: colors.background }]}>
        <StatusBar style={isDark ? 'light' : 'dark'} />
        <ActivityIndicator color={colors.accent} size="small" />
      </View>
    );
  }

  if (status === 'loading' || (status === 'ready' && !settingsLoaded)) {
    return (
      <View style={[styles.loading, { backgroundColor: colors.background }]}>
        <StatusBar style={isDark ? 'light' : 'dark'} />
        <Text style={[styles.loadingText, { color: colors.accent }]}>Resonance</Text>
      </View>
    );
  }

  if (status === 'error') {
    return (
      <View style={[styles.loading, { backgroundColor: colors.background }]}>
        <StatusBar style={isDark ? 'light' : 'dark'} />
        <Text style={[styles.loadingText, { color: colors.accent }]}>Resonance</Text>
        <Text style={[styles.errorText, { color: colors.textSecondary }]}>
          Could not open the journal database. Please restart the app.
        </Text>
      </View>
    );
  }

  return (
    <>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <RootNavigator />
      <AppLockGate />
    </>
  );
});

function ThemedRoot(): ReactNode {
  const themePref = useSettingsStore((s) => s.theme);
  const reduceMotionPref = useSettingsStore((s) => s.reduceMotion);
  const themeScheduleEnabled = useSettingsStore((s) => s.themeScheduleEnabled);
  const themeNightStart = useSettingsStore((s) => s.themeNightStart);
  const themeNightEnd = useSettingsStore((s) => s.themeNightEnd);
  const themeNightTarget = useSettingsStore((s) => s.themeNightTarget);
  const systemScheme = useColorScheme();
  const [effectivePref, setEffectivePref] = useState(() =>
    resolveScheduledTheme(
      themePref,
      systemScheme,
      {
        enabled: themeScheduleEnabled,
        start: themeNightStart,
        end: themeNightEnd,
        target: themeNightTarget,
      },
      new Date()
    )
  );

  useEffect(() => {
    const computeNext = () =>
      resolveScheduledTheme(
        themePref,
        systemScheme,
        {
          enabled: themeScheduleEnabled,
          start: themeNightStart,
          end: themeNightEnd,
          target: themeNightTarget,
        },
        new Date()
      );
    const sync = () => {
      const next = computeNext();
      setEffectivePref((prev) => (prev === next ? prev : next));
    };
    sync();
    if (!themeScheduleEnabled) return;
    const interval = setInterval(sync, 60_000);
    const appSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') sync();
    });
    return () => {
      clearInterval(interval);
      appSub.remove();
    };
  }, [
    themePref,
    systemScheme,
    themeScheduleEnabled,
    themeNightStart,
    themeNightEnd,
    themeNightTarget,
  ]);

  return (
    <ThemeProvider preference={effectivePref} reduceMotionOverride={reduceMotionPref}>
      <AppContent />
    </ThemeProvider>
  );
}

/**
 * Root: gesture-handler + safe-area providers wrap everything (issue
 * #53, P1-08). Android 16 (API 36) is edge-to-edge mandatory — without
 * SafeAreaProvider, headers/tabs overlap system bars and cutouts.
 */
export default function App(): ReactNode {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <ThemedRoot />
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  loading: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  loadingText: {
    fontFamily: fontFamilies.serifSemibold,
    fontSize: 24,
    letterSpacing: 0.5,
  },
  errorText: {
    fontFamily: fontFamilies.sans,
    fontSize: 14,
    marginTop: spacing.md,
    paddingHorizontal: spacing.xl,
    textAlign: 'center',
  },
});
