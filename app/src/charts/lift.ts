import { estimate1RM } from '@shared/pure';
import type { LiftSession } from './fakeData';

export type LiftPoint = {
  date: number;
  weight: number;
  reps: number;
  e1rm: number;
  /** New record by the weight-then-reps rule. */
  prWeight: boolean;
  /** New best estimated 1RM. */
  pr1rm: boolean;
  /** Before the reset marker: kept, but grayed out. */
  old: boolean;
};

/**
 * One point per session. Records only count from the reset marker on, and the first point after
 * it sets a baseline without being a PR.
 */
export function liftPoints(sessions: LiftSession[], resetDate: number | null): LiftPoint[] {
  let best: { weight: number; reps: number } | null = null;
  let best1rm = -Infinity;
  return sessions.map((s) => {
    const e1rm = estimate1RM(s.weight, s.reps) ?? s.weight;
    const old = resetDate != null && s.date < resetDate;
    let prWeight = false;
    let pr1rm = false;
    if (!old) {
      if (best && (s.weight > best.weight || (s.weight === best.weight && s.reps > best.reps))) prWeight = true;
      if (best && e1rm > best1rm) pr1rm = true;
      if (!best || s.weight > best.weight || (s.weight === best.weight && s.reps > best.reps)) best = { weight: s.weight, reps: s.reps };
      best1rm = Math.max(best1rm, e1rm);
    }
    return { date: s.date, weight: s.weight, reps: s.reps, e1rm, prWeight, pr1rm, old };
  });
}
