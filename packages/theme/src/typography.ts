/**
 * Resonance typography.
 *
 * Serif-forward reading experience: serif (Cormorant Garamond) for body text,
 * Scripture, and voice quotes; sans-serif (Inter) only for UI chrome — tabs,
 * buttons, metadata labels. Scripture and saint quotes render in serif italic.
 *
 * See design spec §2.2.
 *
 * Font families are loaded centrally in `App.tsx` via `@expo-google-fonts`
 * (mobile) or via Google Fonts `<link>` in layout.tsx (web).
 * These tokens resolve to the right family names on each platform so shared
 * screens never fall back to system fonts on native Android/iOS or web.
 */

import { Platform } from 'react-native';

/** TextStyle — plain object type, works on both react-native and react-native-web. */
type TextStyle = Record<string, any>;

const isWeb = Platform.OS === 'web';

export const fontFamilies = {
  serif: isWeb ? '"Cormorant Garamond", Georgia, serif' : 'CormorantGaramond_400Regular',
  serifMedium: isWeb ? '"Cormorant Garamond", Georgia, serif' : 'CormorantGaramond_500Medium',
  serifSemibold: isWeb ? '"Cormorant Garamond", Georgia, serif' : 'CormorantGaramond_600SemiBold',
  serifItalic: isWeb ? '"Cormorant Garamond", Georgia, serif' : 'CormorantGaramond_400Regular_Italic',
  sans: isWeb ? '"Inter", -apple-system, BlinkMacSystemFont, sans-serif' : 'Inter_400Regular',
  sansMedium: isWeb ? '"Inter", -apple-system, BlinkMacSystemFont, sans-serif' : 'Inter_500Medium',
  sansSemibold: isWeb ? '"Inter", -apple-system, BlinkMacSystemFont, sans-serif' : 'Inter_600SemiBold',
} as const;

export type FontFamily = keyof typeof fontFamilies;

/**
 * Helper for font weights on web only: on Android native, pairing `fontWeight`
 * with a weight-specific `@expo-google-fonts` family name (like `Inter_600SemiBold`)
 * can cause Android to ignore the custom font and fall back to Roboto.
 */
export function webFontWeight(
  weight: '400' | '500' | '600' | '700'
): { fontWeight?: '400' | '500' | '600' | '700' } {
  return isWeb ? { fontWeight: weight } : {};
}

/** Serif body/quote text. */
export const serifText: TextStyle = {
  fontFamily: fontFamilies.serif,
  fontSize: 18,
  lineHeight: 28,
  color: undefined, // set by caller via theme text color
};

/** Scripture and saint quotes — serif italic to mark quoted, living text. */
export const serifQuote: TextStyle = {
  fontFamily: fontFamilies.serifItalic,
  fontStyle: 'italic',
  fontSize: 19,
  lineHeight: 30,
  color: undefined,
};

/** Sans-serif UI chrome (tabs, buttons, metadata labels). */
export const sansText: TextStyle = {
  fontFamily: fontFamilies.sans,
  fontSize: 15,
  lineHeight: 22,
  color: undefined,
};

/** Small metadata / source line. */
export const metadataText: TextStyle = {
  fontFamily: fontFamilies.sans,
  fontSize: 12,
  lineHeight: 18,
  letterSpacing: 0.3,
  color: undefined,
};

/** Screen title in the header. */
export const headerTitle: TextStyle = {
  fontFamily: fontFamilies.serifSemibold,
  ...webFontWeight('600'),
  fontSize: 22,
  letterSpacing: 0.4,
  color: undefined,
};

/**
 * Safe Dynamic Type caps for fixed-height chrome vs body copy.
 * Prevents clipped tab labels, wrapped header pills, and broken PIN keypads
 * when system font size is raised sharply.
 */
export const FONT_SCALE_CAPS = {
  compact: 1.15, // tab labels, tiny badges, calendar day numbers, PIN digits
  chrome: 1.25,  // headers, pills, chips, buttons, segmented controls, toasts
  body: 1.6,     // modal copy, card previews, settings rows
} as const;

