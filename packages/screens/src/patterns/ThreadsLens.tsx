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
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  parseVerseRefParts,
  type FindingYouSignal,
  type PatternFeedbackInput,
  type PatternTheme,
  type PatternTrail,
  type PatternsSummary,
  type PinnedEcho,
} from '@resonance/core';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  useReducedMotion,
  useThemeColors,
  webFontWeight,
  type ThemeColors,
} from '@resonance/theme';

interface ThreadsLensProps {
  summary: PatternsSummary | null;
  error: string | null;
  pinnedEchoes?: PinnedEcho[];
  onUnpinEcho?: (id: string) => void;
  onFeedback: (input: PatternFeedbackInput) => Promise<void>;
  onNavigateToBook?: (bookId: string, chapter?: number, verse?: number, passageId?: number) => void;
  onNavigateToJournal?: (segmentId?: string) => void;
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

function renderHighlightedText(
  text: string,
  term: string,
  highlightStyle: object,
): ReactNode {
  const cleanTerm = term.trim();
  if (!cleanTerm) return text;
  const escaped = cleanTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const parts = text.split(new RegExp(`(${escaped})`, 'gi'));
  if (parts.length === 1) return text;
  return parts.map((part, i) =>
    part.toLowerCase() === cleanTerm.toLowerCase() ? (
      <Text key={i} style={highlightStyle}>
        {part}
      </Text>
    ) : (
      part
    ),
  );
}

export function ThreadsLens({
  summary,
  error,
  pinnedEchoes = [],
  onUnpinEcho,
  onFeedback,
  onNavigateToBook,
  onNavigateToJournal,
}: ThreadsLensProps): ReactNode {
  const colors = useThemeColors();
  const reducedMotion = useReducedMotion();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [keptIds, setKeptIds] = useState<Set<string>>(new Set());
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(new Set());
  const [activeTheme, setActiveTheme] = useState<PatternTheme | null>(null);

  const findingYou = useMemo(
    () => (summary?.findingYou ?? []).filter((f) => !dismissedIds.has(f.id)),
    [summary?.findingYou, dismissedIds],
  );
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
        metadata: { ref: item.ref, bookId: item.bookId ?? undefined, bookName: item.bookName },
      });
    },
    [onFeedback],
  );

  const handleOpenPassage = useCallback(
    (ref: string, bookId?: string | null, bookName?: string, passageId?: number | null) => {
      if (!onNavigateToBook) return;
      const parsed = parseVerseRefParts(ref);
      const targetBookId =
        bookId ||
        (parsed.book ? `web_${parsed.book.replace(/\s+/g, '_')}` : bookName ? `web_${bookName.replace(/\s+/g, '_')}` : '');
      if (!targetBookId) return;
      onNavigateToBook(
        targetBookId,
        parsed.chapter ?? undefined,
        parsed.verse ?? undefined,
        passageId ?? undefined,
      );
    },
    [onNavigateToBook],
  );

  const handleOpenPinned = useCallback(
    (echo: PinnedEcho) => {
      if (echo.target_kind === 'past_entry' || echo.target_book_id?.startsWith('journal:')) {
        const segId = (echo.target_book_id ?? echo.target_id).replace(/^journal:/, '');
        onNavigateToJournal?.(segId || undefined);
        return;
      }
      if (!onNavigateToBook) return;
      const parsed = parseVerseRefParts(echo.target_ref);
      const targetBookId =
        echo.target_book_id ||
        (parsed.book ? `web_${parsed.book.replace(/\s+/g, '_')}` : '');
      if (!targetBookId) return;
      onNavigateToBook(
        targetBookId,
        echo.target_chapter ?? parsed.chapter ?? undefined,
        echo.target_verse ?? parsed.verse ?? undefined,
        echo.target_passage_id ?? undefined,
      );
    },
    [onNavigateToBook, onNavigateToJournal],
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

      {/* Saved / Pinned Echoes (#73) */}
      {pinnedEchoes.length > 0 ? (
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionLabel} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
              Saved Echoes
            </Text>
            <Text style={styles.sectionSub} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
              {pinnedEchoes.length} bookmarked
            </Text>
          </View>
          {pinnedEchoes.map((echo) => {
            const isJournalTarget =
              echo.target_kind === 'past_entry' || echo.target_book_id?.startsWith('journal:');
            const canOpen = isJournalTarget ? Boolean(onNavigateToJournal) : Boolean(onNavigateToBook);
            return (
              <View key={echo.id} style={styles.card}>
                <Pressable
                  onPress={() => handleOpenPinned(echo)}
                  disabled={!canOpen}
                  style={({ pressed }) => [canOpen && pressed && styles.pressed, { gap: 4 }]}
                  accessibilityRole={canOpen ? 'button' : 'text'}
                >
                  <View style={styles.fyTitleRow}>
                    <View
                      style={[
                        styles.kindDot,
                        {
                          backgroundColor: isJournalTarget
                            ? '#8b7355'
                            : echo.target_kind === 'scripture'
                              ? colors.resonance
                              : '#6f8fb8',
                        },
                      ]}
                    />
                    <Text
                      style={styles.pinnedRef}
                      numberOfLines={1}
                      maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}
                    >
                      {echo.target_ref}
                    </Text>
                  </View>
                  <Text style={styles.fyExcerpt} numberOfLines={3}>
                    “{echo.target_text}”
                  </Text>
                  {echo.why_summary ? (
                    <Text style={styles.whyHint} numberOfLines={2}>
                      {echo.why_summary}
                    </Text>
                  ) : null}
                </Pressable>
                <View style={styles.actionRow}>
                  {canOpen ? (
                    <Pressable
                      onPress={() => handleOpenPinned(echo)}
                      hitSlop={8}
                      style={({ pressed }) => [styles.openLinkBtn, pressed && styles.pressed]}
                      accessibilityRole="button"
                    >
                      <Text style={styles.openLink} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
                        {isJournalTarget ? 'Open in Journal →' : 'Open in Word →'}
                      </Text>
                    </Pressable>
                  ) : (
                    <View />
                  )}
                  {onUnpinEcho ? (
                    <Pressable
                      onPress={() => onUnpinEcho(echo.id)}
                      hitSlop={8}
                      style={({ pressed }) => [styles.feedbackBtn, pressed && styles.pressed]}
                      accessibilityRole="button"
                      accessibilityLabel={`Remove saved echo ${echo.target_ref}`}
                    >
                      <Text style={styles.dismissText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
                        Remove
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              </View>
            );
          })}
        </View>
      ) : null}

      {/* Hero: What Kept Finding You */}
      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionLabel} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
            What Kept Finding You
          </Text>
          <Text style={styles.sectionSub} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
            ✦ semantic echoes
          </Text>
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
                          <Text style={styles.unreadPillText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
                            not opened yet
                          </Text>
                        </View>
                      ) : null}
                    </View>
                    <Text style={styles.fySpan}>{item.span}</Text>
                  </View>
                  <View style={styles.evidenceBtn}>
                    <Text style={styles.evidenceBtnText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
                      {expanded ? 'Hide' : 'Evidence'}
                    </Text>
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
                    {item.traces.map((trace) => {
                      const canJumpTrace = Boolean(onNavigateToJournal && trace.id);
                      return (
                        <Pressable
                          key={trace.id}
                          disabled={!canJumpTrace}
                          onPress={() => onNavigateToJournal?.(trace.id)}
                          style={({ pressed }) => [
                            styles.traceRow,
                            canJumpTrace && pressed && styles.pressed,
                          ]}
                          accessibilityRole={canJumpTrace ? 'button' : 'text'}
                        >
                          {trace.date ? <Text style={styles.traceDate}>{trace.date}</Text> : null}
                          <Text style={styles.traceText} numberOfLines={3}>
                            {trace.excerpt}
                          </Text>
                        </Pressable>
                      );
                    })}
                    <View style={styles.actionRow}>
                      {onNavigateToBook ? (
                        <Pressable
                          onPress={() => handleOpenPassage(item.ref, item.bookId, item.bookName)}
                          hitSlop={8}
                          style={({ pressed }) => [styles.openLinkBtn, pressed && styles.pressed]}
                          accessibilityRole="button"
                        >
                          <Text style={styles.openLink} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
                            Open in Word →
                          </Text>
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
                          <Text
                            style={[styles.feedbackBtnText, kept && styles.feedbackBtnTextKept]}
                            maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                          >
                            {kept ? 'Kept ✓' : 'Keep'}
                          </Text>
                        </Pressable>
                        <Pressable
                          onPress={() => handleDismiss(item)}
                          style={({ pressed }) => [styles.feedbackBtn, pressed && styles.pressed]}
                          accessibilityRole="button"
                        >
                          <Text style={styles.dismissText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
                            Not quite
                          </Text>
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
          <Text style={styles.sectionLabel} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
            Trails Across Days
          </Text>
          {trails.map((trail) => (
            <TrailCard
              key={trail.id}
              trail={trail}
              styles={styles}
              canOpenWord={Boolean(onNavigateToBook)}
              canOpenJournal={Boolean(onNavigateToJournal)}
              onOpenPassage={handleOpenPassage}
              onOpenJournal={onNavigateToJournal}
            />
          ))}
        </View>
      ) : null}

      {/* Recurring Threads — tappable drill-down (#78) */}
      {themes.length > 0 ? (
        <View style={styles.section}>
          <Text style={styles.sectionLabel} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
            Recurring Threads
          </Text>
          <View style={styles.card}>
            <View style={styles.themeRow}>
              {themes.map((t) => (
                <Pressable
                  key={t.id}
                  onPress={() => setActiveTheme(t)}
                  style={({ pressed }) => [styles.themePill, pressed && styles.pressed]}
                  accessibilityRole="button"
                  accessibilityLabel={`Inspect theme ${t.label}`}
                >
                  <Text style={styles.themePillText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
                    {t.label}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>
        </View>
      ) : null}

      {/* Theme Drill-Down Modal (#78) */}
      <Modal
        visible={activeTheme !== null}
        transparent
        animationType={reducedMotion ? 'none' : 'fade'}
        onRequestClose={() => setActiveTheme(null)}
      >
        <View style={styles.modalBackdrop}>
          <Pressable style={styles.modalBackdropDismiss} onPress={() => setActiveTheme(null)} />
          <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.modalTitle} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
                  {activeTheme?.label ?? ''}
                </Text>
                {activeTheme?.evidenceCount ? (
                  <Text style={styles.fySpan}>
                    {activeTheme.evidenceCount} matching {activeTheme.evidenceCount === 1 ? 'trace' : 'traces'}
                  </Text>
                ) : null}
              </View>
              <Pressable
                onPress={() => setActiveTheme(null)}
                hitSlop={8}
                style={({ pressed }) => [styles.modalCloseBtn, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel="Close theme details"
              >
                <Text style={styles.modalCloseText}>✕</Text>
              </Pressable>
            </View>
            {activeTheme?.summary ? (
              <Text style={styles.modalSummary}>{activeTheme.summary}</Text>
            ) : null}
            <ScrollView contentContainerStyle={styles.modalList}>
              {activeTheme && activeTheme.evidence.length > 0 ? (
                activeTheme.evidence.map((ev, idx) => {
                  const isJournal = ev.type === 'journal';
                  const canOpen = isJournal
                    ? Boolean(onNavigateToJournal && ev.id)
                    : Boolean(onNavigateToBook && (ev.bookId || ev.ref));
                  return (
                    <Pressable
                      key={`${ev.id ?? idx}-${idx}`}
                      disabled={!canOpen}
                      onPress={() => {
                        setActiveTheme(null);
                        if (isJournal && ev.id) {
                          onNavigateToJournal?.(ev.id);
                        } else if (ev.ref || ev.bookId) {
                          handleOpenPassage(ev.ref ?? '', ev.bookId);
                        }
                      }}
                      style={({ pressed }) => [
                        styles.modalItem,
                        canOpen && pressed && styles.pressed,
                      ]}
                      accessibilityRole={canOpen ? 'button' : 'text'}
                    >
                      <Text style={styles.stepMeta}>
                        {[ev.date, ev.type.toUpperCase(), ev.ref || ev.title]
                          .filter(Boolean)
                          .join(' · ')}
                      </Text>
                      {ev.excerpt ? (
                        <Text style={styles.traceText}>
                          {renderHighlightedText(
                            ev.excerpt,
                            activeTheme.label,
                            styles.themeMatchHighlight,
                          )}
                        </Text>
                      ) : null}
                    </Pressable>
                  );
                })
              ) : (
                <Text style={styles.emptyItalic}>
                  No excerpts captured for this thread in the selected window yet.
                </Text>
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

function TrailCard({
  trail,
  styles,
  canOpenWord,
  canOpenJournal,
  onOpenPassage,
  onOpenJournal,
}: {
  trail: PatternTrail;
  styles: ReturnType<typeof createStyles>;
  canOpenWord: boolean;
  canOpenJournal: boolean;
  onOpenPassage: (ref: string, bookId?: string | null) => void;
  onOpenJournal?: (segmentId?: string) => void;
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
            const isJournal = step.type === 'journal';
            const tappable = isJournal ? canOpenJournal : canOpenWord;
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
                  onPress={() => {
                    if (isJournal) {
                      const ev = trail.evidence[idx];
                      onOpenJournal?.(ev?.id);
                    } else {
                      onOpenPassage(step.ref, step.bookId);
                    }
                  }}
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
    pinnedRef: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.serifSemibold,
      ...webFontWeight('600'),
      fontSize: 17,
      color: colors.textPrimary,
    },
    whyHint: {
      fontFamily: fontFamilies.sans,
      fontSize: 11.5,
      lineHeight: 16,
      color: colors.textTertiary,
      marginTop: 2,
    },
    modalBackdrop: {
      flex: 1,
      backgroundColor: 'rgba(20, 17, 14, 0.42)',
      justifyContent: 'flex-end',
    },
    modalBackdropDismiss: {
      flex: 1,
    },
    modalSheet: {
      maxHeight: '72%',
      backgroundColor: colors.surface,
      borderTopLeftRadius: 18,
      borderTopRightRadius: 18,
      borderTopWidth: 1,
      borderColor: colors.border,
      padding: 18,
      gap: 10,
    },
    modalHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
    },
    modalTitle: {
      fontFamily: fontFamilies.serifSemibold,
      ...webFontWeight('600'),
      fontSize: 22,
      color: colors.textPrimary,
    },
    modalCloseBtn: {
      width: 38,
      height: 38,
      borderRadius: 19,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.background,
    },
    modalCloseText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 15,
      color: colors.textSecondary,
    },
    modalSummary: {
      fontFamily: fontFamilies.serifItalic,
      fontStyle: 'italic',
      fontSize: 15,
      lineHeight: 22,
      color: colors.textSecondary,
    },
    modalList: {
      gap: 12,
      paddingBottom: 24,
    },
    modalItem: {
      padding: 12,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.background,
      gap: 4,
    },
    themeMatchHighlight: {
      backgroundColor: colors.accentSoft,
      color: colors.textPrimary,
      fontFamily: fontFamilies.serifSemibold,
    },
  });
