import { useMemo } from 'react';
import { View } from 'react-native';
import { Circle, Rect } from 'react-native-svg';
import { scaleLinear } from 'd3-scale';
import { toDisplayWeight, type WeightUnit } from '@shared/pure';
import { Text } from '@/components';
import { bucketDays, bucketTitle, fmtCal, type Bucket } from './buckets';
import { ChartCanvas } from './ChartCanvas';
import { useChartColors } from './colors';
import type { NutritionDay, WeighIn } from './fakeData';
import { clamp, DAY_MS, fmtNum, timeTicks, yAxis } from './format';
import { ActiveDot, Crosshair, LinePath, XLabels, YGrid, YLabelsRight } from './parts';
import { dotRadius, nearest, smoothTrend } from './series';
import { ChartEmpty } from './states';

export type CaloriesWeightVariant = 'dual' | 'normalized' | 'stacked';

type Props = {
  days: NutritionDay[];
  weights: WeighIn[];
  unit?: WeightUnit;
  variant?: CaloriesWeightVariant;
  height?: number;
  onLog?: () => void;
  testID?: string;
};

const TOP = 12;
const BOTTOM = 26;

/** Calories and body weight on one time axis. Needs two weigh-ins in the range; otherwise it says how to get the chart. */
export function CaloriesWeight({ days, weights, unit = 'lb', variant = 'dual', height = 240, onLog, testID }: Props) {
  const c = useChartColors();
  const buckets = useMemo(() => bucketDays(days), [days]);
  const w = useMemo(() => {
    const pts = weights.map((e) => ({ date: e.date, value: toDisplayWeight(e.lb, unit) }));
    const tr = smoothTrend(pts, 7);
    return pts.map((p, i) => ({ ...p, trend: tr[i] }));
  }, [weights, unit]);

  const t0 = buckets[0].start;
  const t1 = buckets[buckets.length - 1].end;
  const calMax = Math.max(...buckets.map((b) => b.calories ?? 0), 1);
  const calA = useMemo(() => yAxis(0, calMax, variant === 'stacked' ? 3 : 4), [calMax, variant]);
  const wLo = Math.min(...w.map((p) => Math.min(p.value, p.trend)));
  const wHi = Math.max(...w.map((p) => Math.max(p.value, p.trend)));
  const wA = useMemo(() => yAxis(wLo, wHi, variant === 'stacked' ? 3 : 4), [wLo, wHi, variant]);

  if (w.length < 2) {
    return <ChartEmpty height={height} testID={testID ? `${testID}-empty` : undefined} title="Log your weight to see calories against weight" message="Weigh in at least twice in this range to compare it with what you eat." actionLabel="Log a weigh-in" onAction={onLog} />;
  }

  const norm = variant === 'normalized';
  const left = norm ? 10 : Math.ceil(calA.labelWidth) + 12;
  const right = variant === 'dual' ? Math.ceil(wA.labelWidth) + 12 : norm ? 10 : 10;
  // Stacked variant: calories panel on top, weight panel below.
  const split = variant === 'stacked' ? Math.round((height - BOTTOM - TOP) * 0.5) : 0;

  const layout = (width: number) => {
    const x = scaleLinear().domain([t0, t1]).range([left, width - right]);
    const plotBottom = height - BOTTOM;
    const calRange: [number, number] = variant === 'stacked' ? [TOP + split - 8, TOP] : [plotBottom, TOP];
    const wRange: [number, number] = variant === 'stacked' ? [plotBottom, TOP + split + 10] : [plotBottom, TOP + 8];
    const yCal = scaleLinear().domain(calA.domain).range(calRange);
    const yW = scaleLinear().domain(norm ? [wLo - (wHi - wLo) * 0.1, wHi + (wHi - wLo) * 0.1] : wA.domain).range(wRange);
    const calNorm = (v: number) => {
      const lo = Math.min(...buckets.map((b) => b.calories ?? Infinity));
      return plotBottom - 6 - ((v - lo) / (calMax - lo || 1)) * (plotBottom - TOP - 12);
    };
    return { x, yCal, yW, plotBottom, calNorm };
  };

  const centers = buckets.map((b) => (b.start + b.end) / 2);

  const render = (width: number, active: number | null) => {
    const g = layout(width);
    const r = dotRadius(w.length);
    const trendPts = w.map((p) => [g.x(p.date), g.yW(p.trend)] as [number, number]);
    const bw = (b: Bucket) => clamp((g.x(b.end) - g.x(b.start)) * 0.68, 2, 34);
    // Runs of consecutive logged buckets; an unlogged bucket ends a run so the line never passes through it.
    const runs: [number, number][][] = [];
    buckets.forEach((b) => {
      if (b.calories == null) {
        runs.push([]);
        return;
      }
      if (!runs.length) runs.push([]);
      runs[runs.length - 1].push([g.x((b.start + b.end) / 2), g.calNorm(b.calories)]);
    });
    const calRuns = runs.filter((r) => r.length > 0);
    const calPts = calRuns.flat();
    return (
      <>
        {variant === 'dual' ? (
          <>
            <YGrid ticks={calA.ticks} y={g.yCal} x0={left} x1={width - right} c={c} format={fmtCal} />
            <YLabelsRight ticks={wA.ticks} y={g.yW} x={width - right} c={c} color={c.weightTrend} format={(v) => fmtNum(v, Number.isInteger(v) ? 0 : 1)} />
          </>
        ) : null}
        {variant === 'stacked' ? (
          <>
            <YGrid ticks={calA.ticks} y={g.yCal} x0={left} x1={width - right} c={c} format={fmtCal} />
            <YGrid ticks={wA.ticks} y={g.yW} x0={left} x1={width - right} c={c} format={(v) => fmtNum(v, Number.isInteger(v) ? 0 : 1)} />
          </>
        ) : null}
        {norm ? [0.25, 0.5, 0.75].map((f) => <Rect key={f} x={left} width={width - left - right} y={TOP + (g.plotBottom - TOP) * f} height={1} fill={c.grid} />) : null}
        {!norm
          ? buckets.map((b, i) => {
              if (b.calories == null) return null;
              const y = g.yCal(b.calories);
              return <Rect key={i} x={g.x((b.start + b.end) / 2) - bw(b) / 2} y={y} width={bw(b)} height={Math.max(g.yCal(0) - y, 1)} rx={Math.min(3, bw(b) / 2)} fill={c.caloriesMuted} opacity={variant === 'dual' ? 0.85 : 1} />;
            })
          : null}
        {norm ? (
          <>
            {calRuns.slice(1).map((r, i) => (
              <LinePath key={`gap${i}`} points={[calRuns[i][calRuns[i].length - 1], r[0]]} color={c.calories} width={1.5} opacity={0.5} dash="2 4" />
            ))}
            {calRuns.map((r, i) => (
              <LinePath key={`run${i}`} points={r} color={c.calories} width={2.25} />
            ))}
            {(calPts.length <= 14 ? calPts : calRuns.filter((r) => r.length === 1).flat()).map((p, i) => <Circle key={i} cx={p[0]} cy={p[1]} r={3.5} fill={c.calories} />)}
          </>
        ) : null}
        {!norm ? w.map((p, i) => <Circle key={i} cx={g.x(p.date)} cy={g.yW(p.value)} r={r} fill={c.weight} opacity={w.length > 60 ? 0.45 : 0.9} />) : null}
        <LinePath points={trendPts} color={c.weightTrend} width={2.5} />
        {norm && w.length <= 14 ? w.map((p, i) => <Circle key={i} cx={g.x(p.date)} cy={g.yW(p.trend)} r={3.5} fill={c.weightTrend} />) : null}
        <XLabels ticks={timeTicks(t0, t1 - DAY_MS, g.x, width).filter((t) => t.x > left - 2 && t.x < width - right + 2)} y={height - 8} width={width} c={c} />
        {active != null ? (
          <>
            <Crosshair x={g.x(centers[active])} y0={TOP} y1={g.plotBottom} c={c} />
            <ActiveDot x={g.x(w[nearest(w.map((p) => p.date), centers[active])].date)} y={g.yW(w[nearest(w.map((p) => p.date), centers[active])].trend)} color={c.weightTrend} c={c} />
          </>
        ) : null}
      </>
    );
  };

  const pick = (px: number, width: number) => nearest(centers, layout(width).x.invert(px));

  const tip = (i: number, width: number) => {
    const g = layout(width);
    const b = buckets[i];
    const wi = nearest(w.map((p) => p.date), centers[i]);
    const rows = [
      { color: c.calories, label: b.kind === 'day' ? 'Calories' : 'Avg calories', value: b.calories == null ? 'nothing logged' : fmtCal(b.calories) },
      { color: c.weightTrend, label: 'Weight trend', value: `${fmtNum(w[wi].trend, 1)} ${unit}` },
    ];
    return { x: g.x(centers[i]), y: TOP + 20, title: bucketTitle(b), rows };
  };

  const lo = Math.min(...buckets.map((b) => b.calories ?? Infinity));
  return (
    <View style={{ gap: 10 }}>
      <ChartCanvas testID={testID} height={height} label={`Calories with body weight, ${variant}, ${w.length} weigh-ins`} render={render} pick={pick} tip={tip} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 4 }}>
        <Key color={norm ? c.calories : c.caloriesMuted} label={`Calories${norm ? ` (${fmtCal(lo)} to ${fmtCal(calMax)})` : ''}`} />
        <Key color={c.weightTrend} label={`Weight trend${norm ? ` (${fmtNum(wLo, 1)} to ${fmtNum(wHi, 1)} ${unit})` : ` (${unit})`}`} />
      </View>
      {norm ? (
        <Text variant="caption" color="textSubtle">
          Each line is scaled to its own range, so compare direction, not height. Dotted segments bridge days with nothing logged.
        </Text>
      ) : null}
    </View>
  );
}

function Key({ color, label }: { color: string; label: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: color }} />
      <Text variant="caption" color="textMuted">
        {label}
      </Text>
    </View>
  );
}
