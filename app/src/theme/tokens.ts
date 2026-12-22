export type ColorScheme = 'light' | 'dark';

export type Palette = {
  background: string;
  surface: string;
  surfaceRaised: string;
  surfaceMuted: string;
  border: string;
  borderStrong: string;
  text: string;
  textMuted: string;
  textSubtle: string;
  primary: string;
  onPrimary: string;
  primaryContainer: string;
  onPrimaryContainer: string;
  success: string;
  successContainer: string;
  warning: string;
  warningContainer: string;
  danger: string;
  onDanger: string;
  dangerContainer: string;
  scrim: string;
  skeleton: string;
  skeletonHighlight: string;
  inverseSurface: string;
  inverseText: string;
  inverseAction: string;
};

export const lightPalette: Palette = {
  background: '#F3F7F4',
  surface: '#FFFFFF',
  surfaceRaised: '#FFFFFF',
  surfaceMuted: '#E8EFEB',
  border: '#D3DED7',
  borderStrong: '#9DB0A5',
  text: '#13201A',
  textMuted: '#455A50',
  textSubtle: '#5C7066',
  primary: '#1B5E43',
  onPrimary: '#FFFFFF',
  primaryContainer: '#D3EBDD',
  onPrimaryContainer: '#0D3A28',
  success: '#2B7A4B',
  successContainer: '#DAF0E2',
  warning: '#955F0A',
  warningContainer: '#FBEBCB',
  danger: '#B3261E',
  onDanger: '#FFFFFF',
  dangerContainer: '#FADAD7',
  scrim: 'rgba(8, 16, 12, 0.5)',
  skeleton: '#C0CFC6',
  skeletonHighlight: '#D4E0D9',
  inverseSurface: '#1F2D26',
  inverseText: '#EEF5F1',
  inverseAction: '#8FDDB5',
};

export const darkPalette: Palette = {
  background: '#0C1310',
  surface: '#141D18',
  surfaceRaised: '#1B2621',
  surfaceMuted: '#1F2B25',
  border: '#2A3832',
  borderStrong: '#52665C',
  text: '#E8F1EC',
  textMuted: '#A9BCB2',
  textSubtle: '#8A9E94',
  primary: '#5CC08F',
  onPrimary: '#06241A',
  primaryContainer: '#1B4B38',
  onPrimaryContainer: '#C9EFDB',
  success: '#6FD49A',
  successContainer: '#173A29',
  warning: '#E8B552',
  warningContainer: '#40300F',
  danger: '#F28B82',
  onDanger: '#3A0A07',
  dangerContainer: '#4A1815',
  scrim: 'rgba(0, 0, 0, 0.6)',
  skeleton: '#33443B',
  skeletonHighlight: '#445950',
  inverseSurface: '#E3EEE8',
  inverseText: '#13201A',
  inverseAction: '#1B5E43',
};

export const spacing = { xxs: 2, xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32, xxxl: 48 } as const;

export const radii = { sm: 8, md: 12, lg: 16, xl: 24, pill: 999 } as const;

export const sizes = {
  minTap: 44,
  iconButton: 44,
  tabBarHeight: 60,
  topBarHeight: 56,
  inputHeight: 48,
  desktopBreakpoint: 900,
  assistantPanelWidth: 440,
  contentMaxWidth: 720,
} as const;

export type TextVariant =
  | 'display'
  | 'title'
  | 'heading'
  | 'body'
  | 'bodyStrong'
  | 'label'
  | 'caption'
  | 'overline'
  | 'numeric';

type TextStyleToken = {
  fontSize: number;
  lineHeight: number;
  fontWeight: '400' | '500' | '600' | '700';
  textTransform?: 'uppercase';
  letterSpacing?: number;
  fontVariant?: ('tabular-nums')[];
};

export const typeScale: Record<TextVariant, TextStyleToken> = {
  display: { fontSize: 32, lineHeight: 38, fontWeight: '700' },
  title: { fontSize: 22, lineHeight: 28, fontWeight: '700' },
  heading: { fontSize: 18, lineHeight: 24, fontWeight: '600' },
  body: { fontSize: 16, lineHeight: 22, fontWeight: '400' },
  bodyStrong: { fontSize: 16, lineHeight: 22, fontWeight: '600' },
  label: { fontSize: 14, lineHeight: 20, fontWeight: '600' },
  caption: { fontSize: 13, lineHeight: 18, fontWeight: '400' },
  overline: { fontSize: 12, lineHeight: 16, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.8 },
  numeric: { fontSize: 28, lineHeight: 34, fontWeight: '700', fontVariant: ['tabular-nums'] },
};

export type ElevationLevel = 'none' | 'low' | 'medium' | 'high';

export const elevations: Record<ElevationLevel, { light: string; dark: string }> = {
  none: { light: 'none', dark: 'none' },
  low: { light: '0px 1px 3px rgba(19, 32, 26, 0.12)', dark: '0px 1px 3px rgba(0, 0, 0, 0.5)' },
  medium: { light: '0px 4px 14px rgba(19, 32, 26, 0.16)', dark: '0px 4px 14px rgba(0, 0, 0, 0.55)' },
  high: { light: '0px 10px 30px rgba(19, 32, 26, 0.24)', dark: '0px 10px 30px rgba(0, 0, 0, 0.65)' },
};
