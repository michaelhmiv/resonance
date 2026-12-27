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

const ThemeCoreContext = createContext<Omit<ThemeContextValue, 'reducedMotion'>>({
  preference: 'light',
  resolved: 'light',
  isDark: false,
  colors: lightColors,
  readerPalette: lightReaderPalette,
});

const ReducedMotionContext = createContext<boolean>(false);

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

  const coreValue = useMemo<Omit<ThemeContextValue, 'reducedMotion'>>(() => {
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
    };
  }, [preference, resolved]);

  return (
    <ThemeCoreContext.Provider value={coreValue}>
      <ReducedMotionContext.Provider value={reducedMotion}>
        {children}
      </ReducedMotionContext.Provider>
    </ThemeCoreContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const core = useContext(ThemeCoreContext);
  const reducedMotion = useContext(ReducedMotionContext);
  return useMemo(
    () => ({ ...core, reducedMotion }),
    [core, reducedMotion]
  );
}

export function useThemeColors(): ThemeColors {
  return useContext(ThemeCoreContext).colors;
}

export function useReaderPalette(): ReaderThemePalette {
  return useContext(ThemeCoreContext).readerPalette;
}

export function useReducedMotion(): boolean {
  return useContext(ReducedMotionContext);
}
