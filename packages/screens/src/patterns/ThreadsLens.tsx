/**
 * ThreadsLens — surfaces hidden cross-day connections:
 *   1. Quiet "Recently" summary
 *   2. Hero "✦ What Kept Finding You" (passages & voices circling your life,
 *      with "not opened yet" cue, expandable evidence, Open in Word jump,
 *      and Keep / Not quite feedback)
 *   3. "Trails Across Days" multi-hop timelines
 */

import { useState, useCallback, useMemo, type ReactNode } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  parseVerseRefParts,
  type FindingYouSignal,
  type PatternFeedbackInput,
  type PatternTrail,
  type PatternsSummary,
} from '@resonance/core';
import {
  fontFamilies,
  useThemeColors,
  webFontWeight,
  type ThemeColors,
} from '@resonance/theme';

interface ThreadsLensProps {
  summary: PatternsSummary | null;
  error: string | null;
  onFeedback: (input: PatternFeedbackInput) => Promise<void>;
  onNavigateToBook?: (bookId: string, chapter?: number, verse?: number) => void;
}

const STEP_COLORS: Record<string, string> = {
  journal: '#8b7355',
  reading: '#6b9e6b',
  highlight: '#c9a25a',
  note: '#7d79a8',
  bookmark: '#b86f52',
  echo: '#c9a25a',
  voice: '#6f8fb8',
};

export function ThreadsLens({
  summary,
  error,
  onFeedback,
  onNavigateToBook,
}: ThreadsLensProps): ReactNode {
  const colors = useThemeColors();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [keptIds, setKeptIds] = useState<Set<string>>(new Set());
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(new Set());

  const findingYou = (summary?.findingYou ?? []).filter((f) => !dismissedIds.has(f.id));
  const trails = summary?.trails ?? [];
  const themes = summary?.themes ?? [];

  const toggleExpand = useCallback(
    (item: FindingYouSignal) => {
      setExpandedIds((prev) => {
        const next = new Set(prev);
        if (next.has(item.id)) {
          next.delete(item.id);
        } else {
          next.add(item.id);
          void onFeedback({
            action: 'opened',
            surface: 'echo',
            itemId: item.id,
            edgeId: item.edgeIds[0],
            metadata: { ref: item.ref },
          });
        }
        return next;
      });
    },
    [onFeedback],
  );

  const handleKeep = useCallback(
    (item: FindingYouSignal) => {
      setKeptIds((prev) => {
        const next = new Set(prev);
        if (next.has(item.id)) next.delete(item.id);
        else next.add(item.id);
        return next;
      });
      void onFeedback({
        action: 'saved',
        surface: 'echo',
        itemId: item.id,
        edgeId: item.edgeIds[0],
        metadata: { ref: item.ref },
      });
    },
    [onFeedback],
  );

  const handleDismiss = useCallback(
    (item: FindingYouSignal) => {
      setDismissedIds((prev) => new Set(prev).add(item.id));
      void onFeedback({
        action: 'dismissed',
        surface: 'echo',
        itemId: item.id,
        edgeId: item.edgeIds[0],
        metadata: { ref: item.ref },
      });
    },
    [onFeedback],
  );

  const handleOpenPassage = useCallback(
    (ref: string, bookId?: string | null, bookName?: string) => {
      if (!onNavigateToBook) return;
      const parsed = parseVerseRefParts(ref);
      const targetBookId =
        bookId ||
        (parsed.book ? `web_${parsed.book.replace(/\s+/g, '_')}` : bookName ? `web_${bookName.replace(/\s+/g, '_')}` : '');
      if (!targetBookId) return;
      onNavigateToBook(targetBookId, parsed.chapter ?? undefined, parsed.verse ?? undefined);
    },
    [onNavigateToBook],
  );

  return (
    <View style={styles.root}>
      {/* Recently */}
      <View style={styles.card}>
        <Text style={styles.recentlyText}>
          {summary?.recently ?? 'Patterns need a few traces: journal entries, readings, highlights, or notes.'}
        </Text>
        {error ? <Text style={styles.hint}>Using local data — some patterns may be limited.</Text> : null}
      </View>

      {/* Hero: What Kept Finding You */}
      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionLabel}>What Kept Finding You</Text>
          <Text style={styles.sectionSub}>✦ semantic echoes</Text>
        </View>

        {findingYou.length > 0 ? (
          findingYou.map((item) => {
            const expanded = expandedIds.has(item.id);
            const kept = keptIds.has(item.id);
            return (
              <View key={item.id} style={styles.card}>
                <Pressable
                  onPress={() => toggleExpand(item)}
                  style={({ pressed }) => [styles.fyHeader, pressed && styles.pressed]}
                  accessibilityRole="button"
                  accessibilityState={{ expanded }}
                  accessibilityLabel={`${item.ref}. ${expanded ? 'Hide evidence' : 'Show evidence'}`}
                >
                  <View style={styles.fyTitleWrap}>
                    <View style={styles.fyTitleRow}>
                      <View
                        style={[
                          styles.kindDot,
                          { backgroundColor: item.kind === 'scripture' ? colors.resonance : '#6f8fb8' },
                        ]}
                      />
                      <Text style={styles.fyRef}>{item.ref}</Text>
                      {item.neverRead ? (
                        <View style={styles.unreadPill}>
                          <Text style={styles.unreadPillText}>not opened yet</Text>
                        </View>
                      ) : null}
                    </View>
                    <Text style={styles.fySpan}>{item.span}</Text>
                  </View>
                  <View style={styles.evidenceBtn}>
                    <Text style={styles.evidenceBtnText}>{expanded ? 'Hide' : 'Evidence'}</Text>
                  </View>
                </Pressable>

                {item.excerpt ? (
                  <Pressable
                    onPress={() => toggleExpand(item)}
                    style={({ pressed }) => pressed && styles.pressed}
                  >
                    <Text style={styles.fyExcerpt} numberOfLines={expanded ? undefined : 3}>
                      “{item.excerpt}”
                    </Text>
                  </Pressable>
                ) : null}

                {expanded ? (
                  <View style={styles.evidencePanel}>
                    <Text style={styles.evidenceHeading}>Where this surfaced</Text>
                    {item.traces.map((trace) => (
                      <View key={trace.id} style={styles.traceRow}>
                        {trace.date ? <Text style={styles.traceDate}>{trace.date}</Text> : null}
                        <Text style={styles.traceText} numberOfLines={3}>
                          {trace.excerpt}
                        </Text>
                      </View>
                    ))}
                    <View style={styles.actionRow}>
                      {onNavigateToBook ? (
                        <Pressable
                          onPress={() => handleOpenPassage(item.ref, item.bookId, item.bookName)}
                          hitSlop={8}
                          style={({ pressed }) => [styles.openLinkBtn, pressed && styles.pressed]}
                          accessibilityRole="button"
                        >
                          <Text style={styles.openLink}>Open in Word →</Text>
                        </Pressable>
                      ) : (
                        <View />
                      )}
                      <View style={styles.feedbackRow}>
                        <Pressable
                          onPress={() => handleKeep(item)}
                          style={({ pressed }) => [
                            styles.feedbackBtn,
                            kept && styles.feedbackBtnKept,
                            pressed && styles.pressed,
                          ]}
                          accessibilityRole="button"
                          accessibilityState={{ selected: kept }}
                        >
                          <Text style={[styles.feedbackBtnText, kept && styles.feedbackBtnTextKept]}>
                            {kept ? 'Kept ✓' : 'Keep'}
                          </Text>
                        </Pressable>
                        <Pressable
                          onPress={() => handleDismiss(item)}
                          style={({ pressed }) => [styles.feedbackBtn, pressed && styles.pressed]}
                          accessibilityRole="button"
                        >
                          <Text style={styles.dismissText}>Not quite</Text>
                        </Pressable>
                      </View>
                    </View>
                  </View>
                ) : null}
              </View>
            );
          })
        ) : (
          <View style={styles.card}>
            <Text style={styles.emptyItalic}>
              As you write journal entries and add notes, passages from Scripture and your library that keep sitting near your words will surface here.
            </Text>
          </View>
        )}
      </View>

      {/* Trails Across Days */}
      {trails.length > 0 ? (
        <View style={styles.section}>
          <Text style={styles.sectionLabel}>Trails Across Days</Text>
          {trails.map((trail) => (
            <TrailCard
              key={trail.id}
              trail={trail}
              styles={styles}
              canOpenWord={Boolean(onNavigateToBook)}
              onOpenPassage={handleOpenPassage}
            />
          ))}
        </View>
      ) : null}

      {/* Recurring Threads (compact pills when themes exist without dominating) */}
      {themes.length > 0 ? (
        <View style={styles.section}>
          <Text style={styles.sectionLabel}>Recurring Threads</Text>
          <View style={styles.card}>
            <View style={styles.themeRow}>
              {themes.map((t) => (
                <View key={t.id} style={styles.themePill}>
                  <Text style={styles.themePillText}>{t.label}</Text>
                </View>
              ))}
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );
}

function TrailCard({
  trail,
  styles,
  canOpenWord,
  onOpenPassage,
}: {
  trail: PatternTrail;
  styles: ReturnType<typeof createStyles>;
  canOpenWord: boolean;
  onOpenPassage: (ref: string, bookId?: string | null) => void;
}): ReactNode {
  const steps = trail.steps ?? [];
  return (
    <View style={styles.card}>
      <View style={styles.trailHeader}>
        <Text style={styles.trailTitle}>{trail.label}</Text>
        <Text style={styles.fySpan}>{trail.span ?? trail.summary}</Text>
      </View>
      {steps.length > 0 ? (
        <View style={styles.stepsList}>
          {steps.map((step, idx) => {
            const tappable = canOpenWord && step.type !== 'journal';
            return (
              <View key={`${trail.id}-${idx}`} style={styles.stepRow}>
                <View style={styles.stepRail}>
                  <View
                    style={[
                      styles.stepDot,
                      { backgroundColor: STEP_COLORS[step.type] ?? '#8b7355' },
                    ]}
                  />
                  {idx < steps.length - 1 ? <View style={styles.stepConnector} /> : null}
                </View>
                <Pressable
                  style={({ pressed }) => [
                    styles.stepContent,
                    tappable && pressed && styles.pressed,
                  ]}
                  disabled={!tappable}
                  onPress={() => onOpenPassage(step.ref, step.bookId)}
                  accessibilityRole={tappable ? 'button' : 'text'}
                >
                  <View style={styles.stepMetaRow}>
                    <Text style={styles.stepMeta}>
                      {step.date} · {step.ref}
                    </Text>
                    {tappable ? <Text style={styles.stepChevron}>›</Text> : null}
                  </View>
                  <Text style={styles.stepText} numberOfLines={3}>
                    {step.text}
                  </Text>
                </Pressable>
              </View>
            );
          })}
        </View>
      ) : (
        <Text style={styles.hint}>{trail.summary}</Text>
      )}
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    pressed: {
      opacity: 0.65,
    },
    root: {
      gap: 16,
    },
    section: {
      gap: 10,
    },
    sectionHeader: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      gap: 8,
    },
    sectionLabel: {
      flexShrink: 1,
      fontFamily: fontFamilies.sansSemibold,
      ...webFontWeight('600'),
      fontSize: 11,
      letterSpacing: 0.7,
      textTransform: 'uppercase',
      color: colors.textTertiary,
    },
    sectionSub: {
      flexShrink: 1,
      fontFamily: fontFamilies.sans,
      fontSize: 11,
      color: colors.accent,
    },
    card: {
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
      borderRadius: 12,
      padding: 15,
      gap: 10,
      overflow: 'hidden',
    },
    recentlyText: {
      fontFamily: fontFamilies.serif,
      fontSize: 17,
      lineHeight: 24,
      color: colors.textPrimary,
    },
    hint: {
      fontFamily: fontFamilies.sans,
      fontSize: 11.5,
      color: colors.textTertiary,
      lineHeight: 17,
    },
    emptyItalic: {
      fontFamily: fontFamilies.serifItalic,
      fontStyle: 'italic',
      fontSize: 15.5,
      lineHeight: 22,
      color: colors.textSecondary,
    },
    fyHeader: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      gap: 8,
    },
    fyTitleWrap: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    fyTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 6,
    },
    kindDot: {
      width: 6,
      height: 6,
      borderRadius: 3,
    },
    fyRef: {
      flexShrink: 1,
      fontFamily: fontFamilies.serifSemibold,
      ...webFontWeight('600'),
      fontSize: 18,
      color: colors.textPrimary,
    },
    unreadPill: {
      paddingHorizontal: 8,
      paddingVertical: 2,
      borderRadius: 999,
      backgroundColor: colors.accentSoft,
      borderWidth: 1,
      borderColor: colors.border,
    },
    unreadPillText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 10,
      color: colors.accent,
    },
    fySpan: {
      fontFamily: fontFamilies.sans,
      fontSize: 11,
      color: colors.textTertiary,
    },
    evidenceBtn: {
      flexShrink: 0,
      minHeight: 32,
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.background,
      borderRadius: 999,
      paddingHorizontal: 11,
      paddingVertical: 5,
    },
    evidenceBtnText: {
      fontFamily: fontFamilies.sansMedium,
      ...webFontWeight('500'),
      fontSize: 11.5,
      color: colors.accent,
    },
    fyExcerpt: {
      fontFamily: fontFamilies.serifItalic,
      fontStyle: 'italic',
      fontSize: 15.5,
      lineHeight: 22,
      color: colors.textSecondary,
    },
    evidencePanel: {
      paddingTop: 10,
      borderTopWidth: 1,
      borderTopColor: colors.border,
      gap: 8,
    },
    evidenceHeading: {
      fontFamily: fontFamilies.sansSemibold,
      ...webFontWeight('600'),
      fontSize: 10,
      letterSpacing: 0.6,
      textTransform: 'uppercase',
      color: colors.textTertiary,
    },
    traceRow: {
      paddingLeft: 10,
      borderLeftWidth: 1.5,
      borderLeftColor: colors.resonance,
      gap: 2,
    },
    traceDate: {
      fontFamily: fontFamilies.sans,
      fontSize: 10,
      color: colors.textTertiary,
    },
    traceText: {
      fontFamily: fontFamilies.serif,
      fontSize: 15,
      lineHeight: 21,
      color: colors.textPrimary,
    },
    actionRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingTop: 4,
      gap: 8,
    },
    openLinkBtn: {
      minHeight: 34,
      justifyContent: 'center',
      paddingVertical: 4,
    },
    openLink: {
      fontFamily: fontFamilies.sansSemibold,
      ...webFontWeight('600'),
      fontSize: 12,
      color: colors.accent,
    },
    feedbackRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: 6,
    },
    feedbackBtn: {
      minHeight: 34,
      justifyContent: 'center',
      paddingHorizontal: 11,
      paddingVertical: 5,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    feedbackBtnKept: {
      borderColor: colors.accent,
      backgroundColor: colors.accent,
    },
    feedbackBtnText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 11.5,
      color: colors.textSecondary,
    },
    feedbackBtnTextKept: {
      fontFamily: fontFamilies.sansSemibold,
      ...webFontWeight('600'),
      color: colors.surface,
    },
    dismissText: {
      fontFamily: fontFamilies.sans,
      fontSize: 11.5,
      color: colors.textTertiary,
    },
    trailHeader: {
      gap: 2,
    },
    trailTitle: {
      fontFamily: fontFamilies.serifSemibold,
      ...webFontWeight('600'),
      fontSize: 18,
      color: colors.textPrimary,
    },
    stepsList: {
      gap: 2,
      paddingLeft: 2,
    },
    stepRow: {
      flexDirection: 'row',
      gap: 10,
    },
    stepRail: {
      alignItems: 'center',
      width: 10,
    },
    stepDot: {
      width: 7,
      height: 7,
      borderRadius: 3.5,
      marginTop: 5,
    },
    stepConnector: {
      flex: 1,
      width: 1,
      backgroundColor: colors.border,
      marginVertical: 3,
    },
    stepContent: {
      flex: 1,
      minWidth: 0,
      paddingBottom: 10,
      gap: 2,
    },
    stepMetaRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 6,
    },
    stepMeta: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 10.5,
      letterSpacing: 0.4,
      textTransform: 'uppercase',
      color: colors.textTertiary,
      flex: 1,
      minWidth: 0,
    },
    stepChevron: {
      flexShrink: 0,
      fontFamily: fontFamilies.sansMedium,
      fontSize: 15,
      color: colors.accent,
      lineHeight: 16,
    },
    stepText: {
      fontFamily: fontFamilies.serif,
      fontSize: 15.5,
      lineHeight: 21,
      color: colors.textPrimary,
    },
    themeRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
    },
    themePill: {
      maxWidth: '100%',
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.background,
    },
    themePillText: {
      flexShrink: 1,
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      color: colors.textPrimary,
    },
  });
