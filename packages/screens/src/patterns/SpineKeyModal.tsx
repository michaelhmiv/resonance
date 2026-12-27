/**
 * SpineKeyModal — quiet "?" popover explaining the bookbinding trace cues
 * used on the Study Bookshelf.
 */

import { useMemo, type ReactNode } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  fontFamilies,
  useReducedMotion,
  useTheme,
  webFontWeight,
  type ThemeColors,
} from '@resonance/theme';

interface SpineKeyModalProps {
  visible: boolean;
  onClose: () => void;
}

export function SpineKeyModal(props: SpineKeyModalProps): ReactNode {
  if (!props.visible) return null;
  return <SpineKeyModalInner {...props} />;
}

function SpineKeyModalInner({ visible, onClose }: SpineKeyModalProps): ReactNode {
  const { colors, isDark } = useTheme();
  const reducedMotion = useReducedMotion();
  const styles = useMemo(() => createStyles(colors, isDark), [colors, isDark]);

  return (
    <Modal
      visible={visible}
      transparent
      animationType={reducedMotion ? 'none' : 'fade'}
      onRequestClose={onClose}
    >
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable style={styles.sheet} onPress={(e) => e.stopPropagation()}>
          <View style={styles.header}>
            <Text style={styles.title}>Reading the Bookshelf</Text>
            <Pressable
              onPress={onClose}
              hitSlop={10}
              style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Done"
            >
              <Text style={styles.closeText}>Done</Text>
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={styles.list} showsVerticalScrollIndicator={false}>
            <KeyRow
              styles={styles}
              clothBg={isDark ? '#2f2a24' : '#f4efe5'}
              clothBorder={isDark ? '#4a4238' : '#d6cbb8'}
              lightLines={isDark}
              title="Warm Linen — Unread"
              desc="Quietly resting on the shelf. Tap any unread book to bridge passages from your recent journal & highlights."
            />
            <KeyRow
              styles={styles}
              clothBg={isDark ? '#4b3c22' : '#f4e2bc'}
              clothBorder={isDark ? '#9c7b3e' : '#c49a4c'}
              starColor={isDark ? '#f5d484' : '#8c6419'}
              lightLines={isDark}
              showStar
              title="Antique Gold + ✦ — Calling"
              desc="Unread in this timeframe, yet passages inside have been echoing near what you’ve written or noted."
            />
            <KeyRow
              styles={styles}
              clothBg={isDark ? '#324230' : '#a4b69c'}
              clothBorder={isDark ? '#5a7356' : '#718769'}
              lightLines={isDark}
              showRibbon
              showNote
              title="Sage Cloth · Ribbon · Ink Dot"
              desc="Read or visited (sage cloth), highlighted (centered silk ribbon peeking at top), and noted (violet dot at the foot)."
            />
            <KeyRow
              styles={styles}
              clothBg={isDark ? '#6d553d' : '#7d6449'}
              clothBorder={isDark ? '#9a7c5e' : '#523f2b'}
              starColor="#f8e1a6"
              showStar
              showRibbon
              showNote
              lightLines
              title="Walnut Cloth + Foil ✦ — Deep Anchor"
              desc="Both visited and strongly echoing in this timeframe."
            />
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function KeyRow({
  styles,
  clothBg,
  clothBorder,
  starColor,
  showStar,
  showRibbon,
  showNote,
  lightLines,
  title,
  desc,
}: {
  styles: ReturnType<typeof createStyles>;
  clothBg: string;
  clothBorder: string;
  starColor?: string;
  showStar?: boolean;
  showRibbon?: boolean;
  showNote?: boolean;
  lightLines?: boolean;
  title: string;
  desc: string;
}): ReactNode {
  const lineColor = lightLines ? 'rgba(250, 244, 232, 0.24)' : 'rgba(58, 44, 28, 0.16)';
  return (
    <View style={styles.row}>
      <View style={styles.miniWrap}>
        {showRibbon ? <View style={styles.miniRibbon} /> : null}
        <View style={[styles.miniSpine, { backgroundColor: clothBg, borderColor: clothBorder }]}>
          <View style={[styles.miniHead, { borderBottomColor: lineColor }]}>
            {showStar ? <Text style={[styles.miniStar, { color: starColor }]}>✦</Text> : null}
          </View>
          <View style={styles.miniBody} />
          <View style={[styles.miniFoot, { borderTopColor: lineColor }]}>
            {showNote ? <View style={styles.miniNoteDot} /> : null}
          </View>
        </View>
      </View>
      <View style={styles.rowText}>
        <Text style={styles.rowTitle}>{title}</Text>
        <Text style={styles.rowDesc}>{desc}</Text>
      </View>
    </View>
  );
}

const createStyles = (colors: ThemeColors, isDark: boolean) =>
  StyleSheet.create({
    pressed: {
      opacity: 0.6,
    },
    backdrop: {
      flex: 1,
      backgroundColor: colors.overlayBackdrop,
      justifyContent: 'center',
      alignItems: 'center',
      padding: 20,
    },
    sheet: {
      width: '100%',
      maxWidth: 380,
      maxHeight: '85%',
      backgroundColor: colors.surface,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 18,
      gap: 14,
      overflow: 'hidden',
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
      paddingBottom: 8,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    title: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.serifSemibold,
      ...webFontWeight('600'),
      fontSize: 20,
      color: colors.textPrimary,
    },
    closeBtn: {
      flexShrink: 0,
      minHeight: 36,
      justifyContent: 'center',
      paddingHorizontal: 6,
    },
    closeText: {
      fontFamily: fontFamilies.sansMedium,
      ...webFontWeight('500'),
      fontSize: 13.5,
      color: colors.accent,
    },
    list: {
      gap: 14,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 14,
    },
    miniWrap: {
      flexShrink: 0,
      width: 28,
      paddingTop: 5,
      alignItems: 'center',
      position: 'relative',
    },
    miniRibbon: {
      position: 'absolute',
      top: 0,
      width: 6,
      height: 8,
      backgroundColor: '#c48342',
      borderTopLeftRadius: 1.5,
      borderTopRightRadius: 1.5,
    },
    miniSpine: {
      width: 24,
      height: 44,
      borderRadius: 3,
      borderWidth: 1,
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    miniHead: {
      width: '100%',
      height: 12,
      borderBottomWidth: 1,
      alignItems: 'center',
      justifyContent: 'center',
    },
    miniBody: {
      flex: 1,
    },
    miniFoot: {
      width: '100%',
      height: 11,
      borderTopWidth: 1,
      alignItems: 'center',
      justifyContent: 'center',
    },
    miniStar: {
      fontSize: 8,
      lineHeight: 9,
    },
    miniNoteDot: {
      width: 4.5,
      height: 4.5,
      borderRadius: 2.5,
      backgroundColor: isDark ? '#a598d4' : '#6f629e',
    },
    rowText: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    rowTitle: {
      fontFamily: fontFamilies.sansSemibold,
      ...webFontWeight('600'),
      fontSize: 12.5,
      color: colors.textPrimary,
    },
    rowDesc: {
      fontFamily: fontFamilies.sans,
      fontSize: 11.5,
      lineHeight: 16.5,
      color: colors.textSecondary,
    },
  });
