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
  type NavigatorScreenParams,
} from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { Feather } from '@expo/vector-icons';
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { fontFamilies, useTheme } from '@resonance/theme';
import { JournalScreen } from '../screens/JournalScreen';
import { WordScreen } from '../screens/WordScreen';
import { PatternsScreen } from '../screens/PatternsScreen';
import { SettingsScreen } from '../screens/SettingsScreen';
import { OfflineEngineSheet } from '../components/OfflineEngineSheet';
import { BackgroundActivityBar } from '../components/BackgroundActivityBar';
import { useOpenRouterStore } from '../openrouter/openrouterStore';

export type TabParamList = {
  Journal: { filterPersonId?: string; focusSegmentId?: string } | undefined;
  Word: { bookId?: string; chapter?: number; verse?: number; passageId?: number } | undefined;
  Patterns: undefined;
};

export type RootStackParamList = {
  Tabs: NavigatorScreenParams<TabParamList> | undefined;
  Settings: undefined;
};

const Tab = createBottomTabNavigator<TabParamList>();
const Stack = createNativeStackNavigator<RootStackParamList>();

function TabIcon({ name, color }: { name: string; color: string }) {
  return <Feather name={name as never} size={22} color={color} />;
}

function Tabs(): ReactNode {
  const { colors } = useTheme();
  return (
    <Tab.Navigator
      screenOptions={{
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
      }}
    >
      <Tab.Screen
        name="Journal"
        component={JournalScreen}
        options={{
          tabBarIcon: ({ color }) => <TabIcon name="edit-2" color={color} />,
        }}
      />
      <Tab.Screen
        name="Word"
        component={WordScreen}
        options={{
          tabBarIcon: ({ color }) => <TabIcon name="book-open" color={color} />,
        }}
      />
      <Tab.Screen
        name="Patterns"
        component={PatternsScreen}
        options={{
          tabBarIcon: ({ color }) => <TabIcon name="bar-chart-2" color={color} />,
        }}
      />
    </Tab.Navigator>
  );
}

export function RootNavigator(): ReactNode {
  const { colors, isDark } = useTheme();
  const navigationRef = useNavigationContainerRef<RootStackParamList>();
  const insets = useSafeAreaInsets();
  const [activeRouteName, setActiveRouteName] = useState<string>('Journal');

  const diaryMediaUnlocked = useOpenRouterStore(
    (s) =>
      s.hasKey &&
      s.routingMode === 'cloud_with_fallback' &&
      (s.features.voice || s.features.photosAndVideos)
  );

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

  // Position cleanly above the bottom chrome on each screen:
  //   - Settings: no tab bar (insets.bottom + 12)
  //   - Journal with DiaryCaptureBar visible: above tab bar (~54) + dock (~58) + gap = 126
  //   - Journal without DiaryCaptureBar, Word, Patterns: above tab bar (~54) + 12px gap = 66
  const barBottomOffset =
    insets.bottom +
    (activeRouteName === 'Settings'
      ? 12
      : activeRouteName === 'Journal' && diaryMediaUnlocked
        ? 126
        : 66);

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <NavigationContainer
        ref={navigationRef}
        theme={navTheme}
        onReady={handleStateChange}
        onStateChange={handleStateChange}
      >
        <Stack.Navigator
          screenOptions={{
            headerStyle: { backgroundColor: colors.background },
            headerTintColor: colors.textPrimary,
            headerTitleStyle: {
              fontFamily: fontFamilies.serifSemibold,
              fontSize: 20,
              color: colors.textPrimary,
            },
            headerShadowVisible: false,
          }}
        >
          <Stack.Screen
            name="Tabs"
            component={Tabs}
            options={{ headerShown: false }}
          />
          <Stack.Screen
            name="Settings"
            component={SettingsScreen}
            options={{ title: 'Settings' }}
          />
        </Stack.Navigator>
        <OfflineEngineSheet />
      </NavigationContainer>
      <BackgroundActivityBar
        bottomOffset={barBottomOffset}
        onOpenBook={handleOpenBook}
      />
    </View>
  );
}
