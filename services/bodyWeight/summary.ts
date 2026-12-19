// Body weight summary: current weight, smoothed-trend change and weekly rate over a range,
// and the target estimate. The trend matches the chart: a centered moving average over raw weigh-ins.
import type { BodyWeightSummary, SummaryRange, TargetEstimate } from '../../shared/bodyWeight';
import { fromStoredLb, toDisplayWeight } from '../../shared/pure/units';
import { getUnitSettings } from '../units';
import { listEntries } from './store';
import { getTargetState } from './target';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_ESTIMATE_DAYS = 730;
const RATE_WINDOW_DAYS = 28;

export const RANGES: Record<SummaryRange, { days: number | null; smoothingDays: number }> = {
  '1W': { days: 7, smoothingDays: 7 },
  '1M': { days: 30, smoothingDays: 7 },
  '3M': { days: 90, smoothingDays: 7 },
  '6M': { days: 180, smoothingDays: 14 },
  '1Y': { days: 365, smoothingDays: 30 },
  ALL: { days: null, smoothingDays: 30 },
};

export type Point = { t: number; weight: number };

export function smooth(points: Point[], smoothingDays: number): Point[] {
  const half = (smoothingDays / 2) * DAY_MS;
  return points.map(p => {
    const near = points.filter(q => Math.abs(q.t - p.t) <= half);
    return { t: p.t, weight: near.reduce((s, q) => s + q.weight, 0) / near.length };
  });
}

/** Trend change in pounds per week between the first and last point; null without two distinct days. */
export function weeklyRate(trend: Point[]): number | null {
  if (trend.length < 2) return null;
  const first = trend[0];
  const last = trend[trend.length - 1];
  const days = (last.t - first.t) / DAY_MS;
  return days > 0 ? ((last.weight - first.weight) / days) * 7 : null;
}

export function estimate(
  reached: boolean,
  direction: 'lose' | 'gain' | 'maintain',
  remainingLb: number,
  ratePerWeekLb: number | null,
  now: Date,
): TargetEstimate {
  if (reached) return { status: 'reached', date: null };
  const toward = ratePerWeekLb === null ? 0 : direction === 'lose' ? -ratePerWeekLb : direction === 'gain' ? ratePerWeekLb : 0;
  if (toward <= 0) return { status: 'notOnPace', date: null };
  const days = Math.ceil((remainingLb / toward) * 7);
  if (days > MAX_ESTIMATE_DAYS) return { status: 'notOnPace', date: null };
  return { status: 'onPace', date: new Date(now.getTime() + days * DAY_MS).toISOString().slice(0, 10) };
}

export async function getSummary(uuid: string, range: SummaryRange, now = new Date()): Promise<BodyWeightSummary> {
  const { bodyWeightUnit: unit } = await getUnitSettings(uuid);
  const entries = await listEntries(uuid);
  const raw: Point[] = entries.map(e => ({ t: new Date(e.date).getTime(), weight: Number(e.weight) }));
  const def = RANGES[range];
  const trend = smooth(raw, def.smoothingDays);

  const startMs = def.days === null ? -Infinity : now.getTime() - def.days * DAY_MS;
  const inRange = trend.filter(p => p.t >= startMs);
  const lastRaw = raw.length > 0 ? raw[raw.length - 1] : null;

  const changeLb = inRange.length >= 2 ? inRange[inRange.length - 1].weight - inRange[0].weight : null;
  const rateLb = weeklyRate(inRange);

  const targetState = await getTargetState(uuid);
  const hasTarget = targetState.targetWeightLb !== null;

  let est: TargetEstimate | null = null;
  if (hasTarget && lastRaw && targetState.direction && targetState.remainingLb !== null) {
    // The estimate follows the last four weeks of trend rather than the whole selected range.
    const recent = trend.filter(p => p.t >= lastRaw.t - RATE_WINDOW_DAYS * DAY_MS);
    const pace = weeklyRate(recent.length >= 2 ? recent : trend);
    est = estimate(targetState.reached, targetState.direction, targetState.remainingLb, pace, now);
  }

  const disp = (lb: number | null) => (lb === null ? null : toDisplayWeight(lb, unit));
  const round = (lb: number | null) => (lb === null ? null : fromStoredLb(lb, 'lb'));
  return {
    range,
    unit,
    entryCount: raw.length,
    currentLb: lastRaw?.weight ?? null,
    current: disp(lastRaw?.weight ?? null),
    currentDate: lastRaw ? new Date(lastRaw.t).toISOString() : null,
    changeLb: round(changeLb),
    change: disp(changeLb),
    weeklyRateLb: round(rateLb),
    weeklyRate: disp(rateLb),
    target: hasTarget ? targetState : null,
    estimate: est,
  };
}

