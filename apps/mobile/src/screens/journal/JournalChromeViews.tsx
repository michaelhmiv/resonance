/**
 * Lightweight chrome sub-views & header wiring hook for JournalScreen:
 *   - Zen Mode floating exit pill
 *   - Archived journal read-only banner
 *   - Quiet Binder page header & editable title
 *   - On This Day memory banner
 *   - Empty journal overlay prompt
 *   - `useJournalHeader` navigation header configuration
 */

import { useEffect, type ReactNode } from 'react';
import { Keyboard, Pressable, Text, TextInput, View } from 'react-native';
import { GestureDetector, type PanGesture } from 'react-native-gesture-handler';
import { Feather } from '@expo/vector-icons';
import { isTextSegment } from '@resonance/core/segmentModel';
import type { Journal, JournalPage, JournalSection, JournalSegment } from '@resonance/core/types';
import { FONT_SCALE_CAPS, spacing, type ThemeColors } from '@resonance/theme';
import { hapticSelection } from '@resonance/ui/haptics';
import {
  HeaderEngineDownloadPill,
  HeaderIconButton,
  HeaderSettingsButton,
  headerChromeStyles,
} from '../../components/HeaderChrome';
import { useJournalEditorChromeStore } from '../../journal/editorChromeStore';
import { PREF_OTD_DISMISSED, setUiPref } from '../../db/queries/uiPrefsQueries';
import type { JournalStyles } from './journalScreenStyles';
import { useJournalModalsStore } from './useJournalModalsStore';

export function JournalZenExitPill({
  topInset,
  colors,
  styles,
  onExit,
}: {
  topInset: number;
  colors: ThemeColors;
  styles: JournalStyles;
  onExit: () => void;
}): ReactNode {
  return (
    <View
      style={[styles.zenExitWrap, { top: Math.max(spacing.sm, topInset + 6) }]}
      pointerEvents="box-none"
    >
      <Pressable
        onPress={() => {
          hapticSelection();
          onExit();
        }}
        style={({ pressed }) => [styles.zenExitPill, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityLabel="Exit focus mode"
      >
        <Feather name="minimize-2" size={13} color={colors.textSecondary} />
        <Text style={styles.zenExitText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
          Done focusing
        </Text>
      </Pressable>
    </View>
  );
}

export function JournalArchivedBanner({
  journalId,
  colors,
  styles,
  onUnarchive,
}: {
  journalId: string;
  colors: ThemeColors;
  styles: JournalStyles;
  onUnarchive: (id: string) => Promise<void>;
}): ReactNode {
  return (
    <View style={styles.archivedBanner}>
      <View style={styles.archivedBannerLeft}>
        <Feather name="archive" size={14} color={colors.textSecondary} />
        <Text style={styles.archivedBannerText}>Archived</Text>
      </View>
      <Pressable
        onPress={() => void onUnarchive(journalId)}
        hitSlop={10}
        accessibilityRole="button"
        accessibilityLabel="Unarchive journal"
      >
        <Text style={styles.archivedBannerAction}>Unarchive</Text>
      </Pressable>
    </View>
  );
}

export function JournalBinderPageBar({
  activeJournal,
  activePage,
  activePageSection,
  activeJournalSegments,
  isActiveJournalArchived,
  pageTitleDraft,
  colors,
  styles,
  onChangeTitleDraft,
  onBackToIndex,
  onTogglePagePin,
  onRenamePage,
  onFocusTitle,
  onRequestMovePage,
}: {
  activeJournal: Journal | null;
  activePage: JournalPage;
  activePageSection: JournalSection | null;
  activeJournalSegments: JournalSegment[];
  isActiveJournalArchived: boolean;
  pageTitleDraft: string;
  colors: ThemeColors;
  styles: JournalStyles;
  onChangeTitleDraft: (val: string) => void;
  onBackToIndex: () => void;
  onTogglePagePin: (pageId: string) => Promise<unknown> | void;
  onRenamePage: (pageId: string, title: string) => Promise<void> | void;
  onFocusTitle: () => void;
  onRequestMovePage: (pageId: string) => void;
}): ReactNode {
  return (
    <View style={styles.binderPageBar}>
      <View style={styles.binderPageNavRow}>
        <Pressable
          onPress={onBackToIndex}
          hitSlop={8}
          style={({ pressed }) => [styles.binderBackBtn, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel="Back to binder index"
        >
          <Feather name="chevron-left" size={16} color={colors.accent} />
          <Text style={styles.binderBackText} numberOfLines={1}>
            {activePageSection?.name ?? activeJournal?.name ?? 'Binder'}
          </Text>
        </Pressable>
        {!isActiveJournalArchived ? (
          <View style={styles.binderNavActions}>
            <Pressable
              onPress={() => {
                hapticSelection();
                void onTogglePagePin(activePage.id);
              }}
              hitSlop={8}
              style={({ pressed }) => [styles.binderNavAction, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel={activePage.pinned ? 'Unpin page' : 'Pin page'}
            >
              <Feather
                name="bookmark"
                size={14}
                color={activePage.pinned ? colors.resonance : colors.textSecondary}
              />
            </Pressable>
            <Pressable
              onPress={() => {
                onFocusTitle();
                const pageSegs = activeJournalSegments.filter(isTextSegment);
                useJournalModalsStore.getState().setExportTarget({
                  title: activePage.title || 'Untitled page',
                  subtitle: activeJournal?.name,
                  bodyText: pageSegs.map((s) => s.text ?? '').join('\n\n'),
                });
              }}
              hitSlop={8}
              style={({ pressed }) => [styles.binderNavAction, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Export page"
            >
              <Feather name="share" size={14} color={colors.textSecondary} />
            </Pressable>
            <Pressable
              onPress={() => onRequestMovePage(activePage.id)}
              hitSlop={8}
              style={({ pressed }) => [styles.binderNavAction, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Move page to another journal"
            >
              <Feather name="corner-up-right" size={14} color={colors.textSecondary} />
              <Text style={styles.binderNavActionText}>Move</Text>
            </Pressable>
          </View>
        ) : null}
      </View>
      <TextInput
        value={pageTitleDraft}
        onFocus={onFocusTitle}
        onChangeText={onChangeTitleDraft}
        onBlur={() => {
          const trimmed = pageTitleDraft.trim() || 'Untitled page';
          if (trimmed !== activePage.title) {
            void onRenamePage(activePage.id, trimmed);
          }
        }}
        onSubmitEditing={() => {
          const trimmed = pageTitleDraft.trim() || 'Untitled page';
          if (trimmed !== activePage.title) {
            void onRenamePage(activePage.id, trimmed);
          }
        }}
        editable={!isActiveJournalArchived}
        placeholder="Page title…"
        placeholderTextColor={colors.placeholder}
        style={styles.binderPageTitleInput}
        returnKeyType="done"
        maxLength={80}
      />
    </View>
  );
}

export function JournalOnThisDayBanner({
  first,
  todayDate,
  colors,
  styles,
  onPressEntry,
  onDismiss,
}: {
  first: JournalSegment;
  todayDate: string;
  colors: ThemeColors;
  styles: JournalStyles;
  onPressEntry: (segId: string) => void;
  onDismiss: (todayDate: string) => void;
}): ReactNode {
  const yr = Number(first.parent_date?.slice(0, 4)) || 0;
  const yearsAgo = Math.max(1, (Number(todayDate.slice(0, 4)) || yr) - yr);
  return (
    <View style={styles.otdWrap}>
      <Pressable
        onPress={() => {
          hapticSelection();
          onPressEntry(first.id);
        }}
        style={({ pressed }) => [styles.otdCard, pressed && styles.pressed]}
        accessibilityRole="button"
      >
        <View style={styles.otdHeader}>
          <Text style={styles.otdLabel} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
            On This Day · {yearsAgo} {yearsAgo === 1 ? 'year' : 'years'} ago
          </Text>
          <Pressable
            onPress={(e) => {
              e.stopPropagation();
              onDismiss(todayDate);
              void setUiPref(PREF_OTD_DISMISSED, todayDate);
            }}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="Dismiss memory banner"
          >
            <Feather name="x" size={14} color={colors.textTertiary} />
          </Pressable>
        </View>
        <Text style={styles.otdSnippet} numberOfLines={2}>
          {first.text}
        </Text>
      </Pressable>
    </View>
  );
}

export function JournalEmptyOverlay({
  isActiveJournalArchived,
  colors,
  styles,
}: {
  isActiveJournalArchived: boolean;
  colors: ThemeColors;
  styles: JournalStyles;
}): ReactNode {
  return (
    <View style={styles.emptyOverlay} pointerEvents="box-none">
      <Text style={styles.emptyText} pointerEvents="none">
        {isActiveJournalArchived
          ? 'No entries in this archived journal.'
          : 'Whatever is real.'}
      </Text>
      {!isActiveJournalArchived ? (
        <Pressable
          onPress={() => {
            hapticSelection();
            useJournalModalsStore.getState().setTemplatesOpen(true);
          }}
          style={({ pressed }) => [styles.emptyTemplatePill, pressed && styles.pressed]}
          accessibilityRole="button"
        >
          <Feather name="file-text" size={13} color={colors.accent} />
          <Text
            style={styles.emptyTemplateText}
            maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
          >
            Templates
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function useJournalHeader({
  navigation,
  colors,
  styles,
  searchVisible,
  isMainJournal,
  activeJournal,
  hasSideJournals,
  selectionMode,
  selectedCount,
  showingBinderIndex,
  isActiveJournalArchived,
  headerQuickSwitchGesture,
  onSelectAll,
  onExitSelectionMode,
  onToggleSearch,
  onEnterZenMode,
  onOpenSettings,
  flushAllDrafts,
  blur,
}: {
  navigation: { setOptions: (opts: Record<string, unknown>) => void };
  colors: ThemeColors;
  styles: JournalStyles;
  searchVisible: boolean;
  isMainJournal: boolean;
  activeJournal: Journal | null;
  hasSideJournals: boolean;
  selectionMode: boolean;
  selectedCount: number;
  showingBinderIndex: boolean;
  isActiveJournalArchived: boolean;
  headerQuickSwitchGesture: PanGesture;
  onSelectAll: () => void;
  onExitSelectionMode: () => void;
  onToggleSearch: () => void;
  onEnterZenMode: () => void;
  onOpenSettings: () => void;
  flushAllDrafts: () => void;
  blur: () => void;
}) {
  useEffect(() => {
    const headerTitleLabel = isMainJournal
      ? 'Resonance'
      : (activeJournal?.name ?? 'Resonance');

    if (selectionMode) {
      navigation.setOptions({
        headerTitle: () => (
          <Text
            style={styles.selectionHeaderTitle}
            maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
          >
            {selectedCount} selected
          </Text>
        ),
        headerRight: () => (
          <View style={styles.selectionHeaderRight}>
            <Pressable
              onPress={onSelectAll}
              hitSlop={10}
              style={({ pressed }) => [styles.headerTextBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Select all entries"
            >
              <Text style={styles.headerActionText}>Select all</Text>
            </Pressable>
            <Pressable
              onPress={onExitSelectionMode}
              hitSlop={10}
              style={({ pressed }) => [styles.headerTextBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Cancel selection"
            >
              <Text style={styles.headerCancelText}>Cancel</Text>
            </Pressable>
          </View>
        ),
      });
      return;
    }

    navigation.setOptions({
      headerTitle: () => (
        <GestureDetector gesture={headerQuickSwitchGesture}>
          <Pressable
            onPress={() => {
              flushAllDrafts();
              Keyboard.dismiss();
              blur();
              useJournalModalsStore.getState().setSwitcherOpen(true);
            }}
            hitSlop={10}
            style={({ pressed }) => [styles.headerTitleBtn, pressed && { opacity: 0.65 }]}
            accessibilityRole="button"
            accessibilityLabel={`Switch journal. Current journal: ${headerTitleLabel}`}
          >
            {activeJournal?.icon ? (
              <Feather
                name={activeJournal.icon as keyof typeof Feather.glyphMap}
                size={15}
                color={activeJournal.accent_color || colors.accent}
              />
            ) : activeJournal?.accent_color ? (
              <View
                style={{
                  width: 9,
                  height: 9,
                  borderRadius: 4.5,
                  backgroundColor: activeJournal.accent_color,
                }}
              />
            ) : null}
            <Text
              style={styles.headerTitleText}
              numberOfLines={1}
              maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}
            >
              {headerTitleLabel}
            </Text>
            <Feather
              name="chevron-down"
              size={15}
              color={colors.textTertiary}
              style={hasSideJournals ? styles.headerChevron : styles.headerChevronSubtle}
            />
          </Pressable>
        </GestureDetector>
      ),
      headerRight: () => (
        <View style={headerChromeStyles.headerRight}>
          <HeaderEngineDownloadPill />
          {!showingBinderIndex && !isActiveJournalArchived ? (
            <HeaderIconButton
              icon="maximize-2"
              size={17}
              accessibilityLabel="Focus mode"
              onPress={() => {
                hapticSelection();
                onEnterZenMode();
              }}
            />
          ) : null}
          <HeaderIconButton
            icon="grid"
            size={18}
            accessibilityLabel="Memories and People"
            onPress={() => useJournalModalsStore.getState().openMemoriesSheet('gallery')}
          />
          <HeaderIconButton
            icon="search"
            active={searchVisible}
            accessibilityLabel="Search journal"
            onPress={() => {
              useJournalEditorChromeStore.getState().setAutocompleteToken(null);
              onToggleSearch();
            }}
          />
          <HeaderSettingsButton onPress={onOpenSettings} />
        </View>
      ),
    });
  }, [
    navigation,
    colors.textTertiary,
    colors.accent,
    styles,
    searchVisible,
    isMainJournal,
    activeJournal?.name,
    activeJournal?.accent_color,
    activeJournal?.icon,
    hasSideJournals,
    blur,
    flushAllDrafts,
    selectionMode,
    selectedCount,
    onSelectAll,
    onExitSelectionMode,
    onToggleSearch,
    onEnterZenMode,
    onOpenSettings,
    headerQuickSwitchGesture,
    showingBinderIndex,
    isActiveJournalArchived,
  ]);
}
