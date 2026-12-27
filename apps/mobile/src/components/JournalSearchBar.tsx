/**
 * JournalSearchBar — memoized search input, match stepper, recent queries,
 * journal scope toggle, quick filter chips, date-range filters, and active
 * tag/person filter banners. Mounted only when search or a filter is active.
 */

import { memo, type ReactNode, type RefObject } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import type { DiaryPerson } from '@resonance/core';
import { FONT_SCALE_CAPS, type ThemeColors } from '@resonance/theme';
import { hapticSelection } from '@resonance/ui';
import type { JournalStyles } from '../screens/journal/journalScreenStyles';

export type DiaryFilter =
  | 'all'
  | 'starred'
  | 'text'
  | 'voice'
  | 'photo'
  | 'video'
  | 'week'
  | 'echoes';

export type DateRangeFilter = 'any' | '7d' | '30d' | 'year' | 'custom';

const FILTER_OPTIONS: ReadonlyArray<{ id: DiaryFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'starred', label: 'Starred' },
  { id: 'text', label: 'Writing' },
  { id: 'photo', label: 'Has photo' },
  { id: 'voice', label: 'Has voice' },
  { id: 'video', label: 'Videos' },
  { id: 'week', label: 'This week' },
  { id: 'echoes', label: 'Has echoes' },
];

const DATE_RANGE_OPTIONS: ReadonlyArray<{ id: DateRangeFilter; label: string }> = [
  { id: 'any', label: 'Any time' },
  { id: '7d', label: 'Last 7d' },
  { id: '30d', label: 'Last 30d' },
  { id: 'year', label: 'This year' },
  { id: 'custom', label: 'Custom…' },
];

export interface JournalSearchBarProps {
  searchVisible: boolean;
  searchInputRef: RefObject<TextInput | null>;
  searchInputDraft: string;
  isCrossJournalSearch: boolean;
  semanticSearching: boolean;
  isSearchActive: boolean;
  matchCount: number;
  activeSearchMatchIdx: number;
  recentSearches: string[];
  hasSideJournals: boolean;
  searchScope: 'current' | 'all';
  hasArchivedJournals: boolean;
  includeArchivedInSearch: boolean;
  activeFilter: DiaryFilter;
  existingTags: string[];
  activeTagFilter: string | null;
  dateRangeFilter: DateRangeFilter;
  customFromDate: string;
  customToDate: string;
  filterPerson: DiaryPerson | null;
  colors: ThemeColors;
  styles: JournalStyles;
  onCommitSearchQuery: (next: string, immediate?: boolean) => void;
  onRecordRecentSearch: (query: string) => void;
  onStepSearchMatch: (delta: number) => void;
  onClearRecentSearches: () => void;
  onSetSearchScope: (scope: 'current' | 'all') => void;
  onToggleIncludeArchived: () => void;
  onSetActiveFilter: (filter: DiaryFilter) => void;
  onOpenPeoplePicker: () => void;
  onToggleTagFilter: (tag: string) => void;
  onClearTagFilter: () => void;
  onSetDateRangeFilter: (range: DateRangeFilter) => void;
  onSetCustomFromDate: (val: string) => void;
  onSetCustomToDate: (val: string) => void;
  onClearPersonFilter: () => void;
}

export const JournalSearchBar = memo(function JournalSearchBar({
  searchVisible,
  searchInputRef,
  searchInputDraft,
  isCrossJournalSearch,
  semanticSearching,
  isSearchActive,
  matchCount,
  activeSearchMatchIdx,
  recentSearches,
  hasSideJournals,
  searchScope,
  hasArchivedJournals,
  includeArchivedInSearch,
  activeFilter,
  existingTags,
  activeTagFilter,
  dateRangeFilter,
  customFromDate,
  customToDate,
  filterPerson,
  colors,
  styles,
  onCommitSearchQuery,
  onRecordRecentSearch,
  onStepSearchMatch,
  onClearRecentSearches,
  onSetSearchScope,
  onToggleIncludeArchived,
  onSetActiveFilter,
  onOpenPeoplePicker,
  onToggleTagFilter,
  onClearTagFilter,
  onSetDateRangeFilter,
  onSetCustomFromDate,
  onSetCustomToDate,
  onClearPersonFilter,
}: JournalSearchBarProps): ReactNode {
  return (
    <View style={styles.searchBarWrap}>
      {searchVisible ? (
        <View style={styles.searchInputRow}>
          <Feather name="search" size={15} color={colors.textTertiary} />
          <TextInput
            ref={searchInputRef}
            value={searchInputDraft}
            onChangeText={(text) => onCommitSearchQuery(text)}
            onSubmitEditing={() => {
              onCommitSearchQuery(searchInputDraft, true);
              onRecordRecentSearch(searchInputDraft);
            }}
            placeholder={
              isCrossJournalSearch
                ? 'Search all journals…'
                : 'Search writings, voice notes, photos, #tags…'
            }
            placeholderTextColor={colors.placeholder}
            style={styles.searchInput}
            autoCapitalize="none"
            returnKeyType="search"
          />
          {semanticSearching ? (
            <ActivityIndicator size="small" color={colors.accent} />
          ) : searchInputDraft.length > 0 ? (
            <Pressable onPress={() => onCommitSearchQuery('', true)} hitSlop={8}>
              <Feather name="x" size={16} color={colors.textTertiary} />
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {/* Match counter & next/prev stepper (#44) */}
      {isSearchActive && matchCount > 0 ? (
        <View style={styles.matchStepperRow}>
          <Text style={styles.matchCountText} maxFontSizeMultiplier={FONT_SCALE_CAPS.chrome}>
            {activeSearchMatchIdx + 1} of {matchCount}
          </Text>
          <View style={styles.matchArrows}>
            <Pressable
              onPress={() => onStepSearchMatch(-1)}
              hitSlop={8}
              style={({ pressed }) => [styles.matchArrowBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Previous match"
            >
              <Feather name="arrow-up" size={14} color={colors.textPrimary} />
            </Pressable>
            <Pressable
              onPress={() => onStepSearchMatch(1)}
              hitSlop={8}
              style={({ pressed }) => [styles.matchArrowBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Next match"
            >
              <Feather name="arrow-down" size={14} color={colors.textPrimary} />
            </Pressable>
          </View>
        </View>
      ) : null}

      {/* Recent searches when query empty (#19) */}
      {searchVisible && searchInputDraft.trim().length === 0 && recentSearches.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.filterPillsRow}
        >
          {recentSearches.map((q) => (
            <Pressable
              key={q}
              onPress={() => {
                hapticSelection();
                onCommitSearchQuery(q, true);
              }}
              style={styles.recentChip}
              accessibilityRole="button"
            >
              <Feather name="clock" size={11} color={colors.textTertiary} />
              <Text style={styles.recentChipText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
                {q}
              </Text>
            </Pressable>
          ))}
          <Pressable
            onPress={onClearRecentSearches}
            style={styles.recentClearBtn}
            accessibilityRole="button"
          >
            <Text style={styles.recentClearText}>Clear</Text>
          </Pressable>
        </ScrollView>
      ) : null}

      {/* Journal scope toggle */}
      {searchVisible && hasSideJournals ? (
        <View style={styles.scopeRow}>
          <Pressable
            onPress={() => onSetSearchScope('current')}
            style={[styles.filterPill, searchScope === 'current' && styles.filterPillActive]}
            accessibilityRole="button"
            accessibilityState={{ selected: searchScope === 'current' }}
          >
            <Text
              style={[
                styles.filterPillText,
                searchScope === 'current' && styles.filterPillTextActive,
              ]}
              maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
            >
              This journal
            </Text>
          </Pressable>
          <Pressable
            onPress={() => onSetSearchScope('all')}
            style={[styles.filterPill, searchScope === 'all' && styles.filterPillActive]}
            accessibilityRole="button"
            accessibilityState={{ selected: searchScope === 'all' }}
          >
            <Text
              style={[
                styles.filterPillText,
                searchScope === 'all' && styles.filterPillTextActive,
              ]}
              maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
            >
              All journals
            </Text>
          </Pressable>
          {searchScope === 'all' && hasArchivedJournals ? (
            <Pressable
              onPress={onToggleIncludeArchived}
              style={[styles.filterPill, includeArchivedInSearch && styles.filterPillActive]}
              accessibilityRole="button"
              accessibilityState={{ selected: includeArchivedInSearch }}
            >
              <Text
                style={[
                  styles.filterPillText,
                  includeArchivedInSearch && styles.filterPillTextActive,
                ]}
                maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
              >
                Include archived
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {/* Quick filter chips for ALL users (#19, #42) */}
      {searchVisible ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.filterPillsRow}
        >
          {FILTER_OPTIONS.map((f) => (
            <Pressable
              key={f.id}
              onPress={() => {
                hapticSelection();
                onSetActiveFilter(f.id);
              }}
              style={({ pressed }) => [
                styles.filterPill,
                activeFilter === f.id && styles.filterPillActive,
                pressed && styles.pressed,
              ]}
              accessibilityRole="button"
              accessibilityState={{ selected: activeFilter === f.id }}
            >
              <Text
                style={[
                  styles.filterPillText,
                  activeFilter === f.id && styles.filterPillTextActive,
                ]}
                maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
              >
                {f.label}
              </Text>
            </Pressable>
          ))}
          <Pressable
            onPress={onOpenPeoplePicker}
            style={({ pressed }) => [styles.filterPill, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Filter by person"
          >
            <Text style={styles.filterPillText} maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}>
              People ▾
            </Text>
          </Pressable>
          {existingTags.slice(0, 6).map((tag) => (
            <Pressable
              key={`tag-${tag}`}
              onPress={() => {
                hapticSelection();
                onToggleTagFilter(tag);
              }}
              style={[
                styles.filterPill,
                activeTagFilter === tag && styles.filterPillActive,
              ]}
              accessibilityRole="button"
            >
              <Text
                style={[
                  styles.filterPillText,
                  activeTagFilter === tag && styles.filterPillTextActive,
                ]}
                maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
              >
                #{tag}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}

      {/* Date range filter chips (#45) */}
      {searchVisible ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.filterPillsRow}
        >
          {DATE_RANGE_OPTIONS.map((dr) => (
            <Pressable
              key={dr.id}
              onPress={() => {
                hapticSelection();
                onSetDateRangeFilter(dr.id);
              }}
              style={[
                styles.dateRangeChip,
                dateRangeFilter === dr.id && styles.dateRangeChipActive,
              ]}
              accessibilityRole="button"
            >
              <Text
                style={[
                  styles.dateRangeChipText,
                  dateRangeFilter === dr.id && styles.dateRangeChipTextActive,
                ]}
                maxFontSizeMultiplier={FONT_SCALE_CAPS.compact}
              >
                {dr.label}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}

      {searchVisible && dateRangeFilter === 'custom' ? (
        <View style={styles.customRangeRow}>
          <TextInput
            value={customFromDate}
            onChangeText={onSetCustomFromDate}
            placeholder="From YYYY-MM-DD"
            placeholderTextColor={colors.placeholder}
            style={styles.customRangeInput}
            autoCapitalize="none"
          />
          <Text style={styles.customRangeSep}>–</Text>
          <TextInput
            value={customToDate}
            onChangeText={onSetCustomToDate}
            placeholder="To YYYY-MM-DD"
            placeholderTextColor={colors.placeholder}
            style={styles.customRangeInput}
            autoCapitalize="none"
          />
        </View>
      ) : null}

      {activeTagFilter ? (
        <View style={styles.activePersonBanner}>
          <Feather name="hash" size={13} color={colors.accent} />
          <Text style={styles.activePersonText}>Filtered by #{activeTagFilter}</Text>
          <Pressable onPress={onClearTagFilter} hitSlop={10}>
            <Feather name="x" size={15} color={colors.textSecondary} />
          </Pressable>
        </View>
      ) : null}

      {filterPerson ? (
        <View style={styles.activePersonBanner}>
          <Feather name="user" size={13} color={colors.accent} />
          <Text style={styles.activePersonText}>
            Showing memories with {filterPerson.name}
          </Text>
          <Pressable
            onPress={onClearPersonFilter}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="Clear person filter"
          >
            <Feather name="x" size={15} color={colors.textSecondary} />
          </Pressable>
        </View>
      ) : null}
    </View>
  );
});
