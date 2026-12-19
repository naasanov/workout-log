import { Ionicons } from '@expo/vector-icons';
import type { ComponentProps } from 'react';
import { useTheme, type Palette } from '@/theme';

export type IconName = ComponentProps<typeof Ionicons>['name'];

type Props = { name: IconName; size?: number; color?: keyof Palette; testID?: string };

/** The single icon set (Ionicons); colors come from the theme palette. */
export function Icon({ name, size = 24, color = 'text', testID }: Props) {
  const { colors } = useTheme();
  return <Ionicons name={name} size={size} color={colors[color]} testID={testID} />;
}
