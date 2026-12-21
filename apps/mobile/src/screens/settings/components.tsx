/**
 * Reusable Settings primitives — a card section, toggles, segmented option
 * rows, tappable action rows, and miscellany. Built on the theme so every
 * section shares the same cream / white / hairline vocabulary.
 *
 * Serif for section titles, sans for labels — quiet and reverent chrome.
 * Uses a module-level WeakMap style cache so every primitive shares a single
 * compiled StyleSheet per theme palette.
 *
 * (design spec §8.2 — Settings layout)
 */

import { type ReactNode } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import {
  FONT_SCALE_CAPS,
  fontFamilies,
  radii,
  spacing,
  useTheme,
  useThemeColors,
  type ThemeColors,
} from '@resonance/theme';

const stylesCache = new WeakMap<ThemeColors, ReturnType<typeof createStyles>>();
function getStyles(colors: ThemeColors) {
  let cached = stylesCache.get(colors);
  if (!cached) {
    cached = createStyles(colors);
    stylesCache.set(colors, cached);
  }
  return cached;
}

// ── Section ───────────────────────────────────────────────────────────────

interface SectionProps {
  title: string;
  description?: string;
  children: ReactNode;
}

/** A surface card with a serif heading and an optional quiet description. */
export function Section({ title, description, children }: SectionProps): ReactNode {
  const colors = useThemeColors();
  const styles = getStyles(colors);

  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>{title}</Text>
      {description ? <Text style={styles.sectionDescription} maxFontSizeMultiplier={FONT_SCALE_CAPS.body}>{description}</Text> : null}
      <View style={styles.card}>{children}</View>
    </View>
  );
}

// ── Toggle row ────────────────────────────────────────────────────────────

interface ToggleRowProps {
  label: string;
  value: boolean;
  onToggle: (next: boolean) => void;
  /** Optional quiet line beneath the label. */
  hint?: string;
  disabled?: boolean;
}

export function ToggleRow({
  label,
  value,
  onToggle,
  hint,
  disabled,
}: ToggleRowProps): ReactNode {
  const { colors, isDark } = useTheme();
  const styles = getStyles(colors);

  const knobColor = value
    ? isDark
      ? colors.background
      : '#ffffff'
    : isDark
      ? colors.textPrimary
      : '#ffffff';

  return (
    <Pressable
      onPress={() => onToggle(!value)}
      disabled={disabled}
      hitSlop={4}
      style={({ pressed }) => [
        styles.row,
        pressed && styles.rowPressed,
        disabled && styles.rowDisabled,
      ]}
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: value, disabled: Boolean(disabled) }}
    >
      <View style={styles.rowLabel}>
        <Text style={styles.rowLabelText} maxFontSizeMultiplier={FONT_SCALE_CAPS.body}>{label}</Text>
        {hint ? <Text style={styles.rowHint} maxFontSizeMultiplier={FONT_SCALE_CAPS.body}>{hint}</Text> : null}
      </View>
      <View style={[styles.switchTrack, value && styles.switchTrackActive]}>
        <View
          style={[
            styles.switchKnob,
            { backgroundColor: knobColor },
            value && styles.switchKnobActive,
          ]}
        />
      </View>
    </Pressable>
  );
}

// ── Segmented option row ──────────────────────────────────────────────────

interface SegmentedProps<T extends string> {
  label: string;
  options: readonly { value: T; label: string }[];
  selected: T;
  onChoose: (value: T) => void;
  /** Force vertical stacking (label above full-width segmented bar). Auto-detected when omitted. */
  stacked?: boolean;
}

export function SegmentedRow<T extends string>({
  label,
  options,
  selected,
  onChoose,
  stacked,
}: SegmentedProps<T>): ReactNode {
  const colors = useThemeColors();
  const styles = getStyles(colors);

  const totalOptionChars = options.reduce((sum, opt) => sum + opt.label.length, 0);
  const shouldStack = stacked ?? totalOptionChars > 14;

  return (
    <View style={shouldStack ? styles.rowStacked : styles.row}>
      <Text
        maxFontSizeMultiplier={FONT_SCALE_CAPS.body}
        style={[
          styles.rowLabelText,
          !shouldStack && styles.segmentedLabel,
        ]}
      >
        {label}
      </Text>
      <View style={[styles.segmented, shouldStack && styles.segmentedFullWidth]}>
        {options.map((opt) => {
          const active = opt.value === selected;
          return (
            <Pressable
              key={opt.value}
              onPress={() => onChoose(opt.value)}
              hitSlop={4}
              style={({ pressed }) => [
                styles.segmentPill,
                shouldStack && styles.segmentPillFlex,
                active && styles.segmentPillActive,
                pressed && styles.segmentPillPressed,
              ]}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
            >
              <Text
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.82}
                maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}
                style={[
                  styles.segmentText,
                  active && styles.segmentTextActive,
                ]}
              >
                {opt.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

// ── Selectable list row (single-choice) ────────────────────────────────────

interface ChoiceProps {
  label: string;
  meta?: string;
  selected: boolean;
  onSelect: () => void;
}

export function ChoiceRow({
  label,
  meta,
  selected,
  onSelect,
}: ChoiceProps): ReactNode {
  const colors = useThemeColors();
  const styles = getStyles(colors);

  return (
    <Pressable
      onPress={onSelect}
      hitSlop={6}
      style={({ pressed }) => [
        styles.row,
        pressed && styles.rowPressed,
      ]}
      accessibilityRole="radio"
      accessibilityState={{ selected }}
    >
      <View style={styles.rowLabel}>
        <Text style={styles.rowLabelText} maxFontSizeMultiplier={FONT_SCALE_CAPS.body}>{label}</Text>
        {meta ? <Text style={styles.rowHint} maxFontSizeMultiplier={FONT_SCALE_CAPS.body}>{meta}</Text> : null}
      </View>
      <View style={[styles.dot, selected && styles.dotActive]} />
    </Pressable>
  );
}

// ── Tappable action row ───────────────────────────────────────────────────

interface ActionRowProps {
  label: string;
  onPress: () => void;
  /** When true the label renders in a muted red — for destructive actions. */
  destructive?: boolean;
  /** A trailing caption, e.g. a result line ("Exported to …"). */
  trailing?: string;
}

export function ActionRow({
  label,
  onPress,
  destructive,
  trailing,
}: ActionRowProps): ReactNode {
  const colors = useThemeColors();
  const styles = getStyles(colors);

  return (
    <Pressable
      onPress={onPress}
      hitSlop={6}
      style={({ pressed }) => [
        styles.row,
        pressed && styles.rowPressed,
      ]}
      accessibilityRole="button"
    >
      <View style={styles.rowLabel}>
        <Text
          maxFontSizeMultiplier={FONT_SCALE_CAPS.body}
          style={[
            styles.rowLabelText,
            destructive && styles.rowTextDestructive,
          ]}
        >
          {label}
        </Text>
        {trailing ? <Text style={styles.rowHint} maxFontSizeMultiplier={FONT_SCALE_CAPS.body}>{trailing}</Text> : null}
      </View>
    </Pressable>
  );
}

// ── Static info row (label + value) ───────────────────────────────────────

interface InfoRowProps {
  label: string;
  value: string;
  /** Max lines for the value text before ellipsizing (default 2). */
  valueLines?: number;
  ellipsizeMode?: 'head' | 'middle' | 'tail' | 'clip';
}

export function InfoRow({
  label,
  value,
  valueLines = 2,
  ellipsizeMode = 'tail',
}: InfoRowProps): ReactNode {
  const colors = useThemeColors();
  const styles = getStyles(colors);

  return (
    <View style={styles.row}>
      <Text style={[styles.rowLabelText, styles.infoLabel]} maxFontSizeMultiplier={FONT_SCALE_CAPS.body}>{label}</Text>
      <Text
        style={styles.infoValue}
        numberOfLines={valueLines}
        ellipsizeMode={ellipsizeMode}
        maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}
      >
        {value}
      </Text>
    </View>
  );
}

// ── Card section divider ──────────────────────────────────────────────────

export function RowDivider(): ReactNode {
  const colors = useThemeColors();
  const styles = getStyles(colors);
  return <View style={styles.rowDivider} />;
}

// ── Quiet footer note ──────────────────────────────────────────────────────

export function QuietNote({ children }: { children: ReactNode }): ReactNode {
  const colors = useThemeColors();
  const styles = getStyles(colors);
  return <Text style={styles.quietNote}>{children}</Text>;
}

// ── Styles ─────────────────────────────────────────────────────────────────

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    section: {
      marginBottom: spacing.xxl,
    },
    sectionTitle: {
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 20,
      letterSpacing: 0.3,
      color: colors.textPrimary,
      marginBottom: spacing.xs,
    },
    sectionDescription: {
      fontFamily: fontFamilies.serif,
      fontSize: 15,
      lineHeight: 22,
      color: colors.textSecondary,
      marginBottom: spacing.md,
    },
    card: {
      backgroundColor: colors.surface,
      borderColor: colors.border,
      borderWidth: StyleSheet.hairlineWidth,
      borderRadius: radii.md,
      paddingVertical: spacing.xs,
      paddingHorizontal: spacing.lg,
      overflow: 'hidden',
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: spacing.md,
      minHeight: 46,
      gap: spacing.md,
    },
    rowStacked: {
      paddingVertical: spacing.md,
      gap: spacing.sm,
    },
    rowLabel: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    rowLabelText: {
      fontFamily: fontFamilies.sans,
      fontSize: 15,
      lineHeight: 20,
      color: colors.textPrimary,
    },
    infoLabel: {
      flexShrink: 1,
      maxWidth: '52%',
    },
    segmentedLabel: {
      flex: 1,
      minWidth: 0,
    },
    rowTextDestructive: {
      color: colors.danger,
    },
    rowHint: {
      fontFamily: fontFamilies.sans,
      fontSize: 12.5,
      lineHeight: 17,
      color: colors.textTertiary,
    },
    rowPressed: {
      opacity: 0.55,
    },
    rowDisabled: {
      opacity: 0.45,
    },
    infoValue: {
      flex: 1,
      minWidth: 0,
      textAlign: 'right',
      fontFamily: fontFamilies.sansMedium,
      fontSize: 14,
      lineHeight: 19,
      color: colors.textSecondary,
    },
    rowDivider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: colors.border,
      marginVertical: spacing.xs,
    },

    // Segmented control
    segmented: {
      flexDirection: 'row',
      flexShrink: 0,
      backgroundColor: colors.background,
      borderRadius: radii.sm,
      padding: 2,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    segmentedFullWidth: {
      width: '100%',
    },
    segmentPill: {
      minHeight: 34,
      justifyContent: 'center',
      alignItems: 'center',
      paddingVertical: 6,
      paddingHorizontal: 10,
      borderRadius: radii.sm - 1,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: 'transparent',
    },
    segmentPillFlex: {
      flex: 1,
      minWidth: 0,
      paddingHorizontal: 6,
    },
    segmentPillActive: {
      backgroundColor: colors.accentSoft,
      borderColor: colors.border,
    },
    segmentPillPressed: {
      opacity: 0.7,
    },
    segmentText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12.5,
      color: colors.textTertiary,
      letterSpacing: 0.2,
    },
    segmentTextActive: {
      color: colors.accent,
    },

    // Radio dot
    dot: {
      width: 18,
      height: 18,
      borderRadius: 9,
      borderWidth: 1.5,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    dotActive: {
      borderColor: colors.accent,
      backgroundColor: colors.accent,
    },

    // Switch
    switchTrack: {
      width: 46,
      height: 28,
      borderRadius: 14,
      backgroundColor: colors.border,
      padding: 3,
      justifyContent: 'center',
    },
    switchTrackActive: {
      backgroundColor: colors.accent,
    },
    switchKnob: {
      width: 22,
      height: 22,
      borderRadius: 11,
      alignSelf: 'flex-start',
    },
    switchKnobActive: {
      alignSelf: 'flex-end',
    },
    quietNote: {
      fontFamily: fontFamilies.serifItalic,
      fontStyle: 'italic',
      fontSize: 13,
      lineHeight: 19,
      color: colors.textTertiary,
      marginTop: spacing.sm,
      marginLeft: spacing.xs,
    },
  });
}
