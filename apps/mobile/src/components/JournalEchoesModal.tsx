/**
 * JournalEchoesModal — gated page-sheet modal for Quiet Echoes.
 *
 * Unmounts completely when `visible={false}` or `request` is null so closed
 * Echoes modals never subscribe to `useNetworkStore`, `useSettingsStore`, or
 * `useOpenRouterStore` while typing inside `JournalScreen`.
 */

import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  parseVerseRefParts,
  type ResonanceCard,
  type ResonanceResult,
} from '@resonance/core';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  layout,
  radii,
  serifText,
  spacing,
  useReducedMotion,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';
import {
  EchoCardsSkeleton,
  getEchoCardKey,
  hapticLight,
  hapticSelection,
  showToast,
} from '@resonance/ui';
import {
  getPinnedEchoes,
  removePinnedEcho,
  upsertPinnedEcho,
  type PinnedEchoRow,
} from '../db/queries/readingQueries';
import { notifyDurableDataChanged } from '../backup/backupDirtyNotifier';
import { findResonance } from '../embedding/resonanceService';
import { recordOfflinePatternFeedback } from '../embedding/offlinePatternsStore';
import { useOpenRouterStore } from '../openrouter/openrouterStore';
import { useSettingsStore } from '../settings/settingsStore';
import { useNetworkStore } from '../utils/networkStore';

export interface JournalEchoRequest {
  nonce: number;
  queryText: string;
  segmentId?: string;
  segmentType?: 'text' | 'voice' | 'photo' | 'video';
}

export interface JournalEchoesModalProps {
  visible: boolean;
  request: JournalEchoRequest | null;
  onClose: () => void;
  onOpenCard: (card: ResonanceCard) => void;
  onOpenSettings: () => void;
}

const stylesCache = new WeakMap<ThemeColors, ReturnType<typeof createStyles>>();
function getStyles(colors: ThemeColors) {
  let cached = stylesCache.get(colors);
  if (!cached) {
    cached = createStyles(colors);
    stylesCache.set(colors, cached);
  }
  return cached;
}

export const JournalEchoesModal = memo(function JournalEchoesModal(
  props: JournalEchoesModalProps
): ReactNode {
  if (!props.visible || !props.request) return null;
  return (
    <JournalEchoesModalInner
      request={props.request}
      onClose={props.onClose}
      onOpenCard={props.onOpenCard}
      onOpenSettings={props.onOpenSettings}
    />
  );
});

function JournalEchoesModalInner({
  request,
  onClose,
  onOpenCard,
  onOpenSettings,
}: {
  request: JournalEchoRequest;
  onClose: () => void;
  onOpenCard: (card: ResonanceCard) => void;
  onOpenSettings: () => void;
}): ReactNode {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const reducedMotion = useReducedMotion();
  const insets = useSafeAreaInsets();

  const isOffline = useNetworkStore((s) => s.isOffline);
  const developerOptionsEnabled = useSettingsStore((s) => s.developerOptionsEnabled);
  const hasOpenRouterKey = useOpenRouterStore((s) => s.hasKey);
  const routingMode = useOpenRouterStore((s) => s.routingMode);
  const orFeatures = useOpenRouterStore((s) => s.features);

  const [echoLoading, setEchoLoading] = useState(true);
  const [echoResult, setEchoResult] = useState<ResonanceResult | null>(null);
  const [pinnedEchoMap, setPinnedEchoMap] = useState<Map<string, string>>(() => new Map());
  const [dismissedEchoKeys, setDismissedEchoKeys] = useState<Set<string>>(() => new Set());
  const echoAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    let active = true;
    void getPinnedEchoes().then((rows) => {
      if (!active) return;
      const next = new Map<string, string>();
      for (const r of rows) {
        const key = r.target_passage_id
          ? `p:${r.target_passage_id}`
          : `${r.target_kind}:${r.target_book_id ?? ''}:${r.target_ref}`;
        next.set(key, r.id);
      }
      setPinnedEchoMap(next);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    echoAbortRef.current?.abort();
    const controller = new AbortController();
    echoAbortRef.current = controller;
    setDismissedEchoKeys(new Set());
    setEchoLoading(true);
    setEchoResult(null);

    const meta =
      request.segmentId || request.segmentType
        ? { segmentId: request.segmentId, segmentType: request.segmentType }
        : undefined;

    void (async () => {
      try {
        const res = await findResonance(request.queryText, {
          ...meta,
          signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          setEchoResult(res);
        }
      } catch {
        // Non-fatal or aborted
      } finally {
        if (!controller.signal.aborted) {
          setEchoLoading(false);
        }
      }
    })();

    return () => {
      controller.abort();
      if (echoAbortRef.current === controller) {
        echoAbortRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request.nonce]);

  const handleClose = useCallback(() => {
    echoAbortRef.current?.abort();
    echoAbortRef.current = null;
    setEchoLoading(false);
    onClose();
  }, [onClose]);

  const handleStopEchoes = useCallback(() => {
    echoAbortRef.current?.abort();
    echoAbortRef.current = null;
    setEchoLoading(false);
  }, []);

  const handleTogglePinEcho = useCallback(
    async (card: ResonanceCard) => {
      const key = getEchoCardKey(card);
      const existingId = pinnedEchoMap.get(key);
      if (existingId) {
        setPinnedEchoMap((prev) => {
          const next = new Map(prev);
          next.delete(key);
          return next;
        });
        await removePinnedEcho(existingId);
        notifyDurableDataChanged('pinned_echoes');
        hapticSelection();
        showToast({ message: 'Removed saved echo', durationMs: 1800 });
        return;
      }
      const parsed = parseVerseRefParts(card.source);
      const now = Date.now();
      const row: PinnedEchoRow = {
        id: `pe_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
        source_kind: request.segmentType ?? 'text',
        source_id: request.segmentId ?? '',
        source_excerpt: request.queryText.slice(0, 240),
        target_kind: card.kind,
        target_id: key,
        target_ref: card.source,
        target_book_id: card.bookId || null,
        target_chapter: parsed.chapter ?? null,
        target_verse: parsed.verse ?? null,
        target_passage_id: card.passageId || null,
        target_text: card.text,
        why_summary: card.why ?? null,
        created_at: now,
        updated_at: now,
      };
      setPinnedEchoMap((prev) => {
        const next = new Map(prev);
        next.set(key, row.id);
        return next;
      });
      await upsertPinnedEcho(row);
      notifyDurableDataChanged('pinned_echoes');
      hapticLight();
      showToast({ message: 'Saved echo to Patterns', durationMs: 2000 });
    },
    [pinnedEchoMap, request.segmentType, request.segmentId, request.queryText]
  );

  const handleDismissEcho = useCallback((card: ResonanceCard) => {
    const key = getEchoCardKey(card);
    setDismissedEchoKeys((prev) => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
    hapticSelection();
    void recordOfflinePatternFeedback({
      action: 'dismissed',
      surface: 'echo',
      itemId: key,
      metadata: {
        ref: card.source,
        passageId: card.passageId || undefined,
        bookId: card.bookId || undefined,
      },
    });
    showToast({ message: 'Echo dismissed · tuning future matches', durationMs: 2000 });
  }, []);

  return (
    <Modal
      visible
      animationType={reducedMotion ? 'none' : 'slide'}
      presentationStyle="pageSheet"
      onRequestClose={handleClose}
    >
      <View
        style={[
          styles.echoSheet,
          { paddingTop: Platform.OS === 'android' ? insets.top : 0 },
        ]}
      >
        <View style={styles.echoHeader}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <View style={styles.echoTitleRow}>
              <Text style={styles.echoTitle} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
                ✦ Echoes
              </Text>
              {isOffline ? (
                <View style={styles.echoOfflineBadge}>
                  <Text
                    style={styles.echoOfflineBadgeText}
                    maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                  >
                    Offline
                  </Text>
                </View>
              ) : null}
            </View>
            <Text
              style={styles.echoEngineSub}
              numberOfLines={1}
              maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
            >
              {isOffline
                ? 'On-Device · Offline Echoes active'
                : !developerOptionsEnabled
                  ? hasOpenRouterKey && routingMode !== 'local_only'
                    ? 'Resonance Cloud'
                    : 'On-Device (Offline)'
                  : hasOpenRouterKey && routingMode !== 'local_only'
                    ? `Cloud · DeepSeek F3 + Decision 2`
                    : 'On-Device · Voyage-4-Nano 512d'}
            </Text>
          </View>
          <Pressable
            onPress={handleClose}
            hitSlop={10}
            style={({ pressed }) => [styles.echoCloseBtn, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Close echoes"
          >
            <Feather name="x" size={22} color={colors.textPrimary} />
          </Pressable>
        </View>
        {echoLoading ? (
          <ScrollView contentContainerStyle={styles.echoList}>
            <View style={styles.echoLoadingRow}>
              <Text
                style={styles.echoEngineSub}
                maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
              >
                Finding resonant passages…
              </Text>
              <Pressable
                onPress={handleStopEchoes}
                style={({ pressed }) => [styles.echoStopBtn, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel="Stop echo search"
              >
                <Text
                  style={styles.echoStopBtnText}
                  maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                >
                  Stop
                </Text>
              </Pressable>
            </View>
            <EchoCardsSkeleton count={4} />
          </ScrollView>
        ) : (() => {
          const groups = [
            { title: 'Scripture', list: echoResult?.scripture ?? [] },
            { title: 'Voices & Library', list: echoResult?.voices ?? [] },
            { title: 'Past Memories', list: echoResult?.pastEntries ?? [] },
            { title: 'Your Highlights', list: echoResult?.highlights ?? [] },
          ]
            .map((g) => ({
              ...g,
              list: g.list.filter((c) => !dismissedEchoKeys.has(getEchoCardKey(c))),
            }))
            .filter((g) => g.list.length > 0);

          if (groups.length === 0) {
            return (
              <View style={[styles.center, { flex: 1, padding: spacing.xl, gap: spacing.md }]}>
                <Text style={styles.echoEmpty}>
                  Quiet — no strong echoes surfaced for this memory yet.
                </Text>
                {developerOptionsEnabled &&
                hasOpenRouterKey &&
                routingMode !== 'local_only' &&
                orFeatures.embeddings &&
                !useOpenRouterStore.getState().embeddingModel.toLowerCase().includes('voyage-4') ? (
                  <Pressable
                    onPress={() => {
                      handleClose();
                      onOpenSettings();
                    }}
                    style={({ pressed }) => [styles.echoSettingsBtn, pressed && styles.pressed]}
                  >
                    <Text style={styles.echoSettingsBtnText}>
                      Check index coverage &amp; Re-embed in Settings
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            );
          }

          return (
            <ScrollView
              contentContainerStyle={[
                styles.echoList,
                { paddingBottom: Math.max(spacing.xl, insets.bottom + spacing.md) },
              ]}
            >
              {groups.map((group) => (
                <View key={group.title} style={{ gap: spacing.xs }}>
                  <Text
                    style={styles.echoGroupTitle}
                    maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                  >
                    {group.title}
                  </Text>
                  {group.list.map((card, i) => {
                    const cardKey = getEchoCardKey(card);
                    const isPinned = pinnedEchoMap.has(cardKey);
                    const isPastEntry =
                      card.kind === 'past_entry' || card.bookId?.startsWith('journal:');
                    const canOpen = Boolean(card.bookId);
                    return (
                      <View key={`${cardKey}-${i}`} style={styles.echoCard}>
                        <Pressable
                          disabled={!canOpen}
                          onPress={() => onOpenCard(card)}
                          style={({ pressed }) => [canOpen && pressed && styles.pressed, { gap: 4 }]}
                          accessibilityRole={canOpen ? 'button' : 'text'}
                          accessibilityLabel={
                            isPastEntry
                              ? `Open journal entry ${card.source}`
                              : `Read ${card.source} in Word`
                          }
                        >
                          <Text style={styles.echoCardText}>{card.text}</Text>
                          {card.why ? (
                            <Text style={styles.echoCardWhy} numberOfLines={2}>
                              {card.why}
                            </Text>
                          ) : null}
                        </Pressable>
                        <View style={styles.echoCardFooter}>
                          <Text
                            style={styles.echoCardSource}
                            numberOfLines={1}
                            maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                          >
                            {card.source}
                          </Text>
                          <View style={styles.echoCardActions}>
                            {canOpen ? (
                              <Pressable
                                onPress={() => onOpenCard(card)}
                                hitSlop={8}
                                style={({ pressed }) => pressed && styles.pressed}
                                accessibilityRole="button"
                              >
                                <Text
                                  style={styles.echoReadLink}
                                  maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                                >
                                  {isPastEntry ? 'Open in Journal →' : 'Read in Word →'}
                                </Text>
                              </Pressable>
                            ) : null}
                            <Pressable
                              onPress={() => void handleTogglePinEcho(card)}
                              hitSlop={8}
                              style={({ pressed }) => [
                                styles.echoActionIconBtn,
                                isPinned && styles.echoActionIconBtnActive,
                                pressed && styles.pressed,
                              ]}
                              accessibilityRole="button"
                              accessibilityLabel={isPinned ? 'Remove saved echo' : 'Save echo'}
                              accessibilityState={{ selected: isPinned }}
                            >
                              <Feather
                                name="bookmark"
                                size={14}
                                color={isPinned ? colors.accent : colors.textTertiary}
                              />
                            </Pressable>
                            <Pressable
                              onPress={() => handleDismissEcho(card)}
                              hitSlop={8}
                              style={({ pressed }) => [
                                styles.echoActionIconBtn,
                                pressed && styles.pressed,
                              ]}
                              accessibilityRole="button"
                              accessibilityLabel={`Dismiss echo ${card.source}`}
                            >
                              <Feather name="x" size={14} color={colors.textTertiary} />
                            </Pressable>
                          </View>
                        </View>
                      </View>
                    );
                  })}
                </View>
              ))}
            </ScrollView>
          );
        })()}
      </View>
    </Modal>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    center: {
      justifyContent: 'center',
      alignItems: 'center',
    },
    pressed: {
      opacity: 0.6,
    },
    echoSheet: {
      flex: 1,
      backgroundColor: colors.background,
    },
    echoHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: layout.screenPaddingX,
      paddingVertical: spacing.md,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    echoTitle: {
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 22,
      color: colors.textPrimary,
    },
    echoEngineSub: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      color: colors.textTertiary,
      marginTop: 2,
    },
    echoCloseBtn: {
      width: 44,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
    },
    echoList: {
      padding: layout.screenPaddingX,
      gap: spacing.md,
    },
    echoGroupTitle: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      letterSpacing: 0.5,
      textTransform: 'uppercase',
      color: colors.textTertiary,
      marginBottom: 2,
    },
    echoCard: {
      backgroundColor: colors.surface,
      borderRadius: radii.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      padding: spacing.md,
      gap: spacing.xs,
    },
    echoCardText: {
      ...serifText,
      fontSize: 16,
      lineHeight: 24,
      color: colors.textPrimary,
    },
    echoCardFooter: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      marginTop: 4,
    },
    echoCardSource: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.textSecondary,
    },
    echoReadLink: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12.5,
      color: colors.accent,
    },
    echoEmpty: {
      fontFamily: fontFamilies.serifItalic,
      fontStyle: 'italic',
      fontSize: 16,
      color: colors.textSecondary,
      textAlign: 'center',
    },
    echoSettingsBtn: {
      paddingHorizontal: spacing.md,
      paddingVertical: 10,
      borderRadius: radii.pill,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    echoSettingsBtnText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13,
      color: colors.accent,
    },
    echoTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs + 2,
    },
    echoOfflineBadge: {
      paddingHorizontal: 8,
      paddingVertical: 2,
      borderRadius: radii.pill,
      backgroundColor: colors.accentSoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    echoOfflineBadgeText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 11,
      color: colors.accent,
    },
    echoLoadingRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      marginBottom: spacing.xs,
    },
    echoStopBtn: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: radii.pill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    echoStopBtnText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.textSecondary,
    },
    echoCardWhy: {
      fontFamily: fontFamilies.sans,
      fontStyle: 'italic',
      fontSize: 12,
      lineHeight: 17,
      color: colors.textTertiary,
    },
    echoCardActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      flexShrink: 0,
    },
    echoActionIconBtn: {
      width: 30,
      height: 30,
      borderRadius: 15,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.background,
    },
    echoActionIconBtnActive: {
      backgroundColor: colors.accentSoft,
      borderColor: colors.accent,
    },
  });
