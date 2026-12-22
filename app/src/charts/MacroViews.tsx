import { useCallback, useMemo, useState } from 'react';
import { View } from 'react-native';
import Svg, { Circle, Rect } from 'react-native-svg';
import { Text } from '@/components';
import { useTheme } from '@/theme';
import { bucketDays, bucketTitle, fmtCal, avgMacros, type Bucket } from './buckets';
import { ChartCanvas } from './ChartCanvas';
import { useChartColors, type ChartColors } from './colors';
import { NUTRITION_GOALS, type NutritionDay } from './fakeData';
import { bandLabelIndices, clamp, fmtDay, fmtMonthShort, newYear, textWidth, yAxis } from './format';
import { AXIS_FONT, Crosshair, YGrid, SvgText } from './parts';
import { ChartEmpty } from './states';

type Goals = Partial<Record<'protein' | 'carbs' | 'fat' | 'fiber', number>>;
const MACROS = ['protein', 'carbs', 'fat', 'fiber'] as const;
const NAMES = { protein: 'Protein', carbs: 'Carbs', fat: 'Fat', fiber: 'Fiber' } as const;
const KCAL = { protein: 4, carbs: 4, fat: 9 } as const;

function colorOf(m: (typeof MACROS)[number], c: ChartColors) {
  return c[m];
}

function Caption({ days }: { days: NutritionDay[] }) {
  const a = avgMacros(days);
  return (
    <Text variant="caption" color="textSubtle">
      Average of {a.logged} logged {a.logged === 1 ? 'day' : 'days'}
    </Text>
  );
}

type AvgProps = { days: NutritionDay[]; goals?: Goals; testID?: string };

/** Option A: one row per macro, average against its goal, the goal as a tick on the track. */
function MacroGoalBarsInner({ days, goals = NUTRITION_GOALS, testID }: AvgProps) {
  const c = useChartColors();
  const { colors, radii } = useTheme();
  const a = avgMacros(days);
  return (
    <View testID={testID} style={{ gap: 14 }}>
      {MACROS.filter((m) => goals[m] != null).map((m) => {
        const goal = goals[m] as number;
        const v = a[m];
        const span = Math.max(goal * 1.25, v * 1.05);
        return (
          <View key={m} style={{ gap: 6 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' }}>
              <Text variant="label">{NAMES[m]}</Text>
              <Text variant="caption" color="textMuted">
                {Math.round(v)} of {goal} g
              </Text>
            </View>
            <View style={{ height: 12, borderRadius: radii.pill, backgroundColor: colors.surfaceMuted }}>
              <View style={{ width: `${(v / span) * 100}%`, height: 12, borderRadius: radii.pill, backgroundColor: colorOf(m, c) }} />
              <View style={{ position: 'absolute', left: `${(goal / span) * 100}%`, top: -3, width: 2, height: 18, borderRadius: 1, backgroundColor: colors.text }} />
            </View>
          </View>
        );
      })}
      <Caption days={days} />
    </View>
  );
}

/** Option B: a ring per macro filling toward its goal, with the percentage in the middle. */
function MacroRingsInner({ days, goals = NUTRITION_GOALS, testID }: AvgProps) {
  const c = useChartColors();
  const { colors } = useTheme();
  const a = avgMacros(days);
  const [w, setW] = useState(0);
  const list = MACROS.filter((m) => goals[m] != null);
  const gap = 8;
  const size = w > 0 ? clamp((w - gap * (list.length - 1)) / list.length, 52, 84) : 64;
  const stroke = 8;
  const r = (size - stroke) / 2;
  return (
    <View testID={testID} style={{ gap: 12 }} onLayout={(e) => setW(e.nativeEvent.layout.width)}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        {list.map((m) => {
          const goal = goals[m] as number;
          const ratio = a[m] / goal;
          const circ = 2 * Math.PI * r;
          return (
            <View key={m} style={{ width: size, alignItems: 'center', gap: 6 }}>
              <View style={{ width: size, height: size }}>
                <Svg width={size} height={size}>
                  <Circle cx={size / 2} cy={size / 2} r={r} stroke={colors.surfaceMuted} strokeWidth={stroke} fill="none" />
                  <Circle
                    cx={size / 2}
                    cy={size / 2}
                    r={r}
                    stroke={colorOf(m, c)}
                    strokeWidth={stroke}
                    fill="none"
                    strokeLinecap="round"
                    strokeDasharray={`${Math.min(ratio, 1) * circ} ${circ}`}
                    transform={`rotate(-90 ${size / 2} ${size / 2})`}
                  />
                </Svg>
                <View style={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center' }}>
                  <Text variant="label">{Math.round(ratio * 100)}%</Text>
                </View>
              </View>
              <Text variant="label" style={{ fontSize: 13 }}>
                {NAMES[m]}
              </Text>
              <Text variant="caption" color="textMuted" style={{ marginTop: -4, fontSize: 12 }}>
                {Math.round(a[m])}/{goal} g
              </Text>
            </View>
          );
        })}
      </View>
      <Caption days={days} />
    </View>
  );
}

/** Option C: one bar for where calories come from, with the goal split drawn as ticks underneath. */
function MacroShareInner({ days, goals = NUTRITION_GOALS, testID }: AvgProps) {
  const c = useChartColors();
  const { colors, radii } = useTheme();
  const a = avgMacros(days);
  const parts = (['protein', 'carbs', 'fat'] as const).map((m) => ({ m, kcal: a[m] * KCAL[m] }));
  const total = parts.reduce((s, p) => s + p.kcal, 0) || 1;
  const gParts = goals.protein != null && goals.carbs != null && goals.fat != null ? (['protein', 'carbs', 'fat'] as const).map((m) => ({ m, kcal: (goals[m] as number) * KCAL[m] })) : null;
  const gTotal = gParts ? gParts.reduce((s, p) => s + p.kcal, 0) : 1;
  return (
    <View testID={testID} style={{ gap: 12 }}>
      <View style={{ flexDirection: 'row', height: 22, borderRadius: radii.pill, overflow: 'hidden', gap: 2 }}>
        {parts.map((p) => (
          <View key={p.m} style={{ flex: p.kcal / total, backgroundColor: colorOf(p.m, c) }} />
        ))}
      </View>
      {gParts ? (
        <View style={{ gap: 4 }}>
          <View style={{ flexDirection: 'row', height: 6, borderRadius: radii.pill, overflow: 'hidden', gap: 2, opacity: 0.55 }}>
            {gParts.map((p) => (
              <View key={p.m} style={{ flex: p.kcal / gTotal, backgroundColor: colorOf(p.m, c) }} />
            ))}
          </View>
          <Text variant="caption" color="textSubtle">
            Thin bar: the split your goals aim for
          </Text>
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 14 }}>
        {parts.map((p) => (
          <View key={p.m} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: colorOf(p.m, c) }} />
            <Text variant="caption" style={{ color: colors.text }}>
              {NAMES[p.m]} {Math.round((p.kcal / total) * 100)}% ({Math.round(a[p.m])} g)
            </Text>
          </View>
        ))}
      </View>
      <Caption days={days} />
    </View>
  );
}

function MacroEmpty({ testID }: { testID?: string }) {
  return <ChartEmpty height={160} testID={testID ? `${testID}-empty` : undefined} title="No macros yet" message="Log food for a day to see your average protein, carbs and fat." actionLabel="Log food" />;
}


function guarded(Inner: (p: AvgProps) => React.JSX.Element) {
  return function Guarded(p: AvgProps) {
    return p.days.some((d) => d.calories != null) ? <Inner {...p} /> : <MacroEmpty testID={p.testID} />;
  };
}
export const MacroGoalBars = guarded(MacroGoalBarsInner);
export const MacroRings = guarded(MacroRingsInner);
export const MacroShare = guarded(MacroShareInner);

type StackProps = { days: NutritionDay[]; height?: number; testID?: string };
const TOP = 12;
const BOTTOM = 26;
const RIGHT = 8;

/** Option D: calories per day split into protein, carbs and fat, stacked, so the mix is visible over time. */
export function MacroStacked({ days, height = 220, testID }: StackProps) {
  const c = useChartColors();
  const buckets = useMemo(() => bucketDays(days), [days]);
  const totals = buckets.map((b) => b.protein * 4 + b.carbs * 4 + b.fat * 9);
  const ya = useMemo(() => yAxis(0, Math.max(...totals, 1), 4), [totals]);
  const left = Math.ceil(ya.labelWidth) + 12;
  const geo = useCallback(
    (w: number) => {
      const step = (w - left - RIGHT) / buckets.length;
      const y = (v: number) => height - BOTTOM - ((v - ya.domain[0]) / (ya.domain[1] - ya.domain[0])) * (height - BOTTOM - TOP);
      return { step, bw: clamp(step * 0.68, 2, 34), y, cx: (i: number) => left + step * (i + 0.5) };
    },
    [buckets.length, height, left, ya.domain],
  );
  const render = (w: number, active: number | null) => {
    const g = geo(w);
    const idx = bandLabelIndices(buckets.length, g.step, Math.max(textWidth('Mar 30'), textWidth("Mar '25")));
    return (
      <>
        <YGrid ticks={ya.ticks} y={g.y} x0={left} x1={w - RIGHT} c={c} format={fmtCal} />
        {buckets.map((b, i) => {
          if (b.calories == null) return null;
          let acc = 0;
          return (['fat', 'carbs', 'protein'] as const).map((m) => {
            const kcal = b[m] * (m === 'fat' ? 9 : 4);
            const y1 = g.y(acc + kcal);
            const h = g.y(acc) - y1;
            acc += kcal;
            return <Rect key={`${i}${m}`} x={g.cx(i) - g.bw / 2} y={y1} width={g.bw} height={Math.max(h - (g.bw > 6 ? 1 : 0), 0)} fill={colorOf(m, c)} />;
          });
        })}
        {idx.map((i, n) => (
          <SvgText key={i} x={clamp(g.cx(i), 20, w - 20)} y={height - 8} fontSize={AXIS_FONT} fill={c.axisText} textAnchor="middle">
            {buckets[i].kind === 'month' ? fmtMonthShort(buckets[i].start, newYear(n === 0 ? undefined : buckets[idx[n - 1]].start, buckets[i].start)) : fmtDay(buckets[i].start)}
          </SvgText>
        ))}
        {active != null ? <Crosshair x={g.cx(active)} y0={TOP} y1={g.y(0)} c={c} /> : null}
      </>
    );
  };
  const pick = useCallback((x: number, w: number) => clamp(Math.floor((x - left) / geo(w).step), 0, buckets.length - 1), [geo, left, buckets.length]);
  const tip = useCallback(
    (i: number, w: number) => {
      const g = geo(w);
      const b: Bucket = buckets[i];
      if (b.calories == null) return { x: g.cx(i), y: g.y(0) - 4, title: bucketTitle(b), rows: [{ color: c.axisText, label: 'Calories', value: 'nothing logged' }] };
      return {
        x: g.cx(i),
        y: g.y(totals[i]),
        title: bucketTitle(b),
        rows: (['protein', 'carbs', 'fat'] as const).map((m) => ({ color: colorOf(m, c), label: NAMES[m], value: `${Math.round(b[m])} g` })),
      };
    },
    [geo, buckets, totals, c],
  );
  if (buckets.filter((b) => b.calories != null).length < 2) return <ChartEmpty height={height} testID={testID ? `${testID}-empty` : undefined} title="Log 2 days to see this chart" message="Your macros per day show up here once two days have food logged." actionLabel="Log food" />;
  return (
    <View style={{ gap: 8 }}>
      <ChartCanvas testID={testID} height={height} label={`Calories by macro, ${buckets.length} bars`} render={render} pick={pick} tip={tip} />
      <MacroLegend />
    </View>
  );
}

export function MacroLegend() {
  const c = useChartColors();
  return (
    <View style={{ flexDirection: 'row', gap: 14, flexWrap: 'wrap' }}>
      {(['protein', 'carbs', 'fat'] as const).map((m) => (
        <View key={m} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <View style={{ width: 10, height: 10, borderRadius: 2, backgroundColor: colorOf(m, c) }} />
          <Text variant="caption" color="textMuted">
            {NAMES[m]}
          </Text>
        </View>
      ))}
    </View>
  );
}
