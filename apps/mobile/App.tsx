/**
 * Resonance — Root App component.
 *
 * Loads fonts, opens the database, and mounts the root navigator.
 * (design spec §4.1, implementation plan Task 1.1)
 */

import { useEffect, type ReactNode } from 'react';
import { ActivityIndicator, AppState, Text, View, StyleSheet } from 'react-native';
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

// Keep the native splash up until fonts + database are ready, then hide
// it from the effects below (issue #53, P1-15).
void SplashScreen.preventAutoHideAsync();

function AppContent(): ReactNode {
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

  const { status, setLoading, setReady, setError } = useDbStore();
  const settingsLoaded = useSettingsStore((s) => s.loaded);

  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(colors.background).catch(() => {});
  }, [colors.background]);

  useEffect(() => {
    if (!fontsLoaded) return;

    setLoading();
    openDatabase()
      .then((db) => {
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
          void useOfflineEngineStore.getState().initialize();
          void usePersonalLibraryStore.getState().initialize();
          void useReembedStore.getState().resumePendingReembed();
          void useDiaryMediaStore.getState().processPendingMediaQueue();
          void replayUnfinishedPurchasesOnLaunch();
          void syncCreditBalanceIfNeeded();
        });
        return db;
      })
      .catch((err) => {
        console.error('[App] database open failed:', err);
        setError(
          'Could not open the journal database. Please restart the app.'
        );
      });
  }, [fontsLoaded, setLoading, setReady, setError]);

  // Keep downloads, catalog syncs, personal batch imports, embeddings, queued
  // diary media, auto-backup, and live Markdown folder mirror resilient across
  // edits, backgrounding, and foregrounding.
  useEffect(() => {
    if (status !== 'ready') return;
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
        // Always flush pending debounced keystrokes immediately before backgrounding!
        void useJournalStore
          .getState()
          .flush()
          .catch(() => {})
          .finally(() => {
            void useBackupStore.getState().runAutoBackupIfDue();
            void useMarkdownMirrorStore.getState().runAutoMirrorIfDue();
          });
      } else if (nextState === 'active') {
        void usePersonalLibraryStore.getState().resumeBackgroundWork();
        void usePersonalLibraryStore.getState().runAutoScanIfDue({ trigger: 'foreground' });
        void useReembedStore.getState().resumePendingReembed();
        void useDiaryMediaStore.getState().processPendingMediaQueue();
        void backfillUnembeddedHighlights();
        void syncCreditBalanceIfNeeded();
        void useBackupStore.getState().runAutoBackupIfDue();
        void useMarkdownMirrorStore.getState().runAutoMirrorIfDue();
      }
    });
    return () => {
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
}

function ThemedRoot(): ReactNode {
  const themePref = useSettingsStore((s) => s.theme);
  return (
    <ThemeProvider preference={themePref}>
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
