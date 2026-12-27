// The record rule: which of two points is better, per measurement type. A point is one logged value;
// fields a type does not use are null. Ties are not new records, and the first point of a series is
// the baseline rather than a PR.
export type MeasureType = 'weight_reps' | 'bodyweight_reps' | 'time' | 'distance';

export const MEASURE_TYPES: readonly MeasureType[] = ['weight_reps', 'bodyweight_reps', 'time', 'distance'];

export type RecordPoint = {
  weight?: number | null;
  reps?: number | null;
  duration_s?: number | null;
  distance_m?: number | null;
};

const num = (n: number | null | undefined): number => (n == null ? 0 : n);
const cmp = (a: number, b: number): number => (a > b ? 1 : a < b ? -1 : 0);

// > 0 when `a` beats `b`, 0 on a tie, < 0 when `a` is worse.
// weight_reps and bodyweight_reps: more weight (added load, negative when assisted), then more reps.
// time: longer. distance: more weight carried (empty counts as 0), then further.
export function compareRecord(type: MeasureType, a: RecordPoint, b: RecordPoint): number {
  switch (type) {
    case 'time':
      return cmp(num(a.duration_s), num(b.duration_s));
    case 'distance':
      return cmp(num(a.weight), num(b.weight)) || cmp(num(a.distance_m), num(b.distance_m));
    default:
      return cmp(num(a.weight), num(b.weight)) || cmp(num(a.reps), num(b.reps));
  }
}

// The best point of a chronological list, or null when empty. Of equal points the earliest wins.
export function bestPoint<T extends RecordPoint>(type: MeasureType, points: readonly T[]): T | null {
  let best: T | null = null;
  for (const point of points) {
    if (best === null || compareRecord(type, point, best) > 0) best = point;
  }
  return best;
}

// For each point of a chronological list, whether it was a PR when logged: it strictly beats every
// earlier point. The first point is the baseline and never a PR.
export function markPRs(type: MeasureType, chronologicalPoints: readonly RecordPoint[]): boolean[] {
  const flags: boolean[] = [];
  let best: RecordPoint | null = null;
  for (const point of chronologicalPoints) {
    if (best === null) {
      best = point;
      flags.push(false);
    } else if (compareRecord(type, point, best) > 0) {
      best = point;
      flags.push(true);
    } else {
      flags.push(false);
    }
  }
  return flags;
}
