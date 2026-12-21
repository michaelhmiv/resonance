from pathlib import Path
import re

def replace_exact(path_str: str, replacements: list[tuple[str, str]]):
    p = Path(path_str)
    s = p.read_text()
    for old, new in replacements:
        assert old in s, f"[{path_str}] snippet not found:\n{old[:120]}"
        s = s.replace(old, new)
    p.write_text(s)

# 1. JournalScreen.tsx
jp = Path("apps/mobile/src/screens/JournalScreen.tsx")
src = jp.read_text()

src = src.replace(
    " * A continuous, auto-saving document rendered as a FlashList of typed\n * segments. Only one text segment is editable at a time; all others are\n * static rendered cells.",
    " * A continuous, auto-saving document rendered in a ScrollView of typed\n * segments using uncontrolled native JournalTextBlock inputs for flicker-free\n * 1-tap editing and automatic caret-above-keyboard scrolling.",
    1,
)
src = src.replace(
    "// ── Item types for the FlashList ─────────────────────────────────────────────",
    "// ── Item types for the journal canvas ────────────────────────────────────────",
    1,
)
src = src.replace(
    "{/* ── Quiet Binder Index OR Focused Page Header + FlashList ──── */}",
    "{/* ── Quiet Binder Index OR Focused Page Header + Canvas ─────── */}",
    1,
)

old_imports = """import {
  ActivityIndicator,
  Alert,
  AppState,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { FlashList, type FlashListRef } from '@shopify/flash-list';"""

new_imports = """import {
  ActivityIndicator,
  Alert,
  AppState,
  Keyboard,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';"""
assert old_imports in src
src = src.replace(old_imports, new_imports, 1)

src = src.replace(
    "import { DiaryCaptureBar } from '../components/DiaryCaptureBar';",
    """import { DiaryCaptureBar } from '../components/DiaryCaptureBar';
import {
  JournalTextBlock,
  type JournalTextBlockHandle,
} from '../components/JournalTextBlock';
import { useKeyboardHeight } from '../utils/useKeyboardHeight';""",
    1,
)

src = src.replace(
    "export function JournalScreen(): ReactNode {",
    """const STREAM_WINDOW_STEP = 48;

const stylesCache = new WeakMap<ThemeColors, ReturnType<typeof createStyles>>();
function getStyles(colors: ThemeColors) {
  let cached = stylesCache.get(colors);
  if (!cached) {
    cached = createStyles(colors);
    stylesCache.set(colors, cached);
  }
  return cached;
}

export function JournalScreen(): ReactNode {""",
    1,
)

src = src.replace(
    "  const styles = useMemo(() => createStyles(colors), [colors]);",
    "  const styles = getStyles(colors);\n  const readingStyle = useReadingTextStyle();",
    1,
)

src = src.replace(
"""  const activeSegmentId = useFocusStore((s) => s.activeSegmentId);
  const focusNonce = useFocusStore((s) => s.focusNonce);
  const keyboardHeight = useFocusStore((s) => s.keyboardHeight);
  const focusSegment = useFocusStore((s) => s.focusSegment);
  const blur = useFocusStore((s) => s.blur);
  const setCursorPosition = useFocusStore((s) => s.setCursorPosition);
  const handleChangeText = useFocusStore((s) => s.handleChangeText);
  const handleBackspace = useFocusStore((s) => s.handleBackspace);
  const initKeyboardListeners = useFocusStore((s) => s.initKeyboardListeners);""",
"""  const activeSegmentId = useFocusStore((s) => s.activeSegmentId);
  const focusSegment = useFocusStore((s) => s.focusSegment);
  const blur = useFocusStore((s) => s.blur);
  const handleChangeText = useFocusStore((s) => s.handleChangeText);
  const handleBackspace = useFocusStore((s) => s.handleBackspace);
  const keyboardHeight = useKeyboardHeight();""",
    1,
)

src = src.replace(
"""  const listRef = useRef<FlashListRef<ListItem>>(null);
  const selectionCollapsedRef = useRef(true);
  const [listHeight, setListHeight] = useState(0);""",
"""  const scrollViewRef = useRef<ScrollView>(null);
  const inputHandlesRef = useRef<Map<string, JournalTextBlockHandle>>(new Map());
  const itemYRef = useRef<Map<string, number>>(new Map());
  const scrollOffsetRef = useRef(0);
  const viewportHeightRef = useRef(0);
  const lastCaretYRef = useRef<number | null>(null);
  const [listHeight, setListHeight] = useState(0);
  const [autoFocusSegmentId, setAutoFocusSegmentId] = useState<string | null>(null);
  const [streamWindowCount, setStreamWindowCount] = useState(STREAM_WINDOW_STEP);""",
    1,
)

src = src.replace(
"""  // ── Keyboard listeners ─────────────────────────────────────────────────
  useEffect(() => {
    const unsub = initKeyboardListeners();
    return unsub;
  }, [initKeyboardListeners]);""",
"""  const registerInputHandle = useCallback(
    (segmentId: string, handle: JournalTextBlockHandle | null) => {
      if (handle) {
        inputHandlesRef.current.set(segmentId, handle);
      } else {
        inputHandlesRef.current.delete(segmentId);
      }
    },
    []
  );

  const flushAllDrafts = useCallback(() => {
    for (const handle of inputHandlesRef.current.values()) {
      handle.flushDraft();
    }
  }, []);

  const ensureCaretVisible = useCallback(
    (caretY: number, animated = true) => {
      lastCaretYRef.current = caretY;
      const vpH = viewportHeightRef.current;
      if (vpH <= 0) return;
      const bottomClearance = diaryMediaUnlocked ? 112 : 68;
      const topClearance = 28;
      const currentY = scrollOffsetRef.current;
      const visibleBottom = currentY + vpH - bottomClearance;
      const visibleTop = currentY + topClearance;

      if (caretY > visibleBottom) {
        const targetY = Math.max(0, caretY - (vpH - bottomClearance));
        scrollViewRef.current?.scrollTo({ y: targetY, animated });
      } else if (caretY < visibleTop) {
        const targetY = Math.max(0, caretY - topClearance);
        scrollViewRef.current?.scrollTo({ y: targetY, animated });
      }
    },
    [diaryMediaUnlocked]
  );

  const handleCaretPositionY = useCallback(
    (_segmentId: string, caretY: number) => {
      ensureCaretVisible(caretY, true);
    },
    [ensureCaretVisible]
  );

  const handleAutoFocusConsumed = useCallback((segmentId: string) => {
    setAutoFocusSegmentId((prev) => (prev === segmentId ? null : prev));
  }, []);

  useEffect(() => {
    if (keyboardHeight <= 0) return;
    const timer = setTimeout(() => {
      const activeId = useFocusStore.getState().activeSegmentId;
      const handle = activeId ? inputHandlesRef.current.get(activeId) : null;
      const caretY = handle ? handle.getCaretY() : lastCaretYRef.current;
      if (caretY != null) {
        ensureCaretVisible(caretY, true);
      }
    }, 80);
    return () => clearTimeout(timer);
  }, [keyboardHeight, ensureCaretVisible]);

  useEffect(() => {
    const appSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'background' || nextState === 'inactive') {
        flushAllDrafts();
      }
    });
    const navBlurUnsub = navigation.addListener('blur', flushAllDrafts);
    return () => {
      appSub.remove();
      navBlurUnsub();
    };
  }, [navigation, flushAllDrafts]);

  useEffect(() => {
    setStreamWindowCount(STREAM_WINDOW_STEP);
    itemYRef.current.clear();
  }, [activeJournalId, activePageId]);""",
    1,
)

src = src.replace(
"""  const handleSelectJournal = useCallback(
    (journalId: string) => {
      blur();
      setSelectedIds(new Set());
      setActiveJournal(journalId);
    },
    [blur, setActiveJournal]
  );""",
"""  const handleSelectJournal = useCallback(
    (journalId: string) => {
      flushAllDrafts();
      Keyboard.dismiss();
      blur();
      setSelectedIds(new Set());
      setActiveJournal(journalId);
    },
    [flushAllDrafts, blur, setActiveJournal]
  );""",
    1,
)

src = src.replace(
"""  const enterSelectionMode = useCallback(
    (segmentId: string) => {
      // Mid-edit safety (Req 6): blur active TextInput before entering selection mode
      blur();
      setSelectedIds(new Set([segmentId]));
    },
    [blur]
  );""",
"""  const enterSelectionMode = useCallback(
    (segmentId: string) => {
      flushAllDrafts();
      Keyboard.dismiss();
      blur();
      setSelectedIds(new Set([segmentId]));
    },
    [flushAllDrafts, blur]
  );""",
    1,
)

src = src.replace("setTimeout(() => focusSegment(seg.id, 0), 100);", "focusSegment(seg.id, 0);\n        setAutoFocusSegmentId(seg.id);")
src = src.replace("setTimeout(() => focusSegment(seg.id, 0), 80);", "focusSegment(seg.id, 0);\n    setAutoFocusSegmentId(seg.id);")

old_extra = """  const listExtraData = useMemo(
    () => ({
      activeSegmentId,
      focusNonce,
      mediaBySegmentId,
      selectedIds,
      selectionMode,
      isCrossJournalSearch,
      journalNameById,
      showEmptyPrompt,
      colors,
    }),
    [
      activeSegmentId,
      focusNonce,
      mediaBySegmentId,
      selectedIds,
      selectionMode,
      isCrossJournalSearch,
      journalNameById,
      showEmptyPrompt,
      colors,
    ]
  );"""
assert old_extra in src
src = src.replace(old_extra, "", 1)

src = src.replace(
"""  visibleSegmentsRef.current = visibleSegments;
  const omitDateDividers = Boolean(isBinderJournal && activePage && !isCrossJournalSearch);
  const items: ListItem[] = useBuildItems(visibleSegments, omitDateDividers);""",
"""  visibleSegmentsRef.current = visibleSegments;
  const isSearchActive = Boolean(
    isCrossJournalSearch || searchQuery.trim().length > 0 || filterPerson || activeFilter !== 'all'
  );
  const hiddenEarlierCount =
    !isBinderJournal && !isSearchActive && visibleSegments.length > streamWindowCount
      ? visibleSegments.length - streamWindowCount
      : 0;
  const windowedSegments = useMemo(
    () => (hiddenEarlierCount > 0 ? visibleSegments.slice(hiddenEarlierCount) : visibleSegments),
    [visibleSegments, hiddenEarlierCount]
  );
  const omitDateDividers = Boolean(isBinderJournal && activePage && !isCrossJournalSearch);
  const items: ListItem[] = useBuildItems(windowedSegments, omitDateDividers);""",
    1,
)

src = src.replace(
"""  useEffect(() => {
    if (!pendingScrollSegmentId) return;
    const idx = items.findIndex(
      (it) => it.kind === 'segment' && it.segment.id === pendingScrollSegmentId
    );
    if (idx >= 0) {
      setPendingScrollSegmentId(null);
      setTimeout(() => {
        try {
          listRef.current?.scrollToIndex({ index: idx, animated: true });
        } catch {
          // ignore out-of-range scroll during rapid list update
        }
      }, 120);
    }
  }, [pendingScrollSegmentId, items]);""",
"""  useEffect(() => {
    if (!pendingScrollSegmentId) return;
    const targetId = pendingScrollSegmentId;
    const fullIdx = visibleSegments.findIndex((s) => s.id === targetId);
    if (fullIdx >= 0 && fullIdx < hiddenEarlierCount) {
      setStreamWindowCount(visibleSegments.length - fullIdx + STREAM_WINDOW_STEP);
      return;
    }
    const inItems = items.some(
      (it) => it.kind === 'segment' && it.segment.id === targetId
    );
    if (inItems) {
      setPendingScrollSegmentId(null);
      setTimeout(() => {
        const y = itemYRef.current.get(targetId);
        if (y != null) {
          scrollViewRef.current?.scrollTo({ y: Math.max(0, y - 24), animated: true });
        } else {
          scrollViewRef.current?.scrollToEnd({ animated: true });
        }
      }, 100);
    }
  }, [pendingScrollSegmentId, items, visibleSegments, hiddenEarlierCount]);""",
    1,
)

src = src.replace(
"""    if (isBinderJournal) {
      if (last && isTextSegment(last)) {
        focusSegment(last.id, (last.text ?? '').length);
      } else {
        handleContinueWriting();
      }
      return;
    }
    const { todayTailTextSegmentId } = resolveStreamTodayState(
      activeJournalSegments,
      nowDate
    );
    if (todayTailTextSegmentId && last && last.id === todayTailTextSegmentId) {
      focusSegment(last.id, (last.text ?? '').length);
    } else {
      handleContinueWriting();
    }""",
"""    const focusExistingOrCreate = (seg: JournalSegment | undefined) => {
      if (seg && isTextSegment(seg)) {
        focusSegment(seg.id, (seg.text ?? '').length);
        const handle = inputHandlesRef.current.get(seg.id);
        if (handle) {
          handle.focus(true);
        } else {
          setAutoFocusSegmentId(seg.id);
        }
      } else {
        handleContinueWriting();
      }
    };

    if (isBinderJournal) {
      focusExistingOrCreate(last);
      return;
    }
    const { todayTailTextSegmentId } = resolveStreamTodayState(
      activeJournalSegments,
      nowDate
    );
    if (todayTailTextSegmentId && last && last.id === todayTailTextSegmentId) {
      focusExistingOrCreate(last);
    } else {
      handleContinueWriting();
    }""",
    1,
)

src = src.replace(
"""    <View
      style={[
        styles.container,
        { paddingBottom: Platform.OS === 'ios' && keyboardHeight > 0 ? keyboardHeight : 0 },
      ]}
    >""",
"""    <View
      style={[
        styles.container,
        { paddingBottom: keyboardHeight > 0 ? keyboardHeight : 0 },
      ]}
    >""",
    1,
)

src = src.replace(
"""          onPress={() => {
            blur();
            setSwitcherOpen(true);
          }}""",
"""          onPress={() => {
            flushAllDrafts();
            Keyboard.dismiss();
            blur();
            setSwitcherOpen(true);
          }}""",
    1,
)

src = src.replace(
"""                  onPress={() => {
                    blur();
                    setSelectedIds(new Set());
                    setActivePage(null);
                  }}""",
"""                  onPress={() => {
                    flushAllDrafts();
                    Keyboard.dismiss();
                    blur();
                    setSelectedIds(new Set());
                    setActivePage(null);
                  }}""",
    1,
)

start_marker = "      {(() => {\n        // FlashList v2 sizes ListFooterComponent"
end_marker = "      })()}\n        </>\n      )}"
s_idx = src.index(start_marker)
e_idx = src.index(end_marker) + len(end_marker)

new_canvas = """      {(() => {
        const footerMinHeight =
          items.length <= 4
            ? Math.max(280, listHeight > 0 ? listHeight - 140 : 380)
            : 200;
        const footerBottomPad = diaryMediaUnlocked ? 124 : 84;
        const canDirectEdit =
          !selectionMode && !isCrossJournalSearch && !isActiveJournalArchived;

        const handleScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
          scrollOffsetRef.current = e.nativeEvent.contentOffset.y;
        };

        return (
          <View
            style={styles.listFlex}
            onLayout={(e) => {
              const h = Math.round(e.nativeEvent.layout.height);
              if (h > 0) {
                viewportHeightRef.current = h;
                if (Math.abs(h - listHeight) > 4) {
                  setListHeight(h);
                }
              }
            }}
          >
            <ScrollView
              ref={scrollViewRef}
              style={styles.listFlex}
              contentContainerStyle={styles.listContent}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'none'}
              scrollEventThrottle={16}
              onScroll={handleScroll}
              showsVerticalScrollIndicator
            >
              {hiddenEarlierCount > 0 ? (
                <View style={styles.loadEarlierWrap}>
                  <Pressable
                    onPress={() =>
                      setStreamWindowCount((c) => c + STREAM_WINDOW_STEP)
                    }
                    style={({ pressed }) => [
                      styles.loadEarlierBtn,
                      pressed && styles.pressed,
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel={`Show earlier entries, ${hiddenEarlierCount} more`}
                  >
                    <Feather name="chevron-up" size={15} color={colors.accent} />
                    <Text style={styles.loadEarlierText}>
                      Show earlier entries ({hiddenEarlierCount} more)
                    </Text>
                  </Pressable>
                </View>
              ) : null}

              {items.map((item, index) => {
                if (item.kind === 'date_divider') {
                  const firstSegOfDay = windowedSegments.find(
                    (s) => s.parent_date === item.parentDate
                  );
                  return (
                    <Pressable
                      key={`dd-${item.parentDate}-${index}`}
                      onLongPress={
                        firstSegOfDay && !selectionMode && !isCrossJournalSearch
                          ? () => enterSelectionMode(firstSegOfDay.id)
                          : undefined
                      }
                      delayLongPress={450}
                      style={styles.rowHorizontalPad}
                    >
                      <DateDivider label={item.label} styles={styles} />
                    </Pressable>
                  );
                }

                if (item.kind === 'verse_day') {
                  return (
                    <View
                      key={`vod-${item.parentDate}`}
                      style={styles.rowHorizontalPad}
                    >
                      <VerseOfDayCard
                        reference={item.ref}
                        text={item.text}
                        styles={styles}
                      />
                    </View>
                  );
                }

                const seg = item.segment;
                const isSelected = selectedIds.has(seg.id);
                const segJournalId = getSegmentJournalId(seg);
                const provenanceLabel = isCrossJournalSearch
                  ? journalNameById.get(segJournalId) ?? 'Main Journal'
                  : null;

                const wrapProvenance = (content: ReactElement): ReactElement => {
                  if (!provenanceLabel) return content;
                  return (
                    <View style={styles.provenanceWrap}>
                      <Pressable
                        onPress={() => handleJumpToSearchHit(seg)}
                        hitSlop={6}
                        style={[
                          styles.provenanceHit,
                          selectionMode && { paddingHorizontal: 0 },
                        ]}
                        accessibilityRole="button"
                        accessibilityLabel={`Open in ${provenanceLabel}`}
                      >
                        <Text style={styles.provenanceText}>in {provenanceLabel}</Text>
                      </Pressable>
                      {content}
                    </View>
                  );
                };

                const wrapSelectable = (content: ReactElement): ReactElement => {
                  const withProv = wrapProvenance(content);
                  if (!selectionMode) return withProv;
                  return (
                    <View style={styles.selectableRow}>
                      <Pressable
                        onPress={() => toggleSelectSegment(seg.id)}
                        hitSlop={10}
                        style={styles.checkHit}
                        accessibilityRole="checkbox"
                        accessibilityState={{ checked: isSelected }}
                      >
                        <View
                          style={[
                            styles.checkCircle,
                            isSelected && styles.checkCircleSelected,
                          ]}
                        >
                          {isSelected ? (
                            <Feather name="check" size={12} color={colors.surface} />
                          ) : null}
                        </View>
                      </Pressable>
                      <View style={styles.selectableContent}>{withProv}</View>
                    </View>
                  );
                };

                if (isMediaSegment(seg)) {
                  const mediaItem = mediaBySegmentId[seg.id];
                  if (!mediaItem) return null;
                  return (
                    <View
                      key={`seg-${seg.id}`}
                      style={styles.segmentSpacer}
                      onLayout={(e) => {
                        itemYRef.current.set(seg.id, e.nativeEvent.layout.y);
                      }}
                    >
                      {wrapSelectable(
                        <View style={selectionMode ? undefined : styles.rowHorizontalPad}>
                          <DiaryMediaCard
                            item={mediaItem}
                            onSelectPerson={(p) => {
                              setFilterPerson(p);
                              setSearchVisible(true);
                            }}
                            onTriggerEchoes={(txt) =>
                              void handleTriggerEchoes(txt, {
                                segmentId: seg.id,
                                segmentType: mediaItem.kind,
                              })
                            }
                            onLongPress={() => enterSelectionMode(seg.id)}
                            selectionMode={selectionMode}
                            onToggleSelect={() => toggleSelectSegment(seg.id)}
                          />
                        </View>
                      )}
                    </View>
                  );
                }

                if (!isTextSegment(seg)) return null;

                if (canDirectEdit) {
                  return (
                    <View
                      key={`seg-${seg.id}`}
                      style={styles.segmentSpacer}
                      onLayout={(e) => {
                        itemYRef.current.set(seg.id, e.nativeEvent.layout.y);
                      }}
                    >
                      <JournalTextBlock
                        segment={seg}
                        fontSize={readingStyle.fontSize ?? 18}
                        lineHeight={readingStyle.lineHeight ?? 28}
                        colors={colors}
                        showPlaceholder={!showEmptyPrompt}
                        shouldAutoFocus={autoFocusSegmentId === seg.id}
                        onAutoFocusConsumed={handleAutoFocusConsumed}
                        registerHandle={registerInputHandle}
                        onSyncText={handleChangeText}
                        onFocusSegment={(id) => {
                          if (useFocusStore.getState().activeSegmentId !== id) {
                            focusSegment(id, undefined);
                          }
                        }}
                        onBlurSegment={() => {}}
                        onBackspaceAtStart={(id) => handleBackspace(id, 0)}
                        onCaretPositionY={handleCaretPositionY}
                      />
                    </View>
                  );
                }

                return (
                  <View
                    key={`seg-${seg.id}`}
                    style={styles.segmentSpacer}
                    onLayout={(e) => {
                      itemYRef.current.set(seg.id, e.nativeEvent.layout.y);
                    }}
                  >
                    {wrapSelectable(
                      <Pressable
                        onPress={() => {
                          if (selectionMode) {
                            toggleSelectSegment(seg.id);
                            return;
                          }
                          if (isCrossJournalSearch) {
                            handleJumpToSearchHit(seg);
                            return;
                          }
                        }}
                        onLongPress={() => enterSelectionMode(seg.id)}
                        delayLongPress={450}
                        style={({ pressed }) => [
                          styles.staticRowHit,
                          selectionMode && styles.staticRowHitSelectable,
                          pressed && styles.staticRowPressed,
                        ]}
                      >
                        <StaticSegmentText text={seg.text ?? ''} styles={styles} />
                      </Pressable>
                    )}
                  </View>
                );
              })}

              <Pressable
                onPress={handleEmptyAreaPress}
                style={[
                  styles.footerTapArea,
                  { minHeight: footerMinHeight, paddingBottom: footerBottomPad },
                ]}
                accessibilityRole="button"
                accessibilityLabel="Tap to write below the last entry"
              >
                {lastVisibleIsMedia && !isActiveJournalArchived ? (
                  <Text style={styles.continueWritingText}>Continue writing…</Text>
                ) : null}
              </Pressable>
            </ScrollView>

            {showEmptyPrompt && (
              <View style={styles.emptyOverlay} pointerEvents="none">
                <Text style={styles.emptyText}>
                  {isActiveJournalArchived
                    ? 'No entries in this archived journal.'
                    : 'Whatever is real.'}
                </Text>
              </View>
            )}
          </View>
        );
      })()}
        </>
      )}"""

src = src[:s_idx] + new_canvas + src[e_idx:]
src = src.replace("listRef.current?.scrollToEnd({ animated: true });", "scrollViewRef.current?.scrollToEnd({ animated: true });")

act_start = src.index("// ── Active segment input")
act_end = src.index("// ── Static segment text")
src = src[:act_start] + "type JournalStyles = ReturnType<typeof createStyles>;\n\n" + src[act_end:]

for old, new in [
    ("minHeight: 38,", "minHeight: 44,"),
    ("minHeight: 36,", "minHeight: 44,"),
    ("minHeight: 32,", "minHeight: 38,"),
    ("    staticRowHit: {\n      minHeight: 44,", """    segmentSpacer: {
      marginBottom: spacing.xs,
    },
    loadEarlierWrap: {
      alignItems: 'center',
      paddingHorizontal: layout.screenPaddingX,
      paddingBottom: spacing.sm,
    },
    loadEarlierBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      minHeight: 44,
      paddingHorizontal: 16,
      paddingVertical: 10,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    loadEarlierText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13,
      color: colors.accent,
    },
    staticRowHit: {
      minHeight: 48,"""),
    ("    searchInputRow: {\n      flexDirection: 'row',\n      alignItems: 'center',\n      gap: 8,\n      backgroundColor: colors.surface,\n      borderWidth: 1,\n      borderColor: colors.border,\n      borderRadius: radii.sm,\n      paddingHorizontal: spacing.sm,\n      paddingVertical: 9,\n    },", "    searchInputRow: {\n      flexDirection: 'row',\n      alignItems: 'center',\n      gap: 8,\n      minHeight: 44,\n      backgroundColor: colors.surface,\n      borderWidth: 1,\n      borderColor: colors.border,\n      borderRadius: radii.sm,\n      paddingHorizontal: spacing.sm,\n      paddingVertical: 8,\n    },"),
    ("    binderBackBtn: {\n      flexDirection: 'row',\n      alignItems: 'center',\n      gap: 4,\n      flexShrink: 1,\n      minWidth: 0,\n    },", "    binderBackBtn: {\n      flexDirection: 'row',\n      alignItems: 'center',\n      gap: 4,\n      flexShrink: 1,\n      minWidth: 0,\n      minHeight: 40,\n      paddingVertical: 6,\n    },"),
    ("    binderNavAction: {\n      flexDirection: 'row',\n      alignItems: 'center',\n      gap: 4,\n      paddingHorizontal: spacing.sm,\n      paddingVertical: 4,\n      borderRadius: radii.pill,\n      backgroundColor: colors.surface,\n      borderWidth: StyleSheet.hairlineWidth,\n      borderColor: colors.border,\n    },", "    binderNavAction: {\n      flexDirection: 'row',\n      alignItems: 'center',\n      gap: 4,\n      minHeight: 40,\n      paddingHorizontal: spacing.md,\n      paddingVertical: 8,\n      borderRadius: radii.pill,\n      backgroundColor: colors.surface,\n      borderWidth: StyleSheet.hairlineWidth,\n      borderColor: colors.border,\n    },"),
    ("    binderPageTitleInput: {\n      fontFamily: fontFamilies.serifSemibold,\n      fontSize: 22,\n      lineHeight: 28,\n      color: colors.textPrimary,\n      paddingVertical: 2,\n      paddingHorizontal: 0,\n    },", "    binderPageTitleInput: {\n      fontFamily: fontFamilies.serifSemibold,\n      fontSize: 22,\n      lineHeight: 28,\n      minHeight: 44,\n      color: colors.textPrimary,\n      paddingVertical: 8,\n      paddingHorizontal: 0,\n    },"),
    ("width: 40,\n      height: 40,\n      borderRadius: 20,", "width: 44,\n      height: 44,\n      borderRadius: 22,"),
]:
    assert old in src, f"JournalScreen style missing: {old[:60]}"
    src = src.replace(old, new)
jp.write_text(src)

# 2. HeaderChrome.tsx
replace_exact("apps/mobile/src/components/HeaderChrome.tsx", [
    ("      hitSlop={6}\n", "      hitSlop={2}\n"),
    ("    gap: 2,\n", "    gap: 4,\n"),
    ("  iconBtn: {\n    width: 38,\n    height: 38,\n    borderRadius: 19,", "  iconBtn: {\n    width: 44,\n    height: 44,\n    borderRadius: 22,"),
])

# 3. DiaryCaptureBar.tsx
p = Path("apps/mobile/src/components/DiaryCaptureBar.tsx")
s = re.sub(r"[ ]+hitSlop=\{4\}\n", "", p.read_text())
for old, new in [
    ("    floatingCircle: {\n      width: 44,\n      height: 44,\n      borderRadius: 22,", "    floatingCircle: {\n      width: 46,\n      height: 46,\n      borderRadius: 23,"),
    ("    iconBtn: {\n      width: 42,\n      height: 40,\n      borderRadius: 20,", "    iconBtn: {\n      width: 46,\n      height: 44,\n      borderRadius: 22,"),
    ("    recIconBtn: {\n      width: 38,\n      height: 38,\n      borderRadius: 19,", "    recIconBtn: {\n      width: 44,\n      height: 44,\n      borderRadius: 22,"),
    ("    recSaveCircle: {\n      width: 38,\n      height: 38,\n      borderRadius: 19,", "    recSaveCircle: {\n      width: 44,\n      height: 44,\n      borderRadius: 22,"),
    ("    sheetCloseBtn: {\n      width: 40,\n      height: 40,\n      borderRadius: 20,", "    sheetCloseBtn: {\n      width: 44,\n      height: 44,\n      borderRadius: 22,"),
]:
    assert old in s
    s = s.replace(old, new)
p.write_text(s)

# 4. BinderIndexView.tsx
replace_exact("apps/mobile/src/components/BinderIndexView.tsx", [
    ("import { Feather } from '@expo/vector-icons';", "import { Feather } from '@expo/vector-icons';\nimport { useKeyboardHeight } from '../utils/useKeyboardHeight';"),
    ("  const { colors } = useTheme();\n  const styles = getStyles(colors);", "  const { colors } = useTheme();\n  const styles = getStyles(colors);\n  const keyboardHeight = useKeyboardHeight();"),
    ("contentContainerStyle={styles.content}", "contentContainerStyle={[styles.content, keyboardHeight > 0 && { paddingBottom: keyboardHeight + 48 }]}"),
    ("    iconCancelBtn: {\n      width: 32,\n      height: 32,", "    iconCancelBtn: {\n      width: 40,\n      height: 40,"),
    ("    sectionIconBtn: {\n      width: 28,\n      height: 28,", "    sectionIconBtn: {\n      width: 40,\n      height: 40,"),
    ("    moreBtn: {\n      width: 28,\n      height: 28,", "    moreBtn: {\n      width: 40,\n      height: 40,"),
])

# 5. DiaryMediaCard.tsx
p = Path("apps/mobile/src/components/DiaryMediaCard.tsx")
s = p.read_text()
for old, new in [
    ("import { Feather } from '@expo/vector-icons';", "import { Feather } from '@expo/vector-icons';\nimport { useKeyboardHeight } from '../utils/useKeyboardHeight';"),
    ("  const [personModalOpen, setPersonModalOpen] = useState(false);", "  const [personModalOpen, setPersonModalOpen] = useState(false);\n  const personModalKbHeight = useKeyboardHeight(personModalOpen);"),
    ("        <KeyboardAvoidingView\n          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}\n          style={{ flex: 1 }}\n        >", "        <KeyboardAvoidingView\n          behavior={Platform.OS === 'ios' ? 'padding' : undefined}\n          style={{ flex: 1, paddingBottom: Platform.OS === 'android' ? personModalKbHeight : 0 }}\n        >"),
]:
    assert old in s
    s = s.replace(old, new)
s = re.sub(r"(deleteIconBtn:\s*\{\s*)width:\s*30,\s*height:\s*30,", r"\1width: 40,\n      height: 40,", s)
s = re.sub(r"(personChip:\s*\{[^}]*?)minHeight:\s*30,", r"\1minHeight: 38,", s)
s = re.sub(r"(addPersonChip:\s*\{[^}]*?)minHeight:\s*30,", r"\1minHeight: 38,", s)
s = re.sub(r"(retryPill:\s*\{[^}]*?)minHeight:\s*30,", r"\1minHeight: 38,", s)
s = re.sub(r"(detailsToggle:\s*\{[^}]*?)minHeight:\s*36,", r"\1minHeight: 44,", s)
p.write_text(s)

# 6. BackupSettingsSection.tsx
bs_p = Path("apps/mobile/src/components/BackupSettingsSection.tsx")
bs = bs_p.read_text()
bs = bs.replace(
    "import { Feather } from '@expo/vector-icons';",
    "import { Feather } from '@expo/vector-icons';\nimport { useKeyboardHeight } from '../utils/useKeyboardHeight';",
    1,
)
bs = bs.replace(
    "  } | null>(null);\n",
    "  } | null>(null);\n  const modalKbHeight = useKeyboardHeight(encryptModalOpen || exportModalOpen || restorePreview !== null);\n",
    1,
)
bs = bs.replace(
    "        <KeyboardAvoidingView\n          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}\n          style={{ flex: 1 }}\n        >",
    "        <KeyboardAvoidingView\n          behavior={Platform.OS === 'ios' ? 'padding' : undefined}\n          style={{ flex: 1, paddingBottom: Platform.OS === 'android' ? modalKbHeight : 0 }}\n        >",
)
bs_p.write_text(bs)

# 7. RecoveryPassModal.tsx
replace_exact("apps/mobile/src/components/RecoveryPassModal.tsx", [
    ("import { Feather } from '@expo/vector-icons';", "import { Feather } from '@expo/vector-icons';\nimport { useKeyboardHeight } from '../utils/useKeyboardHeight';"),
    ("  const insets = useSafeAreaInsets();", "  const insets = useSafeAreaInsets();\n  const androidKbHeight = useKeyboardHeight(visible && Platform.OS === 'android');"),
    ("      <KeyboardAvoidingView\n        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}\n        style={[\n          styles.screen,\n          { paddingTop: Platform.OS === 'android' ? insets.top : 0 },\n        ]}\n      >", "      <KeyboardAvoidingView\n        behavior={Platform.OS === 'ios' ? 'padding' : undefined}\n        style={[\n          styles.screen,\n          {\n            paddingTop: Platform.OS === 'android' ? insets.top : 0,\n            paddingBottom: Platform.OS === 'android' ? androidKbHeight : 0,\n          },\n        ]}\n      >"),
    ("    closeBtn: {\n      width: 40,\n      height: 40,", "    closeBtn: {\n      width: 44,\n      height: 44,"),
])

# 8. Sheets & Activity bar
for fname, pairs in [
    ("apps/mobile/src/components/JournalSwitcherSheet.tsx", [
        (r"(closeBtn:\s*\{[^}]*?)width:\s*40,\s*height:\s*40,", r"\1width: 44,\n      height: 44,"),
        (r"(moreBtn:\s*\{[^}]*?)width:\s*36,\s*height:\s*36,", r"\1width: 44,\n      height: 44,"),
        (r"(moreBtnSpacer:\s*\{[^}]*?)width:\s*36,", r"\1width: 44,"),
        (r"(trayBtn:\s*\{[^}]*?)minHeight:\s*38,", r"\1minHeight: 44,"),
        (r"(inlineSaveBtn:\s*\{[^}]*?)minHeight:\s*34,", r"\1minHeight: 42,"),
        (r"(iconCancelBtn:\s*\{[^}]*?)width:\s*34,\s*height:\s*34,", r"\1width: 42,\n      height: 42,"),
    ]),
    ("apps/mobile/src/components/MoveToJournalSheet.tsx", [
        (r"(closeBtn:\s*\{[^}]*?)width:\s*40,\s*height:\s*40,", r"\1width: 44,\n      height: 44,"),
        (r"(inlineSaveBtn:\s*\{[^}]*?)minHeight:\s*34,", r"\1minHeight: 42,"),
        (r"(iconCancelBtn:\s*\{[^}]*?)width:\s*34,\s*height:\s*34,", r"\1width: 42,\n      height: 42,"),
    ]),
    ("apps/mobile/src/components/BackgroundActivityBar.tsx", [
        (r"(ghostBtn:\s*\{[^}]*?)minHeight:\s*30,", r"\1minHeight: 38,"),
        (r"(openPill:\s*\{[^}]*?)minHeight:\s*30,", r"\1minHeight: 38,"),
        (r"(iconBtn:\s*\{[^}]*?)minHeight:\s*30,", r"\1minHeight: 38,"),
    ]),
]:
    fp = Path(fname)
    txt = fp.read_text()
    for pat, rep in pairs:
        txt, n = re.subn(pat, rep, txt)
        assert n > 0
    fp.write_text(txt)

# 9. packages/ui modals & toolbars
replace_exact("packages/ui/src/NoteModal.tsx", [
    ("import {\n  KeyboardAvoidingView,", "import {\n  Keyboard,\n  KeyboardAvoidingView,"),
    ("  const [tagInput, setTagInput] = useState('');", "  const [tagInput, setTagInput] = useState('');\n  const [androidKbHeight, setAndroidKbHeight] = useState(0);"),
    ("  useEffect(() => {\n    if (visible) {", "  useEffect(() => {\n    if (!visible || Platform.OS !== 'android') {\n      setAndroidKbHeight(0);\n      return;\n    }\n    const showSub = Keyboard.addListener('keyboardDidShow', (e) => {\n      setAndroidKbHeight(Math.round(e.endCoordinates?.height ?? 0));\n    });\n    const hideSub = Keyboard.addListener('keyboardDidHide', () => {\n      setAndroidKbHeight(0);\n    });\n    return () => {\n      showSub.remove();\n      hideSub.remove();\n    };\n  }, [visible]);\n\n  useEffect(() => {\n    if (visible) {"),
    ("      <KeyboardAvoidingView\n        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}\n        style={[styles.backdrop, { backgroundColor: themeColors.overlayBackdrop }]}\n      >", "      <KeyboardAvoidingView\n        behavior={Platform.OS === 'ios' ? 'padding' : undefined}\n        style={[\n          styles.backdrop,\n          {\n            backgroundColor: themeColors.overlayBackdrop,\n            paddingBottom: Platform.OS === 'android' ? androidKbHeight : 0,\n          },\n        ]}\n      >"),
])
nm_p = Path("packages/ui/src/NoteModal.tsx")
nm = nm_p.read_text()
for pat, rep in [
    (r"(closeBtn:\s*\{[^}]*?)width:\s*40,\s*height:\s*40,", r"\1width: 44,\n    height: 44,"),
    (r"(colorPill:\s*\{[^}]*?)minHeight:\s*34,", r"\1minHeight: 40,"),
    (r"(tagPill:\s*\{[^}]*?)minHeight:\s*32,", r"\1minHeight: 38,"),
    (r"(deleteBtn:\s*\{[^}]*?)minHeight:\s*38,", r"\1minHeight: 44,"),
    (r"(saveBtn:\s*\{[^}]*?)minHeight:\s*40,", r"\1minHeight: 44,"),
]:
    nm, n = re.subn(pat, rep, nm)
    assert n > 0
nm_p.write_text(nm)

replace_exact("packages/ui/src/BookDrawerModal.tsx", [
    ("import {\n  KeyboardAvoidingView,", "import {\n  Keyboard,\n  KeyboardAvoidingView,"),
    ("  const [tocQuery, setTocQuery] = useState('');", "  const [tocQuery, setTocQuery] = useState('');\n  const [androidKbHeight, setAndroidKbHeight] = useState(0);"),
    ("  const listBottomPad = spacing.xxl + Math.max(0, bottomInset);", "  useEffect(() => {\n    if (!visible || Platform.OS !== 'android') {\n      setAndroidKbHeight(0);\n      return;\n    }\n    const showSub = Keyboard.addListener('keyboardDidShow', (e) => {\n      setAndroidKbHeight(Math.round(e.endCoordinates?.height ?? 0));\n    });\n    const hideSub = Keyboard.addListener('keyboardDidHide', () => {\n      setAndroidKbHeight(0);\n    });\n    return () => {\n      showSub.remove();\n      hideSub.remove();\n    };\n  }, [visible]);\n\n  const listBottomPad = spacing.xxl + Math.max(0, bottomInset);"),
    ("      <KeyboardAvoidingView\n        behavior={Platform.OS === 'ios' ? 'padding' : undefined}\n        style={[styles.backdrop, { backgroundColor: themeColors.overlayBackdrop }]}\n      >", "      <KeyboardAvoidingView\n        behavior={Platform.OS === 'ios' ? 'padding' : undefined}\n        style={[\n          styles.backdrop,\n          {\n            backgroundColor: themeColors.overlayBackdrop,\n            paddingBottom: Platform.OS === 'android' ? androidKbHeight : 0,\n          },\n        ]}\n      >"),
])
bd_p = Path("packages/ui/src/BookDrawerModal.tsx")
bd = bd_p.read_text()
for pat, rep in [
    (r"(closeBtn:\s*\{[^}]*?)width:\s*40,\s*height:\s*40,", r"\1width: 44,\n    height: 44,"),
    (r"(accordionBtn:\s*\{[^}]*?)width:\s*34,\s*height:\s*34,", r"\1width: 42,\n    height: 42,"),
    (r"(filterChip:\s*\{[^}]*?)minHeight:\s*34,", r"\1minHeight: 40,"),
    (r"(removeBmBtn:\s*\{[^}]*?)width:\s*38,\s*height:\s*38,", r"\1width: 44,\n    height: 44,"),
]:
    bd, n = re.subn(pat, rep, bd)
    assert n > 0
bd_p.write_text(bd)

for fname, pairs in [
    ("packages/ui/src/FloatingHighlightToolbar.tsx", [(r"(iconBtn:\s*\{[^}]*?)width:\s*32,\s*height:\s*32,", r"\1width: 42,\n    height: 42,")]),
    ("packages/ui/src/SelectionActionBar.tsx", [
        (r"(dismissBtn:\s*\{[^}]*?)width:\s*36,\s*height:\s*36,", r"\1width: 44,\n    height: 44,"),
        (r"(rangeChip:\s*\{[^}]*?)minHeight:\s*34,", r"\1minHeight: 42,"),
        (r"(styleToggle:\s*\{[^}]*?)minHeight:\s*36,", r"\1minHeight: 42,"),
        (r"(actionBtn:\s*\{[^}]*?)minHeight:\s*36,", r"\1minHeight: 42,"),
    ]),
    ("packages/ui/src/PassageCard.tsx", [(r"(actionBtn:\s*\{[^}]*?)minHeight:\s*32,", r"\1minHeight: 40,")]),
]:
    fp = Path(fname)
    txt = fp.read_text()
    for pat, rep in pairs:
        txt, n = re.subn(pat, rep, txt)
        assert n > 0
    fp.write_text(txt)

# 10. Contract verification scripts
replace_exact("scripts/verify-multiple-journals.mjs", [(
"""  // ── 6. JournalScreen tap-to-type wiring (FlashList types + focus retry) ────
  const journalScreenSrc = fs.readFileSync(
    'apps/mobile/src/screens/JournalScreen.tsx',
    'utf8'
  );
  assert.ok(
    journalScreenSrc.includes('getItemType'),
    'JournalScreen FlashList must declare getItemType so recycled cells stay homogeneous'
  );
  assert.ok(
    journalScreenSrc.includes("'date_divider'") &&
      journalScreenSrc.includes("'verse_day'") &&
      journalScreenSrc.includes("return 'media'") &&
      journalScreenSrc.includes("'text_active'") &&
      journalScreenSrc.includes("'text_static'"),
    'getItemType must distinguish date_divider, verse_day, media, static text and the active text segment'
  );
  assert.ok(
    journalScreenSrc.includes('requestAnimationFrame(tryFocus)'),
    'ActiveSegmentInput must retry focus on an animation frame (a single mount-only focus() is dropped when the recycled Android view is not ready)'
  );
  assert.ok(
    journalScreenSrc.includes('hasFocusedRef'),
    'ActiveSegmentInput focus retries must stop once onFocus confirms the input took focus'
  );
  assert.ok(
    journalScreenSrc.includes('handleEmptyAreaPress'),
    'JournalScreen must wire the empty-area tap target below the last segment (handleEmptyAreaPress)'
  );
  assert.ok(
    focusSrc.includes('focusNonce: state.focusNonce + 1') &&
      journalScreenSrc.includes('focusNonce'),
    'focusManager and JournalScreen must bump and observe focusNonce so repeat taps re-open a dismissed keyboard'
  );
  assert.ok(
    journalScreenSrc.includes('keyboardShouldPersistTaps="handled"'),
    'JournalScreen FlashList must set keyboardShouldPersistTaps="handled" so controls fire on first tap'
  );
  assert.ok(
    journalScreenSrc.includes('onSelectionChange'),
    'ActiveSegmentInput must track selection changes so Backspace only merges at offset 0'
  );
  assert.ok(
    journalScreenSrc.includes('footerMinHeight'),
    'JournalScreen must compute a dynamic footerMinHeight so the tap-to-write area fills the viewport'
  );""",
"""  // ── 6. JournalScreen ground-up text entry & caret-tracking wiring ─────────
  const journalScreenSrc = fs.readFileSync(
    'apps/mobile/src/screens/JournalScreen.tsx',
    'utf8'
  );
  const textBlockSrc = fs.readFileSync(
    'apps/mobile/src/components/JournalTextBlock.tsx',
    'utf8'
  );
  assert.ok(
    journalScreenSrc.includes('<ScrollView') &&
      journalScreenSrc.includes('<JournalTextBlock') &&
      !journalScreenSrc.includes('FlashList'),
    'JournalScreen must host live text editing in ScrollView + JournalTextBlock instead of recycled FlashList cells'
  );
  assert.ok(
    textBlockSrc.includes('defaultValue={localTextRef.current}') &&
      !textBlockSrc.includes('value={segment.text'),
    'JournalTextBlock must use uncontrolled defaultValue so Enter and typing never round-trip or flicker'
  );
  assert.ok(
    journalScreenSrc.includes('paddingBottom: keyboardHeight > 0 ? keyboardHeight : 0') &&
      journalScreenSrc.includes('ensureCaretVisible'),
    'JournalScreen must apply keyboardHeight padding on Android+iOS and auto-scroll the active caret into view'
  );
  assert.ok(
    journalScreenSrc.includes('flushAllDrafts'),
    'JournalScreen must flush buffered text drafts before backgrounding, switching journals, or entering selection mode'
  );
  assert.ok(
    journalScreenSrc.includes('handleEmptyAreaPress'),
    'JournalScreen must wire the empty-area tap target below the last segment (handleEmptyAreaPress)'
  );
  assert.ok(
    journalScreenSrc.includes('keyboardShouldPersistTaps="handled"'),
    'JournalScreen ScrollView must set keyboardShouldPersistTaps="handled" so controls fire on first tap'
  );
  assert.ok(
    textBlockSrc.includes('onSelectionChange') &&
      textBlockSrc.includes('onBackspaceAtStart'),
    'JournalTextBlock must track selection changes so Backspace only merges at offset 0'
  );
  assert.ok(
    journalScreenSrc.includes('footerMinHeight'),
    'JournalScreen must compute a dynamic footerMinHeight so the tap-to-write area fills the viewport'
  );"""
)])

replace_exact("scripts/verify-quiet-binder.mjs", [(
"""    assert.ok(
      journalScreenSrc.includes('extraData={listExtraData}') &&
        journalScreenSrc.includes('const listExtraData = useMemo('),
      'JournalScreen.tsx must memoize FlashList extraData with useMemo'
    );""",
"""    assert.ok(
      journalScreenSrc.includes('new WeakMap<ThemeColors') &&
        journalScreenSrc.includes('<JournalTextBlock') &&
        journalScreenSrc.includes('useKeyboardHeight'),
      'JournalScreen.tsx must cache styles with WeakMap and use JournalTextBlock + useKeyboardHeight'
    );"""
)])

print("All edits applied cleanly!")
