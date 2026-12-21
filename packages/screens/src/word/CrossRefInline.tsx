/**
 * CrossRefInline — compact inline cross-reference marker.
 *
 * Shows [N] after the verse text. Tap to expand the ref list inline.
 * Only renders if the verse has cross-references.
 */

import { memo, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Pressable, Text, View, StyleSheet, ActivityIndicator } from 'react-native';
import {
  fontFamilies,
  spacing,
  useThemeColors,
  type ThemeColors,
} from '@resonance/theme';

interface CrossRefInlineProps {
  verseRef: string;
  refs?: string[];
  loadRefs: (refs: string[]) => Promise<Record<string, string[]>>;
  onNavigate: (ref: string) => void;
  onPreviewRef?: (ref: string) => void;
}

export const CrossRefInline = memo(function CrossRefInline({
  verseRef,
  refs: cachedRefs,
  loadRefs,
  onNavigate,
  onPreviewRef,
}: CrossRefInlineProps): ReactNode {
  const colors = useThemeColors();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [localRefs, setLocalRefs] = useState<string[] | null>(null);

  useEffect(() => {
    setExpanded(false);
    setLocalRefs(null);
  }, [verseRef]);

  const refs = localRefs ?? cachedRefs;
  const hasRefs = refs != null;
  const refCount = hasRefs ? refs.length : undefined;

  const handleToggle = useCallback(async () => {
    if (expanded) {
      setExpanded(false);
      return;
    }
    setExpanded(true);
    if (hasRefs) return;
    setLoading(true);
    try {
      const result = await loadRefs([verseRef]);
      setLocalRefs(result[verseRef] ?? []);
    } catch {
      setLocalRefs([]);
    } finally {
      setLoading(false);
    }
  }, [expanded, verseRef, hasRefs, loadRefs]);

  if (!hasRefs || refs.length === 0) return null;

  return (
    <View style={styles.inline}>
      <Pressable
        onPress={handleToggle}
        hitSlop={8}
        style={({ pressed }) => [styles.markerBtn, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={`${expanded ? 'Hide' : 'Show'} ${refCount} cross-references`}
      >
        <Text style={[styles.marker, expanded && styles.markerActive]}>
          [{refCount}]
        </Text>
      </Pressable>

      {expanded && (
        <View style={styles.refList}>
          {loading ? (
            <ActivityIndicator size="small" color={colors.accentMuted} />
          ) : (
            refs.map((ref) => (
              <Pressable
                key={ref}
                onPress={() => (onPreviewRef ? onPreviewRef(ref) : onNavigate(ref))}
                hitSlop={6}
                style={({ pressed }) => [styles.refRow, pressed && styles.pressed]}
                accessibilityRole="link"
              >
                <Text style={styles.link}>↳ {ref}</Text>
              </Pressable>
            ))
          )}
        </View>
      )}
    </View>
  );
});

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    pressed: {
      opacity: 0.55,
    },
    inline: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      marginLeft: 26,
      marginTop: 2,
    },
    markerBtn: {
      minHeight: 30,
      paddingHorizontal: 4,
      justifyContent: 'center',
    },
    marker: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      color: colors.accentMuted,
      letterSpacing: 0.3,
    },
    markerActive: {
      color: colors.accent,
      fontFamily: fontFamilies.sansSemibold,
    },
    refList: {
      width: '100%',
      paddingLeft: spacing.sm,
      marginTop: 2,
      gap: 2,
    },
    refRow: {
      minHeight: 32,
      justifyContent: 'center',
      paddingVertical: 4,
    },
    link: {
      fontFamily: fontFamilies.sans,
      fontSize: 13,
      color: colors.accent,
      letterSpacing: 0.2,
    },
  });
