/**
 * BinderIndexView — calm Quiet Binder index (1-level collapsible Sections +
 * Unfiled + Titled Pages) for side journals with `layout_mode === 'binder'`.
 *
 * Strictly adheres to Resonance's calm-paper aesthetic using `@resonance/theme`
 * tokens only, with full Light & Dark mode parity.
 */

import { useCallback, useMemo, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useKeyboardHeight } from '../utils/useKeyboardHeight';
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
  fontFamilies,
  radii,
  spacing,
  useTheme,
  type ThemeColors,
} from '@resonance/theme';

export interface BinderIndexViewProps {
  journal: Journal;
  sections: JournalSection[];
  pages: JournalPage[];
  segments: JournalSegment[];
  isArchived: boolean;
  onOpenPage: (pageId: string) => void;
  onCreatePage: (opts?: { title?: string; sectionId?: string | null }) => Promise<void>;
  onCreateSection: (name: string) => Promise<void>;
  onRenameSection: (sectionId: string, name: string) => Promise<void>;
  onDeleteSection: (sectionId: string) => Promise<void>;
  onMovePageToSection: (pageId: string, sectionId: string | null) => Promise<void>;
  onRequestMovePageToJournal: (pageId: string) => void;
  onDeletePage: (pageId: string) => Promise<void>;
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

export function BinderIndexView({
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
}: BinderIndexViewProps): ReactNode {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const keyboardHeight = useKeyboardHeight();

  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(
    () => new Set()
  );
  const [creatingSection, setCreatingSection] = useState(false);
  const [newSectionName, setNewSectionName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const [sectionMenuId, setSectionMenuId] = useState<string | null>(null);
  const [renamingSectionId, setRenamingSectionId] = useState<string | null>(null);
  const [renameSectionText, setRenameSectionText] = useState('');

  const [pageMenuId, setPageMenuId] = useState<string | null>(null);
  const [movingSectionPageId, setMovingSectionPageId] = useState<string | null>(null);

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

  const sortedSections = useMemo(
    () =>
      [...sections].sort((a, b) => {
        if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
        return a.created_at - b.created_at;
      }),
    [sections]
  );

  const pagesBySection = useMemo(() => {
    const validSectionIds = new Set(sortedSections.map((s) => s.id));
    const grouped = new Map<string, JournalPage[]>();
    const unfiled: JournalPage[] = [];

    const sortedPages = [...pages].sort((a, b) => {
      if (a.updated_at !== b.updated_at) return b.updated_at - a.updated_at;
      return b.created_at - a.created_at;
    });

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
  }, [sortedSections, pages]);

  const toggleSection = useCallback((sectionId: string) => {
    setCollapsedSections((prev) => {
      const next = new Set(prev);
      if (next.has(sectionId)) next.delete(sectionId);
      else next.add(sectionId);
      return next;
    });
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
      await onCreateSection(trimmed);
      setNewSectionName('');
      setCreatingSection(false);
    } catch (err) {
      setErrorText(
        err instanceof Error ? err.message : 'Could not create section. Please try again.'
      );
    } finally {
      setSubmitting(false);
    }
  }, [newSectionName, submitting, onCreateSection]);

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
      Alert.alert(
        `Delete "${page.title}"?`,
        'This permanently removes the page and its writing from this device.',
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
    [onDeletePage]
  );

  const renderPageRow = (page: JournalPage) => {
    const pageSegs = segmentsByPageId.get(page.id) ?? [];
    const preview = buildPagePreview(pageSegs);
    const dateLabel = new Date(page.updated_at || page.created_at || Date.now()).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    const menuOpen = pageMenuId === page.id;
    const sectionPickerOpen = movingSectionPageId === page.id;

    return (
      <View key={page.id} style={styles.pageCardWrap}>
        <Pressable
          onPress={() => {
            setPageMenuId(null);
            setMovingSectionPageId(null);
            onOpenPage(page.id);
          }}
          style={({ pressed }) => [styles.pageCard, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel={`Open page ${page.title}`}
        >
          <View style={styles.pageCardBody}>
            <Text style={styles.pageTitle} numberOfLines={1}>
              {page.title || 'Untitled page'}
            </Text>
            <Text style={styles.pagePreview} numberOfLines={1}>
              {preview}
            </Text>
          </View>
          <View style={styles.pageCardRight}>
            <Text style={styles.pageDate}>{dateLabel}</Text>
            {!isArchived ? (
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

        {menuOpen && !isArchived ? (
          <View style={styles.actionTray}>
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
              <Text style={styles.trayBtnText}>Move journal</Text>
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
            {sortedSections.map((sec) => {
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
                    {sec.name}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}
      </View>
    );
  };

  const isEmpty = sortedSections.length === 0 && pages.length === 0;
  const summaryLabel =
    sortedSections.length > 0
      ? `${sortedSections.length} ${sortedSections.length === 1 ? 'section' : 'sections'} · ${pages.length} ${pages.length === 1 ? 'page' : 'pages'}`
      : `${pages.length} ${pages.length === 1 ? 'page' : 'pages'}`;

  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={[styles.content, keyboardHeight > 0 && { paddingBottom: keyboardHeight + 48 }]}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
    >
      {/* ── Quiet top action bar ──────────────────────────────────────────── */}
      <View style={styles.topRow}>
        <Text style={styles.summaryText}>{summaryLabel}</Text>
        {!isArchived ? (
          <View style={styles.topActions}>
            <Pressable
              onPress={() => {
                setSectionMenuId(null);
                setPageMenuId(null);
                setErrorText(null);
                setCreatingSection((v) => !v);
              }}
              disabled={submitting}
              style={({ pressed }) => [styles.secondaryBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="New section"
            >
              <Feather name="folder-plus" size={14} color={colors.textSecondary} />
              <Text style={styles.secondaryBtnText}>Section</Text>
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
              <Text style={styles.primaryBtnText}>New page</Text>
            </Pressable>
          </View>
        ) : null}
      </View>

      {errorText ? (
        <View style={styles.errorBox}>
          <Feather name="alert-circle" size={14} color={colors.danger} />
          <Text style={styles.errorText}>{errorText}</Text>
        </View>
      ) : null}

      {/* ── Inline + New section form ─────────────────────────────────────── */}
      {creatingSection && !isArchived ? (
        <View style={styles.inlineFormCard}>
          <TextInput
            value={newSectionName}
            onChangeText={(txt) => {
              setNewSectionName(txt);
              if (errorText) setErrorText(null);
            }}
            placeholder="Section name (e.g. Studies, Ideas)…"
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

      {/* ── Empty binder state ────────────────────────────────────────────── */}
      {isEmpty ? (
        <View style={styles.emptyWrap}>
          <Text style={styles.emptyTitle}>
            {isArchived
              ? 'No pages in this archived binder.'
              : `A quiet binder for ${journal.name}.`}
          </Text>
          {!isArchived ? (
            <Text style={styles.emptySubtitle}>
              Group notes into gentle sections, or start with a single titled page.
            </Text>
          ) : null}
          {!isArchived ? (
            <View style={styles.emptyBtns}>
              <Pressable
                onPress={() => void handleCreatePageGuarded({ sectionId: null })}
                disabled={submitting}
                style={({ pressed }) => [
                  styles.primaryBtn,
                  submitting && styles.inlineSaveBtnDisabled,
                  pressed && styles.pressed,
                ]}
              >
                <Feather name="plus" size={14} color={colors.surface} />
                <Text style={styles.primaryBtnText}>Start first page</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  setErrorText(null);
                  setCreatingSection(true);
                }}
                disabled={submitting}
                style={({ pressed }) => [styles.secondaryBtn, pressed && styles.pressed]}
              >
                <Feather name="folder-plus" size={14} color={colors.textSecondary} />
                <Text style={styles.secondaryBtnText}>Add section</Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      ) : null}

      {/* ── Collapsible Sections ──────────────────────────────────────────── */}
      {sortedSections.map((section) => {
        const sectionPages = pagesBySection.grouped.get(section.id) ?? [];
        const isCollapsed = collapsedSections.has(section.id);
        const menuOpen = sectionMenuId === section.id;
        const isRenaming = renamingSectionId === section.id;

        return (
          <View key={section.id} style={styles.sectionBlock}>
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

                {!isArchived ? (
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

            {menuOpen && !isArchived ? (
              <View style={styles.actionTray}>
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
                  <Text style={[styles.trayBtnText, { color: colors.danger }]}>
                    Delete section
                  </Text>
                </Pressable>
              </View>
            ) : null}

            {!isCollapsed ? (
              sectionPages.length > 0 ? (
                <View style={styles.pagesList}>
                  {sectionPages.map((p) => renderPageRow(p))}
                </View>
              ) : (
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
              )
            ) : null}
          </View>
        );
      })}

      {/* ── Unfiled Pages ─────────────────────────────────────────────────── */}
      {pagesBySection.unfiled.length > 0 ? (
        <View style={styles.sectionBlock}>
          {sortedSections.length > 0 ? (
            <View style={styles.sectionHeader}>
              <View style={styles.sectionHeaderLeft}>
                <Text style={styles.sectionTitle}>Unfiled</Text>
                <Text style={styles.sectionCount}>{pagesBySection.unfiled.length}</Text>
              </View>
            </View>
          ) : null}
          <View style={styles.pagesList}>
            {pagesBySection.unfiled.map((p) => renderPageRow(p))}
          </View>
        </View>
      ) : null}
    </ScrollView>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    scroll: {
      flex: 1,
    },
    content: {
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.md,
      paddingBottom: spacing.xxl,
      gap: spacing.lg,
    },
    topRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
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
      paddingVertical: spacing.xxl,
      paddingHorizontal: spacing.md,
      alignItems: 'center',
      gap: spacing.sm,
    },
    emptyTitle: {
      fontFamily: fontFamilies.serif,
      fontSize: 18,
      color: colors.textSecondary,
      textAlign: 'center',
    },
    emptySubtitle: {
      fontFamily: fontFamilies.sans,
      fontSize: 13.5,
      color: colors.textTertiary,
      textAlign: 'center',
      lineHeight: 20,
      maxWidth: 280,
    },
    emptyBtns: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      marginTop: spacing.sm,
    },
    sectionBlock: {
      gap: spacing.xs,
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
      width: 40,
      height: 40,
      borderRadius: radii.sm,
      alignItems: 'center',
      justifyContent: 'center',
    },
    pagesList: {
      gap: spacing.xs,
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
      paddingVertical: spacing.sm + 3,
      gap: spacing.sm,
    },
    pageCardBody: {
      flex: 1,
      minWidth: 0,
      gap: 3,
    },
    pageTitle: {
      fontFamily: fontFamilies.serifSemibold,
      fontSize: 16,
      color: colors.textPrimary,
      lineHeight: 22,
    },
    pagePreview: {
      fontFamily: fontFamilies.sans,
      fontSize: 13,
      color: colors.textTertiary,
      lineHeight: 18,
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
    moreBtn: {
      width: 40,
      height: 40,
      borderRadius: radii.sm,
      alignItems: 'center',
      justifyContent: 'center',
    },
    moreBtnOpen: {
      backgroundColor: colors.surfaceElevated,
    },
    actionTray: {
      flexDirection: 'row',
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
      gap: 5,
      paddingHorizontal: spacing.sm,
      paddingVertical: 5,
      borderRadius: radii.sm,
    },
    trayBtnText: {
      fontFamily: fontFamilies.sansMedium,
      fontSize: 12.5,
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
      paddingVertical: 4,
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
    pressed: {
      opacity: 0.72,
    },
  });
}
