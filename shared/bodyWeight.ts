// Body weight target and summary contract served by routes/bodyWeight.ts. Plain types only
// (server-computed responses), so the client imports them with `import type`. Fields ending
// in Lb are stored pounds; `unit` plus the unsuffixed fields are the same values in the
// user's body weight unit, rounded to one decimal for display.

export type WeightUnitName = 'lb' | 'kg';

/** lose: target below the starting weight; gain: above; maintain: equal to it. */
export type GoalDirection = 'lose' | 'gain' | 'maintain';

export interface BodyWeightTargetState {
  unit: WeightUnitName;
  targetWeightLb: number | null;
  targetWeight: number | null;
  /** Latest weigh-in when the target was set; null when there was none. */
  startWeightLb: number | null;
  direction: GoalDirection | null;
  latestWeightLb: number | null;
  latestWeight: number | null;
  /** Latest weigh-in has met or passed the target in the goal's direction. */
  reached: boolean;
  /** Reached and not yet acknowledged: show the one-time celebration. */
  celebrationPending: boolean;
  /** Distance still to go (0 once reached); null without a target or a weigh-in. */
  remainingLb: number | null;
  remaining: number | null;
  /** ISO timestamp the target was set. */
  setAt: string | null;
}

export type SummaryRange = '1W' | '1M' | '3M' | '6M' | '1Y' | 'ALL';

export interface TargetEstimate {
  /** 'reached' | 'onPace' (date set) | 'notOnPace' (flat, wrong way, or over two years out). */
  status: 'reached' | 'onPace' | 'notOnPace';
  /** YYYY-MM-DD, only when status is onPace. */
  date: string | null;
}

export interface BodyWeightSummary {
  range: SummaryRange;
  unit: WeightUnitName;
  entryCount: number;
  currentLb: number | null;
  current: number | null;
  /** Date of the latest weigh-in, ISO. */
  currentDate: string | null;
  /** Smoothed-trend change across the range; null until the range has two weigh-ins. */
  changeLb: number | null;
  change: number | null;
  /** Smoothed-trend change per week across the range; null until two weigh-ins on different days. */
  weeklyRateLb: number | null;
  weeklyRate: number | null;
  target: BodyWeightTargetState | null;
  /** Null without a target or a weigh-in. */
  estimate: TargetEstimate | null;
}
