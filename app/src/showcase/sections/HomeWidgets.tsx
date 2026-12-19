import { View } from 'react-native';
import { NutritionWidget, NutritionWidgetSkeleton, WeightWidget, WeightWidgetSkeleton, WidgetError, WorkoutWidget, WorkoutWidgetSkeleton, type WeekInfo } from '@/components/domain/HomeWidgets';
import type { Nutrient } from '@/components/domain/NutrientRows';
import { Sparkline } from '@/charts/Sparkline';
import { Demo } from '../ui';

const WEEK: WeekInfo = { days: [false, true, false, true, false, false, false], count: 2, streak: 6 };
const WEEK_TODAY: WeekInfo = { days: [false, true, false, true, true, false, false], count: 3, streak: 6 };

const ROWS: Nutrient[] = [
  { key: 'protein', label: 'Protein', total: 96, goal: 150, unit: 'g' },
  { key: 'carbs', label: 'Carbs', total: 180, goal: 250, unit: 'g' },
  { key: 'fat', label: 'Fat', total: 52, goal: 70, unit: 'g' },
];
const PLAIN: Nutrient[] = ROWS.map((r) => ({ ...r, goal: undefined }));

// A month of smoothed weigh-ins, drifting down, for the weight widget's sparkline.
const MONTH_TREND = Array.from({ length: 30 }, (_, i) => 186.4 - i * 0.27 + Math.sin(i / 3) * 0.4);

function Grid({ children }: { children: React.ReactNode }) {
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16 }}>{children}</View>;
}

function Cell({ children }: { children: React.ReactNode }) {
  return <View style={{ flexGrow: 1, flexBasis: 280, maxWidth: 420 }}>{children}</View>;
}

export function HomeWidgets() {
  const trend = <Sparkline values={MONTH_TREND} height={40} testID="widget-weight-trend" />;
  return (
    <View style={{ gap: 24 }}>
      <Demo label="Workout widget: before, during, after, none, two in a day">
        <Grid>
          <Cell>
            <WorkoutWidget state="before" last={{ name: 'Push', when: 'yesterday', exercises: 5, sets: 16 }} week={WEEK} onOpen={() => {}} onStart={() => {}} testID="widget-workout-before" />
          </Cell>
          <Cell>
            <WorkoutWidget state="during" name="Push" elapsed="32:10" sets={6} onOpen={() => {}} testID="widget-workout-during" />
          </Cell>
          <Cell>
            <WorkoutWidget state="after" name="Push" minutes={58} exercises={5} sets={16} prs={['Bench 120 × 1', 'Incline 70 × 8']} week={WEEK_TODAY} onOpen={() => {}} testID="widget-workout-after" />
          </Cell>
          <Cell>
            <WorkoutWidget state="after" name="Legs" minutes={41} exercises={4} sets={12} extraToday={1} week={WEEK_TODAY} testID="widget-workout-after-two" />
          </Cell>
          <Cell>
            <WorkoutWidget state="none" onStart={() => {}} testID="widget-workout-none" />
          </Cell>
        </Grid>
      </Demo>
      <Demo label="Nutrition widget: goals with pinned foods, no pins, no goals, Logging, calories over">
        <Grid>
          <Cell>
            <NutritionWidget eaten={1560} goal={2200} rows={ROWS} pins={['Protein shake', 'Banana', 'Greek yogurt with a very long pinned food name']} onQuickAdd={() => {}} testID="widget-nutrition-goals" />
          </Cell>
          <Cell>
            <NutritionWidget eaten={1560} goal={2200} rows={ROWS.slice(0, 2)} testID="widget-nutrition-nopins" />
          </Cell>
          <Cell>
            <NutritionWidget eaten={1240} rows={PLAIN} pins={['Protein shake']} testID="widget-nutrition-nogoals" />
          </Cell>
          <Cell>
            <NutritionWidget eaten={1560} goal={2200} rows={ROWS} pins={['Protein shake', 'Banana']} logging testID="widget-nutrition-logging" />
          </Cell>
          <Cell>
            <NutritionWidget eaten={2320} goal={2200} rows={[{ ...ROWS[0], total: 171 }, ROWS[1]]} testID="widget-nutrition-over" />
          </Cell>
        </Grid>
      </Demo>
      <Demo label="Weight widget: target, goal reached, logged today, no weigh-ins">
        <Grid>
          <Cell>
            <WeightWidget weight={178.4} weekChange={-0.6} toGo={8} trend={trend} onLog={() => {}} testID="widget-weight-target" />
          </Cell>
          <Cell>
            <WeightWidget weight={170} weekChange={-0.4} reached trend={trend} onLog={() => {}} testID="widget-weight-reached" />
          </Cell>
          <Cell>
            <WeightWidget weight={178.4} weekChange={0.2} loggedToday trend={trend} onLog={() => {}} testID="widget-weight-logged" />
          </Cell>
          <Cell>
            <WeightWidget onLog={() => {}} testID="widget-weight-empty" />
          </Cell>
        </Grid>
      </Demo>
      <Demo label="Skeletons and errors">
        <Grid>
          <Cell>
            <WorkoutWidgetSkeleton />
          </Cell>
          <Cell>
            <NutritionWidgetSkeleton />
          </Cell>
          <Cell>
            <WeightWidgetSkeleton />
          </Cell>
          <Cell>
            <WidgetError label="Nutrition" onRetry={() => {}} testID="widget-error" />
          </Cell>
        </Grid>
      </Demo>
    </View>
  );
}
