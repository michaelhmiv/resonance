/**
 * Root navigator — bottom-tab navigation with Journal, Word, Patterns,
 * plus a stack for the Settings screen.
 *
 * (design spec §4.1: three tabs + settings icon in header, never a fourth tab)
 */

import {
  NavigationContainer,
  useNavigationContainerRef,
  type NavigatorScreenParams,
} from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { Feather } from '@expo/vector-icons';
import { useCallback, useState, type ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { colors, fontFamilies } from '@resonance/theme';
import { JournalScreen } from '../screens/JournalScreen';
import { WordScreen } from '../screens/WordScreen';
import { PatternsScreen } from '../screens/PatternsScreen';
import { SettingsScreen } from '../screens/SettingsScreen';
import { OfflineEngineSheet } from '../components/OfflineEngineSheet';
import { BackgroundActivityBar } from '../components/BackgroundActivityBar';
import { useBackupStore } from '../backup/backupStore';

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
  return (
    <Tab.Navigator
      screenOptions={{
        headerShown: true,
        headerTitle: 'Resonance',
        headerTitleStyle: {
          fontFamily: fontFamilies.serifSemibold,
          fontSize: 22,
          letterSpacing: 0.4,
        },
        headerStyle: {
          backgroundColor: colors.background,
        },
        headerTintColor: colors.textPrimary,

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
          headerRight: SettingsButton,
        }}
      />
      <Tab.Screen
        name="Word"
        component={WordScreen}
        options={{
          tabBarIcon: ({ color }) => <TabIcon name="book-open" color={color} />,
          headerRight: SettingsButton,
        }}
      />
      <Tab.Screen
        name="Patterns"
        component={PatternsScreen}
        options={{
          tabBarIcon: ({ color }) => <TabIcon name="bar-chart-2" color={color} />,
          headerRight: SettingsButton,
        }}
      />
    </Tab.Navigator>
  );
}

function SettingsButton() {
  return null; // Will be wired in App.tsx once navigation ref is available
}

/**
 * Helper to render the settings gear.  Each tab's `headerRight` passes a
 * `navigation` prop via the options callback — but since we're defining
 * screens statically, we use a shared component that reads the global nav.
 */
function SettingsGear({ onPress }: { onPress: () => void }) {
  const showBackupDot = useBackupStore((s) => s.shouldShowErrorBadge());
  return (
    <Pressable onPress={onPress} hitSlop={12} style={{ marginRight: 16 }}>
      <View>
        <Feather name="settings" size={20} color={colors.textSecondary} />
        {showBackupDot ? (
          <View
            accessibilityLabel="Backup attention needed"
            style={{
              position: 'absolute',
              top: -2,
              right: -2,
              width: 8,
              height: 8,
              borderRadius: 4,
              backgroundColor: '#a85c5c',
            }}
          />
        ) : null}
      </View>
    </Pressable>
  );
}

export { SettingsGear };

export function RootNavigator(): ReactNode {
  const navigationRef = useNavigationContainerRef<RootStackParamList>();
  const insets = useSafeAreaInsets();
  const [activeRouteName, setActiveRouteName] = useState<string>('Journal');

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
  //   - Journal: above tab bar (~54) + DiaryCaptureBar (bottom 14 + height 44) + 14px gap = 126
  //   - Word / Patterns: above tab bar (~54) + 12px gap = 66
  const barBottomOffset =
    insets.bottom +
    (activeRouteName === 'Settings'
      ? 12
      : activeRouteName === 'Journal'
        ? 126
        : 66);

  return (
    <View style={{ flex: 1 }}>
      <NavigationContainer
        ref={navigationRef}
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
            },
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
