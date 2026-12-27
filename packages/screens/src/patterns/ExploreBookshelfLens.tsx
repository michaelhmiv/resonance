/**
 * ExploreBookshelfLens — the Living Concordance Study Bookshelf.
 *
 * Every book on the shelf — all 66 books of Scripture and every installed
 * Voice work — is a live door into deeper reading. A single gentle "Group"
 * check toggle switches between:
 *   - Grouped: canonical/era omnibus volumes standing on wooden shelves
 *     (Law, History, Wisdom, Prophets, Gospels, Epistles, Revelation;
 *      Fathers, Medieval, Reform, Devotional) that open into their individual
 *     books right beneath the shelf when tapped.
 *   - Ungrouped: the full open study bookcase (OT, NT, Installed Literature A–Z).
 *
 * All books on a shelf share uniform height and symmetric 3-zone clothbound
 * styling, with dynamic spine font scaling so longer names never clip.
 * Tapping any book lists its traces & bridges cleanly below the shelves.
 */

import { useState, useEffect, useCallback, useMemo, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  SCRIPTURE_SHELF_GROUPS,
  LITERATURE_SHELF_GROUPS,
  fitSpineFontSize,
  parseVerseRefParts,
  type BookBridgeResult,
  type BookshelfClothState,
  type BookshelfSummary,
  type BookshelfVolume,
  type PatternTimeframe,
} from '@resonance/core';
import {
  fontFamilies,
  useTheme,
  webFontWeight,
  type ThemeColors,
} from '@resonance/theme';

const EMPTY_VOLUMES: BookshelfVolume[] = [];

interface ExploreBookshelfLensProps {
  bookshelf: BookshelfSummary | undefined;
  timeframe: PatternTimeframe;
  onLoadBookBridges: (
    kind: 'bible' | 'voice',
    id: string,
    bookId?: string,
  ) => Promise<BookBridgeResult | null>;
  onNavigateToBook?: (bookId: string, chapter?: number, verse?: number) => void;
}

interface SelectedVolume {
  kind: 'bible' | 'voice';
  id: string;
  bookId: string;
  title: string;
  subtitle: string;
}

type ClothStyleMap = Record<
  BookshelfClothState,
  { bg: string; border: string; text: string; line: string; star: string }
>;

const LIGHT_CLOTH_STYLES: ClothStyleMap = {
  unread: {
    bg: '#f4efe5',
    border: '#d6cbb8',
    text: '#5e554a',
    line: 'rgba(58, 44, 28, 0.14)',
    star: '#8c6419',
  },
  echo: {
    bg: '#f4e2bc',
    border: '#c49a4c',
    text: '#463315',
    line: 'rgba(70, 51, 21, 0.16)',
    star: '#8c6419',
  },
  read: {
    bg: '#a3b59b',
    border: '#718769',
    text: '#1f2b1b',
    line: 'rgba(31, 43, 27, 0.16)',
    star: '#5a4314',
  },
  walnut: {
    bg: '#7b6247',
    border: '#523f2b',
    text: '#faf6ee',
    line: 'rgba(250, 244, 232, 0.24)',
    star: '#f8e1a6',
  },
};

const DARK_CLOTH_STYLES: ClothStyleMap = {
  unread: {
    bg: '#2f2a24',
    border: '#4a4238',
    text: '#d7cfc3',
    line: 'rgba(237, 231, 220, 0.14)',
    star: '#dfb973',
  },
  echo: {
    bg: '#4b3c22',
    border: '#9c7b3e',
    text: '#f5dfb0',
    line: 'rgba(245, 223, 176, 0.18)',
    star: '#f5d484',
  },
  read: {
    bg: '#324230',
    border: '#5a7356',
    text: '#d4e4ce',
    line: 'rgba(212, 228, 206, 0.16)',
    star: '#e7c87d',
  },
  walnut: {
    bg: '#6d553d',
    border: '#9a7c5e',
    text: '#faf6ee',
    line: 'rgba(250, 244, 232, 0.24)',
    star: '#f8e1a6',
  },
};

function chunk<T>(arr: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function aggregateVolumes(volumes: BookshelfVolume[]): {
  readCount: number;
  highlightCount: number;
  noteCount: number;
  bookmarkCount: number;
  echoCount: number;
  clothState: BookshelfClothState;
} {
  let readCount = 0;
  let highlightCount = 0;
  let noteCount = 0;
  let bookmarkCount = 0;
  let echoCount = 0;
  for (const v of volumes) {
    readCount += v.readCount;
    highlightCount += v.highlightCount;
    noteCount += v.noteCount;
    bookmarkCount += v.bookmarkCount;
    echoCount += v.echoCount;
  }
  const visited = readCount + highlightCount + noteCount + bookmarkCount > 0;
  const clothState: BookshelfClothState =
    visited && echoCount >= 2
      ? 'walnut'
      : visited
        ? 'read'
        : echoCount > 0
          ? 'echo'
          : 'unread';
  return { readCount, highlightCount, noteCount, bookmarkCount, echoCount, clothState };
}

export function ExploreBookshelfLens({
  bookshelf,
  timeframe,
  onLoadBookBridges,
  onNavigateToBook,
}: ExploreBookshelfLensProps): ReactNode {
  const { colors, isDark } = useTheme();
  const styles = useMemo(() => createStyles(colors, isDark), [colors, isDark]);
  const clothStyles = isDark ? DARK_CLOTH_STYLES : LIGHT_CLOTH_STYLES;

  const [grouped, setGrouped] = useState(true);
  const [openScriptureGroup, setOpenScriptureGroup] = useState<string | null>(null);
  const [openLitGroup, setOpenLitGroup] = useState<string | null>(null);
  const [selected, setSelected] = useState<SelectedVolume | null>(null);
  const [bridge, setBridge] = useState<BookBridgeResult | null>(null);
  const [loadingBridge, setLoadingBridge] = useState(false);

  const scriptureList = bookshelf?.scripture ?? EMPTY_VOLUMES;
  const literatureList = bookshelf?.literature ?? EMPTY_VOLUMES;

  const scriptureByName = useMemo(() => {
    const map = new Map<string, BookshelfVolume>();
    for (const v of scriptureList) map.set(v.id, v);
    return map;
  }, [scriptureList]);

  const otVolumes = useMemo(
    () => scriptureList.filter((v) => v.testament === 'OT'),
    [scriptureList],
  );
  const ntVolumes = useMemo(
    () => scriptureList.filter((v) => v.testament === 'NT'),
    [scriptureList],
  );

  const litByGroup = useMemo(() => {
    const map = new Map<string, BookshelfVolume[]>();
    for (const g of LITERATURE_SHELF_GROUPS) map.set(g.id, []);
    for (const v of literatureList) {
      const list = map.get(v.groupId) ?? [];
      list.push(v);
      map.set(v.groupId, list);
    }
    return map;
  }, [literatureList]);

  const activeLitGroups = useMemo(
    () => LITERATURE_SHELF_GROUPS.filter((g) => (litByGroup.get(g.id)?.length ?? 0) > 0),
    [litByGroup],
  );

  // Auto-select the strongest echoing unread (or active) book on first load so the bridge area feels alive
  useEffect(() => {
    if (selected || scriptureList.length === 0) return;
    const callingUnread = scriptureList.find((v) => v.clothState === 'echo');
    const active = scriptureList.find((v) => v.clothState === 'walnut' || v.clothState === 'read');
    const pick = callingUnread ?? active ?? scriptureList.find((v) => v.id === 'Psalms') ?? scriptureList[0];
    if (pick) {
      setSelected({
        kind: pick.kind,
        id: pick.id,
        bookId: pick.bookId,
        title: pick.title,
        subtitle: pick.subtitle,
      });
      setOpenScriptureGroup(pick.groupId);
    }
  }, [scriptureList, selected]);

  // Fetch live book bridges whenever selection or timeframe changes
  useEffect(() => {
    if (!selected) {
      setBridge(null);
      return;
    }
    let cancelled = false;
    setLoadingBridge(true);
    void onLoadBookBridges(selected.kind, selected.id, selected.bookId)
      .then((res) => {
        if (!cancelled) setBridge(res);
      })
      .catch(() => {
        if (!cancelled) setBridge(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingBridge(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selected, timeframe, onLoadBookBridges]);

  const handleSelectVolume = useCallback((v: BookshelfVolume) => {
    setSelected({
      kind: v.kind,
      id: v.id,
      bookId: v.bookId,
      title: v.title,
      subtitle: v.subtitle,
    });
  }, []);

  const handleJump = useCallback(
    (bookId: string, ref?: string, chapter?: number | null, verse?: number | null) => {
      if (!onNavigateToBook) return;
      if (chapter != null) {
        onNavigateToBook(bookId, chapter, verse ?? undefined);
        return;
      }
      const parsed = parseVerseRefParts(ref);
      onNavigateToBook(bookId, parsed.chapter ?? undefined, parsed.verse ?? undefined);
    },
    [onNavigateToBook],
  );

  const openSGroupMeta = SCRIPTURE_SHELF_GROUPS.find((g) => g.id === openScriptureGroup) ?? null;
  const openSGroupVolumes = useMemo(() => {
    if (!openSGroupMeta) return [];
    return openSGroupMeta.books
      .map((name) => scriptureByName.get(name))
      .filter((v): v is BookshelfVolume => Boolean(v));
  }, [openSGroupMeta, scriptureByName]);

  const openLGroupMeta = LITERATURE_SHELF_GROUPS.find((g) => g.id === openLitGroup) ?? null;
  const openLGroupVolumes = openLGroupMeta ? litByGroup.get(openLGroupMeta.id) ?? [] : [];

  return (
    <View style={styles.root}>
      {/* Top Bar: gentle prompt + single Group check button */}
      <View style={styles.topBar}>
        <Text style={styles.subtitleText}>
          {grouped
            ? 'Tap a volume to open its books'
            : 'Every volume is tappable — read or unread'}
        </Text>
        <Pressable
          onPress={() => setGrouped((prev) => !prev)}
          style={({ pressed }) => [
            styles.groupToggle,
            grouped && styles.groupToggleActive,
            pressed && styles.pressed,
          ]}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: grouped }}
          accessibilityLabel="Group books by category"
        >
          <View style={[styles.checkBox, grouped && styles.checkBoxChecked]}>
            {grouped ? <Text style={styles.checkMark}>✓</Text> : null}
          </View>
          <Text style={[styles.groupToggleText, grouped && styles.groupToggleTextActive]}>
            Group
          </Text>
        </Pressable>
      </View>

      {/* Bookcase */}
      {grouped ? (
        <View style={styles.bookcaseFrame}>
          {/* Shelf 1: Scripture Category Volumes */}
          <View style={styles.shelfHeader}>
            <Text style={styles.shelfLabel}>Scripture</Text>
            <Text style={styles.shelfMeta}>66 books · 7 sections</Text>
          </View>
          <View style={styles.shelfBayCentered}>
            {SCRIPTURE_SHELF_GROUPS.map((grp) => {
              const vols = grp.books
                .map((n) => scriptureByName.get(n))
                .filter((v): v is BookshelfVolume => Boolean(v));
              const agg = aggregateVolumes(vols);
              const isOpen = openScriptureGroup === grp.id;
              return (
                <BookVolume
                  key={grp.id}
                  label={grp.label}
                  clothState={agg.clothState}
                  clothStyles={clothStyles}
                  activeBorderColor={colors.textPrimary}
                  styles={styles}
                  hasEcho={agg.echoCount > 0}
                  hasHighlight={agg.highlightCount > 0}
                  hasNote={false}
                  countLabel={String(grp.books.length)}
                  heightPx={118}
                  baseFontSize={13}
                  flexWidth
                  maxWidth={46}
                  active={isOpen}
                  onPress={() => {
                    const next = isOpen ? null : grp.id;
                    setOpenScriptureGroup(next);
                    if (next) setOpenLitGroup(null);
                  }}
                />
              );
            })}
          </View>
          <View style={styles.shelfWood} />

          {/* Expanded Scripture Category Books */}
          {openSGroupMeta && openSGroupVolumes.length > 0 ? (
            <View style={styles.drawerShelf}>
              <View style={styles.drawerHeader}>
                <Text style={styles.drawerTitle}>
                  {openSGroupMeta.label}{' '}
                  <Text style={styles.drawerCount}>{openSGroupVolumes.length} books</Text>
                </Text>
                <Pressable
                  onPress={() => setOpenScriptureGroup(null)}
                  hitSlop={8}
                  style={({ pressed }) => [styles.closeLinkBtn, pressed && styles.pressed]}
                  accessibilityRole="button"
                >
                  <Text style={styles.closeLink}>Close</Text>
                </Pressable>
              </View>
              {chunk(openSGroupVolumes, 7).map((row, rowIdx) => (
                <View key={rowIdx}>
                  <View style={styles.shelfBayLeft}>
                    {row.map((vol) => (
                      <BookVolume
                        key={vol.id}
                        label={vol.spineLabel}
                        clothState={vol.clothState}
                        clothStyles={clothStyles}
                        activeBorderColor={colors.textPrimary}
                        styles={styles}
                        hasEcho={vol.echoCount > 0}
                        hasHighlight={vol.highlightCount > 0}
                        hasNote={vol.noteCount > 0}
                        heightPx={76}
                        baseFontSize={11.5}
                        flexWidth
                        maxWidth={36}
                        active={selected?.kind === 'bible' && selected?.id === vol.id}
                        onPress={() => handleSelectVolume(vol)}
                      />
                    ))}
                  </View>
                  <View style={[styles.shelfWood, styles.shelfWoodTight]} />
                </View>
              ))}
            </View>
          ) : null}

          {/* Shelf 2: Installed Literature Era Volumes */}
          <View style={[styles.shelfHeader, { marginTop: 4 }]}>
            <Text style={styles.shelfLabel}>Installed Literature</Text>
            <Text style={styles.shelfMeta}>
              {literatureList.length > 0
                ? `${literatureList.length} ${literatureList.length === 1 ? 'author' : 'authors'}`
                : 'No books enabled'}
            </Text>
          </View>
          {activeLitGroups.length > 0 ? (
            <>
              <View style={styles.shelfBayCentered}>
                {activeLitGroups.map((grp) => {
                  const vols = litByGroup.get(grp.id) ?? [];
                  const agg = aggregateVolumes(vols);
                  const isOpen = openLitGroup === grp.id;
                  return (
                    <BookVolume
                      key={grp.id}
                      label={grp.label}
                      clothState={agg.clothState}
                      clothStyles={clothStyles}
                      activeBorderColor={colors.textPrimary}
                      styles={styles}
                      hasEcho={agg.echoCount > 0}
                      hasHighlight={agg.highlightCount > 0}
                      hasNote={false}
                      countLabel={String(vols.length)}
                      heightPx={118}
                      baseFontSize={13.5}
                      flexWidth
                      maxWidth={68}
                      active={isOpen}
                      onPress={() => {
                        const next = isOpen ? null : grp.id;
                        setOpenLitGroup(next);
                        if (next) setOpenScriptureGroup(null);
                      }}
                    />
                  );
                })}
              </View>
              <View style={styles.shelfWood} />

              {openLGroupMeta && openLGroupVolumes.length > 0 ? (
                <View style={styles.drawerShelf}>
                  <View style={styles.drawerHeader}>
                    <Text style={styles.drawerTitle}>
                      {openLGroupMeta.fullLabel}{' '}
                      <Text style={styles.drawerCount}>A–Z</Text>
                    </Text>
                    <Pressable
                      onPress={() => setOpenLitGroup(null)}
                      hitSlop={8}
                      style={({ pressed }) => [styles.closeLinkBtn, pressed && styles.pressed]}
                      accessibilityRole="button"
                    >
                      <Text style={styles.closeLink}>Close</Text>
                    </Pressable>
                  </View>
                  {chunk(openLGroupVolumes, 7).map((row, rowIdx) => (
                    <View key={rowIdx}>
                      <View style={styles.shelfBayLeft}>
                        {row.map((vol) => (
                          <BookVolume
                            key={vol.id}
                            label={vol.spineLabel}
                            clothState={vol.clothState}
                            clothStyles={clothStyles}
                            activeBorderColor={colors.textPrimary}
                            styles={styles}
                            hasEcho={vol.echoCount > 0}
                            hasHighlight={vol.highlightCount > 0}
                            hasNote={vol.noteCount > 0}
                            heightPx={98}
                            baseFontSize={11.5}
                            flexWidth
                            maxWidth={38}
                            active={selected?.kind === 'voice' && selected?.id === vol.id}
                            onPress={() => handleSelectVolume(vol)}
                          />
                        ))}
                      </View>
                      <View style={[styles.shelfWood, styles.shelfWoodTight]} />
                    </View>
                  ))}
                </View>
              ) : null}
            </>
          ) : (
            <View style={styles.emptyShelfNote}>
              <Text style={styles.emptyShelfText}>
                Enable books in the Word library to shelve Christian voices alongside Scripture.
              </Text>
            </View>
          )}
        </View>
      ) : (
        /* Ungrouped Open Bookcase */
        <View style={styles.ungroupedWrap}>
          <View style={styles.bookcaseFrame}>
            <View style={styles.shelfHeader}>
              <Text style={styles.shelfLabel}>Old Testament</Text>
              <Text style={styles.shelfMeta}>{otVolumes.length} books</Text>
            </View>
            {chunk(otVolumes, 10).map((row, idx) => (
              <View key={`ot-${idx}`}>
                <View style={styles.shelfBayLeftTight}>
                  {row.map((vol) => (
                    <BookVolume
                      key={vol.id}
                      label={vol.spineLabel}
                      clothState={vol.clothState}
                      clothStyles={clothStyles}
                      activeBorderColor={colors.textPrimary}
                      styles={styles}
                      hasEcho={vol.echoCount > 0}
                      hasHighlight={vol.highlightCount > 0}
                      hasNote={vol.noteCount > 0}
                      heightPx={72}
                      baseFontSize={11}
                      flexWidth
                      maxWidth={34}
                      active={selected?.kind === 'bible' && selected?.id === vol.id}
                      onPress={() => handleSelectVolume(vol)}
                    />
                  ))}
                </View>
                <View style={styles.shelfWood} />
              </View>
            ))}
          </View>

          <View style={styles.bookcaseFrame}>
            <View style={styles.shelfHeader}>
              <Text style={styles.shelfLabel}>New Testament</Text>
              <Text style={styles.shelfMeta}>{ntVolumes.length} books</Text>
            </View>
            {chunk(ntVolumes, 10).map((row, idx) => (
              <View key={`nt-${idx}`}>
                <View style={styles.shelfBayLeftTight}>
                  {row.map((vol) => (
                    <BookVolume
                      key={vol.id}
                      label={vol.spineLabel}
                      clothState={vol.clothState}
                      clothStyles={clothStyles}
                      activeBorderColor={colors.textPrimary}
                      styles={styles}
                      hasEcho={vol.echoCount > 0}
                      hasHighlight={vol.highlightCount > 0}
                      hasNote={vol.noteCount > 0}
                      heightPx={72}
                      baseFontSize={11}
                      flexWidth
                      maxWidth={34}
                      active={selected?.kind === 'bible' && selected?.id === vol.id}
                      onPress={() => handleSelectVolume(vol)}
                    />
                  ))}
                </View>
                <View style={styles.shelfWood} />
              </View>
            ))}
          </View>

          {literatureList.length > 0 ? (
            <View style={styles.bookcaseFrame}>
              <View style={styles.shelfHeader}>
                <Text style={styles.shelfLabel}>Installed Literature · A–Z</Text>
                <Text style={styles.shelfMeta}>{literatureList.length} authors</Text>
              </View>
              {chunk(literatureList, 9).map((row, idx) => (
                <View key={`lit-${idx}`}>
                  <View style={styles.shelfBayLeftTight}>
                    {row.map((vol) => (
                      <BookVolume
                        key={vol.id}
                        label={vol.spineLabel}
                        clothState={vol.clothState}
                        clothStyles={clothStyles}
                        activeBorderColor={colors.textPrimary}
                        styles={styles}
                        hasEcho={vol.echoCount > 0}
                        hasHighlight={vol.highlightCount > 0}
                        hasNote={vol.noteCount > 0}
                        heightPx={98}
                        baseFontSize={11}
                        flexWidth
                        maxWidth={38}
                        active={selected?.kind === 'voice' && selected?.id === vol.id}
                        onPress={() => handleSelectVolume(vol)}
                      />
                    ))}
                  </View>
                  <View style={styles.shelfWood} />
                </View>
              ))}
            </View>
          ) : null}
        </View>
      )}

      {/* Selected Book Details & Bridges listed cleanly below the shelves */}
      {selected ? (
        <View style={styles.bridgeCard}>
          <View style={styles.bridgeHeader}>
            <View style={styles.bridgeTitleWrap}>
              <View style={styles.bridgeTitleRow}>
                <Text style={styles.bridgeTitle}>{selected.title}</Text>
                <BridgeStatusBadges bridge={bridge} isDark={isDark} styles={styles} />
              </View>
              <Text style={styles.bridgeSubtitle} numberOfLines={1}>
                {selected.subtitle}
              </Text>
            </View>
            {onNavigateToBook ? (
              <Pressable
                onPress={() => handleJump(bridge?.bookId ?? selected.bookId, selected.title)}
                hitSlop={8}
                style={({ pressed }) => [styles.openLinkBtn, pressed && styles.pressed]}
                accessibilityRole="button"
              >
                <Text style={styles.openLink}>Open →</Text>
              </Pressable>
            ) : null}
          </View>

          <Text style={styles.bridgeSectionLabel}>
            {bridge?.visited
              ? `Your traces & echoes in ${selected.title}`
              : `Ways into ${selected.title} from your recent life`}
          </Text>

          {loadingBridge ? (
            <View style={styles.bridgeLoading}>
              <ActivityIndicator size="small" color={colors.accent} />
            </View>
          ) : bridge && bridge.items.length > 0 ? (
            <View style={styles.bridgeList}>
              {bridge.items.map((item) => (
                <Pressable
                  key={item.id}
                  onPress={() =>
                    handleJump(item.bookId ?? bridge.bookId, item.ref, item.chapter, item.verse)
                  }
                  disabled={!onNavigateToBook}
                  style={({ pressed }) => [
                    styles.bridgeRow,
                    onNavigateToBook && pressed && styles.pressed,
                  ]}
                  accessibilityRole={onNavigateToBook ? 'button' : 'text'}
                >
                  <View style={styles.bridgeRowLeft}>
                    <View style={styles.bridgeRefRow}>
                      <Text style={styles.bridgeRef} numberOfLines={1}>{item.ref}</Text>
                      {onNavigateToBook ? (
                        <Text style={styles.bridgeChevron}>→</Text>
                      ) : null}
                    </View>
                    <Text style={styles.bridgeQuote} numberOfLines={3}>
                      “{item.quote}”
                    </Text>
                  </View>
                  <View style={styles.bridgeRowRight}>
                    <Text style={styles.bridgeVia}>{item.viaLabel}</Text>
                    <Text style={styles.bridgeLinkText} numberOfLines={3}>
                      {item.linkText}
                    </Text>
                  </View>
                </Pressable>
              ))}
            </View>
          ) : (
            <Text style={styles.emptyBridgeText}>
              Tap Open to step into {selected.title}. As you write and highlight, Resonance will
              surface passages from {selected.title} that sit near your life.
            </Text>
          )}
        </View>
      ) : null}
    </View>
  );
}

function BridgeStatusBadges({
  bridge,
  isDark,
  styles,
}: {
  bridge: BookBridgeResult | null;
  isDark: boolean;
  styles: ReturnType<typeof createStyles>;
}): ReactNode {
  if (!bridge) return null;
  const chips: Array<{ text: string; bg: string; fg: string; border: string }> = [];
  if (bridge.counts.read > 0) {
    chips.push(
      isDark
        ? { text: `${bridge.counts.read} read`, bg: '#223124', fg: '#a5cca2', border: '#38513a' }
        : { text: `${bridge.counts.read} read`, bg: '#eef3ec', fg: '#445c41', border: '#d1decb' },
    );
  }
  if (bridge.counts.highlights > 0) {
    chips.push(
      isDark
        ? { text: `${bridge.counts.highlights} highlighted`, bg: '#362a1d', fg: '#e5bc82', border: '#57432c' }
        : { text: `${bridge.counts.highlights} highlighted`, bg: '#fbf1e4', fg: '#8b5a22', border: '#ebd4b5' },
    );
  }
  if (bridge.counts.notes > 0) {
    chips.push(
      isDark
        ? {
            text: `${bridge.counts.notes} ${bridge.counts.notes === 1 ? 'note' : 'notes'}`,
            bg: '#2b2738',
            fg: '#bdb4dc',
            border: '#443e59',
          }
        : {
            text: `${bridge.counts.notes} ${bridge.counts.notes === 1 ? 'note' : 'notes'}`,
            bg: '#f1eff8',
            fg: '#5c5085',
            border: '#dad4ec',
          },
    );
  }
  if (chips.length === 0) {
    chips.push(
      isDark
        ? { text: 'Not read yet', bg: '#31291d', fg: '#d9bc86', border: '#4e412c' }
        : { text: 'Not read yet', bg: '#f8edd5', fg: '#7a5d29', border: '#e6cfa0' },
    );
  }

  return (
    <>
      {chips.map((c) => (
        <View
          key={c.text}
          style={[styles.badge, { backgroundColor: c.bg, borderColor: c.border }]}
        >
          <Text style={[styles.badgeText, { color: c.fg }]}>{c.text}</Text>
        </View>
      ))}
    </>
  );
}

// ── Fine-Press Symmetric 3-Zone Upright Book Volume ──────────────────────────

function BookVolume({
  label,
  clothState,
  clothStyles,
  activeBorderColor,
  styles,
  hasEcho,
  hasHighlight,
  hasNote,
  countLabel,
  heightPx,
  baseFontSize,
  fixedWidth,
  flexWidth,
  maxWidth,
  active,
  onPress,
}: {
  label: string;
  clothState: BookshelfClothState;
  clothStyles: ClothStyleMap;
  activeBorderColor: string;
  styles: ReturnType<typeof createStyles>;
  hasEcho: boolean;
  hasHighlight: boolean;
  hasNote: boolean;
  countLabel?: string;
  heightPx: number;
  baseFontSize: number;
  fixedWidth?: number;
  flexWidth?: boolean;
  maxWidth?: number;
  active: boolean;
  onPress: () => void;
}): ReactNode {
  const palette = clothStyles[clothState];
  const fittedSize = fitSpineFontSize(label, heightPx, baseFontSize);
  const bodySpan = Math.max(24, heightPx - 35);

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      accessibilityLabel={label}
      style={({ pressed }) => [
        styles.volumeWrap,
        fixedWidth != null ? { width: fixedWidth } : null,
        flexWidth ? { flex: 1, maxWidth } : null,
        active ? styles.volumeWrapActive : null,
        pressed && styles.pressed,
      ]}
    >
      {/* Centered silk bookmark ribbon peeking behind spine head */}
      {hasHighlight ? <View style={styles.bookmarkRibbon} /> : null}

      <View
        style={[
          styles.volumeSpine,
          {
            height: heightPx,
            backgroundColor: palette.bg,
            borderColor: active ? activeBorderColor : palette.border,
            borderWidth: active ? 1.5 : 1,
          },
        ]}
      >
        {/* Top Crest Zone */}
        <View style={[styles.volHead, { borderBottomColor: palette.line }]}>
          {hasEcho ? (
            <Text style={[styles.crestStar, { color: palette.star }]}>✦</Text>
          ) : null}
        </View>

        {/* Center Title Plate Zone (rotated -90deg, strictly centered on both axes) */}
        <View style={styles.volBody}>
          <View style={[styles.volLabelRotator, { width: bodySpan }]}>
            <Text
              numberOfLines={1}
              ellipsizeMode="tail"
              maxFontSizeMultiplier={1.15}
              style={[
                styles.volLabel,
                { fontSize: fittedSize, color: palette.text },
              ]}
            >
              {label}
            </Text>
          </View>
        </View>

        {/* Bottom Colophon Zone */}
        <View style={[styles.volFoot, { borderTopColor: palette.line }]}>
          {countLabel != null ? (
            <Text style={[styles.colophonNum, { color: palette.text }]}>{countLabel}</Text>
          ) : hasNote ? (
            <View style={styles.colophonNote} />
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}

const createStyles = (colors: ThemeColors, isDark: boolean) =>
  StyleSheet.create({
    pressed: {
      opacity: 0.65,
    },
    root: {
      gap: 12,
    },
    topBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
      paddingHorizontal: 2,
    },
    subtitleText: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.serifItalic,
      fontStyle: 'italic',
      fontSize: 15,
      color: colors.textSecondary,
    },
    groupToggle: {
      flexShrink: 0,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      minHeight: 34,
      paddingHorizontal: 11,
      paddingVertical: 5,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    groupToggleActive: {
      borderColor: colors.accent,
      backgroundColor: colors.accentSoft,
    },
    checkBox: {
      width: 15,
      height: 15,
      borderRadius: 4,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.background,
      alignItems: 'center',
      justifyContent: 'center',
    },
    checkBoxChecked: {
      borderColor: colors.accent,
      backgroundColor: colors.accent,
    },
    checkMark: {
      fontFamily: fontFamilies.sansSemibold,
      ...webFontWeight('700'),
      fontSize: 9.5,
      color: colors.surface,
      lineHeight: 11,
    },
    groupToggleText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 11.5,
      color: colors.textSecondary,
    },
    groupToggleTextActive: {
      fontFamily: fontFamilies.sansSemibold,
      ...webFontWeight('600'),
      color: colors.textPrimary,
    },
    bookcaseFrame: {
      backgroundColor: isDark ? '#1e1b17' : '#f3efe7',
      borderWidth: 1,
      borderColor: isDark ? '#352f27' : '#e2d9ca',
      borderRadius: 14,
      paddingTop: 12,
      paddingHorizontal: 10,
      paddingBottom: 6,
      gap: 4,
      overflow: 'hidden',
    },
    ungroupedWrap: {
      gap: 12,
    },
    shelfHeader: {
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      gap: 8,
      paddingHorizontal: 2,
    },
    shelfLabel: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.sansSemibold,
      ...webFontWeight('600'),
      fontSize: 10,
      letterSpacing: 0.8,
      textTransform: 'uppercase',
      color: colors.textSecondary,
    },
    shelfMeta: {
      flexShrink: 0,
      fontFamily: fontFamilies.sans,
      fontSize: 10,
      color: colors.textTertiary,
    },
    shelfBayCentered: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      justifyContent: 'center',
      gap: 4,
      paddingTop: 12,
      paddingHorizontal: 4,
    },
    shelfBayLeft: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      justifyContent: 'flex-start',
      gap: 4,
      paddingTop: 12,
      paddingHorizontal: 4,
    },
    shelfBayLeftTight: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      justifyContent: 'flex-start',
      gap: 3,
      paddingTop: 12,
      paddingHorizontal: 3,
    },
    shelfWood: {
      height: 8,
      borderRadius: 2,
      backgroundColor: isDark ? '#4a3c2d' : '#cbb89d',
      borderTopWidth: 1,
      borderTopColor: isDark ? '#5d4c3a' : '#e4d8c4',
      borderBottomWidth: 2,
      borderBottomColor: isDark ? '#34291e' : '#b59f82',
      marginBottom: 8,
    },
    shelfWoodTight: {
      marginBottom: 4,
    },
    drawerShelf: {
      backgroundColor: isDark ? 'rgba(33, 30, 26, 0.92)' : 'rgba(255, 252, 246, 0.82)',
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 10,
      padding: 8,
      marginBottom: 8,
      gap: 4,
      overflow: 'hidden',
    },
    drawerHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
      paddingHorizontal: 2,
    },
    drawerTitle: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.serifSemibold,
      ...webFontWeight('600'),
      fontSize: 16,
      color: colors.textPrimary,
    },
    drawerCount: {
      fontFamily: fontFamilies.sans,
      fontSize: 10,
      color: colors.textTertiary,
    },
    closeLinkBtn: {
      flexShrink: 0,
      minHeight: 32,
      justifyContent: 'center',
      paddingHorizontal: 6,
    },
    closeLink: {
      fontFamily: fontFamilies.sansMedium,
      ...webFontWeight('500'),
      fontSize: 11.5,
      color: colors.accent,
    },
    emptyShelfNote: {
      paddingVertical: 14,
      paddingHorizontal: 8,
    },
    emptyShelfText: {
      fontFamily: fontFamilies.serifItalic,
      fontStyle: 'italic',
      fontSize: 14.5,
      color: colors.textTertiary,
      textAlign: 'center',
    },
    // ── Fine-press spine ──────────────────────────────────────────
    volumeWrap: {
      alignItems: 'center',
      position: 'relative',
      paddingTop: 6,
    },
    volumeWrapActive: {
      transform: [{ translateY: -7 }],
      zIndex: 10,
    },
    bookmarkRibbon: {
      position: 'absolute',
      top: 0,
      width: 6,
      height: 8,
      backgroundColor: '#c48342',
      borderTopLeftRadius: 1.5,
      borderTopRightRadius: 1.5,
    },
    volumeSpine: {
      width: '100%',
      borderTopLeftRadius: 4,
      borderTopRightRadius: 4,
      borderBottomLeftRadius: 1,
      borderBottomRightRadius: 1,
      justifyContent: 'space-between',
      alignItems: 'center',
      overflow: 'hidden',
    },
    volHead: {
      width: '100%',
      height: 17,
      borderBottomWidth: 1,
      alignItems: 'center',
      justifyContent: 'center',
    },
    volBody: {
      flex: 1,
      width: '100%',
      alignItems: 'center',
      justifyContent: 'center',
      overflow: 'hidden',
    },
    volLabelRotator: {
      alignItems: 'center',
      justifyContent: 'center',
      transform: [{ rotate: '-90deg' }],
    },
    volLabel: {
      fontFamily: fontFamilies.serifSemibold,
      ...webFontWeight('600'),
      textAlign: 'center',
    },
    volFoot: {
      width: '100%',
      height: 16,
      borderTopWidth: 1,
      alignItems: 'center',
      justifyContent: 'center',
    },
    crestStar: {
      fontSize: 9,
      lineHeight: 11,
    },
    colophonNum: {
      fontFamily: fontFamilies.sans,
      fontSize: 9,
      opacity: 0.72,
    },
    colophonNote: {
      width: 5,
      height: 5,
      borderRadius: 2.5,
      backgroundColor: isDark ? '#a598d4' : '#6f629e',
    },
    // ── Selected Book Bridge Card below shelf ─────────────────────
    bridgeCard: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      padding: 15,
      gap: 10,
      overflow: 'hidden',
    },
    bridgeHeader: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      gap: 10,
    },
    bridgeTitleWrap: {
      flex: 1,
      minWidth: 0,
      gap: 3,
    },
    bridgeTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 6,
    },
    bridgeTitle: {
      flexShrink: 1,
      fontFamily: fontFamilies.serifSemibold,
      ...webFontWeight('600'),
      fontSize: 20,
      color: colors.textPrimary,
    },
    bridgeSubtitle: {
      fontFamily: fontFamilies.sans,
      fontSize: 11,
      color: colors.textTertiary,
    },
    openLinkBtn: {
      flexShrink: 0,
      minHeight: 34,
      justifyContent: 'center',
      paddingHorizontal: 4,
    },
    openLink: {
      fontFamily: fontFamilies.sansSemibold,
      ...webFontWeight('600'),
      fontSize: 12.5,
      color: colors.accent,
    },
    badge: {
      paddingHorizontal: 8,
      paddingVertical: 2,
      borderRadius: 999,
      borderWidth: 1,
    },
    badgeText: {
      fontFamily: fontFamilies.sansMedium,
      ...webFontWeight('500'),
      fontSize: 10,
    },
    bridgeSectionLabel: {
      fontFamily: fontFamilies.sansSemibold,
      ...webFontWeight('600'),
      fontSize: 10,
      letterSpacing: 0.7,
      textTransform: 'uppercase',
      color: colors.accent,
    },
    bridgeLoading: {
      paddingVertical: 14,
      alignItems: 'center',
    },
    bridgeList: {
      gap: 8,
    },
    bridgeRow: {
      flexDirection: 'row',
      gap: 10,
      padding: 11,
      borderRadius: 9,
      backgroundColor: colors.surfaceElevated,
      borderWidth: 1,
      borderColor: colors.border,
      overflow: 'hidden',
    },
    bridgeRowLeft: {
      flex: 7,
      minWidth: 0,
      gap: 3,
    },
    bridgeRefRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 4,
    },
    bridgeRef: {
      fontFamily: fontFamilies.sansSemibold,
      ...webFontWeight('600'),
      fontSize: 11.5,
      color: colors.textPrimary,
      flexShrink: 1,
    },
    bridgeChevron: {
      flexShrink: 0,
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 11,
      color: colors.accent,
    },
    bridgeQuote: {
      fontFamily: fontFamilies.serifItalic,
      fontStyle: 'italic',
      fontSize: 15,
      lineHeight: 20,
      color: colors.textPrimary,
    },
    bridgeRowRight: {
      flex: 5,
      minWidth: 0,
      paddingLeft: 10,
      borderLeftWidth: 1,
      borderLeftColor: colors.border,
      justifyContent: 'center',
      gap: 3,
    },
    bridgeVia: {
      fontFamily: fontFamilies.sansSemibold,
      ...webFontWeight('600'),
      fontSize: 9.5,
      letterSpacing: 0.5,
      textTransform: 'uppercase',
      color: colors.accent,
    },
    bridgeLinkText: {
      fontFamily: fontFamilies.sans,
      fontSize: 11,
      lineHeight: 15.5,
      color: colors.textSecondary,
    },
    emptyBridgeText: {
      fontFamily: fontFamilies.serifItalic,
      fontStyle: 'italic',
      fontSize: 15.5,
      lineHeight: 22,
      color: colors.textSecondary,
    },
  });
