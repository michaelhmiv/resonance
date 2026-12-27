/**
 * Shared top-header chrome buttons for Journal, Word, and Patterns tabs.
 *
 * Ensures consistent 40×40+ touch targets, pressed states, live Light/Dark
 * theme tokens, active offline-engine progress pill, and backup attention badge
 * across every tab.
 */

import { type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useShallow } from 'zustand/react/shallow';
import { BACKUP_ERROR_BADGE_THRESHOLD_MS } from '@resonance/core';
import { FONT_SCALE_CAPS, fontFamilies, spacing, useThemeColors } from '@resonance/theme';
import { useBackupStore } from '../backup/backupStore';
import { useOfflineEngineStore } from '../packages/offlineEngineManager';

export function HeaderEngineDownloadPill(): ReactNode {
  const showPill = useOfflineEngineStore(
    (s) => s.phase === 'downloading' || s.phase === 'paused'
  );
  if (!showPill) return null;
  return <HeaderEngineDownloadPillInner />;
}

function HeaderEngineDownloadPillInner(): ReactNode {
  const colors = useThemeColors();
  const enginePhase = useOfflineEngineStore((s) => s.phase);
  const downloadedBytes = useOfflineEngineStore((s) => s.downloadedBytes);
  const totalBytes = useOfflineEngineStore((s) => s.totalBytes);
  const setEngineSheetVisible = useOfflineEngineStore((s) => s.setSheetVisible);

  const pct =
    totalBytes > 0 ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)) : 0;

  return (
    <Pressable
      onPress={() => setEngineSheetVisible(true)}
      hitSlop={8}
      style={({ pressed }) => [
        styles.downloadPill,
        { backgroundColor: colors.accentSoft, borderColor: colors.border },
        pressed && styles.pressed,
      ]}
      accessibilityRole="button"
      accessibilityLabel={`Offline engine download ${pct}%`}
    >
      <Text
        style={[styles.downloadPillText, { color: colors.accent }]}
        maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
      >
        {enginePhase === 'paused' ? `❚❚ ${pct}%` : `↓ ${pct}%`}
      </Text>
    </Pressable>
  );
}

export function HeaderIconButton({
  icon,
  size = 20,
  active = false,
  badge = false,
  accessibilityLabel,
  onPress,
}: {
  icon: React.ComponentProps<typeof Feather>['name'];
  size?: number;
  active?: boolean;
  badge?: boolean;
  accessibilityLabel: string;
  onPress: () => void;
}): ReactNode {
  const colors = useThemeColors();
  return (
    <Pressable
      onPress={onPress}
      hitSlop={2}
      style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
    >
      <View>
        <Feather
          name={icon}
          size={size}
          color={active ? colors.accent : colors.textSecondary}
        />
        {badge ? (
          <View
            accessibilityLabel="Attention needed"
            style={[styles.badgeDot, { backgroundColor: colors.danger }]}
          />
        ) : null}
      </View>
    </Pressable>
  );
}

export function HeaderSettingsButton({ onPress }: { onPress: () => void }): ReactNode {
  const { firstErr, kind } = useBackupStore(
    useShallow((s) => ({
      firstErr: s.firstConsecutiveErrorAt,
      kind: s.lastErrorKind,
    }))
  );
  const showBackupDot =
    firstErr !== null &&
    (kind === 'auth' || kind === 'quota') &&
    Date.now() - firstErr >= BACKUP_ERROR_BADGE_THRESHOLD_MS;
  return (
    <HeaderIconButton
      icon="settings"
      badge={showBackupDot}
      accessibilityLabel="Settings"
      onPress={onPress}
    />
  );
}

export const headerChromeStyles = StyleSheet.create({
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginRight: spacing.sm,
  },
});

const styles = StyleSheet.create({
  iconBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: {
    opacity: 0.55,
  },
  badgeDot: {
    position: 'absolute',
    top: -2,
    right: -3,
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  downloadPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    marginRight: 4,
  },
  downloadPillText: {
    fontFamily: fontFamilies.sansMedium,
    fontSize: 11.5,
  },
});
