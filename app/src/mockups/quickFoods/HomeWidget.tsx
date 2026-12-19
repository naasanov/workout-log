import { View } from 'react-native';
import { Button, Card, SkeletonLine, Text } from '@/components';
import { QuickFoodChip, QuickFoodChipSkeleton } from '@/components/domain/QuickFoodChip';
import type { QuickFood } from '@/components/domain/QuickFoodRow';
import { useTheme } from '@/theme';
import { DAY } from './data';

function Bar({ value, max }: { value: number; max: number }) {
  const { colors } = useTheme();
  return (
    <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.surfaceMuted, overflow: 'hidden' }}>
      <View style={{ width: `${Math.min(100, (value / max) * 100)}%`, height: 6, backgroundColor: colors.primary }} />
    </View>
  );
}

/** Simple local version of the Home nutrition widget; up to three pinned foods as chips under Quick add. */
export function HomeNutritionWidget({ pins, loading, testID }: { pins: QuickFood[]; loading?: boolean; testID?: string }) {
  const left = DAY.goal - DAY.eaten;
  const chips = pins.slice(0, 3);
  return (
    <Card testID={testID} style={{ gap: 12 }}>
      <Text variant="overline" color="textSubtle">
        Nutrition
      </Text>
      <View style={{ gap: 8 }}>
        <Text variant="numeric">{left} left</Text>
        <Bar value={DAY.eaten} max={DAY.goal} />
      </View>
      <View style={{ gap: 6 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
          <Text variant="label">Protein</Text>
          <Text variant="label" color="textMuted">
            96 / 150 g
          </Text>
        </View>
        <Bar value={96} max={150} />
      </View>
      <Button label="Quick add" icon="add" variant="secondary" fullWidth />
      {loading ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }} testID={testID ? `${testID}-chips-skeleton` : undefined}>
          <QuickFoodChipSkeleton width={120} />
          <QuickFoodChipSkeleton width={96} />
          <QuickFoodChipSkeleton width={110} />
        </View>
      ) : chips.length ? (
        <View testID={testID ? `${testID}-chips` : undefined} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {chips.map((p) => (
            <QuickFoodChip key={p.id} name={p.name} testID={testID ? `${testID}-chip-${p.id}` : undefined} />
          ))}
        </View>
      ) : null}
    </Card>
  );
}

export function HomeNutritionWidgetSkeleton() {
  return (
    <Card elevation="none" style={{ gap: 12 }}>
      <SkeletonLine width="30%" height={12} />
      <SkeletonLine width="55%" height={28} />
      <SkeletonLine height={6} />
    </Card>
  );
}
