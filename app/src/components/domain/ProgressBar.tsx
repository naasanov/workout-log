import { View } from 'react-native';
import { useTheme } from '@/theme';

type Props = { value: number; tone?: 'primary' | 'danger' | 'warning'; height?: number; label?: string; testID?: string };

/** A thin bar; `value` is a fraction of the goal and anything past 1 fills the bar. */
export function ProgressBar({ value, tone = 'primary', height = 6, label, testID }: Props) {
  const { colors } = useTheme();
  const fraction = Math.max(0, Math.min(1, value));
  return (
    <View
      testID={testID}
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: 100, now: Math.round(fraction * 100) }}
      style={{ height, borderRadius: height / 2, backgroundColor: colors.surfaceMuted, overflow: 'hidden' }}
    >
      <View style={{ width: `${fraction * 100}%`, height: '100%', borderRadius: height / 2, backgroundColor: colors[tone] }} />
    </View>
  );
}
