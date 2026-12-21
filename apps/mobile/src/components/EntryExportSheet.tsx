/**
 * EntryExportSheet — export a single entry, day, or Binder page as Markdown,
 * PDF, or a calm Quote Image Card PNG (#48).
 */

import { useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import Svg, { Line, Rect, Text as SvgText } from 'react-native-svg';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  radii,
  spacing,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';
import {
  copyTextToClipboard,
  hapticSelection,
  hapticSuccess,
  showToast,
} from '@resonance/ui';
import {
  exportEntryAsMarkdown,
  exportEntryAsPdf,
  shareQuoteCardPng,
} from '../export/singleExportService';
import { BottomSheetModal } from './BottomSheetModal';

export interface EntryExportSheetProps {
  visible: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  bodyText: string;
}

type CardTone = 'cream' | 'vellum' | 'warm_night';

const CARD_TONES: Record<
  CardTone,
  { label: string; bg: string; fg: string; muted: string; accent: string; border: string }
> = {
  cream: {
    label: 'Cream',
    bg: '#FAF7F0',
    fg: '#2C2722',
    muted: '#7D7366',
    accent: '#8B7355',
    border: '#E5DDD0',
  },
  vellum: {
    label: 'Vellum',
    bg: '#EFE7D6',
    fg: '#2A231C',
    muted: '#6E6254',
    accent: '#7D5E3C',
    border: '#D8CBB3',
  },
  warm_night: {
    label: 'Night',
    bg: '#1E1915',
    fg: '#EDE3D5',
    muted: '#A89B8B',
    accent: '#C9A97E',
    border: '#3A3128',
  },
};

function wrapSvgLines(text: string, maxChars = 34, maxLines = 12): string[] {
  const out: string[] = [];
  const paragraphs = text.replace(/\r/g, '').split('\n');
  for (const para of paragraphs) {
    const words = para.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      if (out.length > 0 && out[out.length - 1] !== '') out.push('');
      continue;
    }
    let current = '';
    for (const w of words) {
      if (!current) {
        current = w;
      } else if (`${current} ${w}`.length <= maxChars) {
        current = `${current} ${w}`;
      } else {
        out.push(current);
        current = w;
        if (out.length >= maxLines) break;
      }
    }
    if (out.length >= maxLines) break;
    if (current) out.push(current);
    if (out.length >= maxLines) break;
  }
  if (out.length === maxLines && text.trim().length > maxChars * maxLines * 0.85) {
    const last = out[out.length - 1];
    out[out.length - 1] = last.length > maxChars - 1 ? `${last.slice(0, maxChars - 1)}…` : `${last}…`;
  }
  return out;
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

export function EntryExportSheet(props: EntryExportSheetProps): ReactNode {
  if (!props.visible) return null;
  return <EntryExportSheetInner {...props} />;
}

function EntryExportSheetInner({
  visible,
  onClose,
  title,
  subtitle,
  bodyText,
}: EntryExportSheetProps): ReactNode {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const svgRef = useRef<Svg | null>(null);
  const [tone, setTone] = useState<CardTone>('cream');
  const [busy, setBusy] = useState<'md' | 'pdf' | 'png' | null>(null);

  const palette = CARD_TONES[tone];
  const cardLines = useMemo(() => wrapSvgLines(bodyText, 34, 12), [bodyText]);
  const lineSpacing = 66;
  const startY = Math.max(260, Math.round(620 - (cardLines.length * lineSpacing) / 2));

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(`${title}${subtitle ? `\n${subtitle}` : ''}\n\n${bodyText.trim()}`);
    if (ok) {
      hapticSelection();
      showToast({ message: 'Copied to clipboard' });
    }
  };

  const handleExportMd = async () => {
    if (busy) return;
    setBusy('md');
    try {
      await exportEntryAsMarkdown({ title, dateLabel: subtitle, bodyText });
      hapticSuccess();
    } catch (err) {
      showToast({
        message: err instanceof Error ? err.message : 'Markdown export failed.',
        tone: 'warning',
      });
    } finally {
      setBusy(null);
    }
  };

  const handleExportPdf = async () => {
    if (busy) return;
    setBusy('pdf');
    try {
      await exportEntryAsPdf({ title, subtitle, bodyText });
      hapticSuccess();
    } catch (err) {
      showToast({
        message: err instanceof Error ? err.message : 'PDF export failed.',
        tone: 'warning',
      });
    } finally {
      setBusy(null);
    }
  };

  const handleShareQuoteCard = () => {
    if (busy || !svgRef.current) return;
    setBusy('png');
    try {
      svgRef.current.toDataURL((dataUrl: string) => {
        void shareQuoteCardPng(dataUrl, title)
          .then(() => {
            hapticSuccess();
          })
          .catch((err) => {
            showToast({
              message: err instanceof Error ? err.message : 'Quote card export failed.',
              tone: 'warning',
            });
          })
          .finally(() => setBusy(null));
      });
    } catch (err) {
      setBusy(null);
      showToast({
        message: err instanceof Error ? err.message : 'Could not render quote card.',
        tone: 'warning',
      });
    }
  };

  return (
    <BottomSheetModal
      visible={visible}
      onClose={onClose}
      height={undefined}
      maxHeight="90%"
      header={
        <View style={styles.header}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.headerTitle} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
              Export &amp; Share
            </Text>
            <Text style={styles.headerSub} numberOfLines={1} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
              {title}
            </Text>
          </View>
          <Pressable
            onPress={onClose}
            hitSlop={10}
            style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Close export sheet"
          >
            <Feather name="x" size={20} color={colors.textSecondary} />
          </Pressable>
        </View>
      }
    >
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.body}
      >
        {/* Quote card preview */}
        <View style={styles.previewWrap}>
          <View style={styles.svgFrame}>
            <Svg ref={svgRef} width="100%" height="100%" viewBox="0 0 1080 1350">
              <Rect x="0" y="0" width="1080" height="1350" fill={palette.bg} />
              <Rect
                x="56"
                y="56"
                width="968"
                height="1238"
                rx="18"
                fill="none"
                stroke={palette.border}
                strokeWidth="3"
              />
              <Line
                x1="120"
                y1="164"
                x2="240"
                y2="164"
                stroke={palette.accent}
                strokeWidth="4"
              />
              {cardLines.map((line, i) => (
                <SvgText
                  key={`ql-${i}`}
                  x="120"
                  y={startY + i * lineSpacing}
                  fill={palette.fg}
                  fontSize="44"
                  fontFamily="serif"
                >
                  {line}
                </SvgText>
              ))}
              <Line
                x1="120"
                y1="1120"
                x2="960"
                y2="1120"
                stroke={palette.border}
                strokeWidth="2"
              />
              <SvgText
                x="120"
                y="1186"
                fill={palette.muted}
                fontSize="30"
                fontFamily="sans-serif"
              >
                {(subtitle || title).slice(0, 44)}
              </SvgText>
              <SvgText
                x="960"
                y="1186"
                fill={palette.accent}
                fontSize="28"
                letterSpacing="4"
                textAnchor="end"
                fontFamily="sans-serif"
              >
                RESONANCE
              </SvgText>
            </Svg>
          </View>

          <View style={styles.toneRow}>
            {(['cream', 'vellum', 'warm_night'] as const).map((id) => {
              const t = CARD_TONES[id];
              const active = tone === id;
              return (
                <Pressable
                  key={id}
                  onPress={() => {
                    hapticSelection();
                    setTone(id);
                  }}
                  style={[styles.tonePill, active && styles.tonePillActive]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                >
                  <View
                    style={[
                      styles.toneSwatch,
                      { backgroundColor: t.bg, borderColor: t.border },
                    ]}
                  />
                  <Text style={styles.toneLabel} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
                    {t.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={styles.actionsList}>
          <Pressable
            onPress={handleShareQuoteCard}
            disabled={busy !== null}
            style={({ pressed }) => [styles.primaryBtn, pressed && styles.pressed]}
            accessibilityRole="button"
          >
            {busy === 'png' ? (
              <ActivityIndicator size="small" color={colors.surface} />
            ) : (
              <Feather name="image" size={16} color={colors.surface} />
            )}
            <Text style={styles.primaryBtnText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
              Share Quote Card (.png)
            </Text>
          </Pressable>

          <Pressable
            onPress={() => void handleExportPdf()}
            disabled={busy !== null}
            style={({ pressed }) => [styles.rowBtn, pressed && styles.pressed]}
            accessibilityRole="button"
          >
            {busy === 'pdf' ? (
              <ActivityIndicator size="small" color={colors.accent} />
            ) : (
              <Feather name="file-text" size={16} color={colors.accent} />
            )}
            <Text style={styles.rowBtnText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
              Export as PDF (.pdf)
            </Text>
          </Pressable>

          <Pressable
            onPress={() => void handleExportMd()}
            disabled={busy !== null}
            style={({ pressed }) => [styles.rowBtn, pressed && styles.pressed]}
            accessibilityRole="button"
          >
            {busy === 'md' ? (
              <ActivityIndicator size="small" color={colors.accent} />
            ) : (
              <Feather name="download" size={16} color={colors.accent} />
            )}
            <Text style={styles.rowBtnText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
              Share as Markdown (.md)
            </Text>
          </Pressable>

          <Pressable
            onPress={() => void handleCopy()}
            style={({ pressed }) => [styles.rowBtn, pressed && styles.pressed]}
            accessibilityRole="button"
          >
            <Feather name="copy" size={16} color={colors.textSecondary} />
            <Text style={styles.rowBtnText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
              Copy plain text
            </Text>
          </Pressable>
        </View>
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
    headerTitle: {
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 21,
      color: colors.textPrimary,
    },
    headerSub: {
      fontFamily: fontFamilies.sans,
      fontSize: 12.5,
      color: colors.textTertiary,
      marginTop: 1,
    },
    closeBtn: {
      width: 44,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
    },
    body: {
      paddingVertical: spacing.md,
      gap: spacing.md,
    },
    previewWrap: {
      alignItems: 'center',
      gap: spacing.sm,
    },
    svgFrame: {
      width: 216,
      height: 270,
      borderRadius: radii.md,
      overflow: 'hidden',
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    toneRow: {
      flexDirection: 'row',
      gap: spacing.xs,
    },
    tonePill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: radii.pill,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    tonePillActive: {
      borderColor: colors.accent,
      backgroundColor: colors.accentSoft,
    },
    toneSwatch: {
      width: 14,
      height: 14,
      borderRadius: 7,
      borderWidth: 1,
    },
    toneLabel: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.textPrimary,
    },
    actionsList: {
      gap: spacing.xs + 2,
    },
    primaryBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      minHeight: 46,
      borderRadius: radii.md,
      backgroundColor: colors.accent,
    },
    primaryBtnText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 14.5,
      color: colors.surface,
    },
    rowBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      minHeight: 46,
      paddingHorizontal: spacing.md,
      borderRadius: radii.md,
      backgroundColor: colors.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    rowBtnText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 14.5,
      color: colors.textPrimary,
    },
    pressed: {
      opacity: 0.65,
    },
  });
}
