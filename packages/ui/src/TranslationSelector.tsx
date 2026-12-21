/**
 * Translation selector — a compact popover for switching Bible translation.
 *
 * Renders the current translation with a chevron; tapping opens a small modal
 * popover listing the available translations (WEB default, KJV). Used in the
 * Word tab header so the user can switch translation without leaving the
 * reading surface.
 *
 * (design spec §6.1: WEB default, KJV)
 */

import { useMemo, useState, type ReactNode } from 'react';
import { Modal, Pressable, Text, View, StyleSheet } from 'react-native';
import { ChevronDownIcon, CheckIcon } from './icons';

import {
  FONT_SCALE_CAPS,
  fontFamilies,
  radii,
  spacing,
  useThemeColors,
  type ThemeColors,
} from '@resonance/theme';
import { TRANSLATIONS } from '@resonance/core';
import type { Translation } from '@resonance/core';

interface TranslationSelectorProps {
  value: Translation;
  onChange: (next: Translation) => void;
  /** Optional accent color for the label; defaults to theme accent. */
  tint?: string;
  /** Kept for backwards compatibility with callers. */
  placement?: 'top' | 'bottom';
}

export function TranslationSelector({
  value,
  onChange,
  tint,
}: TranslationSelectorProps): ReactNode {
  const colors = useThemeColors();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [open, setOpen] = useState(false);
  const resolvedTint = tint ?? colors.accent;

  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        hitSlop={8}
        style={({ pressed }) => [styles.trigger, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityLabel={`Translation: ${value}. Tap to change.`}
      >
        <Text
          style={[styles.label, { color: resolvedTint }]}
          numberOfLines={1}
          maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}
        >
          {value}
        </Text>
        <ChevronDownIcon size={14} color={resolvedTint} />
      </Pressable>

      <Modal
        visible={open}
        transparent
        animationType="fade"
        onRequestClose={() => setOpen(false)}
      >
        <View style={styles.backdrop}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setOpen(false)}
            accessibilityLabel="Close translation selector"
          />
          <View style={styles.sheet}>
            <Text style={styles.title}>Translation</Text>
            {TRANSLATIONS.map((t) => {
              const selected = t === value;
              return (
                <Pressable
                  key={t}
                  onPress={() => {
                    onChange(t);
                    setOpen(false);
                  }}
                  style={({ pressed }) => [
                    styles.option,
                    pressed && styles.optionPressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                >
                  <Text
                    style={[
                      styles.optionText,
                      selected && styles.optionTextSelected,
                    ]}
                  >
                    {t}
                  </Text>
                  {selected ? (
                    <CheckIcon size={16} color={colors.accent} />
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        </View>
      </Modal>
    </>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    pressed: {
      opacity: 0.6,
    },
    trigger: {
      flexShrink: 0,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 3,
      paddingHorizontal: 8,
      minHeight: 38,
      borderRadius: radii.sm,
    },
    label: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 14,
      letterSpacing: 0.3,
    },
    backdrop: {
      flex: 1,
      backgroundColor: colors.overlayBackdrop,
      justifyContent: 'center',
      alignItems: 'center',
      padding: spacing.xl,
    },
    sheet: {
      width: '100%',
      maxWidth: 260,
      backgroundColor: colors.surface,
      borderRadius: radii.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      paddingVertical: spacing.sm,
      overflow: 'hidden',
    },
    title: {
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 11,
      letterSpacing: 0.6,
      textTransform: 'uppercase',
      color: colors.textTertiary,
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.xs + 2,
      paddingBottom: spacing.sm,
    },
    option: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      minHeight: 46,
      paddingVertical: spacing.sm + 2,
      paddingHorizontal: spacing.lg,
    },
    optionPressed: {
      backgroundColor: colors.surfaceElevated,
    },
    optionText: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.sans,
      fontSize: 15,
      color: colors.textPrimary,
    },
    optionTextSelected: {
      fontFamily: fontFamilies.sansSemibold,
      color: colors.accent,
    },
  });
