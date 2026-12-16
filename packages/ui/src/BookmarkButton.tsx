/**
 * Bookmark button — lives in the reading-view header. Toggles whether the
 * current passage/chapter is marked for return. Shows filled styling when the
 * reference is already bookmarked.
 *
 * (design spec §6.3: bookmark — mark passage/chapter for return)
 */

import { type ReactNode } from 'react';
import { Pressable } from 'react-native';
import { BookmarkIcon } from './icons';

import { useThemeColors } from '@resonance/theme';

interface BookmarkButtonProps {
  bookmarked: boolean;
  onPress: () => void;
  tint?: string;
}

export function BookmarkButton({
  bookmarked,
  onPress,
  tint,
}: BookmarkButtonProps): ReactNode {
  const colors = useThemeColors();
  const resolvedTint = tint ?? colors.textSecondary;

  return (
    <Pressable
      onPress={onPress}
      hitSlop={8}
      style={({ pressed }) => ({
        width: 44,
        height: 44,
        alignItems: 'center',
        justifyContent: 'center',
        opacity: pressed ? 0.55 : 1,
      })}
      accessibilityRole="button"
      accessibilityLabel={bookmarked ? 'Remove bookmark' : 'Add bookmark'}
      accessibilityState={{ checked: bookmarked }}
    >
      <BookmarkIcon
        size={20}
        color={bookmarked ? colors.accent : resolvedTint}
        filled={bookmarked}
      />
    </Pressable>
  );
}
