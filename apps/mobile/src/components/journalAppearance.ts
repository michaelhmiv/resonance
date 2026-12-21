/**
 * Curated calm paper-friendly journal accent colors and Feather icons (#52).
 */

import type { Feather } from '@expo/vector-icons';

export const JOURNAL_ACCENT_PALETTE = [
  '#8B7355',
  '#9A5B3E',
  '#6B7F5E',
  '#54738C',
  '#7D638A',
  '#A67C37',
  '#8C5362',
  '#5C6670',
] as const;

export const JOURNAL_ICON_OPTIONS: readonly (keyof typeof Feather.glyphMap)[] = [
  'book',
  'book-open',
  'feather',
  'sun',
  'moon',
  'compass',
  'heart',
  'bookmark',
  'edit-3',
  'coffee',
  'layers',
  'star',
] as const;
