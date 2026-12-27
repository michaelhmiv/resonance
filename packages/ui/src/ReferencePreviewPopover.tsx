/**
 * ReferencePreviewPopover — lightweight inline bottom preview card for:
 *   - 'compare': Side-by-side / alternate Bible translation peek (WEB <-> KJV)
 *   - 'reference': Cross-reference or inline Scripture ref preview
 *   - 'footnote': EPUB footnote / apparatus preview
 */

import type { ReactNode } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  radii,
  spacing,
  useReducedMotion,
  useThemeColors,
  type ReaderThemePalette,
} from '@resonance/theme';
import { CopyIcon, XIcon } from './icons';

export type ReferencePreviewMode = 'compare' | 'reference' | 'footnote';

export interface ReferencePreviewPopoverProps {
  visible: boolean;
  mode: ReferencePreviewMode;
  title: string;
  subtitle?: string | null;
  bodyText?: string | null;
  loading?: boolean;
  /** Compare mode fields. */
  primaryLabel?: string;
  primaryText?: string | null;
  alternateLabel?: string;
  alternateText?: string | null;
  onSwitchTranslation?: () => void;
  /** Reference mode jump action. */
  openLabel?: string;
  onOpenInWord?: () => void;
  /** Optional copy action. */
  onCopy?: () => void;
  onClose: () => void;
  theme: ReaderThemePalette;
  bottomInset?: number;
}

export function ReferencePreviewPopover(props: ReferencePreviewPopoverProps): ReactNode {
  if (!props.visible) return null;
  return <ReferencePreviewPopoverInner {...props} />;
}

function ReferencePreviewPopoverInner({
  visible,
  mode,
  title,
  subtitle,
  bodyText,
  loading = false,
  primaryLabel,
  primaryText,
  alternateLabel,
  alternateText,
  onSwitchTranslation,
  openLabel = 'Open in Word →',
  onOpenInWord,
  onCopy,
  onClose,
  theme,
  bottomInset = 0,
}: ReferencePreviewPopoverProps): ReactNode {
  const themeColors = useThemeColors();
  const reducedMotion = useReducedMotion();

  const headerEyebrow =
    mode === 'compare'
      ? 'Compare Translation'
      : mode === 'footnote'
        ? 'Footnote'
        : 'Passage Preview';

  return (
    <Modal
      visible={visible}
      transparent
      animationType={reducedMotion ? 'none' : 'fade'}
      onRequestClose={onClose}
    >
      <View style={[styles.backdrop, { backgroundColor: themeColors.overlayBackdrop }]}>
        <Pressable
          style={styles.dismissArea}
          onPress={onClose}
          accessibilityLabel="Close preview"
        />
        <View
          style={[
            styles.card,
            {
              backgroundColor: theme.surface,
              borderColor: theme.border,
              paddingBottom: spacing.md + Math.max(0, bottomInset),
            },
          ]}
        >
          {/* Header */}
          <View style={[styles.header, { borderBottomColor: theme.border }]}>
            <View style={styles.headerText}>
              <Text
                style={[styles.eyebrow, { color: theme.accent }]}
                maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                numberOfLines={1}
              >
                {headerEyebrow}
              </Text>
              <Text
                style={[styles.title, { color: theme.textPrimary }]}
                maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}
                numberOfLines={2}
              >
                {title}
              </Text>
              {subtitle ? (
                <Text
                  style={[styles.subtitle, { color: theme.textTertiary }]}
                  maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                  numberOfLines={1}
                >
                  {subtitle}
                </Text>
              ) : null}
            </View>
            <Pressable
              onPress={onClose}
              hitSlop={10}
              style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Close preview"
            >
              <XIcon size={18} color={theme.textSecondary} />
            </Pressable>
          </View>

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.body}
            showsVerticalScrollIndicator={false}
          >
            {loading ? (
              <Text
                style={[styles.loadingText, { color: theme.textTertiary }]}
                maxFontSizeMultiplier={FONT_SCALE_CAPS.body}
              >
                Loading passage…
              </Text>
            ) : mode === 'compare' ? (
              <View style={styles.compareStack}>
                {primaryText ? (
                  <View
                    style={[
                      styles.compareBox,
                      { borderColor: theme.border, backgroundColor: theme.background },
                    ]}
                  >
                    <Text
                      style={[styles.compareLabel, { color: theme.textTertiary }]}
                      maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                    >
                      {primaryLabel || 'Current'}
                    </Text>
                    <Text
                      style={[styles.passageText, { color: theme.textPrimary }]}
                      maxFontSizeMultiplier={FONT_SCALE_CAPS.body}
                    >
                      {primaryText}
                    </Text>
                  </View>
                ) : null}
                <View
                  style={[
                    styles.compareBox,
                    { borderColor: theme.accent, backgroundColor: theme.background },
                  ]}
                >
                  <Text
                    style={[styles.compareLabel, { color: theme.accent }]}
                    maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                  >
                    {alternateLabel || 'Alternate'}
                  </Text>
                  <Text
                    style={[styles.passageText, { color: theme.textPrimary }]}
                    maxFontSizeMultiplier={FONT_SCALE_CAPS.body}
                  >
                    {alternateText || 'This verse is not available in the alternate translation.'}
                  </Text>
                </View>
              </View>
            ) : (
              <Text
                style={[styles.passageText, { color: theme.textPrimary }]}
                maxFontSizeMultiplier={FONT_SCALE_CAPS.body}
              >
                {bodyText || 'Preview text unavailable.'}
              </Text>
            )}
          </ScrollView>

          {/* Footer actions */}
          {(onOpenInWord || onCopy || onSwitchTranslation) ? (
            <View style={[styles.footer, { borderTopColor: theme.border }]}>
              <View style={styles.footerLeft}>
                {onCopy ? (
                  <Pressable
                    onPress={onCopy}
                    style={({ pressed }) => [
                      styles.secondaryBtn,
                      { borderColor: theme.border, backgroundColor: theme.background },
                      pressed && styles.pressed,
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel="Copy text"
                  >
                    <CopyIcon size={14} color={theme.textSecondary} />
                    <Text
                      style={[styles.secondaryBtnText, { color: theme.textPrimary }]}
                      maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                    >
                      Copy
                    </Text>
                  </Pressable>
                ) : null}
                {mode === 'compare' && onSwitchTranslation && alternateLabel ? (
                  <Pressable
                    onPress={onSwitchTranslation}
                    style={({ pressed }) => [
                      styles.secondaryBtn,
                      { borderColor: theme.border, backgroundColor: theme.background },
                      pressed && styles.pressed,
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel={`Switch to ${alternateLabel}`}
                  >
                    <Text
                      style={[styles.secondaryBtnText, { color: theme.textPrimary }]}
                      maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                    >
                      Switch to {alternateLabel}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
              {onOpenInWord ? (
                <Pressable
                  onPress={onOpenInWord}
                  style={({ pressed }) => [
                    styles.primaryBtn,
                    { backgroundColor: theme.accent },
                    pressed && styles.pressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={openLabel}
                >
                  <Text
                    style={[styles.primaryBtnText, { color: theme.surface }]}
                    maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                  >
                    {openLabel}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  pressed: {
    opacity: 0.65,
  },
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  dismissArea: {
    flex: 1,
  },
  card: {
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderTopWidth: StyleSheet.hairlineWidth,
    maxHeight: '64%',
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerText: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  eyebrow: {
    fontFamily: fontFamilies.sansSemibold,
    fontSize: 10.5,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  title: {
    fontFamily: fontFamilies.serifSemibold,
    fontSize: 19,
  },
  subtitle: {
    fontFamily: fontFamilies.sans,
    fontSize: 12,
  },
  closeBtn: {
    flexShrink: 0,
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scroll: {
    flexGrow: 0,
  },
  body: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  loadingText: {
    fontFamily: fontFamilies.serifItalic,
    fontStyle: 'italic',
    fontSize: 15,
    paddingVertical: spacing.md,
  },
  compareStack: {
    gap: spacing.sm,
  },
  compareBox: {
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    padding: spacing.md,
    gap: 4,
  },
  compareLabel: {
    fontFamily: fontFamilies.sansSemibold,
    fontSize: 10.5,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  passageText: {
    fontFamily: fontFamilies.serif,
    fontSize: 17,
    lineHeight: 26,
  },
  footer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footerLeft: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.xs + 2,
  },
  secondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 38,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  secondaryBtnText: {
    fontFamily: fontFamilies.sansMedium,
    fontSize: 12.5,
  },
  primaryBtn: {
    minHeight: 38,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: {
    fontFamily: fontFamilies.sansSemibold,
    fontSize: 12.5,
  },
});
