/**
 * Resonance — Root App component.
 *
 * Loads fonts, opens the database, and mounts the root navigator.
 * (design spec §4.1, implementation plan Task 1.1)
 */

import { useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, AppState, Text, View, StyleSheet } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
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

import { colors, fontFamilies, spacing } from './src/theme';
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
import { registerOnJournalFlushed } from './src/journal/journalStore';
import { useBackupStore } from './src/backup/backupStore';
import { RootNavigator } from './src/navigation/RootNavigator';

// Keep the native splash up until fonts + database are ready, then hide
// it from the effects below (issue #53, P1-15).
void SplashScreen.preventAutoHideAsync();

function AppContent(): ReactNode {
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

  useEffect(() => {
    if (!fontsLoaded) return;

    setLoading();
    openDatabase()
      .then((db) => {
        setReady(db);
        // Load persisted user preferences & encrypted OpenRouter key before background work
        // so routing mode, auto-embed, and Life Diary gating take effect from first paint.
        void Promise.all([
          useSettingsStore.getState().load(),
          useOpenRouterStore.getState().load(),
          useDiaryMediaStore.getState().loadAll(),
          useBackupStore.getState().load(),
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

  // Keep downloads, catalog syncs, personal batch imports, embeddings, and queued
  // diary media resilient across backgrounding / foregrounding.
  useEffect(() => {
    if (status !== 'ready') return;
    const unsubReady = useOfflineEngineStore.getState().registerOnReady(() => {
      void backfillUnembeddedHighlights();
    });
    const unsubJournalFlush = registerOnJournalFlushed(() => {
      useBackupStore.getState().markDirtyAndScheduleAutoBackup();
    });
    const sub = AppState.addEventListener('change', (nextState) => {
      useOfflineEngineStore.getState().handleAppStateChange(nextState);
      if (nextState === 'background' || nextState === 'inactive') {
        void useBackupStore.getState().runAutoBackupIfDue();
      } else if (nextState === 'active') {
        void usePersonalLibraryStore.getState().resumeBackgroundWork();
        void useReembedStore.getState().resumePendingReembed();
        void useDiaryMediaStore.getState().processPendingMediaQueue();
        void backfillUnembeddedHighlights();
        void syncCreditBalanceIfNeeded();
        void useBackupStore.getState().runAutoBackupIfDue();
      }
    });
    return () => {
      unsubReady();
      unsubJournalFlush();
      sub.remove();
    };
  }, [status]);

  useEffect(() => {
    if (fontsLoaded && status !== 'loading') {
      void SplashScreen.hideAsync();
    }
  }, [fontsLoaded, status]);

  if (!fontsLoaded) {
    return (
      <View style={styles.loading}>
        <ActivityIndicator color={colors.accent} size="small" />
      </View>
    );
  }

  if (status === 'loading') {
    return (
      <View style={styles.loading}>
        <Text style={styles.loadingText}>Resonance</Text>
      </View>
    );
  }

  if (status === 'error') {
    return (
      <View style={styles.loading}>
        <Text style={styles.loadingText}>Resonance</Text>
        <Text style={styles.errorText}>
          Could not open the journal database. Please restart the app.
        </Text>
      </View>
    );
  }

  return (
    <>
      <StatusBar style="dark" />
      <RootNavigator />
    </>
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
        <AppContent />
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  loading: {
    flex: 1,
    backgroundColor: colors.background,
    justifyContent: 'center',
    alignItems: 'center',
  },
  loadingText: {
    fontFamily: fontFamilies.serifSemibold,
    fontSize: 24,
    color: colors.accent,
    letterSpacing: 0.5,
  },
  errorText: {
    fontFamily: fontFamilies.sans,
    fontSize: 14,
    color: colors.textSecondary,
    marginTop: spacing.md,
    paddingHorizontal: spacing.xl,
    textAlign: 'center',
  },
});
