import { DAY_MS, fmtDay, fmtMonthYear, fmtNum } from './format';
import type { NutritionDay } from './fakeData';

export type Bucket = {
  start: number;
  /** Exclusive end (UTC ms). */
  end: number;
  kind: 'day' | 'week' | 'month';
  /** Average over logged days; null when nothing was logged. */
  calories: number | null;
  protein: number;
  carbs: number;
  fat: number;
  fiber: number;
  logged: number;
};

function summarize(rows: NutritionDay[], start: number, end: number, kind: Bucket['kind']): Bucket {
  const logged = rows.filter((r) => r.calories != null);
  const avg = (f: (r: NutritionDay) => number) => (logged.length ? logged.reduce((s, r) => s + f(r), 0) / logged.length : 0);
  return {
    start,
    end,
    kind,
    calories: logged.length ? avg((r) => r.calories ?? 0) : null,
    protein: avg((r) => r.protein),
    carbs: avg((r) => r.carbs),
    fat: avg((r) => r.fat),
    fiber: avg((r) => r.fiber),
    logged: logged.length,
  };
}

/** Daily up to 45 days, weekly up to about 200, monthly beyond, so bars stay readable at any range. */
export function bucketDays(days: NutritionDay[]): Bucket[] {
  if (days.length <= 45) return days.map((d) => summarize([d], d.date, d.date + DAY_MS, 'day'));
  const out: Bucket[] = [];
  if (days.length <= 200) {
    for (let i = 0; i < days.length; i += 7) {
      const rows = days.slice(i, i + 7);
      out.push(summarize(rows, rows[0].date, rows[rows.length - 1].date + DAY_MS, 'week'));
    }
    return out;
  }
  let cur: NutritionDay[] = [];
  let key = '';
  const flush = () => {
    if (cur.length) out.push(summarize(cur, cur[0].date, cur[cur.length - 1].date + DAY_MS, 'month'));
    cur = [];
  };
  for (const d of days) {
    const dt = new Date(d.date);
    const k = `${dt.getUTCFullYear()}-${dt.getUTCMonth()}`;
    if (k !== key) flush();
    key = k;
    cur.push(d);
  }
  flush();
  return out;
}

export function bucketTitle(b: Bucket): string {
  if (b.kind === 'day') return fmtDay(b.start);
  if (b.kind === 'week') return `Week of ${fmtDay(b.start)}`;
  return fmtMonthYear(b.start);
}

export function bucketAvgLabel(b: Bucket): string {
  return b.kind === 'day' ? 'Calories' : 'Avg calories';
}

export function bucketUnit(kind: Bucket['kind']): string {
  return { day: 'Daily', week: 'Weekly average', month: 'Monthly average' }[kind];
}

export function avgMacros(days: NutritionDay[]) {
  const b = summarize(days, 0, 0, 'day');
  return { protein: b.protein, carbs: b.carbs, fat: b.fat, fiber: b.fiber, calories: b.calories ?? 0, logged: b.logged, total: days.length };
}

export const fmtCal = (v: number) => fmtNum(Math.round(v));
