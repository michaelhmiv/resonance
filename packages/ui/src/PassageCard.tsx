/**
 * Passage card — a reusable surface for quoting a passage: serif italic body,
 * a quiet source line, and a "Read in Word" action. Used by search results and
 * resonance cards throughout the app.
 *
 * Hairline border, no drop shadow, cream background. Serif-forward.
 *
 * (design spec §6.4: search results as passage cards)
 */

import { useMemo, type ReactNode } from 'react';
import { Pressable, Text, View, StyleSheet } from 'react-native';

import {
  fontFamilies,
  layout,
  metadataText,
  radii,
  serifQuote,
  spacing,
  useThemeColors,
  type ThemeColors,
} from '@resonance/theme';

export interface PassageCardProps {
  /** The quoted text. */
  text: string;
  /** Human-readable source line, e.g. "Genesis 1:1 (WEB)" or "Augustine — Confessions". */
  source: string;
  /** Navigate to the passage in the Word tab reading surface. */
  onPressRead?: () => void;
  /** Optional secondary annotation / note rendered under the source line. */
  note?: string;
}

export function PassageCard({
  text,
  source,
  onPressRead,
  note,
}: PassageCardProps): ReactNode {
  const colors = useThemeColors();
  const styles = useMemo(() => createStyles(colors), [colors]);

  return (
    <View style={[styles.card, { padding: layout.cardPadding }]}>
      <Text style={styles.quote}>"{text}"</Text>

      <View style={styles.footer}>
        <View style={styles.sourceWrap}>
          <Text style={styles.source} numberOfLines={2}>{source}</Text>
          {note ? <Text style={styles.note}>{note}</Text> : null}
        </View>
        {onPressRead ? (
          <Pressable
            onPress={onPressRead}
            hitSlop={8}
            style={({ pressed }) => [styles.actionBtn, pressed && styles.pressed]}
            accessibilityRole="button"
          >
            <Text style={styles.action} numberOfLines={1}>Read in Word →</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    pressed: {
      opacity: 0.6,
    },
    card: {
      backgroundColor: colors.surface,
      borderColor: colors.border,
      borderWidth: StyleSheet.hairlineWidth,
      borderRadius: radii.md,
      overflow: 'hidden',
    },
    quote: {
      ...serifQuote,
      fontStyle: 'italic',
      color: colors.textPrimary,
    },
    footer: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      justifyContent: 'space-between',
      gap: spacing.md,
      marginTop: spacing.md,
    },
    sourceWrap: {
      flex: 1,
      minWidth: 0,
    },
    source: {
      ...metadataText,
      color: colors.textSecondary,
      textTransform: 'none',
    },
    note: {
      fontFamily: fontFamilies.serifItalic,
      fontStyle: 'italic',
      fontSize: 13,
      lineHeight: 18,
      color: colors.textTertiary,
      marginTop: spacing.xs,
    },
    actionBtn: {
      flexShrink: 0,
      minHeight: 40,
      justifyContent: 'center',
      paddingVertical: 4,
    },
    action: {
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 13,
      letterSpacing: 0.3,
      color: colors.accent,
    },
  });
