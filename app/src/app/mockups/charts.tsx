import { useState, type ReactNode } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { WeightUnit } from '@shared/pure';
import { Card, Text, ToastProvider } from '@/components';
import { FeedbackButton } from '@/feedback/FeedbackButton';
import { useIsDesktop, useTheme } from '@/theme';
import {
  CalorieBars,
  CaloriesWeight,
  ChartEmpty,
  ChartSkeleton,
  DENSITIES,
  LiftChart,
  MacroGoalBars,
  MacroRings,
  MacroShare,
  MacroStacked,
  NUTRITION_GOALS,
  REACHED_GOAL_LB,
  Sparkline,
  WEIGHT_GOALS,
  WeightChart,
  liftSessions,
  nutritionDays,
  weighIns,
  weighInsFor,
  weighInsGoalReached,
  type Density,
} from '@/charts';

const DATA = {
  nutrition: Object.fromEntries(DENSITIES.map((d) => [d.key, nutritionDays(d.key)])) as Record<Density, ReturnType<typeof nutritionDays>>,
  weights: Object.fromEntries(DENSITIES.map((d) => [d.key, weighIns(d.key)])) as Record<Density, ReturnType<typeof weighIns>>,
  weightsFor: Object.fromEntries(DENSITIES.map((d) => [d.key, weighInsFor(d.key)])) as Record<Density, ReturnType<typeof weighInsFor>>,
  lifts: Object.fromEntries(DENSITIES.map((d) => [d.key, liftSessions(d.key)])) as Record<Density, ReturnType<typeof liftSessions>>,
  reached: weighInsGoalReached(),
};

/** One chart question: a title, the one line it answers, and the variants for the owner to choose between. */
function ChartCard({ id, title, question, children }: { id: string; title: string; question: string; children: ReactNode }) {
  return (
    <Card testID={`chart-card-${id}`} elevation="none" style={{ gap: 16 }}>
      <View style={{ gap: 4 }}>
        <Text variant="title" accessibilityRole="header">
          {title}
        </Text>
        <Text color="textMuted">{question}</Text>
      </View>
      {children}
    </Card>
  );
}

/** A labeled row of variants: side by side on desktop, stacked on a phone. */
function Density({ card, density, children }: { card: string; density: Density | 'states' | 'examples'; children: ReactNode }) {
  const label = density === 'states' ? 'Loading and empty' : density === 'examples' ? 'Goal reached and Home widget' : DENSITIES.find((d) => d.key === density)?.label;
  return (
    <View testID={`density-${card}-${density}`} style={{ gap: 10 }}>
      <Text variant="overline" color="textSubtle">
        {label}
      </Text>
      <Variants>{children}</Variants>
    </View>
  );
}

function Variants({ children }: { children: ReactNode }) {
  const desktop = useIsDesktop();
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: desktop ? 'row' : 'column', flexWrap: desktop ? 'wrap' : 'nowrap', gap: 20, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 12 }}>
      {children}
    </View>
  );
}

function Variant({ name, note, children, wide }: { name: string; note?: string; children: ReactNode; wide?: boolean }) {
  const desktop = useIsDesktop();
  return (
    <View style={desktop ? { flexGrow: 1, flexShrink: 1, flexBasis: wide ? '100%' : 300, minWidth: 0, gap: 8 } : { width: '100%', gap: 8 }}>
      <View style={{ gap: 2 }}>
        <Text variant="label">{name}</Text>
        {note ? (
          <Text variant="caption" color="textSubtle">
            {note}
          </Text>
        ) : null}
      </View>
      {children}
    </View>
  );
}

function UnitToggle({ unit, onChange }: { unit: WeightUnit; onChange: (u: WeightUnit) => void }) {
  const { colors, radii } = useTheme();
  return (
    <View style={{ flexDirection: 'row', backgroundColor: colors.surfaceMuted, borderRadius: radii.pill, padding: 2, alignSelf: 'flex-start' }}>
      {(['lb', 'kg'] as const).map((u) => (
        <Pressable key={u} testID={`unit-${u}`} accessibilityRole="radio" accessibilityState={{ checked: unit === u }} onPress={() => onChange(u)} style={{ minHeight: 44, minWidth: 56, alignItems: 'center', justifyContent: 'center', borderRadius: radii.pill, backgroundColor: unit === u ? colors.primary : 'transparent' }}>
          <Text variant="label" color={unit === u ? 'onPrimary' : 'textMuted'}>
            {u}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

function States({ card, kind, emptyTitle, emptyMessage, emptyAction }: { card: string; kind: 'bars' | 'line'; emptyTitle: string; emptyMessage: string; emptyAction?: string }) {
  return (
    <Density card={card} density="states">
      <Variant name="Skeleton" note="Shown while data loads.">
        <ChartSkeleton kind={kind} testID={`${card}-skeleton`} />
      </Variant>
      <Variant name="Empty" note="Says what to do next.">
        <ChartEmpty testID={`${card}-empty`} title={emptyTitle} message={emptyMessage} actionLabel={emptyAction} />
      </Variant>
    </Density>
  );
}

const g = NUTRITION_GOALS;

function CaloriesCard() {
  return (
    <ChartCard id="calories" title="Daily calories" question="Am I eating around my goal, day by day? (Trends tab, Week, Month, 3 Months)">
      {DENSITIES.map((d) => (
        <Density key={d.key} card="calories" density={d.key}>
          <Variant name="A. Split at the goal" note="Bars turn orange above the goal line, so a day over shows by how much.">
            <CalorieBars testID={`calories-over-${d.key}`} days={DATA.nutrition[d.key]} goal={g.calories} mode="over" />
          </Variant>
          <Variant name="B. On target band" note="Shaded band is within 10% of the goal; bars are green on target, orange over, gray under.">
            <CalorieBars testID={`calories-band-${d.key}`} days={DATA.nutrition[d.key]} goal={g.calories} mode="band" />
          </Variant>
        </Density>
      ))}
      <Density card="calories" density="states">
        <Variant name="Skeleton">
          <ChartSkeleton kind="bars" testID="calories-skeleton" />
        </Variant>
        <Variant name="Empty" note="One logged day is not enough for a chart.">
          <CalorieBars testID="calories-empty-chart" days={DATA.nutrition.few.map((x, i) => (i === 2 ? x : { ...x, calories: null }))} goal={g.calories} />
        </Variant>
      </Density>
    </ChartCard>
  );
}

function MacrosCard() {
  return (
    <ChartCard id="macros" title="Average macros" question="How close are my protein, carbs, fat and fiber to my goals? Options A to C show the average, D shows each day.">
      {DENSITIES.map((d) => (
        <Density key={d.key} card="macros" density={d.key}>
          <Variant name="A. Goal bars" note="Average against goal; the tick is the goal.">
            <MacroGoalBars testID={`macros-bars-${d.key}`} days={DATA.nutrition[d.key]} />
          </Variant>
          <Variant name="B. Rings" note="Percent of goal, one ring per macro.">
            <MacroRings testID={`macros-rings-${d.key}`} days={DATA.nutrition[d.key]} />
          </Variant>
          <Variant name="C. Share of calories" note="Protein, carbs and fat as a split, against the split your goals aim for.">
            <MacroShare testID={`macros-share-${d.key}`} days={DATA.nutrition[d.key]} />
          </Variant>
          <Variant name="D. Daily stacked bars" note="Calories from each macro per day; weekly or monthly averages for long ranges.">
            <MacroStacked testID={`macros-stacked-${d.key}`} days={DATA.nutrition[d.key]} />
          </Variant>
        </Density>
      ))}
      <Density card="macros" density="states">
        <Variant name="Skeleton">
          <ChartSkeleton kind="bars" height={160} testID="macros-skeleton" />
        </Variant>
        <Variant name="Empty">
          <MacroGoalBars testID="macros-empty-chart" days={DATA.nutrition.few.map((x) => ({ ...x, calories: null }))} />
        </Variant>
      </Density>
    </ChartCard>
  );
}

function CaloriesWeightCard({ unit }: { unit: WeightUnit }) {
  return (
    <ChartCard id="calories-weight" title="Calories with body weight" question="Is my eating moving my weight the way I want? Shown only with 2 or more weigh-ins in the range.">
      {DENSITIES.map((d) => (
        <Density key={d.key} card="calories-weight" density={d.key}>
          <Variant name="A. Two axes" note="Calorie bars on the left axis, weight trend on the right.">
            <CaloriesWeight testID={`cw-dual-${d.key}`} days={DATA.nutrition[d.key]} weights={DATA.weightsFor[d.key]} unit={unit} variant="dual" />
          </Variant>
          <Variant name="B. Scaled lines" note="Both lines scaled to their own range, no axes. Reads as direction only.">
            <CaloriesWeight testID={`cw-norm-${d.key}`} days={DATA.nutrition[d.key]} weights={DATA.weightsFor[d.key]} unit={unit} variant="normalized" />
          </Variant>
          <Variant name="C. Two panels" note="Calories on top, weight below, one shared time axis.">
            <CaloriesWeight testID={`cw-stacked-${d.key}`} days={DATA.nutrition[d.key]} weights={DATA.weightsFor[d.key]} unit={unit} variant="stacked" height={280} />
          </Variant>
        </Density>
      ))}
      <Density card="calories-weight" density="states">
        <Variant name="Skeleton">
          <ChartSkeleton kind="bars" testID="cw-skeleton" />
        </Variant>
        <Variant name="Empty" note="With fewer than 2 weigh-ins this small line takes the chart's place.">
          <CaloriesWeight testID="cw-empty-chart" days={DATA.nutrition.some} weights={DATA.weightsFor.few.slice(0, 1)} unit={unit} />
        </Variant>
      </Density>
    </ChartCard>
  );
}

function WeightCard({ unit }: { unit: WeightUnit }) {
  return (
    <ChartCard id="weight" title="Body weight" question="Which way is my weight heading, and how far from my target? Range switch, tap or hover a point for details.">
      {DENSITIES.map((d) => (
        <Density key={d.key} card="weight" density={d.key}>
          <Variant name="A. Dots and trend" note="Weigh-ins as dots, smoothed trend line, dashed goal line.">
            <WeightChart testID={`weight-dots-${d.key}`} entries={DATA.weights[d.key]} unit={unit} goal={WEIGHT_GOALS[d.key]} />
          </Variant>
          <Variant name="B. Trend only" note="Smoothed line and area; quieter, hides the daily swings.">
            <WeightChart testID={`weight-trend-${d.key}`} entries={DATA.weights[d.key]} unit={unit} goal={WEIGHT_GOALS[d.key]} variant="trend" />
          </Variant>
        </Density>
      ))}
      <Density card="weight" density="examples">
        <Variant name="Goal reached" note="The goal line turns green, the latest point gets a check, and the card says so.">
          <WeightChart testID="weight-reached" entries={DATA.reached} unit={unit} goal={REACHED_GOAL_LB} />
        </Variant>
        <Variant name="Sparkline (Home widget)" note="Same data, no axes: 3 points, about 10, then the last 60 weigh-ins.">
          <View style={{ gap: 12 }}>
            <Sparkline testID="spark-few" values={DATA.weights.few.map((e) => e.lb)} />
            <Sparkline testID="spark-some" values={DATA.weights.some.map((e) => e.lb)} goal={WEIGHT_GOALS.some} />
            <Sparkline testID="spark-years" values={DATA.weights.years.slice(-60).map((e) => e.lb)} goal={WEIGHT_GOALS.years} />
          </View>
        </Variant>
      </Density>
      <Density card="weight" density="states">
        <Variant name="Skeleton">
          <ChartSkeleton kind="line" testID="weight-skeleton" />
        </Variant>
        <Variant name="Empty" note="Fewer than 2 weigh-ins.">
          <WeightChart testID="weight-empty-chart" entries={DATA.weights.few.slice(0, 1)} unit={unit} goal={WEIGHT_GOALS.few} onLog={() => {}} />
        </Variant>
      </Density>
    </ChartCard>
  );
}

function LiftsCard({ unit }: { unit: WeightUnit }) {
  return (
    <ChartCard id="lifts" title="Lift progress" question="Am I getting stronger on this lift? One point per session, rings mark PRs, the dashed divider is a record reset.">
      {DENSITIES.map((d) => (
        <Density key={d.key} card="lifts" density={d.key}>
          <Variant name="A. Best set weight" note="Heaviest set per session, with reps in the details.">
            <LiftChart testID={`lift-weight-${d.key}`} sessions={DATA.lifts[d.key].sessions} resetDate={DATA.lifts[d.key].resetDate} unit={unit} metric="weight" />
          </Variant>
          <Variant name="B. Est. 1RM" note="Epley estimate, so 100 x 10 and 120 x 3 compare fairly.">
            <LiftChart testID={`lift-e1rm-${d.key}`} sessions={DATA.lifts[d.key].sessions} resetDate={DATA.lifts[d.key].resetDate} unit={unit} metric="e1rm" />
          </Variant>
          <Variant name="C. Both" note="Weight and estimate together; PRs follow the weight.">
            <LiftChart testID={`lift-both-${d.key}`} sessions={DATA.lifts[d.key].sessions} resetDate={DATA.lifts[d.key].resetDate} unit={unit} metric="both" />
          </Variant>
        </Density>
      ))}
      <Density card="lifts" density="states">
        <Variant name="Skeleton">
          <ChartSkeleton kind="line" testID="lifts-skeleton" />
        </Variant>
        <Variant name="Empty" note="Fewer than 2 sessions.">
          <LiftChart testID="lift-empty-chart" sessions={DATA.lifts.few.sessions.slice(0, 1)} unit={unit} />
        </Variant>
      </Density>
    </ChartCard>
  );
}

/** Gate 1 mockup: every chart considered individually, at three data densities, loading and empty. */
export default function ChartMockups() {
  const { colors } = useTheme();
  const [unit, setUnit] = useState<WeightUnit>('lb');
  return (
    <ToastProvider bottomOffset={24}>
    <SafeAreaView edges={['top', 'left', 'right']} style={{ flex: 1, backgroundColor: colors.background }}>
      <ScrollView testID="charts-scroll" contentContainerStyle={{ paddingBottom: 64 }}>
        <View style={{ width: '100%', maxWidth: 1100, alignSelf: 'center', paddingHorizontal: 12, paddingTop: 16, gap: 24 }}>
          <View style={{ gap: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <Text variant="display" accessibilityRole="header" testID="charts-title" style={{ flexShrink: 1 }}>
                Chart mockups
              </Text>
              <FeedbackButton />
            </View>
            <Text color="textMuted">Each chart is its own card with the options to choose between. Every option is shown with 3 points, about 10, and over 2 years of daily data.</Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <Text variant="label">Weight unit</Text>
              <UnitToggle unit={unit} onChange={setUnit} />
            </View>
          </View>
          <CaloriesCard />
          <MacrosCard />
          <CaloriesWeightCard unit={unit} />
          <WeightCard unit={unit} />
          <LiftsCard unit={unit} />
        </View>
      </ScrollView>
    </SafeAreaView>
    </ToastProvider>
  );
}
