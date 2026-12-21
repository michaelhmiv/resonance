/**
 * ScripturePreviewPopover — lightweight BottomSheetModal for inline Scripture
 * reference pills (#33) so users can peek at a passage, switch WEB/KJV, copy,
 * or jump straight to it in Word without losing their place in Journal.
 */

import { useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { parseReferenceQuery } from '@resonance/core';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  radii,
  serifText,
  spacing,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';
import { copyTextToClipboard, hapticSelection, showToast } from '@resonance/ui';
import {
  bibleBookId,
  getVerses,
  type VersePassage,
} from '../db/queries/bibleQueries';
import type { Translation } from '../db/types/word';
import { useSettingsStore } from '../settings/settingsStore';
import { BottomSheetModal } from './BottomSheetModal';

export interface ScripturePreviewPopoverProps {
  visible: boolean;
  reference: string | null;
  onClose: () => void;
  onOpenInWord: (params: { bookId: string; chapter: number; verse?: number }) => void;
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

export function ScripturePreviewPopover(props: ScripturePreviewPopoverProps): ReactNode {
  if (!props.visible || !props.reference) return null;
  return <ScripturePreviewPopoverInner {...props} reference={props.reference} />;
}

function ScripturePreviewPopoverInner({
  visible,
  reference,
  onClose,
  onOpenInWord,
}: ScripturePreviewPopoverProps & { reference: string }): ReactNode {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const defaultTranslation = useSettingsStore((s) => s.readingTranslation);
  const [translation, setTranslation] = useState<Translation>(defaultTranslation);
  const [loading, setLoading] = useState(true);
  const [verses, setVerses] = useState<VersePassage[]>([]);

  const parsed = parseReferenceQuery(reference);

  useEffect(() => {
    let cancelled = false;
    if (!parsed) {
      setVerses([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    void getVerses(parsed.bookName, parsed.chapter, translation)
      .then((rows) => {
        if (cancelled) return;
        let filtered = rows;
        if (parsed.verseStart != null) {
          const end = parsed.verseEnd ?? parsed.verseStart;
          filtered = rows.filter((v) => {
            const vs = v.verse_start ?? -1;
            return vs >= parsed.verseStart! && vs <= end;
          });
        } else {
          filtered = rows.slice(0, 3);
        }
        setVerses(filtered);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [parsed?.bookName, parsed?.chapter, parsed?.verseStart, parsed?.verseEnd, translation]);

  const fullText = verses
    .map((v) => `${v.verse_start != null ? `${v.verse_start} ` : ''}${v.text.trim()}`)
    .join('\n');

  const handleCopy = async () => {
    if (!fullText) return;
    const copied = await copyTextToClipboard(`${parsed?.label ?? reference} (${translation})\n${fullText}`);
    if (copied) {
      hapticSelection();
      showToast({ message: `Copied ${parsed?.label ?? reference}` });
    }
  };

  const handleOpen = () => {
    if (!parsed) return;
    hapticSelection();
    onClose();
    onOpenInWord({
      bookId: bibleBookId(parsed.bookName, translation),
      chapter: parsed.chapter,
      verse: parsed.verseStart,
    });
  };

  return (
    <BottomSheetModal
      visible={visible}
      onClose={onClose}
      height={undefined}
      maxHeight="58%"
      header={
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            <Text style={styles.title} numberOfLines={1} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
              {parsed?.label ?? reference}
            </Text>
            <View style={styles.transToggle}>
              {(['WEB', 'KJV'] as const).map((tr) => (
                <Pressable
                  key={tr}
                  onPress={() => {
                    hapticSelection();
                    setTranslation(tr);
                  }}
                  style={[styles.transPill, translation === tr && styles.transPillActive]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: translation === tr }}
                >
                  <Text
                    style={[
                      styles.transText,
                      translation === tr && styles.transTextActive,
                    ]}
                    maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                  >
                    {tr}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>
          <Pressable
            onPress={onClose}
            hitSlop={10}
            style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Close verse preview"
          >
            <Feather name="x" size={20} color={colors.textSecondary} />
          </Pressable>
        </View>
      }
      footer={
        <View style={styles.footer}>
          <Pressable
            onPress={() => void handleCopy()}
            disabled={!fullText}
            style={({ pressed }) => [styles.secondaryBtn, pressed && styles.pressed]}
            accessibilityRole="button"
          >
            <Feather name="copy" size={14} color={colors.textSecondary} />
            <Text style={styles.secondaryBtnText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
              Copy
            </Text>
          </Pressable>
          <Pressable
            onPress={handleOpen}
            disabled={!parsed}
            style={({ pressed }) => [styles.primaryBtn, pressed && styles.pressed]}
            accessibilityRole="button"
          >
            <Feather name="book-open" size={14} color={colors.surface} />
            <Text style={styles.primaryBtnText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
              Open in Word
            </Text>
          </Pressable>
        </View>
      }
    >
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.body}
      >
        {loading ? (
          <View style={styles.center}>
            <ActivityIndicator color={colors.accent} />
          </View>
        ) : verses.length === 0 ? (
          <Text style={styles.emptyText}>
            Passage not found in the local {translation} library.
          </Text>
        ) : (
          verses.map((v) => (
            <Text key={v.id} style={styles.verseText}>
              {v.verse_start != null ? (
                <Text style={styles.verseNum}>{v.verse_start} </Text>
              ) : null}
              {v.text}
            </Text>
          ))
        )}
      </ScrollView>
    </BottomSheetModal>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingBottom: spacing.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    headerLeft: {
      flex: 1,
      minWidth: 0,
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    title: {
      flexShrink: 1,
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 20,
      color: colors.textPrimary,
    },
    transToggle: {
      flexDirection: 'row',
      borderRadius: 999,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.surface,
      padding: 2,
    },
    transPill: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 999,
    },
    transPillActive: {
      backgroundColor: colors.accentSoft,
    },
    transText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 11,
      color: colors.textTertiary,
    },
    transTextActive: {
      color: colors.accent,
    },
    closeBtn: {
      width: 44,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
    },
    pressed: {
      opacity: 0.65,
    },
    body: {
      paddingVertical: spacing.md,
      gap: spacing.sm,
    },
    center: {
      paddingVertical: spacing.xl,
      alignItems: 'center',
    },
    verseText: {
      ...serifText,
      fontSize: 17.5,
      lineHeight: 27,
      color: colors.textPrimary,
    },
    verseNum: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.accent,
    },
    emptyText: {
      fontFamily: fontFamilies.sans,
      fontSize: 14,
      color: colors.textSecondary,
      textAlign: 'center',
      paddingVertical: spacing.lg,
    },
    footer: {
      flexDirection: 'row',
      gap: spacing.sm,
      paddingTop: spacing.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    secondaryBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      minHeight: 44,
      paddingHorizontal: spacing.lg,
      borderRadius: radii.pill,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    secondaryBtnText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 14,
      color: colors.textPrimary,
    },
    primaryBtn: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      minHeight: 44,
      borderRadius: radii.pill,
      backgroundColor: colors.accent,
    },
    primaryBtnText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 14,
      color: colors.surface,
    },
  });
}
