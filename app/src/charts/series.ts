import { bisector } from 'd3-array';
import { DAY_MS } from './format';

/** Trailing mean over `windowDays`, evaluated at each point's own date. */
export function smoothTrend(points: { date: number; value: number }[], windowDays: number): number[] {
  const out: number[] = [];
  let lo = 0;
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    sum += points[i].value;
    while (points[i].date - points[lo].date >= windowDays * DAY_MS) {
      sum -= points[lo].value;
      lo++;
    }
    out.push(sum / (i - lo + 1));
  }
  return out;
}

const bisect = bisector<number, number>((d) => d).center;

/** Index of the value in sorted `xs` closest to `x`. */
export function nearest(xs: number[], x: number): number {
  return Math.max(0, Math.min(xs.length - 1, bisect(xs, x)));
}

/** Dot radius that shrinks as the number of points grows. */
export function dotRadius(n: number): number {
  return n <= 14 ? 4.5 : n <= 60 ? 3.5 : n <= 200 ? 2.5 : 1.8;
}
