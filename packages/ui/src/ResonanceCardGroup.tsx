/**
 * Resonance card group — renders surfaced Scripture, voices, and past
 * entries as elegant inline cards within the journal flow.
 *
 * These appear after the user pauses writing, showing what the heart's
 * words resonate with. Quiet, not pushy — cards sit in the flow and
 * can be dismissed by continuing to type.
 *
 * (design spec §5.7 — resonance cards from the user's writing;
 *  §7.2 — appearance and interaction)
 */

import { useMemo, type ReactNode } from 'react';
import { Pressable, Text, View, StyleSheet } from 'react-native';
import { WindIcon } from './icons';

import {
  fontFamilies,
  radii,
  serifText,
  spacing,
  useThemeColors,
  type ThemeColors,
} from '@resonance/theme';
import type { ResonanceCard } from '@resonance/core';

interface ResonanceCardGroupProps {
  cards: ResonanceCard[];
  onOpenPassage?: (passageId: number) => void;
}

export function ResonanceCardGroup({
  cards,
  onOpenPassage,
}: ResonanceCardGroupProps): ReactNode {
  const colors = useThemeColors();
  const styles = useMemo(() => createStyles(colors), [colors]);

  if (cards.length === 0) return null;

  // Group cards by kind.
  const scripture = cards.filter((c) => c.kind === 'scripture');
  const voices = cards.filter((c) => c.kind === 'voice');
  const highlights = cards.filter((c) => c.kind === 'highlight');
  const past = cards.filter((c) => c.kind === 'past_entry');

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <WindIcon size={14} color={colors.resonance} />
        <Text style={styles.headerText}>Resonance</Text>
      </View>

      {highlights.length > 0 && (
        <View style={styles.section}>
          <Text style={styles.sectionLabel}>Your highlights & notes</Text>
          {highlights.map((card, i) => (
            <ResonanceCardItem
              key={`h-${card.highlightId ?? card.passageId}-${i}`}
              card={card}
              styles={styles}
              onOpen={onOpenPassage}
            />
          ))}
        </View>
      )}

      {scripture.length > 0 && (
        <View style={styles.section}>
          <Text style={styles.sectionLabel}>Scripture</Text>
          {scripture.map((card) => (
            <ResonanceCardItem
              key={`s-${card.passageId}`}
              card={card}
              styles={styles}
              onOpen={onOpenPassage}
            />
          ))}
        </View>
      )}

      {voices.length > 0 && (
        <View style={styles.section}>
          <Text style={styles.sectionLabel}>Voices</Text>
          {voices.map((card) => (
            <ResonanceCardItem
              key={`v-${card.passageId}`}
              card={card}
              styles={styles}
              onOpen={onOpenPassage}
            />
          ))}
        </View>
      )}

      {past.length > 0 && (
        <View style={styles.section}>
          <Text style={styles.sectionLabel}>Where you were</Text>
          {past.map((card, i) => (
            <ResonanceCardItem
              key={`p-${card.passageId}-${i}`}
              card={card}
              styles={styles}
              onOpen={onOpenPassage}
            />
          ))}
        </View>
      )}
    </View>
  );
}

// ── Individual card ──────────────────────────────────────────────────────────

function ResonanceCardItem({
  card,
  styles,
  onOpen,
}: {
  card: ResonanceCard;
  styles: ReturnType<typeof createStyles>;
  onOpen?: (passageId: number) => void;
}): ReactNode {
  const canOpen = card.kind !== 'past_entry' && card.passageId > 0;

  return (
    <Pressable
      onPress={() => canOpen && onOpen?.(card.passageId)}
      disabled={!canOpen}
      style={({ pressed }) => [
        styles.card,
        pressed && styles.cardPressed,
      ]}
      accessibilityRole={canOpen ? 'button' : 'text'}
      accessibilityLabel={`Resonance: ${card.source}`}
    >
      {card.provenance ? (
        <Text style={styles.provenance} numberOfLines={1}>{card.provenance}</Text>
      ) : null}
      <Text style={styles.quote} numberOfLines={3}>
        "{card.text}"
      </Text>
      {card.noteText ? (
        <Text style={styles.noteLine} numberOfLines={2}>
          Note: {card.noteText}
        </Text>
      ) : null}
      <Text style={styles.source} numberOfLines={1}>{card.source}</Text>
    </Pressable>
  );
}

// ── Styles ───────────────────────────────────────────────────────────────────

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    container: {
      paddingVertical: spacing.md,
      gap: spacing.md,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      paddingBottom: spacing.xs,
    },
    headerText: {
      flexShrink: 1,
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      letterSpacing: 0.6,
      textTransform: 'uppercase',
      color: colors.resonance,
    },
    section: {
      gap: spacing.sm,
    },
    sectionLabel: {
      fontFamily: fontFamilies.sans,
      fontSize: 11,
      letterSpacing: 0.4,
      color: colors.textTertiary,
      textTransform: 'uppercase',
    },
    card: {
      backgroundColor: colors.surface,
      borderColor: colors.border,
      borderWidth: StyleSheet.hairlineWidth,
      borderRadius: radii.sm,
      padding: spacing.md,
      overflow: 'hidden',
    },
    cardPressed: {
      backgroundColor: colors.surfaceElevated,
    },
    provenance: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 10.5,
      color: colors.accent,
      marginBottom: 4,
    },
    quote: {
      ...serifText,
      fontFamily: fontFamilies.serifItalic,
      fontStyle: 'italic',
      fontSize: 15,
      lineHeight: 22,
      color: colors.textPrimary,
    },
    noteLine: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      lineHeight: 17,
      color: colors.textSecondary,
      marginTop: 5,
    },
    source: {
      fontFamily: fontFamilies.sans,
      fontSize: 11,
      letterSpacing: 0.3,
      color: colors.textTertiary,
      marginTop: spacing.xs,
    },
  });
