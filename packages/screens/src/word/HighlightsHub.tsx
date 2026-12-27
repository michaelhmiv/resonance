/**
 * HighlightsHub — the Commonplace Book for all highlights & margin notes
 * across Scripture, Church Classics, and Personal Library works.
 *
 * Features:
 *   - Search across quoted phrases, margin notes, references, and #tags
 *   - Color meaning filter chips (Insight / Practice / Question / Theology)
 *   - Dynamic #tag filter row
 *   - 1-tap jump straight into the exact book, chapter, or verse
 *   - 1-tap Markdown export/share for your commonplace book
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  BackHandler,
  FlatList,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  highlightColorMeta,
  layout,
  listContentContainer,
  radii,
  spacing,
  useThemeColors,
  withAlpha,
  type ThemeColors,
} from '@resonance/theme';
import {
  formatHighlightsMarkdown,
  resolveBibleBookName,
  type Highlight,
} from '@resonance/core';
import { useDataLayer } from '@resonance/core/data-layer-context';
import {
  ChevronLeftIcon,
  CopyIcon,
  EchoCardsSkeleton,
  EmptyState,
  SparklesIcon,
  XIcon,
  copyTextToClipboard,
  shareTextNative,
  showToast,
} from '@resonance/ui';

export interface HighlightsHubProps {
  onBack: () => void;
  onOpenScripture: (bookName: string, chapter: number, verse?: number) => void;
  onOpenLibrary: (bookId: string, passageId?: number) => void;
  isTabFocused?: boolean;
}

export function HighlightsHub({
  onBack,
  onOpenScripture,
  onOpenLibrary,
  isTabFocused = true,
}: HighlightsHubProps): ReactNode {
  const colors = useThemeColors();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const dataLayer = useDataLayer();
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [colorFilter, setColorFilter] = useState<string | null>(null);
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [bookFilter, setBookFilter] = useState<string | null>(null);
  const [hasNoteOnly, setHasNoteOnly] = useState(false);
  const [exportedFeedback, setExportedFeedback] = useState(false);
  const exportFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (exportFeedbackTimerRef.current) clearTimeout(exportFeedbackTimerRef.current);
    };
  }, []);

  const renderSep = useCallback(() => <View style={styles.sep} />, [styles]);

  useEffect(() => {
    if (Platform.OS === 'web' || !isTabFocused) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onBack();
      return true;
    });
    return () => sub.remove();
  }, [onBack, isTabFocused]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const load = async () => {
      try {
        const list = dataLayer.getAllHighlights
          ? await dataLayer.getAllHighlights()
          : [];
        if (!cancelled) {
          setHighlights(list);
          setLoading(false);
        }
      } catch {
        if (!cancelled) {
          setHighlights([]);
          setLoading(false);
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [dataLayer]);

  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const h of highlights) {
      for (const t of h.tags ?? []) {
        counts.set(t, (counts.get(t) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([tag]) => tag);
  }, [highlights]);

  const bookOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const h of highlights) {
      const b = h.book_id?.trim();
      if (b) counts.set(b, (counts.get(b) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([bookId, count]) => ({
        bookId,
        label: resolveBibleBookName(bookId) ?? bookId.replace(/[-_]/g, ' '),
        count,
      }));
  }, [highlights]);

  const hasActiveFilters = Boolean(
    query.trim() || colorFilter || tagFilter || bookFilter || hasNoteOnly
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return highlights.filter((h) => {
      if (colorFilter && h.color !== colorFilter) return false;
      if (tagFilter && !(h.tags ?? []).includes(tagFilter)) return false;
      if (bookFilter && h.book_id !== bookFilter) return false;
      if (hasNoteOnly && !(h.note_text && h.note_text.trim().length > 0)) return false;
      if (q.length > 0) {
        const hay = `${h.selected_text ?? ''} ${h.note_text ?? ''} ${h.verse_ref} ${(h.tags ?? []).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [highlights, colorFilter, tagFilter, bookFilter, hasNoteOnly, query]);

  const clearAllFilters = useCallback(() => {
    setQuery('');
    setColorFilter(null);
    setTagFilter(null);
    setBookFilter(null);
    setHasNoteOnly(false);
  }, []);

  const handleOpenHighlight = useCallback(
    (hl: Highlight) => {
      const refMatch = /^(.+?)\s+(\d+):(\d+)/.exec(hl.verse_ref);
      if (refMatch) {
        const canonical = resolveBibleBookName(refMatch[1].trim());
        if (canonical) {
          onOpenScripture(
            canonical,
            parseInt(refMatch[2], 10),
            parseInt(refMatch[3], 10)
          );
          return;
        }
      }
      if (hl.book_id) {
        const pidNum = /^\d+$/.test(hl.verse_ref) ? parseInt(hl.verse_ref, 10) : undefined;
        onOpenLibrary(hl.book_id, pidNum);
      }
    },
    [onOpenScripture, onOpenLibrary]
  );

  const handleExportMarkdown = useCallback(async () => {
    const md = formatHighlightsMarkdown(filtered);
    if (!md) return;
    if (Platform.OS === 'web') {
      const copied = await copyTextToClipboard(md);
      if (copied) {
        setExportedFeedback(true);
        showToast({ message: `Copied ${filtered.length} marks as Markdown`, tone: 'success' });
        if (exportFeedbackTimerRef.current) clearTimeout(exportFeedbackTimerRef.current);
        exportFeedbackTimerRef.current = setTimeout(() => {
          exportFeedbackTimerRef.current = null;
          setExportedFeedback(false);
        }, 2000);
        return;
      }
    }
    const shared = await shareTextNative(md, 'Resonance Commonplace Book');
    if (shared) {
      setExportedFeedback(true);
      if (exportFeedbackTimerRef.current) clearTimeout(exportFeedbackTimerRef.current);
      exportFeedbackTimerRef.current = setTimeout(() => {
        exportFeedbackTimerRef.current = null;
        setExportedFeedback(false);
      }, 2000);
    } else {
      await copyTextToClipboard(md);
      showToast({ message: 'Copied Markdown to clipboard', tone: 'success' });
    }
  }, [filtered]);

  return (
    <View style={styles.container}>
      {/* Top Bar */}
      <View style={styles.header}>
        <Pressable
          onPress={onBack}
          hitSlop={8}
          style={({ pressed }) => [styles.backBtn, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel="Back to Word"
        >
          <ChevronLeftIcon size={18} color={colors.accent} />
          <Text style={styles.backText} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
            Word
          </Text>
        </Pressable>

        <Text
          style={styles.headerTitle}
          numberOfLines={1}
          maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}
        >
          Commonplace Book
        </Text>

        <Pressable
          onPress={() => void handleExportMarkdown()}
          disabled={filtered.length === 0}
          hitSlop={8}
          style={({ pressed }) => [
            styles.exportBtn,
            filtered.length === 0 && styles.disabled,
            pressed && styles.pressed,
          ]}
          accessibilityRole="button"
          accessibilityLabel="Export highlights as Markdown"
        >
          <CopyIcon size={15} color={colors.accent} />
          <Text style={styles.exportText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
            {exportedFeedback ? 'Exported' : 'Export'}
          </Text>
        </Pressable>
      </View>

      {/* Search & Filters */}
      <View style={styles.filtersWrap}>
        <View style={styles.searchBox}>
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Filter highlights, notes, or #tags…"
            placeholderTextColor={colors.placeholder}
            style={styles.searchInput}
          />
          {query.length > 0 ? (
            <Pressable
              onPress={() => setQuery('')}
              hitSlop={8}
              style={({ pressed }) => [styles.clearBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Clear filter"
            >
              <XIcon size={14} color={colors.textTertiary} />
            </Pressable>
          ) : null}
        </View>

        <ScrollView
          horizontal
          keyboardShouldPersistTaps="handled"
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chipsRow}
        >
          <Pressable
            onPress={() => setColorFilter(null)}
            style={({ pressed }) => [
              styles.chip,
              !colorFilter && styles.chipActive,
              pressed && styles.pressed,
            ]}
            accessibilityRole="button"
            accessibilityState={{ selected: !colorFilter }}
          >
            <Text
              style={[styles.chipText, !colorFilter && styles.chipTextActive]}
              numberOfLines={1}
              maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
            >
              All ({highlights.length})
            </Text>
          </Pressable>
          <Pressable
            onPress={() => setHasNoteOnly((v) => !v)}
            style={({ pressed }) => [
              styles.chip,
              hasNoteOnly && styles.chipActive,
              pressed && styles.pressed,
            ]}
            accessibilityRole="button"
            accessibilityState={{ selected: hasNoteOnly }}
          >
            <Text
              style={[styles.chipText, hasNoteOnly && styles.chipTextActive]}
              numberOfLines={1}
              maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
            >
              Has note
            </Text>
          </Pressable>
          {highlightColorMeta.map((c) => {
            const active = colorFilter === c.color;
            return (
              <Pressable
                key={c.color}
                onPress={() => setColorFilter(active ? null : c.color)}
                style={({ pressed }) => [
                  styles.chip,
                  active && {
                    borderColor: c.color,
                    backgroundColor: withAlpha(c.color, 0.25),
                  },
                  pressed && styles.pressed,
                ]}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
              >
                <View style={[styles.dot, { backgroundColor: c.color }]} />
                <Text
                  style={styles.chipText}
                  numberOfLines={1}
                  maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                >
                  {c.meaning}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {bookOptions.length > 1 ? (
          <ScrollView
            horizontal
            keyboardShouldPersistTaps="handled"
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.chipsRow}
          >
            {bookOptions.map((b) => {
              const active = bookFilter === b.bookId;
              return (
                <Pressable
                  key={b.bookId}
                  onPress={() => setBookFilter(active ? null : b.bookId)}
                  style={({ pressed }) => [
                    styles.tagChip,
                    active && styles.chipActive,
                    pressed && styles.pressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                >
                  <Text
                    style={[styles.chipText, active && styles.chipTextActive]}
                    numberOfLines={1}
                    maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                  >
                    {b.label} ({b.count})
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}

        {allTags.length > 0 ? (
          <ScrollView
            horizontal
            keyboardShouldPersistTaps="handled"
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.chipsRow}
          >
            {allTags.map((t) => {
              const active = tagFilter === t;
              return (
                <Pressable
                  key={t}
                  onPress={() => setTagFilter(active ? null : t)}
                  style={({ pressed }) => [
                    styles.tagChip,
                    active && styles.chipActive,
                    pressed && styles.pressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                >
                  <Text
                    style={[styles.chipText, active && styles.chipTextActive]}
                    numberOfLines={1}
                    maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                  >
                    #{t}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}
      </View>

      {/* List */}
      {loading ? (
        <View style={styles.skeletonWrap}>
          <EchoCardsSkeleton count={4} />
        </View>
      ) : filtered.length === 0 ? (
        <View style={styles.center}>
          <EmptyState
            icon={<SparklesIcon size={24} color={colors.accent} />}
            title={
              highlights.length === 0
                ? 'Your commonplace book is quiet.'
                : 'No matching marks.'
            }
            subtitle={
              highlights.length === 0
                ? 'Tap any verse or paragraph while reading to highlight phrases, write margin notes, and feed them into Resonance.'
                : 'Try clearing a filter or search term.'
            }
            primaryActionLabel={hasActiveFilters ? 'Clear filters' : undefined}
            onPrimaryAction={hasActiveFilters ? clearAllFilters : undefined}
          />
        </View>
      ) : (
        <FlatList
          data={filtered}
          keyExtractor={(item) => item.id}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={[listContentContainer, styles.listContent]}
          ItemSeparatorComponent={renderSep}
          renderItem={({ item: hl }) => (
            <Pressable
              onPress={() => handleOpenHighlight(hl)}
              style={({ pressed }) => [
                styles.card,
                { borderLeftColor: hl.color },
                pressed && styles.pressed,
              ]}
              accessibilityRole="button"
            >
              <View style={styles.cardHeader}>
                <Text
                  style={styles.cardRef}
                  numberOfLines={1}
                  maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                >
                  {hl.verse_ref}
                </Text>
                {hl.embedded_at ? (
                  <View style={styles.embeddedBadge}>
                    <SparklesIcon size={11} color={colors.accent} />
                    <Text
                      style={styles.embeddedText}
                      maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                    >
                      In Resonance
                    </Text>
                  </View>
                ) : null}
              </View>

              {hl.selected_text ? (
                <Text style={styles.cardQuote} maxFontSizeMultiplier={FONT_SCALE_CAPS.body}>
                  “{hl.selected_text}”
                </Text>
              ) : null}

              {hl.note_text ? (
                <View style={styles.noteBox}>
                  <Text style={styles.cardNote} maxFontSizeMultiplier={FONT_SCALE_CAPS.body}>
                    {hl.note_text}
                  </Text>
                </View>
              ) : null}

              {hl.tags && hl.tags.length > 0 ? (
                <View style={styles.cardTags}>
                  {hl.tags.map((t) => (
                    <Text
                      key={t}
                      style={styles.cardTagText}
                      maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                    >
                      #{t}
                    </Text>
                  ))}
                </View>
              ) : null}
            </Pressable>
          )}
        />
      )}
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    pressed: {
      opacity: 0.6,
    },
    container: {
      flex: 1,
      backgroundColor: colors.background,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
    },
    backBtn: {
      flexShrink: 0,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 2,
      minHeight: 38,
    },
    backText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 14,
      color: colors.accent,
    },
    headerTitle: {
      flex: 1,
      minWidth: 0,
      textAlign: 'center',
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 18.5,
      color: colors.textPrimary,
    },
    exportBtn: {
      flexShrink: 0,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      minHeight: 36,
      paddingHorizontal: 11,
      paddingVertical: 6,
      borderRadius: radii.sm,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    exportText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.accent,
    },
    disabled: {
      opacity: 0.4,
    },
    filtersWrap: {
      paddingHorizontal: layout.screenPaddingX,
      paddingTop: spacing.sm,
      paddingBottom: spacing.sm,
      gap: spacing.xs + 2,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
    },
    searchBox: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      borderRadius: radii.md,
      paddingLeft: spacing.md,
      paddingRight: spacing.xs,
    },
    searchInput: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.serif,
      fontSize: 16,
      color: colors.textPrimary,
      paddingVertical: 9,
    },
    clearBtn: {
      flexShrink: 0,
      width: 34,
      height: 34,
      alignItems: 'center',
      justifyContent: 'center',
    },
    chipsRow: {
      flexDirection: 'row',
      gap: 6,
    },
    chip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      minHeight: 34,
      paddingHorizontal: 11,
      paddingVertical: 6,
      borderRadius: radii.pill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    tagChip: {
      maxWidth: 220,
      minHeight: 32,
      justifyContent: 'center',
      paddingHorizontal: 11,
      paddingVertical: 5,
      borderRadius: radii.pill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    chipActive: {
      backgroundColor: colors.accent,
      borderColor: colors.accent,
    },
    chipText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.textSecondary,
    },
    chipTextActive: {
      color: colors.surface,
    },
    dot: {
      width: 9,
      height: 9,
      borderRadius: 5,
    },
    center: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: spacing.xl,
      gap: spacing.sm,
    },
    skeletonWrap: {
      flex: 1,
      paddingHorizontal: layout.screenPaddingX,
      paddingTop: spacing.md,
    },
    emptyTitle: {
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 19,
      color: colors.textSecondary,
      textAlign: 'center',
    },
    emptyBody: {
      fontFamily: fontFamilies.serif,
      fontSize: 15.5,
      lineHeight: 22,
      color: colors.textTertiary,
      textAlign: 'center',
    },
    listContent: {
      paddingTop: spacing.md,
      paddingBottom: spacing.xxl,
    },
    sep: {
      height: spacing.sm + 2,
    },
    card: {
      backgroundColor: colors.surface,
      borderRadius: radii.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      borderLeftWidth: 3.5,
      padding: spacing.md,
      gap: 8,
      overflow: 'hidden',
    },
    cardHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    cardRef: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 11.5,
      color: colors.textTertiary,
      textTransform: 'uppercase',
      letterSpacing: 0.4,
    },
    embeddedBadge: {
      flexShrink: 0,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 3,
    },
    embeddedText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 10.5,
      color: colors.accent,
    },
    cardQuote: {
      fontFamily: fontFamilies.serif,
      fontSize: 16.5,
      lineHeight: 24,
      color: colors.textPrimary,
    },
    noteBox: {
      borderLeftWidth: 2,
      borderLeftColor: colors.accentMuted,
      paddingLeft: spacing.sm,
    },
    cardNote: {
      fontFamily: fontFamilies.serifItalic,
      fontStyle: 'italic',
      fontSize: 14.5,
      lineHeight: 20,
      color: colors.textSecondary,
    },
    cardTags: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
    },
    cardTagText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 11.5,
      color: colors.accent,
    },
  });
