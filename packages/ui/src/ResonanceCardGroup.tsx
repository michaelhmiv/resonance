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
import { BookmarkIcon, WindIcon, XIcon } from './icons';

import {
  FONT_SCALE_CAPS,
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
  onOpenPastEntry?: (segmentId: string) => void;
  pinnedCardKeys?: Set<string>;
  onTogglePinCard?: (card: ResonanceCard) => void;
  onDismissCard?: (card: ResonanceCard) => void;
}

export function ResonanceCardGroup({
  cards,
  onOpenPassage,
  onOpenPastEntry,
  pinnedCardKeys,
  onTogglePinCard,
  onDismissCard,
}: ResonanceCardGroupProps): ReactNode {
  const colors = useThemeColors();
  const styles = useMemo(() => createStyles(colors), [colors]);

  if (cards.length === 0) return null;

  // Group cards by kind.
  const scripture = cards.filter((c) => c.kind === 'scripture');
  const voices = cards.filter((c) => c.kind === 'voice');
  const highlights = cards.filter((c) => c.kind === 'highlight');
  const past = cards.filter((c) => c.kind === 'past_entry');

  const cardProps = {
    styles,
    colors,
    onOpen: onOpenPassage,
    onOpenPastEntry,
    pinnedCardKeys,
    onTogglePinCard,
    onDismissCard,
  };

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <WindIcon size={14} color={colors.resonance} />
        <Text style={styles.headerText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
          Resonance
        </Text>
      </View>

      {highlights.length > 0 && (
        <View style={styles.section}>
          <Text style={styles.sectionLabel} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
            Your highlights & notes
          </Text>
          {highlights.map((card, i) => (
            <ResonanceCardItem
              key={`h-${card.highlightId ?? card.passageId}-${i}`}
              card={card}
              {...cardProps}
            />
          ))}
        </View>
      )}

      {scripture.length > 0 && (
        <View style={styles.section}>
          <Text style={styles.sectionLabel} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
            Scripture
          </Text>
          {scripture.map((card) => (
            <ResonanceCardItem
              key={`s-${card.passageId}`}
              card={card}
              {...cardProps}
            />
          ))}
        </View>
      )}

      {voices.length > 0 && (
        <View style={styles.section}>
          <Text style={styles.sectionLabel} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
            Voices
          </Text>
          {voices.map((card) => (
            <ResonanceCardItem
              key={`v-${card.passageId}`}
              card={card}
              {...cardProps}
            />
          ))}
        </View>
      )}

      {past.length > 0 && (
        <View style={styles.section}>
          <Text style={styles.sectionLabel} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
            Where you were
          </Text>
          {past.map((card, i) => (
            <ResonanceCardItem
              key={`p-${card.passageId}-${i}`}
              card={card}
              {...cardProps}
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
  colors,
  onOpen,
  onOpenPastEntry,
  pinnedCardKeys,
  onTogglePinCard,
  onDismissCard,
}: {
  card: ResonanceCard;
  styles: ReturnType<typeof createStyles>;
  colors: ThemeColors;
  onOpen?: (passageId: number) => void;
  onOpenPastEntry?: (segmentId: string) => void;
  pinnedCardKeys?: Set<string>;
  onTogglePinCard?: (card: ResonanceCard) => void;
  onDismissCard?: (card: ResonanceCard) => void;
}): ReactNode {
  const pastSegId =
    card.kind === 'past_entry' && card.bookId.startsWith('journal:')
      ? card.bookId.slice('journal:'.length)
      : null;
  const canOpen =
    card.kind === 'past_entry'
      ? Boolean(pastSegId && onOpenPastEntry)
      : card.passageId > 0 && Boolean(onOpen);
  const key = `${card.kind}:${card.bookId}:${card.passageId}:${card.highlightId ?? ''}`;
  const isPinned = Boolean(
    card.pinned || pinnedCardKeys?.has(key) || pinnedCardKeys?.has(card.source)
  );

  const handleOpen = () => {
    if (card.kind === 'past_entry' && pastSegId) {
      onOpenPastEntry?.(pastSegId);
    } else if (card.passageId > 0) {
      onOpen?.(card.passageId);
    }
  };

  return (
    <Pressable
      onPress={handleOpen}
      disabled={!canOpen}
      style={({ pressed }) => [
        styles.card,
        pressed && canOpen && styles.cardPressed,
      ]}
      accessibilityRole={canOpen ? 'button' : 'text'}
      accessibilityLabel={`Resonance: ${card.source}`}
    >
      <View style={styles.topRow}>
        {card.provenance ? (
          <Text
            style={styles.provenance}
            numberOfLines={1}
            maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
          >
            {card.provenance}
          </Text>
        ) : (
          <Text
            style={styles.sourceTop}
            numberOfLines={1}
            maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
          >
            {card.source}
          </Text>
        )}
        {(onTogglePinCard || onDismissCard) ? (
          <View style={styles.iconActions}>
            {onTogglePinCard ? (
              <Pressable
                onPress={() => onTogglePinCard(card)}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={isPinned ? 'Unpin echo' : 'Pin echo'}
              >
                <BookmarkIcon
                  size={13}
                  color={isPinned ? colors.accent : colors.textTertiary}
                  filled={isPinned}
                />
              </Pressable>
            ) : null}
            {onDismissCard ? (
              <Pressable
                onPress={() => onDismissCard(card)}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="Dismiss echo"
              >
                <XIcon size={13} color={colors.textTertiary} />
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>
      <Text style={styles.quote} numberOfLines={3} maxFontSizeMultiplier={FONT_SCALE_CAPS.body}>
        "{card.text}"
      </Text>
      {card.why ? (
        <Text style={styles.whyLine} numberOfLines={2} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
          Why: {card.why}
        </Text>
      ) : null}
      {card.noteText ? (
        <Text style={styles.noteLine} numberOfLines={2} maxFontSizeMultiplier={FONT_SCALE_CAPS.body}>
          Note: {card.noteText}
        </Text>
      ) : null}
      {card.provenance ? (
        <Text style={styles.source} numberOfLines={1} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
          {card.source}
        </Text>
      ) : null}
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
    topRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.xs,
      marginBottom: 4,
    },
    sourceTop: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 11.5,
      color: colors.accent,
    },
    iconActions: {
      flexShrink: 0,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    whyLine: {
      fontFamily: fontFamilies.sans,
      fontSize: 11.5,
      lineHeight: 16,
      color: colors.textTertiary,
      marginTop: 4,
    },
  });
