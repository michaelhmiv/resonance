/**
 * Resonance color system — Light (warm cream paper) & Dark (warm candlelit vellum).
 *
 * The palette stays restrained and warm across both appearances: cream paper /
 * soft white cards in light mode, warm obsidian / espresso cards in dark mode,
 * hairline borders (no heavy drop shadows), and a single restrained accent.
 *
 * See design spec §2.1.
 */

export type ThemePreference = 'auto' | 'light' | 'dark' | 'warm_night';
export type ResolvedTheme = 'light' | 'dark' | 'warm_night';

export interface ThemeColors {
  /** Primary page canvas. */
  background: string;
  /** Card / elevated tile surface. */
  surface: string;
  /** Subtle secondary surface (tinted headers, nested boxes). */
  surfaceElevated: string;
  /** Hairline card border. */
  border: string;
  /** Primary accent — warm restrained brown (light) / warm parchment gold (dark). */
  accent: string;
  /** Muted accent for secondary chrome. */
  accentMuted: string;
  /** Soft accent tint for active pills, badges, and selected chips. */
  accentSoft: string;
  /** Primary ink color. */
  textPrimary: string;
  /** Secondary ink color. */
  textSecondary: string;
  /** Muted metadata ink. */
  textTertiary: string;
  /** Input placeholder text. */
  placeholder: string;

  // ── Highlight palette (Word tab) ──────────────────────────────
  highlightGold: string;
  highlightSage: string;
  highlightRose: string;
  highlightSlate: string;

  /** Footnote / resonance mark — quiet gold. */
  resonance: string;

  // ── Semantic status colors ────────────────────────────────────
  danger: string;
  dangerSoft: string;
  dangerBorder: string;
  success: string;
  successSoft: string;
  successBorder: string;
  overlayBackdrop: string;
}

export const lightColors: ThemeColors = {
  background: '#faf9f6',
  surface: '#ffffff',
  surfaceElevated: '#f5f2ec',
  border: '#e8e5e0',
  accent: '#8b7355',
  accentMuted: '#a89880',
  accentSoft: '#f3ede2',
  textPrimary: '#3a3530',
  textSecondary: '#7a7368',
  textTertiary: '#9a9388',
  placeholder: '#b8b0a4',

  highlightGold: '#d4a574',
  highlightSage: '#a8b89e',
  highlightRose: '#c9a0a0',
  highlightSlate: '#7a8db0',

  resonance: '#c9a25a',

  danger: '#a85c5c',
  dangerSoft: '#fbf2ef',
  dangerBorder: '#ead3cc',
  success: '#2f603d',
  successSoft: '#edf5ef',
  successBorder: '#cfe2d4',
  overlayBackdrop: 'rgba(28, 25, 21, 0.42)',
};

export const darkColors: ThemeColors = {
  background: '#171512',
  surface: '#211e1a',
  surfaceElevated: '#2a2620',
  border: '#353028',
  accent: '#c9a97c',
  accentMuted: '#9b8568',
  accentSoft: '#2c261e',
  textPrimary: '#ede7dc',
  textSecondary: '#b4aa9c',
  textTertiary: '#8c8274',
  placeholder: '#6d655a',

  highlightGold: '#d4a574',
  highlightSage: '#8fa684',
  highlightRose: '#c48f8f',
  highlightSlate: '#7a93ba',

  resonance: '#dfb973',

  danger: '#d47d7d',
  dangerSoft: '#2e2020',
  dangerBorder: '#523434',
  success: '#6ca87c',
  successSoft: '#1e2b22',
  successBorder: '#324a39',
  overlayBackdrop: 'rgba(8, 7, 6, 0.68)',
};

export const warmNightColors: ThemeColors = {
  background: '#130F0B',
  surface: '#1C1611',
  surfaceElevated: '#251D16',
  border: '#34291E',
  accent: '#D4A56A',
  accentMuted: '#9A784E',
  accentSoft: '#2A2016',
  textPrimary: '#E4D5BC',
  textSecondary: '#B39F82',
  textTertiary: '#85735B',
  placeholder: '#665743',

  highlightGold: '#D4A56A',
  highlightSage: '#8F9B74',
  highlightRose: '#BC8478',
  highlightSlate: '#808B9A',

  resonance: '#E2B46E',

  danger: '#CF7A6B',
  dangerSoft: '#2C1C18',
  dangerBorder: '#50302A',
  success: '#7BA072',
  successSoft: '#1E271C',
  successBorder: '#344430',
  overlayBackdrop: 'rgba(8, 5, 3, 0.74)',
};

/** Default static light palette kept for backwards compatibility with legacy consumers. */
export const colors = lightColors;

export type ColorToken = keyof ThemeColors;

/** The curated text-highlight set, in display order. */
export const highlightPalette = [
  lightColors.highlightGold,
  lightColors.highlightSage,
  lightColors.highlightRose,
  lightColors.highlightSlate,
] as const;

export type HighlightColor = (typeof highlightPalette)[number];

/**
 * Convert a hex color (#rrggbb) to an rgba() string with the given alpha.
 * Used for highlight backgrounds — the base color is too saturated as a
 * full fill, so we render it at ~28-30% opacity against paper.
 */
export function withAlpha(hex: string, alpha: number): string {
  const m = hex.replace('#', '');
  const r = parseInt(m.slice(0, 2), 16);
  const g = parseInt(m.slice(2, 4), 16);
  const b = parseInt(m.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// ── Reader Palettes (Light Warm Cream Paper & Dark Candlelit Paper) ──────────

export interface ReaderThemePalette {
  background: string;
  surface: string;
  surfaceElevated: string;
  border: string;
  textPrimary: string;
  textSecondary: string;
  textTertiary: string;
  accent: string;
  accentMuted: string;
  quoteBar: string;
  searchMatchBg: string;
  searchMatchActiveBg: string;
  selectionBg: string;
  highlightAlpha: number;
}

export const lightReaderPalette: ReaderThemePalette = {
  background: '#faf9f6',
  surface: '#ffffff',
  surfaceElevated: '#f5f2ec',
  border: '#e8e5e0',
  textPrimary: '#3a3530',
  textSecondary: '#7a7368',
  textTertiary: '#9a9388',
  accent: '#8b7355',
  accentMuted: '#a89880',
  quoteBar: '#d5cbbd',
  searchMatchBg: 'rgba(212, 165, 116, 0.34)',
  searchMatchActiveBg: 'rgba(201, 162, 90, 0.62)',
  selectionBg: 'rgba(139, 115, 85, 0.22)',
  highlightAlpha: 0.30,
};

export const darkReaderPalette: ReaderThemePalette = {
  background: '#171512',
  surface: '#211e1a',
  surfaceElevated: '#2a2620',
  border: '#353028',
  textPrimary: '#ede7dc',
  textSecondary: '#b4aa9c',
  textTertiary: '#8c8274',
  accent: '#c9a97c',
  accentMuted: '#9b8568',
  quoteBar: '#4c4337',
  searchMatchBg: 'rgba(212, 165, 116, 0.28)',
  searchMatchActiveBg: 'rgba(223, 185, 115, 0.52)',
  selectionBg: 'rgba(201, 169, 124, 0.26)',
  highlightAlpha: 0.26,
};

export const warmNightReaderPalette: ReaderThemePalette = {
  background: '#130F0B',
  surface: '#1C1611',
  surfaceElevated: '#251D16',
  border: '#34291E',
  textPrimary: '#E4D5BC',
  textSecondary: '#B39F82',
  textTertiary: '#85735B',
  accent: '#D4A56A',
  accentMuted: '#9A784E',
  quoteBar: '#4E3C2A',
  searchMatchBg: 'rgba(212, 165, 106, 0.26)',
  searchMatchActiveBg: 'rgba(226, 180, 110, 0.50)',
  selectionBg: 'rgba(212, 165, 106, 0.24)',
  highlightAlpha: 0.24,
};

export const readerPalette: ReaderThemePalette = lightReaderPalette;

export const highlightColorMeta: ReadonlyArray<{
  color: HighlightColor;
  name: string;
  meaning: string;
}> = [
  { color: lightColors.highlightGold, name: 'Gold', meaning: 'Insight' },
  { color: lightColors.highlightSage, name: 'Sage', meaning: 'Practice' },
  { color: lightColors.highlightRose, name: 'Rose', meaning: 'Question' },
  { color: lightColors.highlightSlate, name: 'Slate', meaning: 'Theology' },
];
