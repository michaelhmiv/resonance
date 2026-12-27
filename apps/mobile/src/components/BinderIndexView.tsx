/**
 * BinderIndexView — calm Quiet Binder index upgraded for Wave 5:
 *   - Nested collapsible sections up to 3 levels (#56)
 *   - Sort selector: Recently Edited, Created Date, A–Z, Pinned First (#53)
 *   - Compact List vs. 2-column Grid preview cards (#54)
 *   - Swipe-to-act rows: right-swipe Pin, left-swipe Move & Soft-Delete (#20)
 *   - Batch multi-select for Pin, Section, Move, Duplicate, Export, Delete (#58)
 *   - Warm EmptyState with 1-tap primary action (#100)
 */

import { memo, useCallback, useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import {
  getSegmentPageId,
  isMediaSegment,
  isTextSegment,
  type Journal,
  type JournalPage,
  type JournalSection,
  type JournalSegment,
} from '@resonance/core';
import {
  FONT_SCALE_CAPS,
  fontFamilies,
  radii,
  spacing,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';
import { EmptyState, hapticSelection } from '@resonance/ui';
import {
  PREF_BINDER_SORT,
  PREF_BINDER_VIEW_MODE,
  getUiPref,
  setUiPref,
} from '../db/queries/uiPrefsQueries';
import { useIsFocused } from '@react-navigation/native';
import { SwipeableRow } from './SwipeableRow';

export type BinderSortMode = 'recent' | 'created' | 'alpha' | 'pinned';
export type BinderViewMode = 'list' | 'grid';

const SORT_LABELS: Record<BinderSortMode, string> = {
  recent: 'Recent',
  created: 'Created',
  alpha: 'A–Z',
  pinned: 'Pinned',
};

const SORT_OPTIONS: readonly BinderSortMode[] = ['recent', 'created', 'alpha', 'pinned'];

export interface BinderIndexViewProps {
  journal: Journal;
  sections: JournalSection[];
  pages: JournalPage[];
  segments: JournalSegment[];
  isArchived: boolean;
  onOpenPage: (pageId: string) => void;
  onCreatePage: (opts?: { title?: string; sectionId?: string | null }) => Promise<void>;
  onCreateSection: (name: string, parentSectionId?: string | null) => Promise<void>;
  onRenameSection: (sectionId: string, name: string) => Promise<void>;
  onDeleteSection: (sectionId: string) => Promise<void>;
  onMovePageToSection: (pageId: string, sectionId: string | null) => Promise<void>;
  onRequestMovePageToJournal: (pageId: string) => void;
  onDeletePage: (pageId: string) => Promise<void>;
  onTogglePinPage?: (pageId: string) => Promise<boolean>;
  onDuplicatePage?: (pageId: string) => Promise<JournalPage | null>;
  onExportPage?: (page: JournalPage) => void;
  onSoftDeletePages?: (pageIds: string[]) => Promise<void>;
  onRequestMovePagesToJournal?: (pageIds: string[]) => void;
  onBatchMovePagesToSection?: (pageIds: string[], sectionId: string | null) => Promise<void>;
  onSelectionModeChange?: (active: boolean) => void;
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

function buildPagePreview(pageSegs: JournalSegment[]): string {
  for (const s of pageSegs) {
    if (isTextSegment(s)) {
      const cleaned = (s.text ?? '').replace(/\s+/g, ' ').trim();
      if (cleaned.length > 0) return cleaned;
    }
  }
  const hasMedia = pageSegs.some(isMediaSegment);
  if (hasMedia) return 'Voice, photo, or video memory';
  return 'Empty page';
}

function comparePages(a: JournalPage, b: JournalPage, sortMode: BinderSortMode): number {
  if (sortMode === 'pinned') {
    const pA = a.pinned ? 1 : 0;
    const pB = b.pinned ? 1 : 0;
    if (pA !== pB) return pB - pA;
    if (a.updated_at !== b.updated_at) return b.updated_at - a.updated_at;
    return b.created_at - a.created_at;
  }
  if (sortMode === 'alpha') {
    const tA = (a.title || 'Untitled page').toLowerCase();
    const tB = (b.title || 'Untitled page').toLowerCase();
    if (tA !== tB) return tA.localeCompare(tB);
    return b.updated_at - a.updated_at;
  }
  if (sortMode === 'created') {
    if (a.created_at !== b.created_at) return b.created_at - a.created_at;
    return b.updated_at - a.updated_at;
  }
  if (a.updated_at !== b.updated_at) return b.updated_at - a.updated_at;
  return b.created_at - a.created_at;
}

export const BinderIndexView = memo(function BinderIndexView({
  journal,
  sections,
  pages,
  segments,
  isArchived,
  onOpenPage,
  onCreatePage,
  onCreateSection,
  onRenameSection,
  onDeleteSection,
  onMovePageToSection,
  onRequestMovePageToJournal,
  onDeletePage,
  onTogglePinPage,
  onDuplicatePage,
  onExportPage,
  onSoftDeletePages,
  onRequestMovePagesToJournal,
  onBatchMovePagesToSection,
  onSelectionModeChange,
}: BinderIndexViewProps): ReactNode {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const isFocused = useIsFocused();

  const [sortMode, setSortMode] = useState<BinderSortMode>('recent');
  const [viewMode, setViewMode] = useState<BinderViewMode>('list');
  const [sortPickerOpen, setSortPickerOpen] = useState(false);

  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(() => new Set());
  const [creatingSection, setCreatingSection] = useState(false);
  const [creatingParentSectionId, setCreatingParentSectionId] = useState<string | null>(null);
  const [newSectionName, setNewSectionName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const [sectionMenuId, setSectionMenuId] = useState<string | null>(null);
  const [renamingSectionId, setRenamingSectionId] = useState<string | null>(null);
  const [renameSectionText, setRenameSectionText] = useState('');

  const [pageMenuId, setPageMenuId] = useState<string | null>(null);
  const [movingSectionPageId, setMovingSectionPageId] = useState<string | null>(null);

  // Batch multi-select (#58)
  const [selectedPageIds, setSelectedPageIds] = useState<Set<string>>(() => new Set());
  const [batchSectionPickerOpen, setBatchSectionPickerOpen] = useState(false);
  const selectionMode = selectedPageIds.size > 0;

  useEffect(() => {
    onSelectionModeChange?.(selectionMode);
  }, [selectionMode, onSelectionModeChange]);

  useEffect(() => {
    if (!selectionMode || !isFocused) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setSelectedPageIds(new Set());
      setBatchSectionPickerOpen(false);
      return true;
    });
    return () => sub.remove();
  }, [selectionMode, isFocused]);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      getUiPref(PREF_BINDER_SORT),
      getUiPref(PREF_BINDER_VIEW_MODE),
    ]).then(([savedSort, savedView]) => {
      if (cancelled) return;
      if (savedSort && SORT_OPTIONS.includes(savedSort as BinderSortMode)) {
        setSortMode(savedSort as BinderSortMode);
      }
      if (savedView === 'grid' || savedView === 'list') {
        setViewMode(savedView);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const updateSortMode = useCallback((mode: BinderSortMode) => {
    hapticSelection();
    setSortMode(mode);
    setSortPickerOpen(false);
    void setUiPref(PREF_BINDER_SORT, mode);
  }, []);

  const toggleViewMode = useCallback(() => {
    hapticSelection();
    setViewMode((cur) => {
      const next: BinderViewMode = cur === 'list' ? 'grid' : 'list';
      void setUiPref(PREF_BINDER_VIEW_MODE, next);
      return next;
    });
  }, []);

  const segmentsByPageId = useMemo(() => {
    const map = new Map<string, JournalSegment[]>();
    for (const s of segments) {
      const pid = getSegmentPageId(s);
      if (!pid) continue;
      const list = map.get(pid);
      if (list) list.push(s);
      else map.set(pid, [s]);
    }
    return map;
  }, [segments]);

  // Build safe 3-level nested section tree guarding against orphans/cycles (#56)
  const { sortedSections, childrenByParentId, breadcrumbSections } = useMemo(() => {
    const sorted = [...sections].sort((a, b) => {
      if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
      return a.created_at - b.created_at;
    });
    const byId = new Map(sorted.map((s) => [s.id, s]));

    // Detect safe parent pointer (no self-loop, no missing parent, no cycle)
    const safeParent = new Map<string, string | null>();
    for (const s of sorted) {
      let p = s.parent_section_id ?? null;
      if (!p || !byId.has(p) || p === s.id) {
        safeParent.set(s.id, null);
        continue;
      }
      const seen = new Set<string>([s.id]);
      let cur: string | null = p;
      let cycled = false;
      while (cur) {
        if (seen.has(cur)) {
          cycled = true;
          break;
        }
        seen.add(cur);
        cur = byId.get(cur)?.parent_section_id ?? null;
      }
      safeParent.set(s.id, cycled ? null : p);
    }

    const children = new Map<string | null, JournalSection[]>();
    for (const s of sorted) {
      const p = safeParent.get(s.id) ?? null;
      const list = children.get(p) ?? [];
      list.push(s);
      children.set(p, list);
    }

    const flatBreadcrumbs: Array<{ section: JournalSection; label: string }> = [];
    const walk = (parentId: string | null, prefix: string, depth: number) => {
      if (depth > 2) return;
      const list = children.get(parentId) ?? [];
      for (const s of list) {
        const label = prefix ? `${prefix} / ${s.name}` : s.name;
        flatBreadcrumbs.push({ section: s, label });
        walk(s.id, label, depth + 1);
      }
    };
    walk(null, '', 0);

    return {
      sortedSections: sorted,
      childrenByParentId: children,
      breadcrumbSections: flatBreadcrumbs,
    };
  }, [sections]);

  const pagesBySection = useMemo(() => {
    const validSectionIds = new Set(sortedSections.map((s) => s.id));
    const grouped = new Map<string, JournalPage[]>();
    const unfiled: JournalPage[] = [];

    const sortedPages = [...pages].sort((a, b) => comparePages(a, b, sortMode));

    for (const p of sortedPages) {
      if (p.section_id && validSectionIds.has(p.section_id)) {
        const list = grouped.get(p.section_id);
        if (list) list.push(p);
        else grouped.set(p.section_id, [p]);
      } else {
        unfiled.push(p);
      }
    }
    return { grouped, unfiled };
  }, [sortedSections, pages, sortMode]);

  const toggleSection = useCallback((sectionId: string) => {
    hapticSelection();
    setCollapsedSections((prev) => {
      const next = new Set(prev);
      if (next.has(sectionId)) next.delete(sectionId);
      else next.add(sectionId);
      return next;
    });
  }, []);

  const toggleSelectPage = useCallback((pageId: string) => {
    hapticSelection();
    setSelectedPageIds((prev) => {
      const next = new Set(prev);
      if (next.has(pageId)) next.delete(pageId);
      else next.add(pageId);
      return next;
    });
  }, []);

  const enterBatchSelect = useCallback((pageId: string) => {
    if (isArchived) return;
    hapticSelection();
    setPageMenuId(null);
    setMovingSectionPageId(null);
    setSelectedPageIds(new Set([pageId]));
  }, [isArchived]);

  const exitBatchSelect = useCallback(() => {
    setSelectedPageIds(new Set());
    setBatchSectionPickerOpen(false);
  }, []);

  const handleCreatePageGuarded = useCallback(
    async (opts?: { title?: string; sectionId?: string | null }) => {
      if (submitting) return;
      setSubmitting(true);
      setErrorText(null);
      try {
        await onCreatePage(opts);
      } catch (err) {
        setErrorText(
          err instanceof Error ? err.message : 'Could not create page. Please try again.'
        );
      } finally {
        setSubmitting(false);
      }
    },
    [submitting, onCreatePage]
  );

  const handleCreateSectionSubmit = useCallback(async () => {
    const trimmed = newSectionName.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    setErrorText(null);
    try {
      await onCreateSection(trimmed, creatingParentSectionId);
      setNewSectionName('');
      setCreatingSection(false);
      setCreatingParentSectionId(null);
    } catch (err) {
      setErrorText(
        err instanceof Error ? err.message : 'Could not create section. Please try again.'
      );
    } finally {
      setSubmitting(false);
    }
  }, [newSectionName, submitting, onCreateSection, creatingParentSectionId]);

  const handleConfirmRenameSection = useCallback(async () => {
    if (!renamingSectionId || submitting) return;
    const trimmed = renameSectionText.trim();
    if (!trimmed) {
      setRenamingSectionId(null);
      setRenameSectionText('');
      return;
    }
    setSubmitting(true);
    setErrorText(null);
    try {
      await onRenameSection(renamingSectionId, trimmed);
      setRenamingSectionId(null);
      setRenameSectionText('');
    } catch (err) {
      setErrorText(
        err instanceof Error ? err.message : 'Could not rename section. Please try again.'
      );
    } finally {
      setSubmitting(false);
    }
  }, [renamingSectionId, renameSectionText, submitting, onRenameSection]);

  const handleRequestDeleteSection = useCallback(
    (section: JournalSection) => {
      setSectionMenuId(null);
      const childCount = pagesBySection.grouped.get(section.id)?.length ?? 0;
      const body =
        childCount > 0
          ? `Its ${childCount} ${childCount === 1 ? 'page' : 'pages'} will move to Unfiled. Nothing you wrote will be lost.`
          : 'This empty section will be removed.';
      Alert.alert(`Delete section "${section.name}"?`, body, [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete section',
          style: 'destructive',
          onPress: () => {
            setErrorText(null);
            void onDeleteSection(section.id).catch((err) => {
              setErrorText(
                err instanceof Error ? err.message : 'Could not delete section.'
              );
            });
          },
        },
      ]);
    },
    [pagesBySection.grouped, onDeleteSection]
  );

  const handleRequestDeletePage = useCallback(
    (page: JournalPage) => {
      setPageMenuId(null);
      if (onSoftDeletePages) {
        void onSoftDeletePages([page.id]).catch((err) => {
          setErrorText(
            err instanceof Error ? err.message : 'Could not delete page.'
          );
        });
        return;
      }
      Alert.alert(
        `Delete "${page.title}"?`,
        'This removes the page and its writing from this device.',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Delete',
            style: 'destructive',
            onPress: () => {
              setErrorText(null);
              void onDeletePage(page.id).catch((err) => {
                setErrorText(
                  err instanceof Error ? err.message : 'Could not delete page.'
                );
              });
            },
          },
        ]
      );
    },
    [onSoftDeletePages, onDeletePage]
  );

  const renderPageItem = (page: JournalPage) => {
    const pageSegs = segmentsByPageId.get(page.id) ?? [];
    const preview = buildPagePreview(pageSegs);
    const dateLabel = new Date(page.updated_at || page.created_at || Date.now()).toLocaleDateString(
      'en-US',
      { month: 'short', day: 'numeric' }
    );
    const menuOpen = pageMenuId === page.id;
    const sectionPickerOpen = movingSectionPageId === page.id;
    const isSelected = selectedPageIds.has(page.id);

    if (viewMode === 'grid') {
      return (
        <Pressable
          key={page.id}
          onPress={() => {
            if (selectionMode) {
              toggleSelectPage(page.id);
              return;
            }
            onOpenPage(page.id);
          }}
          onLongPress={() => enterBatchSelect(page.id)}
          delayLongPress={360}
          style={({ pressed }) => [
            styles.gridCard,
            isSelected && styles.gridCardSelected,
            pressed && styles.pressed,
          ]}
          accessibilityRole="button"
          accessibilityLabel={`Open page ${page.title}`}
        >
          <View style={styles.gridCardTop}>
            {selectionMode ? (
              <View style={[styles.checkCircle, isSelected && styles.checkCircleSelected]}>
                {isSelected ? <Feather name="check" size={11} color={colors.surface} /> : null}
              </View>
            ) : page.pinned ? (
              <Feather name="bookmark" size={12} color={colors.resonance} />
            ) : (
              <View />
            )}
            <Text style={styles.pageDate} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
              {dateLabel}
            </Text>
          </View>
          <Text style={styles.gridTitle} numberOfLines={2}>
            {page.title || 'Untitled page'}
          </Text>
          <Text style={styles.gridPreview} numberOfLines={3}>
            {preview}
          </Text>
        </Pressable>
      );
    }

    const rowBody = (
      <View style={styles.pageCardWrap}>
        <Pressable
          onPress={() => {
            if (selectionMode) {
              toggleSelectPage(page.id);
              return;
            }
            setPageMenuId(null);
            setMovingSectionPageId(null);
            onOpenPage(page.id);
          }}
          onLongPress={() => enterBatchSelect(page.id)}
          delayLongPress={360}
          style={({ pressed }) => [
            styles.pageCard,
            isSelected && styles.pageCardSelected,
            pressed && styles.pressed,
          ]}
          accessibilityRole="button"
          accessibilityLabel={`Open page ${page.title}`}
        >
          {selectionMode ? (
            <View style={[styles.checkCircle, isSelected && styles.checkCircleSelected]}>
              {isSelected ? <Feather name="check" size={11} color={colors.surface} /> : null}
            </View>
          ) : null}
          <View style={styles.pageCardBody}>
            <View style={styles.pageTitleRow}>
              {page.pinned ? (
                <Feather name="bookmark" size={12} color={colors.resonance} />
              ) : null}
              <Text style={styles.pageTitle} numberOfLines={1}>
                {page.title || 'Untitled page'}
              </Text>
            </View>
            <Text style={styles.pagePreview} numberOfLines={1}>
              {preview}
            </Text>
          </View>
          <View style={styles.pageCardRight}>
            <Text style={styles.pageDate} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
              {dateLabel}
            </Text>
            {!isArchived && !selectionMode ? (
              <Pressable
                onPress={(e) => {
                  e.stopPropagation();
                  setMovingSectionPageId(null);
                  setPageMenuId((cur) => (cur === page.id ? null : page.id));
                }}
                hitSlop={8}
                style={({ pressed }) => [
                  styles.moreBtn,
                  menuOpen && styles.moreBtnOpen,
                  pressed && styles.pressed,
                ]}
                accessibilityRole="button"
                accessibilityLabel={`Actions for ${page.title}`}
              >
                <Feather
                  name="more-horizontal"
                  size={16}
                  color={menuOpen ? colors.accent : colors.textTertiary}
                />
              </Pressable>
            ) : null}
          </View>
        </Pressable>

        {menuOpen && !isArchived && !selectionMode ? (
          <View style={styles.actionTray}>
            {onTogglePinPage ? (
              <Pressable
                onPress={() => {
                  setPageMenuId(null);
                  hapticSelection();
                  void onTogglePinPage(page.id);
                }}
                style={({ pressed }) => [styles.trayBtn, pressed && styles.pressed]}
                accessibilityRole="button"
              >
                <Feather
                  name="bookmark"
                  size={13}
                  color={page.pinned ? colors.resonance : colors.textSecondary}
                />
                <Text style={styles.trayBtnText}>{page.pinned ? 'Unpin' : 'Pin'}</Text>
              </Pressable>
            ) : null}

            {onDuplicatePage ? (
              <Pressable
                onPress={() => {
                  setPageMenuId(null);
                  hapticSelection();
                  void onDuplicatePage(page.id);
                }}
                style={({ pressed }) => [styles.trayBtn, pressed && styles.pressed]}
                accessibilityRole="button"
              >
                <Feather name="copy" size={13} color={colors.textSecondary} />
                <Text style={styles.trayBtnText}>Copy</Text>
              </Pressable>
            ) : null}

            {onExportPage ? (
              <Pressable
                onPress={() => {
                  setPageMenuId(null);
                  onExportPage(page);
                }}
                style={({ pressed }) => [styles.trayBtn, pressed && styles.pressed]}
                accessibilityRole="button"
              >
                <Feather name="share" size={13} color={colors.textSecondary} />
                <Text style={styles.trayBtnText}>Export</Text>
              </Pressable>
            ) : null}

            {sortedSections.length > 0 ? (
              <Pressable
                onPress={() => {
                  setMovingSectionPageId((cur) => (cur === page.id ? null : page.id));
                }}
                style={({ pressed }) => [styles.trayBtn, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel="Move to section"
              >
                <Feather name="folder" size={13} color={colors.textSecondary} />
                <Text style={styles.trayBtnText}>Section</Text>
              </Pressable>
            ) : null}

            <Pressable
              onPress={() => {
                setPageMenuId(null);
                setMovingSectionPageId(null);
                onRequestMovePageToJournal(page.id);
              }}
              style={({ pressed }) => [styles.trayBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Move to another journal"
            >
              <Feather name="corner-up-right" size={13} color={colors.textSecondary} />
              <Text style={styles.trayBtnText}>Move</Text>
            </Pressable>

            <Pressable
              onPress={() => handleRequestDeletePage(page)}
              style={({ pressed }) => [styles.trayBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel={`Delete ${page.title}`}
            >
              <Feather name="trash-2" size={13} color={colors.danger} />
              <Text style={[styles.trayBtnText, { color: colors.danger }]}>Delete</Text>
            </Pressable>
          </View>
        ) : null}

        {sectionPickerOpen && !isArchived ? (
          <View style={styles.sectionPickerRow}>
            <Pressable
              onPress={() => {
                setMovingSectionPageId(null);
                setPageMenuId(null);
                void onMovePageToSection(page.id, null).catch((err) => {
                  setErrorText(
                    err instanceof Error ? err.message : 'Could not move page.'
                  );
                });
              }}
              style={[
                styles.sectionChip,
                page.section_id === null && styles.sectionChipActive,
              ]}
            >
              <Text
                style={[
                  styles.sectionChipText,
                  page.section_id === null && styles.sectionChipTextActive,
                ]}
              >
                Unfiled
              </Text>
            </Pressable>
            {breadcrumbSections.map(({ section: sec, label }) => {
              const isCurrent = page.section_id === sec.id;
              return (
                <Pressable
                  key={sec.id}
                  onPress={() => {
                    setMovingSectionPageId(null);
                    setPageMenuId(null);
                    void onMovePageToSection(page.id, sec.id).catch((err) => {
                      setErrorText(
                        err instanceof Error ? err.message : 'Could not move page.'
                      );
                    });
                  }}
                  style={[styles.sectionChip, isCurrent && styles.sectionChipActive]}
                >
                  <Text
                    style={[
                      styles.sectionChipText,
                      isCurrent && styles.sectionChipTextActive,
                    ]}
                    numberOfLines={1}
                  >
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}
      </View>
    );

    return (
      <View key={page.id} style={styles.swipeWrap}>
        <SwipeableRow
          enabled={!isArchived && !selectionMode && !menuOpen}
          leftAction={
            onTogglePinPage
              ? {
                  label: page.pinned ? 'Unpin' : 'Pin',
                  icon: 'bookmark',
                  color: colors.resonance,
                  onPress: () => void onTogglePinPage(page.id),
                }
              : undefined
          }
          rightActions={[
            {
              label: 'Move',
              icon: 'corner-up-right',
              color: colors.accent,
              onPress: () => onRequestMovePageToJournal(page.id),
            },
            {
              label: 'Delete',
              icon: 'trash-2',
              color: colors.danger,
              onPress: () => handleRequestDeletePage(page),
            },
          ]}
        >
          {rowBody}
        </SwipeableRow>
      </View>
    );
  };

  const renderPagesCollection = (list: JournalPage[]) => (
    <View style={viewMode === 'grid' ? styles.pagesGrid : styles.pagesList}>
      {list.map((p) => renderPageItem(p))}
    </View>
  );

  const renderSectionNode = (
    section: JournalSection,
    depth: number,
    includeChildren = true
  ): ReactNode => {
    const sectionPages = pagesBySection.grouped.get(section.id) ?? [];
    const childSections = childrenByParentId.get(section.id) ?? [];
    const isCollapsed = collapsedSections.has(section.id);
    const menuOpen = sectionMenuId === section.id;
    const isRenaming = renamingSectionId === section.id;

    return (
      <View
        key={section.id}
        style={[
          styles.sectionBlock,
          depth > 0 && styles.nestedSectionBlock,
          depth > 0 && { marginLeft: depth * 12 },
        ]}
      >
        {isRenaming ? (
          <View style={styles.inlineFormCard}>
            <TextInput
              value={renameSectionText}
              onChangeText={setRenameSectionText}
              placeholder="Section name"
              placeholderTextColor={colors.placeholder}
              style={styles.inlineInput}
              autoFocus
              maxLength={48}
              returnKeyType="done"
              onSubmitEditing={() => void handleConfirmRenameSection()}
            />
            <Pressable
              onPress={() => void handleConfirmRenameSection()}
              disabled={submitting}
              style={({ pressed }) => [
                styles.inlineSaveBtn,
                submitting && styles.inlineSaveBtnDisabled,
                pressed && styles.pressed,
              ]}
            >
              {submitting ? (
                <ActivityIndicator size="small" color={colors.surface} />
              ) : (
                <Text style={styles.inlineSaveText}>Save</Text>
              )}
            </Pressable>
            <Pressable
              onPress={() => setRenamingSectionId(null)}
              hitSlop={8}
              style={styles.iconCancelBtn}
            >
              <Feather name="x" size={16} color={colors.textTertiary} />
            </Pressable>
          </View>
        ) : (
          <View style={styles.sectionHeader}>
            <Pressable
              onPress={() => toggleSection(section.id)}
              style={styles.sectionHeaderLeft}
              accessibilityRole="button"
              accessibilityLabel={`${section.name}, ${sectionPages.length} pages`}
            >
              <Feather
                name={isCollapsed ? 'chevron-right' : 'chevron-down'}
                size={15}
                color={colors.textTertiary}
              />
              <Text style={styles.sectionTitle} numberOfLines={1}>
                {section.name}
              </Text>
              <Text style={styles.sectionCount}>{sectionPages.length}</Text>
            </Pressable>

            {!isArchived && !selectionMode ? (
              <View style={styles.sectionHeaderRight}>
                <Pressable
                  onPress={() => void handleCreatePageGuarded({ sectionId: section.id })}
                  disabled={submitting}
                  hitSlop={8}
                  style={({ pressed }) => [styles.sectionIconBtn, pressed && styles.pressed]}
                  accessibilityRole="button"
                  accessibilityLabel={`New page in ${section.name}`}
                >
                  <Feather name="plus" size={15} color={colors.accent} />
                </Pressable>
                <Pressable
                  onPress={() =>
                    setSectionMenuId((cur) => (cur === section.id ? null : section.id))
                  }
                  hitSlop={8}
                  style={({ pressed }) => [
                    styles.sectionIconBtn,
                    menuOpen && styles.moreBtnOpen,
                    pressed && styles.pressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={`Actions for section ${section.name}`}
                >
                  <Feather
                    name="more-horizontal"
                    size={15}
                    color={menuOpen ? colors.accent : colors.textTertiary}
                  />
                </Pressable>
              </View>
            ) : null}
          </View>
        )}

        {menuOpen && !isArchived && !selectionMode ? (
          <View style={styles.actionTray}>
            {depth < 2 ? (
              <Pressable
                onPress={() => {
                  setSectionMenuId(null);
                  setCreatingParentSectionId(section.id);
                  setNewSectionName('');
                  setCreatingSection(true);
                }}
                style={({ pressed }) => [styles.trayBtn, pressed && styles.pressed]}
              >
                <Feather name="folder-plus" size={13} color={colors.textSecondary} />
                <Text style={styles.trayBtnText}>Sub-section</Text>
              </Pressable>
            ) : null}
            <Pressable
              onPress={() => {
                setSectionMenuId(null);
                setRenamingSectionId(section.id);
                setRenameSectionText(section.name);
              }}
              style={({ pressed }) => [styles.trayBtn, pressed && styles.pressed]}
            >
              <Feather name="edit-2" size={13} color={colors.textSecondary} />
              <Text style={styles.trayBtnText}>Rename</Text>
            </Pressable>
            <Pressable
              onPress={() => handleRequestDeleteSection(section)}
              style={({ pressed }) => [styles.trayBtn, pressed && styles.pressed]}
            >
              <Feather name="trash-2" size={13} color={colors.danger} />
              <Text style={[styles.trayBtnText, { color: colors.danger }]}>Delete</Text>
            </Pressable>
          </View>
        ) : null}

        {includeChildren && !isCollapsed ? (
          <>
            {childSections.map((child) => renderSectionNode(child, depth + 1))}
            {sectionPages.length > 0 ? (
              renderPagesCollection(sectionPages)
            ) : childSections.length === 0 ? (
              <Pressable
                onPress={
                  !isArchived
                    ? () => void handleCreatePageGuarded({ sectionId: section.id })
                    : undefined
                }
                disabled={submitting}
                style={styles.emptySectionRow}
              >
                <Text style={styles.emptySectionText}>
                  {isArchived ? 'No pages in this section.' : '+ Add a page to this section'}
                </Text>
              </Pressable>
            ) : null}
          </>
        ) : null}
      </View>
    );
  };

  const isEmpty = sortedSections.length === 0 && pages.length === 0;
  const summaryLabel =
    sortedSections.length > 0
      ? `${sortedSections.length} ${sortedSections.length === 1 ? 'section' : 'sections'} · ${pages.length} ${pages.length === 1 ? 'page' : 'pages'}`
      : `${pages.length} ${pages.length === 1 ? 'page' : 'pages'}`;

  const rootSections = childrenByParentId.get(null) ?? [];
  const selectedIdsArray = Array.from(selectedPageIds);

  type FlatBinderRow =
    | { key: string; kind: 'section'; section: JournalSection; depth: number }
    | { key: string; kind: 'page'; page: JournalPage; depth: number }
    | { key: string; kind: 'page_row_pair'; pages: JournalPage[]; depth: number }
    | { key: string; kind: 'empty_section'; sectionId: string; depth: number }
    | { key: string; kind: 'unfiled_header'; count: number };

  const flatBinderRows = useMemo<FlatBinderRow[]>(() => {
    const out: FlatBinderRow[] = [];
    const pushPages = (list: JournalPage[], depth: number) => {
      if (viewMode === 'grid') {
        for (let i = 0; i < list.length; i += 2) {
          out.push({
            key: `pair-${list[i].id}`,
            kind: 'page_row_pair',
            pages: list.slice(i, i + 2),
            depth,
          });
        }
      } else {
        for (const p of list) {
          out.push({ key: `page-${p.id}`, kind: 'page', page: p, depth });
        }
      }
    };
    const walk = (section: JournalSection, depth: number) => {
      out.push({ key: `sec-${section.id}`, kind: 'section', section, depth });
      if (collapsedSections.has(section.id)) return;
      const children = childrenByParentId.get(section.id) ?? [];
      for (const child of children) walk(child, depth + 1);
      const secPages = pagesBySection.grouped.get(section.id) ?? [];
      if (secPages.length > 0) {
        pushPages(secPages, depth);
      } else if (children.length === 0) {
        out.push({ key: `empty-${section.id}`, kind: 'empty_section', sectionId: section.id, depth });
      }
    };
    for (const root of rootSections) walk(root, 0);
    if (pagesBySection.unfiled.length > 0) {
      if (sortedSections.length > 0) {
        out.push({ key: 'unfiled-hdr', kind: 'unfiled_header', count: pagesBySection.unfiled.length });
      }
      pushPages(pagesBySection.unfiled, 0);
    }
    return out;
  }, [rootSections, collapsedSections, childrenByParentId, pagesBySection, viewMode, sortedSections.length]);

  const headerContent = (
    <>
        {/* ── Batch selection bar OR normal top action bar ──────────────── */}
        {selectionMode ? (
          <View style={styles.batchHeader}>
            <Text style={styles.batchTitle} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
              {selectedPageIds.size} selected
            </Text>
            <View style={styles.topActions}>
              <Pressable
                onPress={() => setSelectedPageIds(new Set(pages.map((p) => p.id)))}
                style={styles.secondaryBtn}
                accessibilityRole="button"
              >
                <Text style={styles.secondaryBtnText}>Select all</Text>
              </Pressable>
              <Pressable
                onPress={exitBatchSelect}
                style={styles.secondaryBtn}
                accessibilityRole="button"
              >
                <Text style={styles.secondaryBtnText}>Cancel</Text>
              </Pressable>
            </View>
          </View>
        ) : (
          <View style={styles.topRow}>
            <Text style={styles.summaryText} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
              {summaryLabel}
            </Text>
            {!isArchived ? (
              <View style={styles.topActions}>
                <Pressable
                  onPress={() => {
                    setSectionMenuId(null);
                    setPageMenuId(null);
                    setErrorText(null);
                    setCreatingParentSectionId(null);
                    setCreatingSection((v) => !v);
                  }}
                  disabled={submitting}
                  style={({ pressed }) => [styles.secondaryBtn, pressed && styles.pressed]}
                  accessibilityRole="button"
                  accessibilityLabel="New section"
                >
                  <Feather name="folder-plus" size={14} color={colors.textSecondary} />
                  <Text style={styles.secondaryBtnText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
                    Section
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => void handleCreatePageGuarded({ sectionId: null })}
                  disabled={submitting}
                  style={({ pressed }) => [
                    styles.primaryBtn,
                    submitting && styles.inlineSaveBtnDisabled,
                    pressed && styles.pressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel="New page"
                >
                  <Feather name="plus" size={14} color={colors.surface} />
                  <Text style={styles.primaryBtnText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
                    New page
                  </Text>
                </Pressable>
              </View>
            ) : null}
          </View>
        )}

        {/* ── Sort & Grid/List toggle strip (#53, #54) ──────────────────── */}
        {!isEmpty && !selectionMode ? (
          <View style={styles.controlsWrap}>
            <View style={styles.controlsRow}>
              <Pressable
                onPress={() => {
                  hapticSelection();
                  setSortPickerOpen((v) => !v);
                }}
                style={({ pressed }) => [styles.sortPill, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel={`Sort pages: ${SORT_LABELS[sortMode]}`}
              >
                <Feather name="sliders" size={12} color={colors.textSecondary} />
                <Text style={styles.sortPillText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
                  Sort: {SORT_LABELS[sortMode]}
                </Text>
                <Feather
                  name={sortPickerOpen ? 'chevron-up' : 'chevron-down'}
                  size={12}
                  color={colors.textTertiary}
                />
              </Pressable>

              <Pressable
                onPress={toggleViewMode}
                hitSlop={8}
                style={({ pressed }) => [styles.viewToggleBtn, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel={viewMode === 'list' ? 'Switch to grid view' : 'Switch to list view'}
              >
                <Feather
                  name={viewMode === 'list' ? 'grid' : 'list'}
                  size={15}
                  color={colors.textSecondary}
                />
              </Pressable>
            </View>

            {sortPickerOpen ? (
              <View style={styles.sortChipsRow}>
                {SORT_OPTIONS.map((opt) => (
                  <Pressable
                    key={opt}
                    onPress={() => updateSortMode(opt)}
                    style={[
                      styles.sectionChip,
                      sortMode === opt && styles.sectionChipActive,
                    ]}
                    accessibilityRole="button"
                    accessibilityState={{ selected: sortMode === opt }}
                  >
                    <Text
                      style={[
                        styles.sectionChipText,
                        sortMode === opt && styles.sectionChipTextActive,
                      ]}
                      maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
                    >
                      {SORT_LABELS[opt]}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
          </View>
        ) : null}

        {errorText ? (
          <View style={styles.errorBox}>
            <Feather name="alert-circle" size={14} color={colors.danger} />
            <Text style={styles.errorText}>{errorText}</Text>
          </View>
        ) : null}

        {/* ── Inline + New section / sub-section form ───────────────────── */}
        {creatingSection && !isArchived ? (
          <View style={styles.inlineFormCard}>
            <TextInput
              value={newSectionName}
              onChangeText={(txt) => {
                setNewSectionName(txt);
                if (errorText) setErrorText(null);
              }}
              placeholder={
                creatingParentSectionId ? 'Sub-section name…' : 'Section name (e.g. Studies, Ideas)…'
              }
              placeholderTextColor={colors.placeholder}
              style={styles.inlineInput}
              autoFocus
              maxLength={48}
              returnKeyType="done"
              onSubmitEditing={() => void handleCreateSectionSubmit()}
            />
            <Pressable
              onPress={() => void handleCreateSectionSubmit()}
              disabled={!newSectionName.trim() || submitting}
              style={({ pressed }) => [
                styles.inlineSaveBtn,
                (!newSectionName.trim() || submitting) && styles.inlineSaveBtnDisabled,
                pressed && styles.pressed,
              ]}
            >
              {submitting ? (
                <ActivityIndicator size="small" color={colors.surface} />
              ) : (
                <Text style={styles.inlineSaveText}>Add</Text>
              )}
            </Pressable>
            <Pressable
              onPress={() => {
                setCreatingSection(false);
                setCreatingParentSectionId(null);
                setNewSectionName('');
                setErrorText(null);
              }}
              hitSlop={8}
              style={styles.iconCancelBtn}
            >
              <Feather name="x" size={16} color={colors.textTertiary} />
            </Pressable>
          </View>
        ) : null}

        {/* ── Empty binder state (#100) ─────────────────────────────────── */}
        {isEmpty ? (
          <View style={styles.emptyWrap}>
            <EmptyState
              icon={<Feather name="book-open" size={22} color={colors.accent} />}
              title={
                isArchived
                  ? 'No pages in this archived binder'
                  : `A quiet binder for ${journal.name}`
              }
              subtitle={
                isArchived
                  ? 'Unarchive this binder to add new sections or pages.'
                  : 'Group notes into nested sections, or start with a single titled page.'
              }
              primaryActionLabel={isArchived ? undefined : 'Start first page'}
              onPrimaryAction={
                isArchived
                  ? undefined
                  : () => void handleCreatePageGuarded({ sectionId: null })
              }
            />
            {!isArchived ? (
              <Pressable
                onPress={() => {
                  setErrorText(null);
                  setCreatingParentSectionId(null);
                  setCreatingSection(true);
                }}
                disabled={submitting}
                style={({ pressed }) => [styles.secondaryBtn, pressed && styles.pressed]}
              >
                <Feather name="folder-plus" size={14} color={colors.textSecondary} />
                <Text style={styles.secondaryBtnText}>Add section</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

    </>
  );

  const renderFlatBinderRow = ({ item }: { item: FlatBinderRow }) => {
    if (item.kind === 'section') {
      return renderSectionNode(item.section, item.depth, false) as ReactElement;
    }
    if (item.kind === 'page') {
      return (
        <View style={item.depth > 0 ? { marginLeft: item.depth * 12 } : undefined}>
          {renderPageItem(item.page)}
        </View>
      );
    }
    if (item.kind === 'page_row_pair') {
      return (
        <View
          style={[
            styles.pagesGrid,
            item.depth > 0 && { marginLeft: item.depth * 12 },
          ]}
        >
          {item.pages.map((p) => renderPageItem(p))}
        </View>
      );
    }
    if (item.kind === 'empty_section') {
      return (
        <Pressable
          onPress={
            !isArchived
              ? () => void handleCreatePageGuarded({ sectionId: item.sectionId })
              : undefined
          }
          disabled={submitting}
          style={[
            styles.emptySectionRow,
            item.depth > 0 && { marginLeft: item.depth * 12 },
          ]}
        >
          <Text style={styles.emptySectionText}>
            {isArchived ? 'No pages in this section.' : '+ Add a page to this section'}
          </Text>
        </Pressable>
      );
    }
    return (
      <View style={styles.sectionHeader}>
        <View style={styles.sectionHeaderLeft}>
          <Text style={styles.sectionTitle}>Unfiled</Text>
          <Text style={styles.sectionCount}>{item.count}</Text>
        </View>
      </View>
    );
  };

  return (
    <View style={styles.root}>
      <FlatList
        data={flatBinderRows}
        keyExtractor={(item) => item.key}
        renderItem={renderFlatBinderRow}
        ListHeaderComponent={headerContent}
        style={styles.scroll}
        contentContainerStyle={[
          styles.content,
          selectionMode && { paddingBottom: 92 },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        initialNumToRender={16}
        maxToRenderPerBatch={14}
        windowSize={7}
      />

      {/* ── Docked Batch Multi-Select Bar (#58) ─────────────────────────── */}
      {selectionMode ? (
        <View style={styles.batchBarWrap}>
          {batchSectionPickerOpen && sortedSections.length > 0 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.batchSectionChips}
            >
              <Pressable
                onPress={() => {
                  setBatchSectionPickerOpen(false);
                  void onBatchMovePagesToSection?.(selectedIdsArray, null);
                  exitBatchSelect();
                }}
                style={styles.sectionChip}
              >
                <Text style={styles.sectionChipText}>Unfiled</Text>
              </Pressable>
              {breadcrumbSections.map(({ section: sec, label }) => (
                <Pressable
                  key={sec.id}
                  onPress={() => {
                    setBatchSectionPickerOpen(false);
                    void onBatchMovePagesToSection?.(selectedIdsArray, sec.id);
                    exitBatchSelect();
                  }}
                  style={styles.sectionChip}
                >
                  <Text style={styles.sectionChipText}>{label}</Text>
                </Pressable>
              ))}
            </ScrollView>
          ) : null}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.batchBar}
          >
            {onTogglePinPage ? (
              <Pressable
                onPress={() => {
                  hapticSelection();
                  void Promise.all(selectedIdsArray.map((id) => onTogglePinPage(id)));
                  exitBatchSelect();
                }}
                style={styles.batchActionBtn}
              >
                <Feather name="bookmark" size={14} color={colors.textPrimary} />
                <Text style={styles.batchActionText}>Pin</Text>
              </Pressable>
            ) : null}
            {sortedSections.length > 0 && onBatchMovePagesToSection ? (
              <Pressable
                onPress={() => setBatchSectionPickerOpen((v) => !v)}
                style={styles.batchActionBtn}
              >
                <Feather name="folder" size={14} color={colors.textPrimary} />
                <Text style={styles.batchActionText}>Section</Text>
              </Pressable>
            ) : null}
            <Pressable
              onPress={() => {
                if (onRequestMovePagesToJournal) {
                  onRequestMovePagesToJournal(selectedIdsArray);
                } else if (selectedIdsArray[0]) {
                  onRequestMovePageToJournal(selectedIdsArray[0]);
                }
                exitBatchSelect();
              }}
              style={styles.batchActionBtn}
            >
              <Feather name="corner-up-right" size={14} color={colors.textPrimary} />
              <Text style={styles.batchActionText}>Move</Text>
            </Pressable>
            {onDuplicatePage ? (
              <Pressable
                onPress={() => {
                  hapticSelection();
                  void Promise.all(selectedIdsArray.map((id) => onDuplicatePage(id)));
                  exitBatchSelect();
                }}
                style={styles.batchActionBtn}
              >
                <Feather name="copy" size={14} color={colors.textPrimary} />
                <Text style={styles.batchActionText}>Duplicate</Text>
              </Pressable>
            ) : null}
            {onExportPage && selectedIdsArray.length === 1 ? (
              <Pressable
                onPress={() => {
                  const target = pages.find((p) => p.id === selectedIdsArray[0]);
                  if (target) onExportPage(target);
                  exitBatchSelect();
                }}
                style={styles.batchActionBtn}
              >
                <Feather name="share" size={14} color={colors.textPrimary} />
                <Text style={styles.batchActionText}>Export</Text>
              </Pressable>
            ) : null}
            <Pressable
              onPress={() => {
                hapticSelection();
                if (onSoftDeletePages) {
                  void onSoftDeletePages(selectedIdsArray);
                } else {
                  void Promise.all(selectedIdsArray.map((id) => onDeletePage(id)));
                }
                exitBatchSelect();
              }}
              style={[styles.batchActionBtn, styles.batchDeleteBtn]}
            >
              <Feather name="trash-2" size={14} color={colors.danger} />
              <Text style={[styles.batchActionText, { color: colors.danger }]}>Delete</Text>
            </Pressable>
          </ScrollView>
        </View>
      ) : null}
    </View>
  );
});

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    root: {
      flex: 1,
    },
    scroll: {
      flex: 1,
    },
    content: {
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.md,
      paddingBottom: spacing.xxl,
      gap: spacing.md,
    },
    topRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    batchHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    batchTitle: {
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 15,
      color: colors.accent,
    },
    summaryText: {
      fontFamily: fontFamilies.sans,
      fontSize: 12.5,
      color: colors.textTertiary,
      letterSpacing: 0.2,
    },
    topActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
    },
    controlsWrap: {
      gap: spacing.xs,
    },
    controlsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    sortPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radii.pill,
      backgroundColor: colors.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    sortPillText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.textSecondary,
    },
    sortChipsRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.xs,
    },
    viewToggleBtn: {
      width: 34,
      height: 34,
      borderRadius: radii.sm,
      backgroundColor: colors.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    errorBox: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs + 2,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      borderRadius: radii.sm,
      backgroundColor: colors.dangerSoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.dangerBorder,
    },
    errorText: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.sans,
      fontSize: 12.5,
      lineHeight: 17,
      color: colors.danger,
    },
    primaryBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: spacing.md,
      paddingVertical: 7,
      borderRadius: radii.pill,
      backgroundColor: colors.accent,
    },
    primaryBtnText: {
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 13,
      color: colors.surface,
    },
    secondaryBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: spacing.sm + 2,
      paddingVertical: 7,
      borderRadius: radii.pill,
      backgroundColor: colors.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    secondaryBtnText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 13,
      color: colors.textSecondary,
    },
    inlineFormCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
      borderRadius: radii.md,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    inlineInput: {
      flex: 1,
      minWidth: 0,
      fontFamily: fontFamilies.sans,
      fontSize: 14.5,
      color: colors.textPrimary,
      paddingHorizontal: spacing.xs,
      paddingVertical: spacing.xs,
    },
    inlineSaveBtn: {
      minWidth: 52,
      paddingHorizontal: spacing.md,
      paddingVertical: 7,
      borderRadius: radii.sm,
      backgroundColor: colors.accent,
      alignItems: 'center',
      justifyContent: 'center',
    },
    inlineSaveBtnDisabled: {
      opacity: 0.45,
    },
    inlineSaveText: {
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 13,
      color: colors.surface,
    },
    iconCancelBtn: {
      width: 40,
      height: 40,
      alignItems: 'center',
      justifyContent: 'center',
    },
    emptyWrap: {
      alignItems: 'center',
      gap: spacing.sm,
      paddingVertical: spacing.md,
    },
    sectionBlock: {
      gap: spacing.xs,
    },
    nestedSectionBlock: {
      borderLeftWidth: StyleSheet.hairlineWidth,
      borderLeftColor: colors.border,
      paddingLeft: spacing.sm,
    },
    sectionHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: 4,
    },
    sectionHeaderLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      flex: 1,
      minWidth: 0,
    },
    sectionTitle: {
      fontFamily: fontFamilies.sansSemibold,
      fontSize: 12,
      letterSpacing: 0.8,
      textTransform: 'uppercase',
      color: colors.textSecondary,
      flexShrink: 1,
    },
    sectionCount: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      color: colors.textTertiary,
    },
    sectionHeaderRight: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
    },
    sectionIconBtn: {
      width: 36,
      height: 36,
      borderRadius: radii.sm,
      alignItems: 'center',
      justifyContent: 'center',
    },
    pagesList: {
      gap: spacing.xs,
    },
    pagesGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'space-between',
      gap: spacing.xs + 2,
    },
    gridCard: {
      width: '48.2%',
      minHeight: 118,
      padding: spacing.sm + 2,
      borderRadius: radii.md,
      backgroundColor: colors.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      gap: 5,
    },
    gridCardSelected: {
      borderColor: colors.accent,
      backgroundColor: colors.accentSoft,
    },
    gridCardTop: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    gridTitle: {
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 15.5,
      lineHeight: 20,
      color: colors.textPrimary,
    },
    gridPreview: {
      fontFamily: fontFamilies.sans,
      fontSize: 12,
      lineHeight: 16.5,
      color: colors.textTertiary,
    },
    swipeWrap: {
      borderRadius: radii.md,
      overflow: 'hidden',
    },
    pageCardWrap: {
      borderRadius: radii.md,
      backgroundColor: colors.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      overflow: 'hidden',
    },
    pageCard: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm + 2,
      gap: spacing.sm,
    },
    pageCardSelected: {
      backgroundColor: colors.accentSoft,
    },
    pageCardBody: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    pageTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
    },
    pageTitle: {
      flexShrink: 1,
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 16,
      color: colors.textPrimary,
      lineHeight: 21,
    },
    pagePreview: {
      fontFamily: fontFamilies.sans,
      fontSize: 12.5,
      color: colors.textTertiary,
      lineHeight: 17,
    },
    pageCardRight: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
    },
    pageDate: {
      fontFamily: fontFamilies.sans,
      fontSize: 11.5,
      color: colors.textTertiary,
    },
    checkCircle: {
      width: 20,
      height: 20,
      borderRadius: 10,
      borderWidth: 1.5,
      borderColor: colors.accentMuted,
      backgroundColor: colors.surface,
      alignItems: 'center',
      justifyContent: 'center',
    },
    checkCircleSelected: {
      backgroundColor: colors.accent,
      borderColor: colors.accent,
    },
    moreBtn: {
      width: 36,
      height: 36,
      borderRadius: radii.sm,
      alignItems: 'center',
      justifyContent: 'center',
    },
    moreBtnOpen: {
      backgroundColor: colors.surfaceElevated,
    },
    actionTray: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      justifyContent: 'flex-end',
      gap: spacing.xs,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
      backgroundColor: colors.surfaceElevated,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    trayBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: spacing.sm,
      paddingVertical: 5,
      borderRadius: radii.sm,
    },
    trayBtnText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.textSecondary,
    },
    sectionPickerRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.xs,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs + 2,
      backgroundColor: colors.surfaceElevated,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    sectionChip: {
      paddingHorizontal: spacing.sm + 2,
      paddingVertical: 5,
      borderRadius: radii.pill,
      backgroundColor: colors.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    sectionChipActive: {
      backgroundColor: colors.accent,
      borderColor: colors.accent,
    },
    sectionChipText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12,
      color: colors.textSecondary,
    },
    sectionChipTextActive: {
      color: colors.surface,
    },
    emptySectionRow: {
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm + 2,
      borderRadius: radii.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderStyle: 'dashed',
      borderColor: colors.border,
    },
    emptySectionText: {
      fontFamily: fontFamilies.sans,
      fontSize: 13,
      color: colors.textTertiary,
    },
    batchBarWrap: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.surface,
      paddingVertical: spacing.xs + 2,
      gap: spacing.xs,
    },
    batchSectionChips: {
      flexDirection: 'row',
      gap: spacing.xs,
      paddingHorizontal: spacing.md,
    },
    batchBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      paddingHorizontal: spacing.md,
    },
    batchActionBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: radii.pill,
      backgroundColor: colors.background,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    batchDeleteBtn: {
      backgroundColor: colors.dangerSoft,
      borderColor: colors.dangerBorder,
    },
    batchActionText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12.5,
      color: colors.textPrimary,
    },
    pressed: {
      opacity: 0.72,
    },
  });
}
