/**
 * ReaderGestureLayer (web fallback) — pass-through wrapper without native
 * gesture-handler dependencies so Next.js web builds stay clean.
 */

import type { ReactNode } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';

export interface ReaderGestureLayerProps {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  enabled?: boolean;
  onSwipePrevChapter?: () => void;
  onSwipeNextChapter?: () => void;
  fontSize: number;
  minFontSize?: number;
  maxFontSize?: number;
  onPreviewFontSize?: (px: number) => void;
  onCommitFontSize?: (px: number) => void;
}

export function ReaderGestureLayer({
  children,
  style,
}: ReaderGestureLayerProps): ReactNode {
  return <View style={[{ flex: 1 }, style]}>{children}</View>;
}
