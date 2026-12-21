/**
 * RichJournalSegmentView — focus-gated at-rest renderer for unfocused journal
 * text segments. Supports interactive checkboxes (#31), auto-linked URLs/emails/
 * phones (#32), inline Scripture reference pills (#33), #tags & @mentions
 * (#42/#43), search highlighting (#10), subtle timestamps & word count (#15),
 * gold star badge (#16), and collapsible long older entries (#39).
 */

import { memo, useMemo, useState, type ReactNode } from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import {
  countReadingWords,
  parseRichSegmentTokens,
  type JournalSegment,
  type RichInlineToken,
} from '@resonance/core';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  layout,
  radii,
  serifText,
  spacing,
  type ThemeColors,
} from '@resonance/theme';
import { hapticMedium, hapticSelection } from '@resonance/ui';

export interface RichJournalSegmentViewProps {
  segment: JournalSegment;
  fontSize: number;
  lineHeight: number;
  colors: ThemeColors;
  showTimestamp: boolean;
  showWordCount: boolean;
  collapseLong: boolean;
  isToday: boolean;
  highlightQuery?: string;
  isActiveSearchMatch?: boolean;
  onPressEdit: (segmentId: string) => void;
  onLongPressMenu: (segment: JournalSegment) => void;
  onToggleCheckbox: (segmentId: string, lineIndex: number) => void;
  onPressScriptureRef: (target: string) => void;
  onPressTag: (tag: string) => void;
  onPressMention: (name: string) => void;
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

function formatTimeShort(ts: number): string {
  if (!ts) return '';
  return new Date(ts).toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  });
}

function renderHighlightedPlain(
  text: string,
  query: string | undefined,
  styles: ReturnType<typeof createStyles>,
  keyPrefix: string
): ReactNode {
  const q = query?.trim();
  if (!q || q.length < 1) return text;
  const lower = text.toLowerCase();
  const qLower = q.toLowerCase();
  const parts: ReactNode[] = [];
  let cursor = 0;
  let matchIdx = lower.indexOf(qLower, cursor);
  if (matchIdx < 0) return text;

  let hitCount = 0;
  while (matchIdx >= 0 && hitCount < 20) {
    if (matchIdx > cursor) {
      parts.push(text.slice(cursor, matchIdx));
    }
    parts.push(
      <Text key={`${keyPrefix}-h-${hitCount}`} style={styles.searchHighlight}>
        {text.slice(matchIdx, matchIdx + q.length)}
      </Text>
    );
    cursor = matchIdx + q.length;
    hitCount += 1;
    matchIdx = lower.indexOf(qLower, cursor);
  }
  if (cursor < text.length) {
    parts.push(text.slice(cursor));
  }
  return parts;
}

export const RichJournalSegmentView = memo(function RichJournalSegmentView({
  segment,
  fontSize,
  lineHeight,
  colors,
  showTimestamp,
  showWordCount,
  collapseLong,
  isToday,
  highlightQuery,
  isActiveSearchMatch = false,
  onPressEdit,
  onLongPressMenu,
  onToggleCheckbox,
  onPressScriptureRef,
  onPressTag,
  onPressMention,
}: RichJournalSegmentViewProps): ReactNode {
  const styles = getStyles(colors);
  const [expanded, setExpanded] = useState(false);

  const text = segment.text ?? '';
  const parsedLines = useMemo(() => parseRichSegmentTokens(text), [text]);
  const wordCount = useMemo(
    () => (showWordCount ? countReadingWords(text) : 0),
    [showWordCount, text]
  );

  const shouldCollapse =
    collapseLong &&
    !isToday &&
    !expanded &&
    !highlightQuery &&
    (parsedLines.length > 20 || text.length > 900);

  const visibleLines = shouldCollapse ? parsedLines.slice(0, 6) : parsedLines;
  const hiddenLines = parsedLines.length - visibleLines.length;
  const timeLabel = showTimestamp ? formatTimeShort(segment.created_at) : '';
  const hasMeta = Boolean(timeLabel || (showWordCount && wordCount > 0) || segment.starred);

  const renderToken = (tok: RichInlineToken, key: string): ReactNode => {
    switch (tok.kind) {
      case 'url':
      case 'email':
      case 'phone':
        return (
          <Text
            key={key}
            style={styles.linkText}
            onPress={() => {
              if (tok.target) void Linking.openURL(tok.target).catch(() => {});
            }}
          >
            {renderHighlightedPlain(tok.text, highlightQuery, styles, key)}
          </Text>
        );
      case 'scripture_ref':
        return (
          <Text
            key={key}
            style={styles.scripturePill}
            onPress={() => {
              hapticSelection();
              onPressScriptureRef(tok.target ?? tok.text);
            }}
          >
            {` ${tok.text} `}
          </Text>
        );
      case 'tag':
        return (
          <Text
            key={key}
            style={styles.tagText}
            onPress={() => {
              hapticSelection();
              onPressTag(tok.target ?? tok.text.slice(1));
            }}
          >
            {renderHighlightedPlain(tok.text, highlightQuery, styles, key)}
          </Text>
        );
      case 'mention':
        return (
          <Text
            key={key}
            style={styles.mentionText}
            onPress={() => {
              hapticSelection();
              onPressMention(tok.target ?? tok.text.slice(1));
            }}
          >
            {renderHighlightedPlain(tok.text, highlightQuery, styles, key)}
          </Text>
        );
      default:
        return (
          <Text key={key}>
            {renderHighlightedPlain(tok.text, highlightQuery, styles, key)}
          </Text>
        );
    }
  };

  return (
    <Pressable
      onPress={() => onPressEdit(segment.id)}
      onLongPress={() => {
        hapticMedium();
        onLongPressMenu(segment);
      }}
      delayLongPress={400}
      style={({ pressed }) => [
        styles.container,
        isActiveSearchMatch && styles.containerActiveMatch,
        pressed && styles.pressed,
      ]}
      accessibilityRole="button"
      accessibilityLabel="Tap to edit entry. Long press for more actions."
    >
      {hasMeta ? (
        <View style={styles.metaRow}>
          {timeLabel ? (
            <Text style={styles.metaText} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
              {timeLabel}
            </Text>
          ) : null}
          {showWordCount && wordCount > 0 ? (
            <Text style={styles.metaText} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
              {timeLabel ? `· ${wordCount} words` : `${wordCount} words`}
            </Text>
          ) : null}
          {segment.starred ? (
            <Feather name="star" size={11} color={colors.resonance} style={styles.starIcon} />
          ) : null}
        </View>
      ) : null}

      <View style={styles.linesWrap}>
        {visibleLines.map((line) => {
          const isQuote = !line.checkbox && line.raw.startsWith('> ');
          const lineTokens = line.tokens;

          if (line.checkbox) {
            const checked = line.checkbox.checked;
            return (
              <View key={`l-${line.lineIndex}`} style={styles.checkboxRow}>
                <Pressable
                  onPress={(e) => {
                    e.stopPropagation();
                    hapticSelection();
                    onToggleCheckbox(segment.id, line.lineIndex);
                  }}
                  hitSlop={8}
                  style={styles.checkboxHit}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked }}
                >
                  <Feather
                    name={checked ? 'check-square' : 'square'}
                    size={17}
                    color={checked ? colors.accent : colors.textTertiary}
                  />
                </Pressable>
                <Text
                  style={[
                    styles.bodyText,
                    { fontSize, lineHeight },
                    checked && styles.checkedText,
                    styles.checkboxTextFlex,
                  ]}
                >
                  {lineTokens.map((tok, tIdx) =>
                    renderToken(tok, `${line.lineIndex}-${tIdx}`)
                  )}
                </Text>
              </View>
            );
          }

          if (isQuote) {
            const stripped = line.raw.slice(2);
            const qTokens = parseRichSegmentTokens(stripped)[0]?.tokens ?? [];
            return (
              <View key={`l-${line.lineIndex}`} style={styles.quoteRow}>
                <Text
                  style={[
                    styles.bodyText,
                    styles.quoteText,
                    { fontSize, lineHeight },
                  ]}
                >
                  {qTokens.map((tok, tIdx) =>
                    renderToken(tok, `${line.lineIndex}-${tIdx}`)
                  )}
                </Text>
              </View>
            );
          }

          return (
            <Text
              key={`l-${line.lineIndex}`}
              style={[styles.bodyText, { fontSize, lineHeight }]}
            >
              {line.raw.length === 0
                ? ' '
                : lineTokens.map((tok, tIdx) =>
                    renderToken(tok, `${line.lineIndex}-${tIdx}`)
                  )}
            </Text>
          );
        })}
      </View>

      {shouldCollapse ? (
        <Pressable
          onPress={(e) => {
            e.stopPropagation();
            hapticSelection();
            setExpanded(true);
          }}
          style={styles.readMorePill}
          accessibilityRole="button"
        >
          <Text style={styles.readMoreText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
            Read more{hiddenLines > 0 ? ` (${hiddenLines} more lines)` : ''}
          </Text>
        </Pressable>
      ) : null}
    </Pressable>
  );
});

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    container: {
      paddingHorizontal: layout.screenPaddingX,
      paddingVertical: 8,
      minHeight: 44,
    },
    containerActiveMatch: {
      backgroundColor: colors.accentSoft,
      borderLeftWidth: 2,
      borderLeftColor: colors.accent,
    },
    pressed: {
      opacity: 0.72,
    },
    metaRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      marginBottom: 2,
    },
    metaText: {
      fontFamily: fontFamilies.sans,
      fontSize: 11.5,
      color: colors.textTertiary,
    },
    starIcon: {
      marginLeft: 2,
    },
    linesWrap: {
      gap: 2,
    },
    bodyText: {
      ...serifText,
      color: colors.textPrimary,
    },
    checkboxRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 8,
    },
    checkboxHit: {
      paddingTop: 4,
      minWidth: 24,
      minHeight: 26,
      alignItems: 'center',
    },
    checkboxTextFlex: {
      flex: 1,
      minWidth: 0,
    },
    checkedText: {
      color: colors.textTertiary,
      textDecorationLine: 'line-through',
    },
    quoteRow: {
      borderLeftWidth: 2.5,
      borderLeftColor: colors.accentMuted,
      paddingLeft: spacing.sm,
      marginVertical: 2,
    },
    quoteText: {
      fontFamily: fontFamilies.serifItalic,
      fontStyle: 'italic',
      color: colors.textSecondary,
    },
    linkText: {
      color: colors.accent,
      textDecorationLine: 'underline',
    },
    scripturePill: {
      color: colors.accent,
      backgroundColor: colors.accentSoft,
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13.5,
    },
    tagText: {
      color: colors.accent,
      fontFamily: fontFamilies.sansMedium,
      fontSize: 14.5,
    },
    mentionText: {
      color: colors.accent,
      fontFamily: fontFamilies.sansMedium,
      fontSize: 14.5,
    },
    searchHighlight: {
      backgroundColor: colors.accentSoft,
      color: colors.textPrimary,
    },
    readMorePill: {
      alignSelf: 'flex-start',
      marginTop: 6,
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: radii.pill,
      backgroundColor: colors.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    readMoreText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.accent,
    },
  });
}
