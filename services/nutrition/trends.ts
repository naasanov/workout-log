// Trends over a range ending on the user's local today: daily totals against goals, and body weight.
import { fromStoredLb } from '../../shared/pure/units';
import { getUnitSettings } from '../units';
import { listEntries as listWeighIns } from '../bodyWeight/store';
import { localNowIn, getUserTimeZone } from '../time/userToday';
import { shiftDateString } from '../time/zoned';
import { dailyTotals } from './rangeReads';
import { getGoals } from './store';

export const TREND_DAYS = { week: 7, month: 30, '3months': 90 } as const;
const ON_TARGET_TOLERANCE = 0.1;
const WEIGHT_RECENT_DAYS = 14;
const AVERAGED = ['protein_g', 'carbs_g', 'fat_g', 'fiber_g', 'sugar_g', 'sodium_mg'] as const;

export async function getTrends(userUuid: string, range: keyof typeof TREND_DAYS, countEmpty: boolean) {
  const zone = await getUserTimeZone(userUuid);
  const to = localNowIn(zone).date;
  const from = shiftDateString(to, 1 - TREND_DAYS[range]);
  const goals = await getGoals(userUuid);
  const goal = goals.calories ?? null;

  const days = (await dailyTotals(userUuid, from, to)).map(({ entryCount, ...totals }) => {
    const logged = entryCount > 0;
    const onTarget = goal == null ? null : logged && Math.abs(totals.calories - goal) <= goal * ON_TARGET_TOLERANCE;
    return { ...totals, logged, on_target: onTarget };
  });
  const counted = countEmpty ? days : days.filter((d) => d.logged);
  const average = (field: 'calories' | (typeof AVERAGED)[number]) =>
    counted.length === 0 ? null : counted.reduce((sum, d) => sum + d[field], 0) / counted.length;

  const { bodyWeightUnit: unit } = await getUnitSettings(userUuid);
  const points = (await listWeighIns(userUuid))
    .map((w) => ({ date: localNowIn(zone, new Date(w.date)).date, weight: fromStoredLb(Number(w.weight), unit) }))
    .filter((p) => p.date >= from && p.date <= to);
  const latest = points[points.length - 1];

  return {
    range,
    from,
    to,
    goals,
    days,
    summary: {
      avg_calories: average('calories'),
      days_on_target: goal == null ? null : counted.filter((d) => d.on_target).length,
      days_counted: counted.length,
    },
    averages: Object.fromEntries(AVERAGED.map((f) => [f, average(f)])) as Record<(typeof AVERAGED)[number], number | null>,
    weight: {
      show: points.length >= 2 && latest.date >= shiftDateString(to, -WEIGHT_RECENT_DAYS),
      unit,
      points,
    },
  };
}
