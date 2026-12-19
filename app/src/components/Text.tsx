import { Text as RNText, type StyleProp, type TextProps, type TextStyle } from 'react-native';
import { useTheme, type Palette, type TextVariant } from '@/theme';

export type TextColor = 'text' | 'textMuted' | 'textSubtle' | 'primary' | 'onPrimary' | 'onDanger' | 'success' | 'warning' | 'danger';

type Props = TextProps & {
  variant?: TextVariant;
  color?: TextColor;
  style?: StyleProp<TextStyle>;
};

/** Themed text; every piece of copy in the app goes through a type-scale variant. */
export function Text({ variant = 'body', color = 'text', style, ...rest }: Props) {
  const { type, colors } = useTheme();
  const key: keyof Palette = color;
  return <RNText {...rest} style={[type[variant], { color: colors[key] }, style]} />;
}
