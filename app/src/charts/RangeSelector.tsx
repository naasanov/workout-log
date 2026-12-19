import { Pressable, View } from 'react-native';
import { Text } from '@/components';
import { useTheme } from '@/theme';
import { DAY_MS } from './format';

export type RangeKey = '1W' | '1M' | '3M' | '1Y' | 'All';
export const RANGES: RangeKey[] = ['1W', '1M', '3M', '1Y', 'All'];
const RANGE_DAYS: Record<RangeKey, number> = { '1W': 7, '1M': 30, '3M': 90, '1Y': 365, All: Infinity };

/** Start of a range ending at `end` (UTC ms); -Infinity for All. */
export function rangeStart(range: RangeKey, end: number): number {
  return range === 'All' ? -Infinity : end - (RANGE_DAYS[range] - 1) * DAY_MS;
}

/** Smoothing window in days: wider for longer ranges. */
export function smoothingDays(range: RangeKey): number {
  return { '1W': 3, '1M': 7, '3M': 7, '1Y': 14, All: 30 }[range];
}

type Props = { value: RangeKey; onChange: (r: RangeKey) => void; options?: RangeKey[]; testID?: string };

/** Segmented control, 44px tall, that always fits a 320px phone. */
export function RangeSelector({ value, onChange, options = RANGES, testID }: Props) {
  const { colors, radii } = useTheme();
  return (
    <View testID={testID} accessibilityRole="radiogroup" style={{ flexDirection: 'row', backgroundColor: colors.surfaceMuted, borderRadius: radii.pill, padding: 2, maxWidth: 380 }}>
      {options.map((r) => {
        const selected = r === value;
        return (
          <Pressable
            key={r}
            testID={testID ? `${testID}-${r}` : undefined}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected }}
            aria-checked={selected}
            onPress={() => onChange(r)}
            style={{ flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: radii.pill, backgroundColor: selected ? colors.primary : 'transparent' }}
          >
            <Text variant="label" color={selected ? 'onPrimary' : 'textMuted'}>
              {r}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
