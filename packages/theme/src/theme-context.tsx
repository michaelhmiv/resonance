/**
 * Theme context — drives live Light / Dark / Auto appearance across
 * Resonance's native and shared UI surfaces.
 */

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useColorScheme } from 'react-native';
import {
  darkColors,
  darkReaderPalette,
  lightColors,
  lightReaderPalette,
  warmNightColors,
  warmNightReaderPalette,
  type ReaderThemePalette,
  type ResolvedTheme,
  type ThemeColors,
  type ThemePreference,
} from './colors';
import { useSystemReducedMotion } from './reducedMotion';

export interface ThemeContextValue {
  preference: ThemePreference;
  resolved: ResolvedTheme;
  isDark: boolean;
  colors: ThemeColors;
  readerPalette: ReaderThemePalette;
  reducedMotion: boolean;
}

const DEFAULT_THEME_VALUE: ThemeContextValue = {
  preference: 'light',
  resolved: 'light',
  isDark: false,
  colors: lightColors,
  readerPalette: lightReaderPalette,
  reducedMotion: false,
};

const ThemeContext = createContext<ThemeContextValue>(DEFAULT_THEME_VALUE);

export interface ThemeProviderProps {
  preference?: ThemePreference;
  reduceMotionOverride?: boolean;
  children: ReactNode;
}

export function ThemeProvider({
  preference = 'auto',
  reduceMotionOverride = false,
  children,
}: ThemeProviderProps): ReactNode {
  const systemScheme = useColorScheme();
  const systemReducedMotion = useSystemReducedMotion();
  const reducedMotion = Boolean(reduceMotionOverride) || systemReducedMotion;
  const value = useMemo<ThemeContextValue>(() => {
    const resolved: ResolvedTheme =
      preference === 'warm_night'
        ? 'warm_night'
        : preference === 'dark'
          ? 'dark'
          : preference === 'light'
            ? 'light'
            : systemScheme === 'dark'
              ? 'dark'
              : 'light';
    const isDark = resolved === 'dark' || resolved === 'warm_night';
    const colors =
      resolved === 'warm_night'
        ? warmNightColors
        : resolved === 'dark'
          ? darkColors
          : lightColors;
    const readerPalette =
      resolved === 'warm_night'
        ? warmNightReaderPalette
        : resolved === 'dark'
          ? darkReaderPalette
          : lightReaderPalette;
    return {
      preference,
      resolved,
      isDark,
      colors,
      readerPalette,
      reducedMotion,
    };
  }, [preference, systemScheme, reducedMotion]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}

export function useThemeColors(): ThemeColors {
  return useContext(ThemeContext).colors;
}

export function useReaderPalette(): ReaderThemePalette {
  return useContext(ThemeContext).readerPalette;
}

export function useReducedMotion(): boolean {
  return useContext(ThemeContext).reducedMotion;
}
