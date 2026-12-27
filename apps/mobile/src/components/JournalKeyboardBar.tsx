/**
 * JournalKeyboardBar — slim cream-paper formatting, autocomplete, undo/redo,
 * and Done toolbar docked directly above the soft keyboard (#5, #12, #13, #35,
 * #38, #42, #43).
 */

import { memo, useMemo, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { create } from 'zustand';
import type { AutocompleteToken, DiaryPerson } from '@resonance/core';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  radii,
  spacing,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';
import { hapticSelection } from '@resonance/ui';
import { useJournalStore } from '../journal/journalStore';
import { useDiaryMediaStore } from '../diary/diaryMediaService';

const EMPTY_TAGS: string[] = [];

export interface JournalEditorChromeState {
  autocompleteToken: AutocompleteToken | null;
  canUndo: boolean;
  canRedo: boolean;
  setAutocompleteToken: (token: AutocompleteToken | null) => void;
  setUndoState: (st: { canUndo: boolean; canRedo: boolean }) => void;
  reset: () => void;
}

export const useJournalEditorChromeStore = create<JournalEditorChromeState>((set) => ({
  autocompleteToken: null,
  canUndo: false,
  canRedo: false,

  setAutocompleteToken: (token) =>
    set((s) => {
      const prev = s.autocompleteToken;
      if (prev === token) return s;
      if (
        prev &&
        token &&
        prev.trigger === token.trigger &&
        prev.query === token.query &&
        prev.start === token.start &&
        prev.end === token.end
      ) {
        return s;
      }
      return { autocompleteToken: token };
    }),

  setUndoState: (st) =>
    set((s) =>
      s.canUndo === st.canUndo && s.canRedo === st.canRedo
        ? s
        : { canUndo: st.canUndo, canRedo: st.canRedo }
    ),

  reset: () =>
    set((s) =>
      s.autocompleteToken === null && !s.canUndo && !s.canRedo
        ? s
        : { autocompleteToken: null, canUndo: false, canRedo: false }
    ),
}));

export interface JournalKeyboardBarProps {
  canUndo: boolean;
  canRedo: boolean;
  autocompleteToken: AutocompleteToken | null;
  existingTags: string[];
  people: DiaryPerson[];
  onUndo: () => void;
  onRedo: () => void;
  onToggleBullet: () => void;
  onToggleCheckbox: () => void;
  onToggleBlockquote: () => void;
  onInsertTimestamp: () => void;
  onInsertHash: () => void;
  onInsertAt: () => void;
  onOpenTemplates: () => void;
  onSplit: () => void;
  onPickTag: (tag: string) => void;
  onPickPerson: (name: string) => void;
  onDone: () => void;
  onBarHeightChange?: (height: number) => void;
}

export type ConnectedJournalKeyboardBarProps = Omit<
  JournalKeyboardBarProps,
  'canUndo' | 'canRedo' | 'autocompleteToken' | 'existingTags' | 'people'
>;

const stylesCache = new WeakMap<ThemeColors, ReturnType<typeof createStyles>>();
function getStyles(colors: ThemeColors) {
  let cached = stylesCache.get(colors);
  if (!cached) {
    cached = createStyles(colors);
    stylesCache.set(colors, cached);
  }
  return cached;
}

export const JournalKeyboardBar = memo(function JournalKeyboardBar({
  canUndo,
  canRedo,
  autocompleteToken,
  existingTags,
  people,
  onUndo,
  onRedo,
  onToggleBullet,
  onToggleCheckbox,
  onToggleBlockquote,
  onInsertTimestamp,
  onInsertHash,
  onInsertAt,
  onOpenTemplates,
  onSplit,
  onPickTag,
  onPickPerson,
  onDone,
  onBarHeightChange,
}: JournalKeyboardBarProps): ReactNode {
  const { colors } = useTheme();
  const styles = getStyles(colors);

  const suggestions = useMemo(() => {
    if (!autocompleteToken) return null;
    const q = autocompleteToken.query.toLowerCase();
    if (autocompleteToken.trigger === '#') {
      const matched = existingTags
        .filter((t) => !q || t.toLowerCase().includes(q))
        .slice(0, 8);
      const exact = matched.some((t) => t.toLowerCase() === q);
      const list = matched.map((t) => ({ key: `t-${t}`, label: `#${t}`, value: t, isNew: false }));
      if (q.length > 0 && !exact) {
        list.unshift({
          key: `t-new-${q}`,
          label: `+ #${autocompleteToken.query}`,
          value: autocompleteToken.query,
          isNew: true,
        });
      }
      return { kind: '#' as const, list };
    }
    const matched = people
      .filter((p) => !q || p.name.toLowerCase().includes(q))
      .slice(0, 8);
    const exact = matched.some((p) => p.name.toLowerCase() === q);
    const list = matched.map((p) => ({ key: `p-${p.id}`, label: `@${p.name}`, value: p.name, isNew: false }));
    if (autocompleteToken.query.trim().length > 0 && !exact) {
      list.unshift({
        key: `p-new-${q}`,
        label: `+ Add "${autocompleteToken.query}"`,
        value: autocompleteToken.query.trim(),
        isNew: true,
      });
    }
    return { kind: '@' as const, list };
  }, [autocompleteToken, existingTags, people]);

  const fire = (fn: () => void) => {
    hapticSelection();
    fn();
  };

  return (
    <View
      style={styles.wrap}
      onLayout={
        onBarHeightChange
          ? (e) => {
              const h = Math.round(e.nativeEvent.layout.height);
              if (h > 0) onBarHeightChange(h);
            }
          : undefined
      }
    >
      {suggestions && suggestions.list.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="always"
          contentContainerStyle={styles.suggestionsRow}
        >
          {suggestions.list.map((s) => (
            <Pressable
              key={s.key}
              onPress={() =>
                fire(() =>
                  suggestions.kind === '#'
                    ? onPickTag(s.value)
                    : onPickPerson(s.value)
                )
              }
              style={({ pressed }) => [
                styles.suggestionChip,
                s.isNew && styles.suggestionChipNew,
                pressed && styles.pressed,
              ]}
              accessibilityRole="button"
            >
              <Text
                style={[
                  styles.suggestionText,
                  s.isNew && styles.suggestionTextNew,
                ]}
                maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
              >
                {s.label}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}

      <View style={styles.barRow}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="always"
          style={styles.toolsScrollView}
          contentContainerStyle={styles.toolsScroll}
        >
          <Pressable
            disabled={!canUndo}
            onPress={() => fire(onUndo)}
            style={({ pressed }) => [
              styles.toolBtn,
              !canUndo && styles.toolDisabled,
              pressed && styles.pressed,
            ]}
            accessibilityRole="button"
            accessibilityLabel="Undo"
            testID="journal-keyboard-undo"
          >
            <Feather name="corner-up-left" size={16} color={colors.textPrimary} />
          </Pressable>
          <Pressable
            disabled={!canRedo}
            onPress={() => fire(onRedo)}
            style={({ pressed }) => [
              styles.toolBtn,
              !canRedo && styles.toolDisabled,
              pressed && styles.pressed,
            ]}
            accessibilityRole="button"
            accessibilityLabel="Redo"
          >
            <Feather name="corner-up-right" size={16} color={colors.textPrimary} />
          </Pressable>
          <View style={styles.divider} />
          <Pressable
            onPress={() => fire(onToggleBullet)}
            style={({ pressed }) => [styles.toolBtn, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Bullet list"
            testID="journal-keyboard-bullet"
          >
            <Feather name="list" size={16} color={colors.textSecondary} />
          </Pressable>
          <Pressable
            onPress={() => fire(onToggleCheckbox)}
            style={({ pressed }) => [styles.toolBtn, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Checkbox"
          >
            <Feather name="check-square" size={16} color={colors.textSecondary} />
          </Pressable>
          <Pressable
            onPress={() => fire(onToggleBlockquote)}
            style={({ pressed }) => [styles.toolBtn, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Blockquote"
          >
            <Feather name="corner-down-right" size={16} color={colors.textSecondary} />
          </Pressable>
          <Pressable
            onPress={() => fire(onInsertTimestamp)}
            style={({ pressed }) => [styles.toolBtn, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Insert current time"
          >
            <Feather name="clock" size={16} color={colors.textSecondary} />
          </Pressable>
          <Pressable
            onPress={() => fire(onInsertHash)}
            style={({ pressed }) => [styles.toolBtn, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Insert hashtag"
          >
            <Feather name="hash" size={16} color={colors.textSecondary} />
          </Pressable>
          <Pressable
            onPress={() => fire(onInsertAt)}
            style={({ pressed }) => [styles.toolBtn, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Mention person"
          >
            <Feather name="at-sign" size={16} color={colors.textSecondary} />
          </Pressable>
          <Pressable
            onPress={() => fire(onOpenTemplates)}
            style={({ pressed }) => [styles.toolBtn, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Templates"
          >
            <Feather name="file-text" size={16} color={colors.textSecondary} />
          </Pressable>
          <Pressable
            onPress={() => fire(onSplit)}
            style={({ pressed }) => [styles.toolBtn, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Split entry at cursor"
          >
            <Feather name="scissors" size={15} color={colors.textSecondary} />
          </Pressable>
        </ScrollView>

        <View style={styles.doneWrap}>
          <Pressable
            onPress={() => fire(onDone)}
            style={({ pressed }) => [styles.doneBtn, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Done editing"
            testID="journal-keyboard-done"
          >
            <Text style={styles.doneText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
              Done
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
});

export const ConnectedJournalKeyboardBar = memo(function ConnectedJournalKeyboardBar(
  props: ConnectedJournalKeyboardBarProps
): ReactNode {
  const canUndo = useJournalEditorChromeStore((s) => s.canUndo);
  const canRedo = useJournalEditorChromeStore((s) => s.canRedo);
  const autocompleteToken = useJournalEditorChromeStore((s) => s.autocompleteToken);
  const existingTags = useJournalStore(
    (s) => s.tagsByJournalId[s.activeJournalId] ?? EMPTY_TAGS
  );
  const people = useDiaryMediaStore((s) => s.people);

  return (
    <JournalKeyboardBar
      {...props}
      canUndo={canUndo}
      canRedo={canRedo}
      autocompleteToken={autocompleteToken}
      existingTags={existingTags}
      people={people}
    />
  );
});

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    wrap: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    suggestionsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: spacing.sm,
      paddingTop: 6,
      paddingBottom: 2,
    },
    suggestionChip: {
      minHeight: 32,
      paddingHorizontal: 10,
      borderRadius: radii.pill,
      backgroundColor: colors.background,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      justifyContent: 'center',
    },
    suggestionChipNew: {
      backgroundColor: colors.accentSoft,
      borderColor: colors.accent,
    },
    suggestionText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12.5,
      color: colors.textPrimary,
    },
    suggestionTextNew: {
      color: colors.accent,
    },
    barRow: {
      flexDirection: 'row',
      alignItems: 'center',
      height: 44,
    },
    toolsScrollView: {
      flex: 1,
      minWidth: 0,
    },
    toolsScroll: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingLeft: spacing.xs,
      paddingRight: spacing.sm,
      gap: 2,
    },
    toolBtn: {
      width: 38,
      height: 36,
      borderRadius: radii.sm,
      alignItems: 'center',
      justifyContent: 'center',
    },
    toolDisabled: {
      opacity: 0.3,
    },
    divider: {
      width: StyleSheet.hairlineWidth,
      height: 18,
      backgroundColor: colors.border,
      marginHorizontal: 4,
    },
    doneWrap: {
      flexShrink: 0,
      paddingHorizontal: spacing.sm,
      borderLeftWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      height: 44,
      justifyContent: 'center',
    },
    doneBtn: {
      minHeight: 32,
      paddingHorizontal: 10,
      borderRadius: radii.pill,
      backgroundColor: colors.accentSoft,
      justifyContent: 'center',
      alignItems: 'center',
    },
    doneText: {
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 13,
      color: colors.accent,
    },
    pressed: {
      opacity: 0.55,
    },
  });
}
