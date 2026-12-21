/**
 * JournalTemplatesSheet — calm 1-tap starter templates (#38).
 */

import type { ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  radii,
  spacing,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';
import { hapticSelection } from '@resonance/ui';
import { BottomSheetModal } from './BottomSheetModal';

export interface JournalTemplate {
  id: string;
  title: string;
  subtitle: string;
  icon: keyof typeof Feather.glyphMap;
  body: string;
}

export const JOURNAL_TEMPLATES: readonly JournalTemplate[] = [
  {
    id: 'morning',
    title: 'Morning Reflection',
    subtitle: 'Gratitude, heart check, and one intention',
    icon: 'sun',
    body: 'Grateful for:\n- \n\nOn my heart today:\n\nOne intention:\n[ ] ',
  },
  {
    id: 'gratitude',
    title: 'Gratitude',
    subtitle: 'Three quiet gifts from today',
    icon: 'heart',
    body: 'Three quiet gifts today:\n1. \n2. \n3. ',
  },
  {
    id: 'sermon',
    title: 'Sermon Notes',
    subtitle: 'Passage, key truths, and response',
    icon: 'book-open',
    body: 'Passage: \nSpeaker: \n\nKey truths:\n- \n\nResponse:\n[ ] ',
  },
  {
    id: 'book',
    title: 'Book Notes',
    subtitle: 'Capture a quote and reflection',
    icon: 'bookmark',
    body: 'Book & Chapter: \n\nPassage that stood out:\n> \n\nReflection:\n',
  },
];

export interface JournalTemplatesSheetProps {
  visible: boolean;
  onClose: () => void;
  onPickTemplate: (template: JournalTemplate) => void;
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

export function JournalTemplatesSheet(props: JournalTemplatesSheetProps): ReactNode {
  if (!props.visible) return null;
  return <JournalTemplatesSheetInner {...props} />;
}

function JournalTemplatesSheetInner({
  visible,
  onClose,
  onPickTemplate,
}: JournalTemplatesSheetProps): ReactNode {
  const { colors } = useTheme();
  const styles = getStyles(colors);

  return (
    <BottomSheetModal
      visible={visible}
      onClose={onClose}
      height={undefined}
      maxHeight="70%"
      header={
        <View style={styles.header}>
          <Text style={styles.title} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
            Templates
          </Text>
          <Pressable
            onPress={onClose}
            hitSlop={10}
            style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Close templates"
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
        {JOURNAL_TEMPLATES.map((tpl) => (
          <Pressable
            key={tpl.id}
            onPress={() => {
              hapticSelection();
              onPickTemplate(tpl);
              onClose();
            }}
            style={({ pressed }) => [styles.card, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel={`Insert ${tpl.title} template`}
          >
            <View style={styles.iconCircle}>
              <Feather name={tpl.icon} size={17} color={colors.accent} />
            </View>
            <View style={styles.textWrap}>
              <Text style={styles.cardTitle} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
                {tpl.title}
              </Text>
              <Text style={styles.cardSub} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
                {tpl.subtitle}
              </Text>
            </View>
            <Feather name="plus" size={16} color={colors.textTertiary} />
          </Pressable>
        ))}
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
    title: {
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 21,
      color: colors.textPrimary,
    },
    closeBtn: {
      width: 44,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
    },
    body: {
      paddingVertical: spacing.md,
      gap: spacing.sm,
    },
    card: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      padding: spacing.md,
      borderRadius: radii.md,
      backgroundColor: colors.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    iconCircle: {
      width: 38,
      height: 38,
      borderRadius: 19,
      backgroundColor: colors.accentSoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    textWrap: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    cardTitle: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 15,
      color: colors.textPrimary,
    },
    cardSub: {
      fontFamily: fontFamilies.sans,
      fontSize: 12.5,
      color: colors.textSecondary,
    },
    pressed: {
      opacity: 0.65,
    },
  });
}
