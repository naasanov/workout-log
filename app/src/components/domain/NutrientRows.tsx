import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { useTheme } from '@/theme';
import { Card } from '../Card';
import { ErrorState } from '../ErrorState';
import { SkeletonGroup, SkeletonLine } from '../Skeleton';
import { Text } from '../Text';
import { ProgressBar } from './ProgressBar';

export type Nutrient = { key: string; label: string; total: number; goal?: number; unit: string };

const fmt = (n: number) => Math.round(n).toLocaleString('en-US');

/** The first number on the day: "N left", "N over", or just "N eaten" when there is no calorie goal. */
export function CaloriesHero({ eaten, goal, compact, testID = 'calories-hero' }: { eaten: number; goal?: number; compact?: boolean; testID?: string }) {
  const rounded = Math.round(eaten);
  const hasGoal = goal !== undefined && goal > 0;
  const diff = hasGoal ? goal - rounded : 0;
  const over = hasGoal && diff < 0;
  return (
    <View testID={testID} style={{ gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 8 }}>
        <Text variant={compact ? 'title' : 'numeric'} color={over ? 'danger' : 'text'} testID={`${testID}-value`}>
          {hasGoal ? `${fmt(Math.abs(diff))} ${over ? 'over' : 'left'}` : `${fmt(rounded)} eaten`}
        </Text>
        {hasGoal ? (
          <Text variant="caption" color="textMuted">
            {fmt(rounded)} of {fmt(goal)} kcal
          </Text>
        ) : null}
      </View>
      {hasGoal ? <ProgressBar value={rounded / goal} tone={over ? 'danger' : 'primary'} height={10} label="Calories" testID={`${testID}-bar`} /> : null}
    </View>
  );
}

/** One slim row: label, total (with the goal when there is one), and a thin bar only when a goal exists. */
export function NutrientRow({ nutrient, testID }: { nutrient: Nutrient; testID?: string }) {
  const { label, total, goal, unit } = nutrient;
  const hasGoal = goal !== undefined && goal > 0;
  const over = hasGoal && total > goal;
  return (
    <View testID={testID} style={{ minHeight: 40, justifyContent: 'center', gap: 4, paddingVertical: 6 }}>
      <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 12 }}>
        <Text variant="label" style={{ flexShrink: 1 }} numberOfLines={1}>
          {label}
        </Text>
        <Text variant="label" color={over ? 'danger' : 'textMuted'} style={{ fontVariant: ['tabular-nums'] }}>
          {fmt(total)}
          {hasGoal ? ` / ${fmt(goal)}` : ''} {unit}
        </Text>
      </View>
      {hasGoal ? <ProgressBar value={total / goal} tone={over ? 'danger' : 'primary'} height={4} label={label} testID={testID ? `${testID}-bar` : undefined} /> : null}
    </View>
  );
}

const SECONDARY = ['sugar', 'sodium'];

/** Rows with a goal float to the top; sugar and sodium sit behind "Show more". */
export function NutrientsCard({ nutrients, testID = 'nutrients-card' }: { nutrients: Nutrient[]; testID?: string }) {
  const { colors } = useTheme();
  const [more, setMore] = useState(false);
  const sorted = [...nutrients].sort((a, b) => Number(!!b.goal) - Number(!!a.goal));
  const primary = sorted.filter((n) => !SECONDARY.includes(n.key));
  const secondary = sorted.filter((n) => SECONDARY.includes(n.key));
  const shown = more ? [...primary, ...secondary] : primary;
  return (
    <Card testID={testID} elevation="none" style={{ paddingVertical: 8 }}>
      {shown.map((n, i) => (
        <View key={n.key} style={i > 0 ? { borderTopWidth: 1, borderTopColor: colors.border } : null}>
          <NutrientRow nutrient={n} testID={`${testID}-${n.key}`} />
        </View>
      ))}
      {secondary.length ? (
        <Pressable accessibilityRole="button" onPress={() => setMore((m) => !m)} testID={`${testID}-more`} style={{ minHeight: 44, justifyContent: 'center', borderTopWidth: 1, borderTopColor: colors.border }}>
          <Text variant="label" color="primary">
            {more ? 'Show less' : 'Show more'}
          </Text>
        </Pressable>
      ) : null}
    </Card>
  );
}

/** The calories hero and the nutrients card as the day shows them. */
export function DaySummary({ nutrients, testID = 'day-summary' }: { nutrients: Nutrient[]; testID?: string }) {
  const calories = nutrients.find((n) => n.key === 'calories');
  const rest = nutrients.filter((n) => n.key !== 'calories');
  return (
    <View testID={testID} style={{ gap: 12 }}>
      <Card elevation="none">
        <Text variant="overline" color="textSubtle" style={{ marginBottom: 4 }}>
          Calories
        </Text>
        <CaloriesHero eaten={calories?.total ?? 0} goal={calories?.goal} />
      </Card>
      <NutrientsCard nutrients={rest} />
    </View>
  );
}

export function DaySummarySkeleton({ testID = 'day-summary-skeleton' }: { testID?: string }) {
  return (
    <SkeletonGroup testID={testID} style={{ gap: 12 }}>
      <Card elevation="none">
        <SkeletonLine width="30%" height={12} />
        <View style={{ height: 12 }} />
        <SkeletonLine width="45%" height={28} />
        <View style={{ height: 12 }} />
        <SkeletonLine height={10} />
      </Card>
      <Card elevation="none">
        {[0, 1, 2, 3].map((i) => (
          <View key={i} style={{ gap: 8, paddingVertical: 8 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <SkeletonLine width="25%" />
              <SkeletonLine width="20%" />
            </View>
            <SkeletonLine height={4} />
          </View>
        ))}
      </Card>
    </SkeletonGroup>
  );
}

export function DaySummaryError({ onRetry, testID = 'day-summary-error' }: { onRetry?: () => void; testID?: string }) {
  return (
    <Card elevation="none">
      <ErrorState testID={testID} title="Couldn't load this day" message="Your entries are safe. Check your connection and try again." onRetry={onRetry} />
    </Card>
  );
}
