import { useCallback, useMemo } from 'react';
import { Line, Rect } from 'react-native-svg';
import { bucketAvgLabel, bucketDays, bucketTitle, fmtCal, type Bucket } from './buckets';
import { ChartCanvas } from './ChartCanvas';
import { useChartColors } from './colors';
import type { NutritionDay } from './fakeData';
import { bandLabelIndices, clamp, fmtDay, fmtMonthShort, newYear, textWidth, yAxis } from './format';
import { AXIS_FONT, Crosshair, GoalLine, YGrid, SvgText } from './parts';
import { ChartEmpty } from './states';

type Props = {
  days: NutritionDay[];
  goal: number;
  /** `over` splits bars at the goal; `band` shades the 10% on-target band and colors by status. */
  mode?: 'over' | 'band';
  height?: number;
  testID?: string;
};

const TOP = 22;
const BOTTOM = 26;
const RIGHT = 8;

/** Calories per day (or per week or month for long ranges) as bars, with the goal as a dashed line. */
export function CalorieBars({ days, goal, mode = 'over', height = 220, testID }: Props) {
  const c = useChartColors();
  const buckets = useMemo(() => bucketDays(days), [days]);
  const max = Math.max(goal * 1.05, ...buckets.map((b) => b.calories ?? 0));
  const ya = useMemo(() => yAxis(0, max, 4), [max]);
  const left = Math.ceil(ya.labelWidth) + 12;
  const logged = buckets.filter((b) => b.calories != null).length;
  const label = `Calories ${buckets[0]?.kind === 'day' ? 'per day' : 'per ' + buckets[0]?.kind}, ${logged} logged, goal ${fmtCal(goal)}`;

  const geo = useCallback(
    (w: number) => {
      const inner = w - left - RIGHT;
      const step = inner / buckets.length;
      const bw = clamp(step * 0.68, 2, 34);
      const y = (v: number) => height - BOTTOM - ((v - ya.domain[0]) / (ya.domain[1] - ya.domain[0])) * (height - BOTTOM - TOP);
      return { step, bw, y, cx: (i: number) => left + step * (i + 0.5) };
    },
    [buckets.length, height, left, ya.domain],
  );

  const render = (w: number, active: number | null) => {
    const g = geo(w);
    const base = g.y(0);
    const goalY = g.y(goal);
    const occupied = buckets.flatMap((b, i) => (b.calories == null ? [] : [{ x0: g.cx(i) - g.bw / 2, x1: g.cx(i) + g.bw / 2, y0: g.y(b.calories), y1: base }]));
    const idx = bandLabelIndices(buckets.length, g.step, textWidth(buckets[0].kind === 'month' ? "Mar '25" : 'Mar 30'));
    return (
      <>
        <YGrid ticks={ya.ticks} y={g.y} x0={left} x1={w - RIGHT} c={c} format={fmtCal} />
        {mode === 'band' ? <Rect x={left} width={w - left - RIGHT} y={g.y(goal * 1.1)} height={g.y(goal * 0.9) - g.y(goal * 1.1)} fill={c.calories} opacity={0.12} /> : null}
        {active != null ? <Rect x={g.cx(active) - g.step / 2} width={g.step} y={TOP} height={base - TOP} fill={c.grid} opacity={0.55} /> : null}
        {buckets.map((b, i) => {
          if (b.calories == null) return <Line key={i} x1={g.cx(i) - Math.min(g.bw / 2, 5)} x2={g.cx(i) + Math.min(g.bw / 2, 5)} y1={base - 1} y2={base - 1} stroke={c.axisText} strokeWidth={1.5} opacity={0.5} />;
          const x = g.cx(i) - g.bw / 2;
          const top = g.y(b.calories);
          const rx = Math.min(3, g.bw / 2);
          if (mode === 'over') {
            const over = b.calories > goal;
            return (
              <Rect key={i} x={x} y={top} width={g.bw} height={Math.max(base - top, 1)} rx={rx} fill={over ? c.caloriesOver : c.calories} />
            );
          }
          const status = b.calories > goal * 1.1 ? c.caloriesOver : b.calories < goal * 0.9 ? c.caloriesMuted : c.calories;
          return <Rect key={i} x={x} y={top} width={g.bw} height={Math.max(base - top, 1)} rx={rx} fill={status} />;
        })}
        {mode === 'over'
          ? buckets.map((b, i) => (b.calories != null && b.calories > goal ? <Rect key={`o${i}`} x={g.cx(i) - g.bw / 2} y={goalY} width={g.bw} height={Math.max(base - goalY, 0)} fill={c.calories} /> : null))
          : null}
        <GoalLine y={goalY} x0={left} x1={w - RIGHT} top={TOP} bottom={base} label={`Goal ${fmtCal(goal)}`} color={c.goal} c={c} occupied={occupied} />
        {idx.map((i, n) => {
          const t = textWidth(buckets[i].kind === 'month' ? "Mar '25" : 'Mar 30');
          const x = clamp(g.cx(i), t / 2, w - t / 2);
          const b = buckets[i];
          const text = b.kind === 'month' ? fmtMonthShort(b.start, newYear(n === 0 ? undefined : buckets[idx[n - 1]].start, b.start)) : fmtDay(b.start);
          return (
            <SvgText key={i} x={x} y={height - 8} fontSize={AXIS_FONT} fill={c.axisText} textAnchor="middle">
              {text}
            </SvgText>
          );
        })}
        {active != null ? <Crosshair x={g.cx(active)} y0={TOP} y1={base} c={c} /> : null}
      </>
    );
  };

  const pick = useCallback(
    (x: number, w: number) => {
      const g = geo(w);
      return clamp(Math.floor((x - left) / g.step), 0, buckets.length - 1);
    },
    [geo, left, buckets.length],
  );

  const tip = useCallback(
    (i: number, w: number) => {
      const g = geo(w);
      const b: Bucket = buckets[i];
      if (b.calories == null) return { x: g.cx(i), y: g.y(0) - 4, title: bucketTitle(b), rows: [{ color: c.axisText, label: 'Calories', value: 'nothing logged' }] };
      const diff = Math.round(b.calories - goal);
      const color = b.calories > goal ? c.caloriesOver : c.calories;
      return {
        x: g.cx(i),
        y: g.y(b.calories),
        title: bucketTitle(b),
        rows: [
          { color, label: bucketAvgLabel(b), value: fmtCal(b.calories) },
          { color: c.goal, label: diff > 0 ? 'Over goal by' : 'Under goal by', value: fmtCal(Math.abs(diff)) },
        ],
      };
    },
    [geo, buckets, goal, c],
  );

  if (logged < 2) return <ChartEmpty height={height} testID={testID ? `${testID}-empty` : undefined} title="Log 2 days to see this chart" message="Your calories per day show up here once two days have food logged." actionLabel="Log food" />;
  return <ChartCanvas testID={testID} height={height} label={label} render={render} pick={pick} tip={tip} />;
}
