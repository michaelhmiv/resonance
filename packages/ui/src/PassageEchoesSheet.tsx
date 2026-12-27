/**
 * PassageEchoesSheet — bidirectional semantic Resonance while reading.
 *
 * Shows what across your entire spiritual library and journal echoes the
 * passage you're currently reading:
 *   - Past Journal Entries
 *   - Your Highlights & Margin Notes
 *   - Scripture
 *   - Voices of the Church & Personal Library
 */

import { useEffect, useState, type ReactNode } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  radii,
  spacing,
  useReducedMotion,
  useThemeColors,
  withAlpha,
  type ReaderThemePalette,
} from '@resonance/theme';
import type { ResonanceCard, ResonanceResult } from '@resonance/core';
import { BookmarkIcon, SparklesIcon, XIcon } from './icons';
import { EchoCardsSkeleton } from './PaperSkeleton';

export interface PassageEchoesSheetProps {
  visible: boolean;
  theme: ReaderThemePalette;
  sourceLabel: string;
  passageExcerpt: string;
  loading: boolean;
  result: ResonanceResult | null;
  offline?: boolean;
  onCancel?: () => void;
  onOpenCard?: (card: ResonanceCard) => void;
  onSendToJournal?: (quote: string, source: string) => void;
  pinnedCardKeys?: Set<string>;
  onTogglePinCard?: (card: ResonanceCard) => void;
  onDismissCard?: (card: ResonanceCard) => void;
  onClose: () => void;
  /** Optional bottom safe-area inset passed from mobile host. */
  bottomInset?: number;
}

export function getEchoCardKey(card: ResonanceCard): string {
  return `${card.kind}:${card.bookId}:${card.passageId}:${card.highlightId ?? ''}`;
}

export function PassageEchoesSheet(props: PassageEchoesSheetProps): ReactNode {
  if (!props.visible) return null;
  return <PassageEchoesSheetInner {...props} />;
}

function PassageEchoesSheetInner({
  visible,
  theme,
  sourceLabel,
  passageExcerpt,
  loading,
  result,
  offline = false,
  onCancel,
  onOpenCard,
  onSendToJournal,
  pinnedCardKeys,
  onTogglePinCard,
  onDismissCard,
  onClose,
  bottomInset = 0,
}: PassageEchoesSheetProps): ReactNode {
  const themeColors = useThemeColors();
  const reducedMotion = useReducedMotion();
  const [sentIds, setSentIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (visible) {
      setSentIds(new Set());
    }
  }, [visible, passageExcerpt]);

  const sections: Array<{ title: string; items: ResonanceCard[] }> = [];
  if (result) {
    if (result.pastEntries.length > 0) {
      sections.push({ title: 'In Your Journal', items: result.pastEntries });
    }
    if (result.highlights && result.highlights.length > 0) {
      sections.push({ title: 'Your Highlights & Notes', items: result.highlights });
    }
    if (result.scripture.length > 0) {
      sections.push({ title: 'Scripture Echoes', items: result.scripture });
    }
    if (result.voices.length > 0) {
      sections.push({ title: 'Voices & Library', items: result.voices });
    }
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType={reducedMotion ? 'none' : 'fade'}
      onRequestClose={onClose}
    >
      <View style={[styles.backdrop, { backgroundColor: themeColors.overlayBackdrop }]}>
        <Pressable style={styles.dismissArea} onPress={onClose} accessibilityLabel="Close echoes" />
        <View
          style={[
            styles.sheet,
            { backgroundColor: theme.surface, borderColor: theme.border },
          ]}
        >
          {/* Header */}
          <View style={[styles.header, { borderBottomColor: theme.border }]}>
            <View style={styles.titleRow}>
              <SparklesIcon size={17} color={theme.accent} />
              <Text
                style={[styles.title, { color: theme.textPrimary }]}
                numberOfLines={1}
                maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}
              >
                Resonant Echoes
              </Text>
              {offline ? (
                <View
                  style={[
                    styles.offlineBadge,
                    { borderColor: theme.border, backgroundColor: theme.background },
                  ]}
                >
                  <Text
                    style={[styles.offlineBadgeText, { color: theme.textTertiary }]}
                    maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                  >
                    Offline
                  </Text>
                </View>
              ) : null}
            </View>
            <Pressable
              onPress={onClose}
              hitSlop={10}
              style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Close"
            >
              <XIcon size={18} color={theme.textSecondary} />
            </Pressable>
          </View>

          <ScrollView
            contentContainerStyle={[
              styles.body,
              { paddingBottom: spacing.xxl + Math.max(0, bottomInset) },
            ]}
          >
            {/* Anchor Quote */}
            <View
              style={[
                styles.anchorCard,
                { backgroundColor: theme.background, borderColor: theme.border },
              ]}
            >
              <Text
                style={[styles.anchorRef, { color: theme.textTertiary }]}
                numberOfLines={1}
                maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
              >
                {sourceLabel}
              </Text>
              <Text
                style={[styles.anchorText, { color: theme.textSecondary }]}
                numberOfLines={3}
                maxFontSizeMultiplier={FONT_SCALE_CAPS.body}
              >
                “{passageExcerpt}”
              </Text>
            </View>

            {loading ? (
              <View style={styles.loadingWrap}>
                <EchoCardsSkeleton count={3} />
                <Text
                  style={[styles.stateText, { color: theme.textTertiary }]}
                  maxFontSizeMultiplier={FONT_SCALE_CAPS.body}
                >
                  Listening across your library and journal…
                </Text>
                {onCancel ? (
                  <Pressable
                    onPress={onCancel}
                    style={({ pressed }) => [
                      styles.stopBtn,
                      { borderColor: theme.border, backgroundColor: theme.background },
                      pressed && styles.pressed,
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel="Stop searching for echoes"
                  >
                    <Text
                      style={[styles.stopBtnText, { color: theme.textPrimary }]}
                      maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                    >
                      Stop
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            ) : sections.length === 0 ? (
              <View style={styles.centerState}>
                <Text
                  style={[styles.stateText, { color: theme.textTertiary }]}
                  maxFontSizeMultiplier={FONT_SCALE_CAPS.body}
                >
                  No strong echoes found yet. Make sure the offline embedding engine is ready in Settings, or keep reading and journaling to build connections.
                </Text>
              </View>
            ) : (
              sections.map((sec) => (
                <View key={sec.title} style={styles.section}>
                  <Text
                    style={[styles.sectionTitle, { color: theme.textTertiary }]}
                    maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                  >
                    {sec.title}
                  </Text>
                  {sec.items.map((card, idx) => {
                    const key = getEchoCardKey(card);
                    const renderKey = `${key}-${idx}`;
                    const isSent = sentIds.has(renderKey);
                    const isPinned = Boolean(
                      card.pinned || pinnedCardKeys?.has(key) || pinnedCardKeys?.has(card.source)
                    );
                    const canOpen = Boolean(onOpenCard);
                    const openLabel =
                      card.kind === 'past_entry' ? 'Open in Journal →' : 'Read in Word →';

                    return (
                      <View
                        key={renderKey}
                        style={[
                          styles.echoCard,
                          { backgroundColor: theme.background, borderColor: theme.border },
                        ]}
                      >
                        <View style={styles.echoMetaRow}>
                          <Pressable
                            onPress={() => {
                              if (!canOpen || !onOpenCard) return;
                              onOpenCard(card);
                              onClose();
                            }}
                            disabled={!canOpen}
                            style={({ pressed }) => [
                              styles.metaSourceTap,
                              pressed && canOpen && styles.pressed,
                            ]}
                            accessibilityRole={canOpen ? 'button' : 'text'}
                          >
                            <Text
                              style={[styles.echoSource, { color: theme.accent }]}
                              numberOfLines={1}
                              maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                            >
                              {card.source}
                            </Text>
                          </Pressable>
                          <View style={styles.metaIcons}>
                            {onTogglePinCard ? (
                              <Pressable
                                onPress={() => onTogglePinCard(card)}
                                hitSlop={8}
                                style={({ pressed }) => [
                                  styles.metaIconBtn,
                                  pressed && styles.pressed,
                                ]}
                                accessibilityRole="button"
                                accessibilityLabel={isPinned ? 'Unpin echo' : 'Pin echo'}
                              >
                                <BookmarkIcon
                                  size={14}
                                  color={isPinned ? theme.accent : theme.textTertiary}
                                  filled={isPinned}
                                />
                              </Pressable>
                            ) : null}
                            {onDismissCard ? (
                              <Pressable
                                onPress={() => onDismissCard(card)}
                                hitSlop={8}
                                style={({ pressed }) => [
                                  styles.metaIconBtn,
                                  pressed && styles.pressed,
                                ]}
                                accessibilityRole="button"
                                accessibilityLabel="Dismiss echo as not relevant"
                              >
                                <XIcon size={14} color={theme.textTertiary} />
                              </Pressable>
                            ) : null}
                          </View>
                        </View>

                        <Pressable
                          onPress={() => {
                            if (!canOpen || !onOpenCard) return;
                            onOpenCard(card);
                            onClose();
                          }}
                          disabled={!canOpen}
                          style={({ pressed }) => [
                            styles.cardBodyTap,
                            pressed && canOpen && styles.pressed,
                          ]}
                          accessibilityRole={canOpen ? 'button' : 'text'}
                        >
                          {card.provenance ? (
                            <Text
                              style={[styles.provenance, { color: theme.textTertiary }]}
                              maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                            >
                              {card.provenance}
                            </Text>
                          ) : null}
                          <Text
                            style={[styles.echoText, { color: theme.textPrimary }]}
                            numberOfLines={5}
                            maxFontSizeMultiplier={FONT_SCALE_CAPS.body}
                          >
                            {card.text}
                          </Text>
                          {card.why ? (
                            <Text
                              style={[styles.whyText, { color: theme.textTertiary }]}
                              numberOfLines={2}
                              maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                            >
                              Why: {card.why}
                            </Text>
                          ) : null}
                          {card.noteText ? (
                            <View
                              style={[
                                styles.noteBubble,
                                {
                                  borderLeftColor: theme.accent,
                                  backgroundColor: withAlpha(theme.accent, 0.08),
                                },
                              ]}
                            >
                              <Text
                                style={[styles.noteBubbleText, { color: theme.textSecondary }]}
                                maxFontSizeMultiplier={FONT_SCALE_CAPS.body}
                              >
                                Note: {card.noteText}
                              </Text>
                            </View>
                          ) : null}
                        </Pressable>

                        <View style={styles.cardFooter}>
                          {onOpenCard ? (
                            <Pressable
                              onPress={() => {
                                onOpenCard(card);
                                onClose();
                              }}
                              hitSlop={6}
                              style={({ pressed }) => [styles.cardActionBtn, pressed && styles.pressed]}
                              accessibilityRole="button"
                            >
                              <Text
                                style={[styles.cardAction, { color: theme.accent }]}
                                maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                              >
                                {openLabel}
                              </Text>
                            </Pressable>
                          ) : (
                            <View />
                          )}
                          {onSendToJournal ? (
                            <Pressable
                              onPress={() => {
                                if (isSent) return;
                                onSendToJournal(card.text, card.source);
                                setSentIds((prev) => new Set(prev).add(renderKey));
                              }}
                              disabled={isSent}
                              hitSlop={6}
                              style={({ pressed }) => [
                                styles.cardActionBtn,
                                pressed && !isSent && styles.pressed,
                              ]}
                              accessibilityRole="button"
                              accessibilityState={{ disabled: isSent }}
                              accessibilityLabel={
                                isSent ? 'Sent to journal' : `Send ${card.source} to journal`
                              }
                            >
                              <Text
                                style={[
                                  styles.cardActionMuted,
                                  { color: isSent ? theme.accent : theme.textSecondary },
                                ]}
                                maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                              >
                                {isSent ? 'Sent ✓' : '+ Journal'}
                              </Text>
                            </Pressable>
                          ) : null}
                        </View>
                      </View>
                    );
                  })}
                </View>
              ))
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  pressed: {
    opacity: 0.6,
  },
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  dismissArea: {
    flex: 1,
  },
  sheet: {
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderTopWidth: StyleSheet.hairlineWidth,
    maxHeight: '82%',
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  titleRow: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  title: {
    flexShrink: 1,
    fontFamily: fontFamilies.serifSemibold,
    fontSize: 19,
  },
  closeBtn: {
    flexShrink: 0,
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: {
    padding: spacing.lg,
    gap: spacing.lg,
    paddingBottom: spacing.xxl,
  },
  anchorCard: {
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    padding: spacing.md,
    gap: 4,
    overflow: 'hidden',
  },
  anchorRef: {
    fontFamily: fontFamilies.sansSemibold,
    fontSize: 11,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  anchorText: {
    fontFamily: fontFamilies.serifItalic,
    fontStyle: 'italic',
    fontSize: 15,
    lineHeight: 22,
  },
  loadingWrap: {
    paddingVertical: spacing.sm,
    gap: spacing.md,
  },
  centerState: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: spacing.xl,
    gap: spacing.md,
  },
  stateText: {
    fontFamily: fontFamilies.serifItalic,
    fontStyle: 'italic',
    fontSize: 15.5,
    textAlign: 'center',
    lineHeight: 22,
  },
  section: {
    gap: spacing.sm,
  },
  sectionTitle: {
    fontFamily: fontFamilies.sansSemibold,
    fontSize: 11.5,
    textTransform: 'uppercase',
    letterSpacing: 0.7,
  },
  echoCard: {
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    padding: spacing.md,
    gap: 6,
    overflow: 'hidden',
  },
  echoMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  echoSource: {
    fontFamily: fontFamilies.sansSemibold,
    fontSize: 12.5,
    flex: 1,
    minWidth: 0,
  },
  provenance: {
    fontFamily: fontFamilies.sans,
    fontSize: 11,
  },
  echoText: {
    fontFamily: fontFamilies.serif,
    fontSize: 16,
    lineHeight: 23,
  },
  noteBubble: {
    borderLeftWidth: 2,
    paddingLeft: spacing.sm,
    paddingVertical: 4,
    borderRadius: 4,
  },
  noteBubbleText: {
    fontFamily: fontFamilies.serifItalic,
    fontStyle: 'italic',
    fontSize: 14,
  },
  cardFooter: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingTop: 2,
  },
  cardActionBtn: {
    minHeight: 34,
    justifyContent: 'center',
    paddingVertical: 6,
    paddingHorizontal: 4,
  },
  cardAction: {
    fontFamily: fontFamilies.sansSemibold,
    fontSize: 12.5,
  },
  cardActionMuted: {
    fontFamily: fontFamilies.sansMedium,
    fontSize: 12.5,
  },
  offlineBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  offlineBadgeText: {
    fontFamily: fontFamilies.sansMedium,
    fontSize: 10.5,
  },
  stopBtn: {
    alignSelf: 'center',
    minHeight: 36,
    paddingHorizontal: spacing.lg,
    paddingVertical: 7,
    borderRadius: radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
    justifyContent: 'center',
  },
  stopBtnText: {
    fontFamily: fontFamilies.sansSemibold,
    fontSize: 12.5,
  },
  metaSourceTap: {
    flex: 1,
    minWidth: 0,
  },
  metaIcons: {
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  metaIconBtn: {
    width: 30,
    height: 30,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardBodyTap: {
    gap: 5,
  },
  whyText: {
    fontFamily: fontFamilies.sans,
    fontSize: 11.5,
    lineHeight: 16,
  },
});
