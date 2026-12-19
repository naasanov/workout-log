import { View } from 'react-native';
import { DaySummary, DaySummaryError, DaySummarySkeleton, type Nutrient } from '@/components/domain/NutrientRows';
import { Demo } from '../ui';

const GOALS: Nutrient[] = [
  { key: 'calories', label: 'Calories', total: 1560, goal: 2200, unit: 'kcal' },
  { key: 'protein', label: 'Protein', total: 96, goal: 150, unit: 'g' },
  { key: 'carbs', label: 'Carbs', total: 180, goal: 250, unit: 'g' },
  { key: 'fat', label: 'Fat', total: 52, goal: 70, unit: 'g' },
  { key: 'fiber', label: 'Fiber', total: 21, goal: 30, unit: 'g' },
  { key: 'sugar', label: 'Sugar', total: 44, goal: 50, unit: 'g' },
  { key: 'sodium', label: 'Sodium', total: 1800, goal: 2300, unit: 'mg' },
];

const OVER: Nutrient[] = GOALS.map((n) => (n.key === 'calories' ? { ...n, total: 2320 } : n.key === 'fat' ? { ...n, total: 81 } : n));

const CALORIES_ONLY: Nutrient[] = GOALS.map((n) => (n.key === 'calories' ? n : { ...n, goal: undefined }));

const NO_GOALS: Nutrient[] = GOALS.map((n) => (n.key === 'calories' ? { ...n, total: 1240, goal: undefined } : { ...n, goal: undefined }));

const MIXED: Nutrient[] = GOALS.map((n) => (['fiber', 'sodium'].includes(n.key) ? n : n.key === 'calories' ? n : { ...n, goal: n.key === 'protein' ? n.goal : undefined }));

export function NutrientRows() {
  return (
    <View style={{ gap: 20, maxWidth: 560 }}>
      <Demo label="Every goal set (tap Show more for sugar and sodium)">
        <DaySummary nutrients={GOALS} testID="day-goals" />
      </Demo>
      <Demo label="Over the calorie goal">
        <DaySummary nutrients={OVER} testID="day-over" />
      </Demo>
      <Demo label="Only a calorie goal">
        <DaySummary nutrients={CALORIES_ONLY} testID="day-calories-only" />
      </Demo>
      <Demo label="Some goals: rows with a goal float to the top">
        <DaySummary nutrients={MIXED} testID="day-mixed" />
      </Demo>
      <Demo label="No goals">
        <DaySummary nutrients={NO_GOALS} testID="day-no-goals" />
      </Demo>
      <Demo label="Loading">
        <DaySummarySkeleton />
      </Demo>
      <Demo label="Error">
        <DaySummaryError onRetry={() => {}} />
      </Demo>
    </View>
  );
}
