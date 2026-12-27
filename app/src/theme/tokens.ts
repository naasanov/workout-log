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
  background: '#F4F4F5',
  surface: '#FFFFFF',
  surfaceRaised: '#FFFFFF',
  surfaceMuted: '#EAEAEC',
  border: '#DADADE',
  borderStrong: '#A1A1AA',
  text: '#18181B',
  textMuted: '#52525B',
  textSubtle: '#63636B',
  primary: '#15803D',
  onPrimary: '#FFFFFF',
  primaryContainer: '#DCFCE7',
  onPrimaryContainer: '#14532D',
  success: '#15803D',
  successContainer: '#DCFCE7',
  warning: '#955F0A',
  warningContainer: '#FBEBCB',
  danger: '#B3261E',
  onDanger: '#FFFFFF',
  dangerContainer: '#FADAD7',
  scrim: 'rgba(9, 9, 11, 0.5)',
  skeleton: '#D4D4D8',
  skeletonHighlight: '#E4E4E7',
  inverseSurface: '#27272A',
  inverseText: '#F4F4F5',
  inverseAction: '#4ADE80',
};

export const darkPalette: Palette = {
  background: '#0E0E10',
  surface: '#17171A',
  surfaceRaised: '#1F1F23',
  surfaceMuted: '#242428',
  border: '#2E2E33',
  borderStrong: '#5A5A63',
  text: '#F4F4F5',
  textMuted: '#B4B4BC',
  textSubtle: '#8E8E97',
  primary: '#22C55E',
  onPrimary: '#052E16',
  primaryContainer: '#123D24',
  onPrimaryContainer: '#BBF7D0',
  success: '#4ADE80',
  successContainer: '#0F3A22',
  warning: '#E8B552',
  warningContainer: '#40300F',
  danger: '#F28B82',
  onDanger: '#3A0A07',
  dangerContainer: '#4A1815',
  scrim: 'rgba(0, 0, 0, 0.6)',
  skeleton: '#2E2E33',
  skeletonHighlight: '#3D3D44',
  inverseSurface: '#E4E4E7',
  inverseText: '#18181B',
  inverseAction: '#15803D',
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
  low: { light: '0px 1px 3px rgba(24, 24, 27, 0.12)', dark: '0px 1px 3px rgba(0, 0, 0, 0.5)' },
  medium: { light: '0px 4px 14px rgba(24, 24, 27, 0.16)', dark: '0px 4px 14px rgba(0, 0, 0, 0.55)' },
  high: { light: '0px 10px 30px rgba(24, 24, 27, 0.24)', dark: '0px 10px 30px rgba(0, 0, 0, 0.65)' },
};
