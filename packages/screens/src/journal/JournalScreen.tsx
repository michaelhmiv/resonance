/**
 * Journal screen — the primary writing surface (shared, DataLayer-driven).
 *
 * ✦ Resonance footnotes: each saved entry gets a ✦ icon. Tap to expand
 * matching Scripture and Library passages inline beneath that entry.
 * Resonance is curation, not generation — no AI-written content.
 */

import { memo, useState, useEffect, useCallback, useMemo, useRef, type ReactNode } from 'react';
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

const INITIAL_HISTORY_PAGE_SIZE = 25;

function generateUuidV4(): string {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function normalizeCachedTimestamp(val: unknown): number {
  if (typeof val === 'number') {
    return val < 10_000_000_000 ? val * 1000 : val;
  }
  if (typeof val === 'string') {
    const parsed = new Date(val).getTime();
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

function normalizeCachedSegments(raw: unknown[] | undefined): JournalSegment[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((entry, index) => {
    const e = entry as Record<string, unknown>;
    const createdMs = normalizeCachedTimestamp(e.created_at);
    const updatedMs = normalizeCachedTimestamp(e.updated_at ?? e.created_at);
    return {
      id: String(e.id ?? generateUuidV4()),
      created_at: createdMs,
      updated_at: updatedMs,
      segment_type: (typeof e.segment_type === 'string' ? e.segment_type : 'text') as JournalSegment['segment_type'],
      text: typeof e.text === 'string' ? e.text : '',
      position_index: typeof e.position_index === 'number' ? e.position_index : index,
      parent_date:
        typeof e.parent_date === 'string'
          ? e.parent_date
          : new Date(createdMs).toISOString().slice(0, 10),
    };
  });
}

/**
 * Strip only the submitted prefix from newer typing so sentences typed while a
 * save request is in flight are preserved verbatim.
 */
export function reconcileComposerAfterSave(
  latestText: string,
  latestRev: number,
  submittedText: string,
  submittedRev: number
): string {
  if (latestRev === submittedRev) return '';
  if (latestText === submittedText) return '';
  const trimmedLatestStart = latestText.trimStart();
  const trimmedSubmitted = submittedText.trim();
  if (trimmedLatestStart.startsWith(trimmedSubmitted)) {
    return trimmedLatestStart.slice(trimmedSubmitted.length).replace(/^[ \t\r\n]+/, '');
  }
  return latestText;
}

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

interface HistoryListProps {
  segments: JournalSegment[];
  resonanceMap: Record<string, ResonanceResult>;
  loadingResonance: Set<string>;
  expandedFootnotes: Set<string>;
  onToggleFootnote: (segId: string, text: string) => void;
  onNavigateToBook?: (bookId: string, chapter?: number, verse?: number) => void;
  visibleCount: number;
  onLoadMore: () => void;
  styles: ReturnType<typeof createStyles>;
  accentColor: string;
}

const HistoryList = memo(function HistoryList({
  segments,
  resonanceMap,
  loadingResonance,
  expandedFootnotes,
  onToggleFootnote,
  onNavigateToBook,
  visibleCount,
  onLoadMore,
  styles,
  accentColor,
}: HistoryListProps): ReactNode {
  const shown = segments.slice(0, visibleCount);
  const remaining = segments.length - shown.length;

  if (segments.length === 0) {
    return (
      <Text style={styles.emptyText}>
        Your journal is empty. Write what's on your heart — resonance will find matching Scripture and voices.
      </Text>
    );
  }

  return (
    <>
      {shown.map((seg) => {
        const hasResonance = resonanceMap[seg.id];
        const isLoading = loadingResonance.has(seg.id);
        const isExpanded = expandedFootnotes.has(seg.id);

        return (
          <View key={seg.id}>
            <View style={styles.entryRow}>
              <View style={styles.entryBody}>
                <Text style={styles.entryText}>{seg.text}</Text>
              </View>
              <View style={styles.entryActions}>
                <Pressable
                  onPress={() => onToggleFootnote(seg.id, seg.text!)}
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

            {isExpanded && (
              <View style={styles.footnoteCards}>
                {isLoading ? (
                  <View style={styles.resonanceHint}>
                    <ActivityIndicator size="small" color={accentColor} />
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
      {remaining > 0 ? (
        <Pressable
          onPress={onLoadMore}
          style={({ pressed }) => [styles.loadMoreBtn, pressed && styles.pressed]}
          accessibilityRole="button"
        >
          <Text style={styles.loadMoreText}>
            Show earlier entries ({remaining} more)
          </Text>
        </Pressable>
      ) : null}
    </>
  );
});

export function JournalScreen({ fetchVerseOfDay, onNavigateToBook }: JournalScreenProps): ReactNode {
  const colors = useThemeColors();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const dataLayer = useDataLayer();

  const [segments, setSegments] = useState<JournalSegment[]>(() => {
    const cached = getCachedSync<{ entries: unknown[] }>('/api/journal/entries');
    return normalizeCachedSegments(cached?.entries);
  });
  const [verseOfDay, setVerseOfDay] = useState<VerseOfDay | null>(() => {
    return getCachedSync<VerseOfDay>('/api/bible/verse-of-day');
  });
  const [verseEchoCount, setVerseEchoCount] = useState<number | null>(null);
  const [currentText, setCurrentText] = useState('');
  const [visibleHistoryCount, setVisibleHistoryCount] = useState(INITIAL_HISTORY_PAGE_SIZE);
  const [loading, setLoading] = useState(() => {
    const cachedSegs = getCachedSync<{ entries: unknown[] }>('/api/journal/entries');
    const cachedVod = getCachedSync<VerseOfDay>('/api/bible/verse-of-day');
    return !cachedSegs && !cachedVod;
  });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Revision tracking & idempotent retry ID for the composer
  const composerRevRef = useRef(0);
  const currentTextRef = useRef('');
  const savingRef = useRef(false);
  const pendingRequestIdRef = useRef<string | null>(null);
  const pendingSubmittedIdsRef = useRef<Set<string>>(new Set());
  const loadSeqRef = useRef(0);

  // Per-entry resonance — keyed by segment ID
  const [resonanceMap, setResonanceMap] = useState<Record<string, ResonanceResult>>({});
  const [loadingResonance, setLoadingResonance] = useState<Set<string>>(new Set());
  const [expandedFootnotes, setExpandedFootnotes] = useState<Set<string>>(new Set());

  const today = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

  const handleChangeText = useCallback((nextText: string) => {
    composerRevRef.current += 1;
    currentTextRef.current = nextText;
    setCurrentText(nextText);
    if (saveError) setSaveError(null);
  }, [saveError]);

  useEffect(() => {
    const seq = ++loadSeqRef.current;
    const load = async () => {
      try {
        const segs = await dataLayer.loadSegments();
        if (seq !== loadSeqRef.current) return;
        setSegments((prev) => {
          // Preserve any optimistically saved entries from this session not yet reflected in the response.
          if (pendingSubmittedIdsRef.current.size === 0) return segs;
          const loadedIds = new Set(segs.map((s) => s.id));
          const missing = prev.filter(
            (s) => pendingSubmittedIdsRef.current.has(s.id) && !loadedIds.has(s.id)
          );
          return missing.length > 0 ? [...missing, ...segs] : segs;
        });
        if (fetchVerseOfDay) {
          const vod = await fetchVerseOfDay();
          if (seq === loadSeqRef.current && vod) setVerseOfDay(vod);
        }
      } catch (err) {
        console.error('[Journal] load failed:', err);
      } finally {
        if (seq === loadSeqRef.current) setLoading(false);
      }
    };
    void load();
  }, [dataLayer, fetchVerseOfDay]);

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

  const resonanceMapRef = useRef(resonanceMap);
  resonanceMapRef.current = resonanceMap;
  const loadingResonanceRef = useRef(loadingResonance);
  loadingResonanceRef.current = loadingResonance;

  const loadResonance = useCallback(async (segId: string, text: string) => {
    if (resonanceMapRef.current[segId] || loadingResonanceRef.current.has(segId)) return;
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
  }, [dataLayer]);

  const toggleFootnote = useCallback((segId: string, text: string) => {
    setExpandedFootnotes(prev => {
      const next = new Set(prev);
      if (next.has(segId)) {
        next.delete(segId);
      } else {
        next.add(segId);
        void loadResonance(segId, text);
      }
      return next;
    });
  }, [loadResonance]);

  const handleLoadMoreHistory = useCallback(() => {
    setVisibleHistoryCount((c) => c + INITIAL_HISTORY_PAGE_SIZE);
  }, []);

  const handleSave = useCallback(async () => {
    if (savingRef.current) return;
    const submittedText = currentTextRef.current;
    const trimmed = submittedText.trim();
    if (trimmed.length === 0) return;

    const submittedRev = composerRevRef.current;
    const clientRequestId = pendingRequestIdRef.current ?? generateUuidV4();
    pendingRequestIdRef.current = clientRequestId;

    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      const now = Date.now();
      const segment: JournalSegment = {
        id: clientRequestId,
        created_at: now,
        updated_at: now,
        segment_type: 'text',
        text: trimmed,
        position_index: 0,
        parent_date: new Date(now).toISOString().slice(0, 10),
      };

      const saved = await (dataLayer.saveSegment(segment) as Promise<{ id: string } | undefined>);
      const serverId = saved?.id ?? clientRequestId;
      const savedSegment: JournalSegment = { ...segment, id: serverId };
      pendingSubmittedIdsRef.current.add(serverId);
      pendingRequestIdRef.current = null;

      setSegments((prev) => [savedSegment, ...prev.filter((s) => s.id !== serverId)]);

      // Preserve any new text typed while the save request was in flight!
      const remaining = reconcileComposerAfterSave(
        currentTextRef.current,
        composerRevRef.current,
        submittedText,
        submittedRev
      );
      currentTextRef.current = remaining;
      setCurrentText(remaining);
    } catch (err) {
      // Keep draft and pendingRequestIdRef intact so retry is idempotent.
      setSaveError(
        err instanceof Error && err.message
          ? `Could not save: ${err.message}. Your text is safe — tap Save to retry.`
          : 'Could not save entry. Your text is safe — tap Save to retry.'
      );
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [dataLayer]);

  const textSegs = useMemo(
    () => segments.filter((s) => s.segment_type === 'text' && s.text),
    [segments]
  );

  if (loading) {
    return (
      <View style={[styles.container, styles.center]}>
        <ActivityIndicator color={colors.accent} size="small" />
      </View>
    );
  }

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
          {verseEchoCount != null && verseEchoCount > 0 && (
            <Text style={styles.verseEchoLine}>
              Has echoed in {verseEchoCount} of your past entr{verseEchoCount === 1 ? 'y' : 'ies'}
            </Text>
          )}
        </View>
      )}

      {/* Paged memoized history list (isolated from composer typing) */}
      <HistoryList
        segments={textSegs}
        resonanceMap={resonanceMap}
        loadingResonance={loadingResonance}
        expandedFootnotes={expandedFootnotes}
        onToggleFootnote={toggleFootnote}
        onNavigateToBook={onNavigateToBook}
        visibleCount={visibleHistoryCount}
        onLoadMore={handleLoadMoreHistory}
        styles={styles}
        accentColor={colors.accent}
      />

      {/* Editor */}
      <TextInput
        style={styles.editor}
        value={currentText}
        onChangeText={handleChangeText}
        placeholder="Whatever is real…"
        placeholderTextColor={colors.placeholder}
        multiline
        textAlignVertical="top"
      />

      {saveError ? (
        <Text style={styles.saveErrorText} accessibilityRole="alert">
          {saveError}
        </Text>
      ) : null}

      {currentText.trim().length > 0 && (
        <Pressable
          onPress={() => void handleSave()}
          style={({ pressed }) => [
            styles.saveButton,
            pressed && styles.pressed,
          ]}
          disabled={saving}
          accessibilityRole="button"
        >
          <Text style={styles.saveText}>{saving ? 'Saving…' : saveError ? 'Retry save' : 'Save entry'}</Text>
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
    saveErrorText: {
      fontFamily: fontFamilies.sans,
      fontSize: 13,
      lineHeight: 18,
      color: colors.accent,
      textAlign: 'right',
    },
    loadMoreBtn: {
      alignSelf: 'center',
      paddingHorizontal: 16,
      paddingVertical: 10,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    loadMoreText: {
      fontFamily: fontFamilies.sansMedium,
      ...webFontWeight('500'),
      fontSize: 13,
      color: colors.textSecondary,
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
