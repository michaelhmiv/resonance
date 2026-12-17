/**
 * Journal screen — the primary writing surface (shared, DataLayer-driven).
 *
 * ✦ Resonance footnotes: each saved entry gets a ✦ icon. Tap to expand
 * matching Scripture and Library passages inline beneath that entry.
 * Resonance is curation, not generation — no AI-written content.
 */

import { useState, useEffect, useCallback, useMemo, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useDataLayer } from '@resonance/core/data-layer-context';
import { type JournalSegment, type ResonanceResult, type ResonanceCard, getCachedSync } from '@resonance/core';
import {
  fontFamilies,
  useThemeColors,
  webFontWeight,
  type ThemeColors,
} from '@resonance/theme';

interface VerseOfDay {
  book: string;
  chapter: number;
  verse: number;
  translation: string;
  text: string;
  ref: string;
}

interface JournalScreenProps {
  /** Callback to fetch verse of the day (platform-specific: web hits /api, mobile hits local DB) */
  fetchVerseOfDay?: () => Promise<VerseOfDay | null>;
  /** Navigate to a book in the Word tab (web: router.push, mobile: tab switch)
   *  Now supports optional chapter and verse for deep linking. */
  onNavigateToBook?: (bookId: string, chapter?: number, verse?: number) => void;
}

export function JournalScreen({ fetchVerseOfDay, onNavigateToBook }: JournalScreenProps): ReactNode {
  const colors = useThemeColors();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const dataLayer = useDataLayer();
  // Read both lists from cache synchronously. If the user previously visited
  // this tab, the journal entries and verse-of-day paint on the first render
  // — no spinner flash, no "loading" state. The effect below refreshes the
  // cache in the background and only re-renders if data actually changed.
  // NOTE: the API returns `{ entries: [...] }`; loadSegments() unwraps it.
  // The cache stores the raw response, so we unwrap here too.
  const [segments, setSegments] = useState<JournalSegment[]>(() => {
    const cached = getCachedSync<{ entries: JournalSegment[] }>('/api/journal/entries');
    return cached?.entries ?? [];
  });
  const [verseOfDay, setVerseOfDay] = useState<VerseOfDay | null>(() => {
    return getCachedSync<VerseOfDay>('/api/bible/verse-of-day');
  });
  // How many of the user's past journal entries are semantically close
  // to today's verse. Surfaced under the verse card so the "resonance"
  // between the two is visible at a glance — verse and entries stop
  // looking like unrelated things stacked vertically.
  const [verseEchoCount, setVerseEchoCount] = useState<number | null>(null);
  const [currentText, setCurrentText] = useState('');
  // Start in "loading" only if the cache was cold (we have no segments and no
  // verse yet). If the cache was warm, the first render already shows content
  // and we don't want to flash a spinner.
  const [loading, setLoading] = useState(() => {
    const cachedSegs = getCachedSync<{ entries: JournalSegment[] }>('/api/journal/entries');
    const cachedVod = getCachedSync<VerseOfDay>('/api/bible/verse-of-day');
    return !cachedSegs && !cachedVod;
  });
  const [saving, setSaving] = useState(false);

  // Per-entry resonance — keyed by segment ID
  const [resonanceMap, setResonanceMap] = useState<Record<string, ResonanceResult>>({});
  // Which entries are currently loading resonance
  const [loadingResonance, setLoadingResonance] = useState<Set<string>>(new Set());
  // Which entries have expanded ✦ footnotes
  const [expandedFootnotes, setExpandedFootnotes] = useState<Set<string>>(new Set());

  const today = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

  useEffect(() => {
    const load = async () => {
      try {
        const segs = await dataLayer.loadSegments();
        setSegments(segs);
        if (fetchVerseOfDay) {
          const vod = await fetchVerseOfDay();
          if (vod) setVerseOfDay(vod);
        }
      } catch (err) {
        console.error('[Journal] load failed:', err);
      } finally {
        setLoading(false);
      }
    };
    load();
  }, [dataLayer, fetchVerseOfDay]);

  // After verse of the day + segments are both in, count how many of the
  // user's past entries share a concept with the verse. Surfaces the
  // connection visibly under the verse card so verse and entries stop
  // looking like two unrelated things stacked vertically.
  useEffect(() => {
    let cancelled = false;
    if (!verseOfDay) return;
    const fn = (dataLayer as { findVerseEchoes?: (t: string, r?: string) => Promise<{ count: number; entryIds: string[]; concepts: string[] }> }).findVerseEchoes;
    if (!fn) return;
    fn(verseOfDay.text, verseOfDay.ref)
      .then((res) => {
        if (!cancelled) setVerseEchoCount(res.count);
      })
      .catch(() => {
        if (!cancelled) setVerseEchoCount(null);
      });
    return () => { cancelled = true; };
  }, [dataLayer, verseOfDay]);

  const loadResonance = useCallback(async (segId: string, text: string) => {
    if (resonanceMap[segId] || loadingResonance.has(segId)) return;
    setLoadingResonance(prev => new Set(prev).add(segId));
    try {
      const data = await dataLayer.findResonance(text, segId);
      if (data) {
        setResonanceMap(prev => ({ ...prev, [segId]: data }));
      }
    } catch { /* best-effort */ } finally {
      setLoadingResonance(prev => {
        const next = new Set(prev);
        next.delete(segId);
        return next;
      });
    }
  }, [dataLayer, resonanceMap, loadingResonance]);

  // Do not auto-expand or auto-load resonance on first paint. The ✦ controls
  // remain visible for every entry, but the expensive /api/resonance path only
  // starts after an explicit user tap. This keeps the Journal page itself fast
  // even when the HNSW index/container is cold.

  const toggleFootnote = useCallback((segId: string, text: string) => {
    setExpandedFootnotes(prev => {
      const next = new Set(prev);
      if (next.has(segId)) {
        next.delete(segId);
      } else {
        next.add(segId);
        // Lazy-load resonance on first expand
        loadResonance(segId, text);
      }
      return next;
    });
  }, [loadResonance]);

  const handleSave = useCallback(async () => {
    if (currentText.trim().length === 0) return;
    setSaving(true);
    try {
      const now = Date.now();
      const segId = `${now}-${Math.random().toString(36).slice(2, 10)}`;
      const segment: JournalSegment = {
        id: segId,
        created_at: now,
        updated_at: now,
        segment_type: 'text',
        text: currentText.trim(),
        position_index: 0,
        parent_date: new Date(now).toISOString().slice(0, 10),
      };

      // Save to backend — Supabase generates the real UUID.
      // Cast the response: saveSegment returns void in the interface but
      // WebDataLayer actually resolves with the saved entry object.
      const saved = await (dataLayer.saveSegment(segment) as Promise<{ id: string } | undefined>);
      const serverId = saved?.id ?? segId;

      // Use server ID for state keying
      const savedSegment: JournalSegment = { ...segment, id: serverId };
      setSegments([savedSegment, ...segments]);
      setCurrentText('');

      // Do not synchronously auto-load resonance on save. The durable event +
      // queue architecture will precompute this later; until then, ✦ remains
      // a user-triggered lazy load so saving never blocks on embeddings or a
      // full vector scan.
    } finally {
      setSaving(false);
    }
  }, [currentText, segments, dataLayer]);

  if (loading) {
    return (
      <View style={[styles.container, styles.center]}>
        <ActivityIndicator color={colors.accent} size="small" />
      </View>
    );
  }

  const textSegs = segments.filter(s => s.segment_type === 'text' && s.text);

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      {/* Date divider */}
      <View style={styles.dateDivider}>
        <View style={styles.dateLine} />
        <Text style={styles.dateText} numberOfLines={1}>{today}</Text>
        <View style={styles.dateLine} />
      </View>

      {/* Verse of the day */}
      {verseOfDay && (
        <View>
          <View style={styles.verseCard}>
            <Text style={styles.verseCardText}>"{verseOfDay.text}"</Text>
            <Text style={styles.verseRef}>{verseOfDay.ref}</Text>
          </View>
          {/* Connection between verse and entries. Without this, the verse
              reads as a decorative header and the entries read as data —
              two unrelated things stacked vertically. The line makes the
              relationship visible. Hidden on cold load until we know. */}
          {verseEchoCount != null && verseEchoCount > 0 && (
            <Text style={styles.verseEchoLine}>
              Has echoed in {verseEchoCount} of your past entr{verseEchoCount === 1 ? 'y' : 'ies'}
            </Text>
          )}
        </View>
      )}

      {/* Past entries with ✦ resonance footnotes */}
      {textSegs.map((seg) => {
        const hasResonance = resonanceMap[seg.id];
        const isLoading = loadingResonance.has(seg.id);
        const isExpanded = expandedFootnotes.has(seg.id);

        return (
          <View key={seg.id}>
            {/* Entry row */}
            <View style={styles.entryRow}>
              <View style={styles.entryBody}>
                <Text style={styles.entryText}>{seg.text}</Text>
              </View>
              <View style={styles.entryActions}>
                {/* ✦ footnote toggle */}
                <Pressable
                  onPress={() => toggleFootnote(seg.id, seg.text!)}
                  style={({ pressed }) => [
                    styles.footnoteBtn,
                    isExpanded && styles.footnoteBtnActive,
                    pressed && styles.pressed,
                  ]}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel="Show matching passages"
                  accessibilityState={{ expanded: isExpanded }}
                >
                  <Text style={[styles.footnoteMark, isExpanded && styles.footnoteMarkActive]}>
                    ✦
                  </Text>
                </Pressable>
              </View>
            </View>

            {/* Expanded ✦ resonance cards */}
            {isExpanded && (
              <View style={styles.footnoteCards}>
                {isLoading ? (
                  <View style={styles.resonanceHint}>
                    <ActivityIndicator size="small" color={colors.accent} />
                    <Text style={styles.resonanceText}>Finding resonance…</Text>
                  </View>
                ) : hasResonance ? (
                  <ResonanceCardGroup result={hasResonance} onNavigateToBook={onNavigateToBook} />
                ) : (
                  <Text style={styles.resonanceText}>No matching passages found.</Text>
                )}
              </View>
            )}
          </View>
        );
      })}

      {/* Empty state */}
      {textSegs.length === 0 && (
        <Text style={styles.emptyText}>
          Your journal is empty. Write what's on your heart — resonance will find matching Scripture and voices.
        </Text>
      )}

      {/* Editor */}
      <TextInput
        style={styles.editor}
        value={currentText}
        onChangeText={setCurrentText}
        placeholder="Whatever is real…"
        placeholderTextColor={colors.placeholder}
        multiline
        textAlignVertical="top"
      />

      {currentText.trim().length > 0 && (
        <Pressable
          onPress={handleSave}
          style={({ pressed }) => [
            styles.saveButton,
            pressed && styles.pressed,
          ]}
          disabled={saving}
          accessibilityRole="button"
        >
          <Text style={styles.saveText}>{saving ? 'Saving…' : 'Save entry'}</Text>
        </Pressable>
      )}
    </ScrollView>
  );
}

// ── Resonance card group (rendered beneath each expanded ✦) ──────────────

function ResonanceCardGroup({
  result,
  onNavigateToBook,
}: {
  result: ResonanceResult;
  onNavigateToBook?: (bookId: string, chapter?: number, verse?: number) => void;
}): ReactNode {
  const colors = useThemeColors();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const scripture = result.scripture ?? [];
  const voices = result.voices ?? [];
  const pastEntries = result.pastEntries ?? [];
  const highlights = result.highlights ?? [];

  if (
    scripture.length === 0 &&
    voices.length === 0 &&
    pastEntries.length === 0 &&
    highlights.length === 0
  ) {
    return <Text style={styles.resonanceText}>No matching passages found.</Text>;
  }

  return (
    <View style={styles.cardGroup}>
      <CardSection label="Your highlights & notes" cards={highlights.slice(0, 1)} onNavigateToBook={onNavigateToBook} />
      <CardSection label="Scripture" cards={scripture.slice(0, 1)} onNavigateToBook={onNavigateToBook} />
      <CardSection label="Voices" cards={voices.slice(0, 1)} onNavigateToBook={onNavigateToBook} />
      <CardSection label="Where you were" cards={pastEntries.slice(0, 1)} onNavigateToBook={onNavigateToBook} />
    </View>
  );
}

function CardSection({
  label,
  cards,
  onNavigateToBook,
}: {
  label: string;
  cards: ResonanceCard[];
  onNavigateToBook?: (bookId: string, chapter?: number, verse?: number) => void;
}): ReactNode | null {
  const colors = useThemeColors();
  const styles = useMemo(() => createStyles(colors), [colors]);

  if (cards.length === 0) return null;

  // Helper: parse chapter and verse from a source string like "Matthew 5:22" or "Matthew 5:22-24"
  const parseSource = (source: string): { chapter?: number; verse?: number } => {
    const match = source.match(/(\d+):(\d+)/);
    if (match) {
      return { chapter: parseInt(match[1], 10), verse: parseInt(match[2], 10) };
    }
    return {};
  };

  return (
    <View style={styles.cardSection}>
      <Text style={styles.cardSectionLabel}>{label}</Text>
      {cards.map((card, i) => {
        const { chapter, verse } = parseSource(card.source ?? '');
        return (
          <View key={i} style={styles.resonanceCard}>
            {card.provenance ? (
              <Text style={styles.resonanceProvenance}>{card.provenance}</Text>
            ) : null}
            <Text style={styles.resonanceQuote}>"{card.text}"</Text>
            {card.noteText ? (
              <Text style={styles.resonanceNote}>Note: {card.noteText}</Text>
            ) : null}
            <Text style={styles.resonanceSource}>{card.source}</Text>
            {onNavigateToBook && card.bookId && card.kind !== 'past_entry' ? (
              <Pressable
                onPress={() => onNavigateToBook(card.bookId, chapter, verse)}
                style={({ pressed }) => [
                  styles.readMoreBtn,
                  pressed && styles.pressed,
                ]}
                hitSlop={6}
                accessibilityRole="button"
              >
                <Text style={styles.readMoreText}>Read in Word →</Text>
              </Pressable>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.background },
    content: { gap: 16, paddingBottom: 40, paddingHorizontal: 20 },
    center: { justifyContent: 'center', alignItems: 'center' },
    pressed: { opacity: 0.65 },
    dateDivider: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8 },
    dateLine: { flex: 1, height: 1, backgroundColor: colors.border },
    dateText: {
      flexShrink: 1,
      fontFamily: fontFamilies.sansMedium,
      ...webFontWeight('500'),
      fontSize: 12,
      color: colors.textTertiary,
      letterSpacing: 0.4,
    },
    verseCard: {
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
      borderRadius: 10,
      padding: 16,
      gap: 4,
      overflow: 'hidden',
    },
    verseCardText: {
      fontFamily: fontFamilies.serifItalic,
      fontStyle: 'italic',
      fontSize: 17,
      lineHeight: 26,
      color: colors.textPrimary,
    },
    verseRef: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      color: colors.textTertiary,
      textAlign: 'right',
    },
    // Verse↔entries correlation line. Small caps + warm gold so it reads as
    // a meta-note about the relationship, not as a separate piece of content.
    verseEchoLine: {
      fontFamily: fontFamilies.sansSemibold,
      ...webFontWeight('600'),
      fontSize: 11,
      color: colors.accent,
      letterSpacing: 0.4,
      textTransform: 'uppercase',
      marginTop: 6,
      paddingHorizontal: 2,
    },

    // Entry
    entryRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
    entryBody: { flex: 1, minWidth: 0 },
    entryText: {
      fontFamily: fontFamilies.serif,
      fontSize: 18,
      lineHeight: 28,
      color: colors.textPrimary,
    },
    entryActions: { flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 2 },
    footnoteBtn: {
      minWidth: 36,
      minHeight: 36,
      borderRadius: 18,
      alignItems: 'center',
      justifyContent: 'center',
    },
    footnoteBtnActive: {
      backgroundColor: colors.accentSoft,
    },
    // ✦ rendered inside a soft circle pill so it reads as a control, not
    // punctuation. Opacity bumped from 0.6 → 0.85 idle, full + bold when
    // expanded (matches have loaded).
    footnoteMark: { fontSize: 16, color: colors.accent, opacity: 0.85 },
    footnoteMarkActive: { opacity: 1, ...webFontWeight('600'), color: colors.resonance },

    // Footnote cards
    footnoteCards: {
      paddingLeft: 8,
      borderLeftWidth: 1,
      borderLeftColor: colors.border,
      marginLeft: 4,
      gap: 6,
    },
    cardGroup: { gap: 6 },
    cardSection: { gap: 4 },
    cardSectionLabel: {
      fontFamily: fontFamilies.sansSemibold,
      ...webFontWeight('600'),
      fontSize: 10,
      letterSpacing: 0.5,
      textTransform: 'uppercase',
      color: colors.textTertiary,
    },
    resonanceCard: {
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
      borderRadius: 8,
      padding: 12,
      gap: 4,
      overflow: 'hidden',
    },
    resonanceProvenance: {
      fontFamily: fontFamilies.sansMedium,
      ...webFontWeight('500'),
      fontSize: 10,
      color: colors.accent,
    },
    resonanceQuote: {
      fontFamily: fontFamilies.serifItalic,
      fontStyle: 'italic',
      fontSize: 14,
      lineHeight: 20,
      color: colors.textPrimary,
    },
    resonanceNote: {
      fontFamily: fontFamilies.sans,
      fontSize: 11.5,
      lineHeight: 16,
      color: colors.textSecondary,
    },
    resonanceSource: {
      fontFamily: fontFamilies.sans,
      fontSize: 10,
      color: colors.textTertiary,
    },
    readMoreBtn: { alignSelf: 'flex-end', paddingVertical: 6, paddingHorizontal: 4 },
    readMoreText: {
      fontFamily: fontFamilies.sansMedium,
      ...webFontWeight('500'),
      fontSize: 11.5,
      color: colors.accent,
    },
    resonanceHint: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    resonanceText: {
      flexShrink: 1,
      fontFamily: fontFamilies.serifItalic,
      fontStyle: 'italic',
      fontSize: 13,
      color: colors.textTertiary,
    },

    // Editor
    editor: {
      fontFamily: fontFamilies.serif,
      fontSize: 18,
      lineHeight: 28,
      color: colors.textPrimary,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
      borderRadius: 10,
      padding: 16,
      minHeight: 120,
    },
    saveButton: {
      alignSelf: 'flex-end',
      backgroundColor: colors.accent,
      paddingHorizontal: 20,
      paddingVertical: 10,
      borderRadius: 8,
      minHeight: 40,
      justifyContent: 'center',
    },
    saveText: {
      fontFamily: fontFamilies.sansSemibold,
      ...webFontWeight('600'),
      fontSize: 15,
      color: colors.surface,
    },
    emptyText: {
      fontFamily: fontFamilies.serifItalic,
      fontStyle: 'italic',
      fontSize: 15,
      color: colors.placeholder,
      textAlign: 'center',
      paddingVertical: 24,
    },
  });
}
