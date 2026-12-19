import { useMemo, useState } from 'react';
import { View } from 'react-native';
import { Circle, G, Line, Rect } from 'react-native-svg';
import { scaleLinear } from 'd3-scale';
import { toDisplayWeight, type WeightUnit } from '@shared/pure';
import { Text } from '@/components';
import { ChartCanvas } from './ChartCanvas';
import { useChartColors } from './colors';
import { END_MS, type LiftSession } from './fakeData';
import { fmtDayLong, fmtNum, fmtSpan, textWidth, timeTicks, yAxis } from './format';
import { liftPoints } from './lift';
import { ActiveDot, AXIS_FONT, Crosshair, LinePath, PrMarker, XLabels, YGrid, SvgText } from './parts';
import { RangeSelector, rangeStart, type RangeKey } from './RangeSelector';
import { dotRadius, nearest } from './series';
import { ChartEmpty } from './states';

export type LiftMetric = 'weight' | 'e1rm' | 'both';

type Props = {
  sessions: LiftSession[];
  resetDate?: number | null;
  unit?: WeightUnit;
  metric?: LiftMetric;
  defaultRange?: RangeKey;
  now?: number;
  height?: number;
  testID?: string;
};

const TOP = 22;
const BOTTOM = 26;
const RIGHT = 12;

/** Best set weight and/or estimated 1RM per session, with PR markers and a faint divider at a record reset. */
export function LiftChart({ sessions, resetDate = null, unit = 'lb', metric = 'weight', defaultRange = 'All', now = END_MS, height = 230, testID = 'lift-chart' }: Props) {
  const c = useChartColors();
  const [range, setRange] = useState<RangeKey>(defaultRange);
  const disp = (lb: number) => toDisplayWeight(lb, unit);

  const pts = useMemo(() => {
    const start = rangeStart(range, now);
    return liftPoints(sessions, resetDate).filter((p) => p.date >= start && p.date <= now);
  }, [sessions, resetDate, range, now]);

  const showW = metric !== 'e1rm';
  const showE = metric !== 'weight';
  const prKey = metric === 'e1rm' ? 'pr1rm' : 'prWeight';
  const valueOf = (p: (typeof pts)[number], m: 'weight' | 'e1rm') => disp(m === 'weight' ? p.weight : p.e1rm);

  const plot = useMemo(() => {
    if (pts.length < 2) return null;
    const vals = pts.flatMap((p) => [...(showW ? [disp(p.weight)] : []), ...(showE ? [disp(p.e1rm)] : [])]);
    const ya = yAxis(Math.min(...vals), Math.max(...vals), 4);
    return { ya, t0: pts[0].date, t1: pts[pts.length - 1].date, xs: pts.map((p) => p.date) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pts, showW, showE, unit]);

  const left = plot ? Math.ceil(plot.ya.labelWidth) + 12 : 40;
  const geo = (w: number) => {
    const p = plot!;
    return { x: scaleLinear().domain([p.t0, p.t1]).range([left + 8, w - RIGHT - 8]), y: scaleLinear().domain(p.ya.domain).range([height - BOTTOM, TOP]) };
  };

  const seriesDefs = [
    ...(showW ? [{ key: 'weight' as const, color: c.lift }] : []),
    ...(showE ? [{ key: 'e1rm' as const, color: c.oneRepMax }] : []),
  ];
  const title = metric === 'weight' ? 'Best set' : metric === 'e1rm' ? 'Est. 1RM' : 'Lift';

  const render = (w: number, active: number | null) => {
    const { x, y } = geo(w);
    const base = height - BOTTOM;
    const r = dotRadius(pts.length);
    const resetX = resetDate != null && resetDate > pts[0].date && resetDate < pts[pts.length - 1].date ? x(resetDate) : null;
    const labelW = textWidth('Reset', AXIS_FONT) + 12;
    return (
      <>
        <YGrid ticks={plot!.ya.ticks} y={y} x0={left} x1={w - RIGHT} c={c} format={(v) => fmtNum(v, Number.isInteger(v) ? 0 : 1)} />
        {resetX != null ? (
          <G>
            <Rect x={left} y={TOP} width={Math.max(resetX - left, 0)} height={base - TOP} fill={c.grid} opacity={0.35} />
            <Line x1={resetX} x2={resetX} y1={TOP - 2} y2={base} stroke={c.axisText} strokeWidth={1.5} strokeDasharray="4 3" />
            <Rect x={Math.min(resetX - labelW / 2, w - RIGHT - labelW)} y={0} width={labelW} height={16} rx={8} fill={c.surface} stroke={c.axisText} />
            <SvgText x={Math.min(resetX, w - RIGHT - labelW / 2)} y={11.5} fontSize={AXIS_FONT} fontWeight="600" fill={c.axisText} textAnchor="middle">
              Reset
            </SvgText>
          </G>
        ) : null}
        {seriesDefs.map((s) => {
          const cur = pts.filter((p) => !p.old).map((p) => [x(p.date), y(valueOf(p, s.key))] as [number, number]);
          const oldPts = pts.filter((p) => p.old).map((p) => [x(p.date), y(valueOf(p, s.key))] as [number, number]);
          return (
            <G key={s.key}>
              <LinePath points={oldPts} color={c.old} width={1.5} opacity={0.8} />
              <LinePath points={cur} color={s.color} width={pts.length > 60 ? 1.75 : 2.25} />
              {pts.map((p, i) => (
                <Circle key={i} cx={x(p.date)} cy={y(valueOf(p, s.key))} r={r} fill={p.old ? c.old : s.color} opacity={p.old ? 0.8 : 1} />
              ))}
            </G>
          );
        })}
        {pts.map((p, i) => (p[prKey] ? <PrMarker key={`pr${i}`} x={x(p.date)} y={y(valueOf(p, metric === 'e1rm' ? 'e1rm' : 'weight'))} c={c} size={pts.length > 120 ? 4.5 : pts.length > 30 ? 5.5 : 7} /> : null))}
        <XLabels ticks={timeTicks(plot!.t0, plot!.t1, x, w)} y={height - 8} width={w} c={c} />
        {active != null ? (
          <>
            <Crosshair x={x(pts[active].date)} y0={TOP} y1={base} c={c} />
            {seriesDefs.map((s) => (
              <ActiveDot key={s.key} x={x(pts[active].date)} y={y(valueOf(pts[active], s.key))} color={s.color} c={c} />
            ))}
          </>
        ) : null}
      </>
    );
  };

  const pick = (px: number, w: number) => nearest(plot!.xs, geo(w).x.invert(px));

  const tip = (i: number, w: number) => {
    const { x, y } = geo(w);
    const p = pts[i];
    const rows = [
      ...(showW ? [{ color: c.lift, label: 'Best set', value: `${fmtNum(disp(p.weight), 1)} ${unit} x ${p.reps}` }] : []),
      ...(showE ? [{ color: c.oneRepMax, label: 'Est. 1RM', value: `${fmtNum(disp(p.e1rm), 1)} ${unit}` }] : []),
      ...(p[prKey] ? [{ color: c.pr, label: 'New', value: 'PR' }] : []),
      ...(p.old ? [{ color: c.old, label: 'Before', value: 'reset' }] : []),
    ];
    const topY = Math.min(...seriesDefs.map((s) => y(valueOf(p, s.key))));
    return { x: x(p.date), y: topY, title: fmtDayLong(p.date), rows };
  };

  const dateRange = pts.length ? fmtSpan(pts[0].date, pts[pts.length - 1].date) : '';
  const prCount = pts.filter((p) => p[prKey]).length;

  return (
    <View style={{ gap: 12 }} testID={testID}>
      <RangeSelector value={range} onChange={setRange} testID={`${testID}-range`} />
      {plot ? (
        <ChartCanvas testID={`${testID}-plot`} height={height} label={`${title} chart, ${pts.length} sessions from ${dateRange}`} render={render} pick={pick} tip={tip} />
      ) : (
        <ChartEmpty height={height} testID={`${testID}-empty`} title={pts.length ? 'Needs at least 2 sessions' : 'No sessions in this range'} message={sessions.length >= 2 ? 'Pick a longer range to see your progress.' : 'Log this lift in two workouts to see a chart.'} actionLabel={sessions.length >= 2 ? 'Show all' : undefined} onAction={() => setRange('All')} />
      )}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14, rowGap: 6 }}>
        <Text variant="caption" color="textSubtle" testID={`${testID}-caption`}>
          {plot ? `${pts.length} sessions, ${dateRange}` : `${pts.length} session${pts.length === 1 ? '' : 's'} in this range`}
        </Text>
        {seriesDefs.map((s) => (
          <LegendDot key={s.key} color={s.color} label={s.key === 'weight' ? 'Best set' : 'Est. 1RM'} />
        ))}
        {prCount ? <LegendDot color={c.pr} label={`PR${prCount > 1 ? ` (${prCount})` : ''}`} ring /> : null}
        {resetDate != null && pts.some((p) => p.old) ? <LegendDot color={c.old} label="Before reset" /> : null}
      </View>
    </View>
  );
}

function LegendDot({ color, label, ring }: { color: string; label: string; ring?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
      <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: ring ? 'transparent' : color, borderWidth: ring ? 2 : 0, borderColor: color }} />
      <Text variant="caption" color="textMuted">
        {label}
      </Text>
    </View>
  );
}
