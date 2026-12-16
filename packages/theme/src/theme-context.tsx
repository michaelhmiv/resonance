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
  type ReaderThemePalette,
  type ResolvedTheme,
  type ThemeColors,
  type ThemePreference,
} from './colors';

export interface ThemeContextValue {
  preference: ThemePreference;
  resolved: ResolvedTheme;
  isDark: boolean;
  colors: ThemeColors;
  readerPalette: ReaderThemePalette;
}

const DEFAULT_THEME_VALUE: ThemeContextValue = {
  preference: 'light',
  resolved: 'light',
  isDark: false,
  colors: lightColors,
  readerPalette: lightReaderPalette,
};

const ThemeContext = createContext<ThemeContextValue>(DEFAULT_THEME_VALUE);

export interface ThemeProviderProps {
  preference?: ThemePreference;
  children: ReactNode;
}

export function ThemeProvider({
  preference = 'auto',
  children,
}: ThemeProviderProps): ReactNode {
  const systemScheme = useColorScheme();
  const value = useMemo<ThemeContextValue>(() => {
    const resolved: ResolvedTheme =
      preference === 'dark'
        ? 'dark'
        : preference === 'light'
          ? 'light'
          : systemScheme === 'dark'
            ? 'dark'
            : 'light';
    const isDark = resolved === 'dark';
    return {
      preference,
      resolved,
      isDark,
      colors: isDark ? darkColors : lightColors,
      readerPalette: isDark ? darkReaderPalette : lightReaderPalette,
    };
  }, [preference, systemScheme]);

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
