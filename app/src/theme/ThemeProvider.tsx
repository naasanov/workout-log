import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react';
import { Platform, useColorScheme } from 'react-native';
import { darkPalette, elevations, lightPalette, radii, sizes, spacing, typeScale, type ColorScheme, type ElevationLevel, type Palette } from './tokens';

export type Theme = {
  scheme: ColorScheme;
  colors: Palette;
  spacing: typeof spacing;
  radii: typeof radii;
  sizes: typeof sizes;
  type: typeof typeScale;
  elevation: (level: ElevationLevel) => { boxShadow: string };
};

function buildTheme(scheme: ColorScheme): Theme {
  return {
    scheme,
    colors: scheme === 'dark' ? darkPalette : lightPalette,
    spacing,
    radii,
    sizes,
    type: typeScale,
    elevation: (level) => ({ boxShadow: elevations[level][scheme] }),
  };
}

const ThemeContext = createContext<Theme>(buildTheme('light'));

/** Follows the system color scheme; `override` forces light or dark for a subtree (the showcase toggle). */
export function ThemeProvider({ override, children }: { override?: ColorScheme | null; children: ReactNode }) {
  const system = useColorScheme();
  const scheme: ColorScheme = override ?? (system === 'dark' ? 'dark' : 'light');
  const theme = useMemo(() => buildTheme(scheme), [scheme]);
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    // The page behind the app (overscroll, short pages) follows the theme, not the browser default.
    for (const el of [document.documentElement, document.body]) el.style.backgroundColor = theme.colors.background;
    document.documentElement.style.colorScheme = scheme;
  }, [scheme, theme]);
  return <ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider>;
}

export function useTheme(): Theme {
  return useContext(ThemeContext);
}
