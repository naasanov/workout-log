import { useCallback, useMemo, useState } from 'react';
import { View } from 'react-native';
import { Circle, G, Path, Rect } from 'react-native-svg';
import { scaleLinear } from 'd3-scale';
import { toDisplayWeight, type WeightUnit } from '@shared/pure';
import { Icon, Text } from '@/components';
import { useTheme } from '@/theme';
import { ChartCanvas } from './ChartCanvas';
import { useChartColors } from './colors';
import { END_MS, type WeighIn } from './fakeData';
import { fmtDayLong, fmtNum, fmtSpan, textWidth, timeTicks, yAxis } from './format';
import { ActiveDot, AreaPath, AXIS_FONT, Crosshair, GoalLine, LinePath, XLabels, YGrid, SvgText } from './parts';
import { RangeSelector, rangeStart, smoothingDays, type RangeKey } from './RangeSelector';
import { dotRadius, nearest, smoothTrend } from './series';
import { ChartEmpty } from './states';

type Props = {
  entries: WeighIn[];
  unit?: WeightUnit;
  /** Target weight in stored pounds. */
  goal?: number | null;
  /** `dots` is raw weigh-ins plus the trend; `trend` is the smoothed line and area only. */
  variant?: 'dots' | 'trend';
  defaultRange?: RangeKey;
  now?: number;
  height?: number;
  onLog?: () => void;
  testID?: string;
};

const TOP = 14;
const BOTTOM = 26;
const RIGHT = 12;

/** True once the latest weigh-in has reached or passed the goal, in whichever direction it lay from the first weigh-in. */
export function goalReached(entries: WeighIn[], goal: number | null | undefined): boolean {
  if (goal == null || entries.length < 2) return false;
  const first = entries[0].lb;
  const last = entries[entries.length - 1].lb;
  return goal <= first ? last <= goal : last >= goal;
}

/** Weigh-in dots with a smoothed trend, optional goal line, range selector and tap or hover details. */
export function WeightChart({ entries, unit = 'lb', goal = null, variant = 'dots', defaultRange = 'All', now = END_MS, height = 230, onLog, testID = 'weight-chart' }: Props) {
  const c = useChartColors();
  const { colors } = useTheme();
  const [range, setRange] = useState<RangeKey>(defaultRange);
  const reached = goalReached(entries, goal);
  const disp = useCallback((lb: number) => toDisplayWeight(lb, unit), [unit]);

  const series = useMemo(() => {
    const days = smoothingDays(range);
    const all = entries.map((e) => ({ date: e.date, value: disp(e.lb) }));
    const trend = smoothTrend(all, days);
    const start = rangeStart(range, now);
    return all.map((p, i) => ({ ...p, trend: trend[i] })).filter((p) => p.date >= start && p.date <= now);
  }, [entries, range, now, disp]);

  const goalV = goal != null ? disp(goal) : null;
  const dateRange = series.length ? fmtSpan(series[0].date, series[series.length - 1].date) : '';

  const plot = useMemo(() => {
    if (series.length < 2) return null;
    const vals = series.flatMap((p) => (variant === 'dots' ? [p.value, p.trend] : [p.trend]));
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    const span = Math.max(hi - lo, 1);
    const goalInside = goalV != null && goalV >= lo - span * 3 && goalV <= hi + span * 3;
    const ya = yAxis(goalInside && goalV != null ? Math.min(lo, goalV) : lo, goalInside && goalV != null ? Math.max(hi, goalV) : hi, 4);
    return { ya, goalInside, t0: series[0].date, t1: series[series.length - 1].date, xs: series.map((p) => p.date) };
  }, [series, goalV, variant]);

  if (entries.length < 2) {
    return (
      <View style={{ gap: 12 }}>
        <ChartEmpty height={height} testID={`${testID}-empty`} title="Log 2 weigh-ins to see a chart" message="Your weight and trend show up here after your second weigh-in." actionLabel={onLog ? 'Log a weigh-in' : undefined} onAction={onLog} />
      </View>
    );
  }

  const left = plot ? Math.ceil(plot.ya.labelWidth) + 12 : 40;
  const geo = (w: number) => {
    const p = plot!;
    const x = scaleLinear().domain([p.t0, p.t1]).range([left + 8, w - RIGHT - 8]);
    const y = scaleLinear().domain(p.ya.domain).range([height - BOTTOM, TOP]);
    return { x, y };
  };

  const render = (w: number, active: number | null) => {
    if (!plot) return null;
    const { x, y } = geo(w);
    const base = height - BOTTOM;
    const r = dotRadius(series.length);
    const trendPts = series.map((p) => [x(p.date), y(p.trend)] as [number, number]);
    const last = series[series.length - 1];
    const occupied = series.flatMap((p) => [...(variant === 'dots' ? [{ x0: x(p.date) - 4, x1: x(p.date) + 4, y0: y(p.value) - 4, y1: y(p.value) + 4 }] : []), { x0: x(p.date) - 4, x1: x(p.date) + 4, y0: y(p.trend) - 3, y1: y(p.trend) + 3 }]);
    const goalColor = reached ? c.goalReached : c.goal;
    const goalLabel = `Goal ${fmtNum(goalV ?? 0, Number.isInteger(goalV) ? 0 : 1)} ${unit}`;
    const edgeBelow = goalV != null && !plot.goalInside && goalV < plot.ya.domain[0];
    return (
      <>
        <YGrid ticks={plot.ya.ticks} y={y} x0={left} x1={w - RIGHT} c={c} format={(v) => fmtNum(v, Number.isInteger(v) ? 0 : 1)} />
        {variant === 'trend' ? <AreaPath points={trendPts} baseline={base} color={c.weightTrend} /> : null}
        {goalV != null && plot.goalInside ? <GoalLine y={y(goalV)} x0={left} x1={w - RIGHT} top={TOP} bottom={base} label={goalLabel} color={goalColor} c={c} occupied={occupied} /> : null}
        {goalV != null && !plot.goalInside ? <EdgeGoal label={`${goalLabel} ${edgeBelow ? '↓' : '↑'}`} x0={left} x1={w - RIGHT} occupied={occupied} y={edgeBelow ? base - 18 : TOP + 2} color={c.goal} c={c} /> : null}
        {variant === 'dots'
          ? series.map((p, i) => <Circle key={i} cx={x(p.date)} cy={y(p.value)} r={r} fill={c.weight} opacity={series.length > 60 ? 0.5 : 0.85} />)
          : null}
        <LinePath points={trendPts} color={c.weightTrend} width={series.length > 60 ? 2.5 : 2.5} />
        {variant === 'trend' && series.length <= 14 ? series.map((p, i) => <Circle key={i} cx={x(p.date)} cy={y(p.trend)} r={3} fill={c.weightTrend} />) : null}
        <XLabels ticks={timeTicks(plot.t0, plot.t1, x, w)} y={height - 8} width={w} c={c} />
        {reached ? (
          <G>
            <Circle cx={x(last.date)} cy={y(last.trend)} r={9} fill={c.goalReached} stroke={c.surface} strokeWidth={2} />
            <Path d={`M ${x(last.date) - 4} ${y(last.trend)} l 3 3 l 5.5 -6`} stroke={colors.surface} strokeWidth={2} fill="none" strokeLinecap="round" strokeLinejoin="round" />
          </G>
        ) : null}
        {active != null ? (
          <>
            <Crosshair x={x(series[active].date)} y0={TOP} y1={base} c={c} />
            <ActiveDot x={x(series[active].date)} y={y(series[active].trend)} color={c.weightTrend} c={c} />
            {variant === 'dots' ? <ActiveDot x={x(series[active].date)} y={y(series[active].value)} color={c.weight} c={c} /> : null}
          </>
        ) : null}
      </>
    );
  };

  const pick = (px: number, w: number) => {
    if (!plot) return null;
    return nearest(plot.xs, geo(w).x.invert(px));
  };

  const tip = (i: number, w: number) => {
    const { x, y } = geo(w);
    const p = series[i];
    const rows = [{ color: c.weightTrend, label: 'Trend', value: `${fmtNum(p.trend, 1)} ${unit}` }];
    if (variant === 'dots') rows.unshift({ color: c.weight, label: 'Weighed', value: `${fmtNum(p.value, 1)} ${unit}` });
    return { x: x(p.date), y: y(variant === 'dots' ? Math.min(p.value, p.trend) : p.trend), title: fmtDayLong(p.date), rows };
  };

  return (
    <View style={{ gap: 12 }} testID={testID}>
      <RangeSelector value={range} onChange={setRange} testID={`${testID}-range`} />
      {plot ? (
        <ChartCanvas testID={`${testID}-plot`} height={height} label={`Weight chart, ${series.length} weigh-ins from ${dateRange}`} render={render} pick={pick} tip={tip} />
      ) : (
        <ChartEmpty height={height} testID={`${testID}-range-empty`} title="Not enough weigh-ins in this range" message="Pick a longer range to see your trend." actionLabel="Show all" onAction={() => setRange('All')} />
      )}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
        <Text variant="caption" color="textSubtle" testID={`${testID}-caption`}>
          {plot ? `${series.length} weigh-ins, ${dateRange}` : `${series.length} weigh-in${series.length === 1 ? '' : 's'} in this range`}
        </Text>
        {reached ? (
          <View testID={`${testID}-reached`} style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: colors.successContainer, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 }}>
            <Icon name="checkmark-circle" size={16} color="success" />
            <Text variant="label" color="success">
              Goal reached
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

/** Goal label for a target far outside the plotted range, at the edge nearest the goal, on the side with less data. */
function EdgeGoal({ label, x0, x1, y, color, c, occupied }: { label: string; x0: number; x1: number; y: number; color: string; c: ReturnType<typeof useChartColors>; occupied: { x0: number; x1: number; y0: number; y1: number }[] }) {
  const w = textWidth(label, AXIS_FONT) + 12;
  const hits = (x: number) => occupied.filter((b) => b.x1 > x - 3 && b.x0 < x + w + 3 && b.y1 > y - 2 && b.y0 < y + 18).length;
  const rightX = x1 - w;
  const px = hits(rightX) <= hits(x0 + 4) ? rightX : x0 + 4;
  return (
    <G>
      <Rect x={px} y={y} width={w} height={16} rx={8} fill={c.surface} stroke={color} />
      <SvgText x={px + w / 2} y={y + 11.5} fontSize={AXIS_FONT} fontWeight="600" fill={color} textAnchor="middle">
        {label}
      </SvgText>
    </G>
  );
}
