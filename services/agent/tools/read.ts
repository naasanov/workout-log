// read: one tool for every read of the user's own data, taking several queries in one call.
// Weights come back in the user's unit, which each result names.
import { tool } from 'ai';
import type { ToolSet } from 'ai';
import { z } from 'zod';
import * as workouts from '../../workouts';
import { getVariationHistory } from '../../workouts/points';
import { getWorkout, listWorkouts } from '../../workouts/sessions';
import { getWorkoutSummary } from '../../workouts/summary';
import { listSplits } from '../../workouts/splits';
import { listEntries as listWeighIns } from '../../bodyWeight/store';
import { getTargetState } from '../../bodyWeight/target';
import { querySeries, AnalyticsError, type QuerySeriesResult } from '../../analytics';
import * as food from '../../nutrition/store';
import { dailyTotals } from '../../nutrition/rangeReads';
import { getBio } from '../../nutrition/bio';
import { getAgentInstructions } from '../../users/agentInstructions';
import { getUnitSettings } from '../../units';
import { localNowIn, getUserTimeZone } from '../../time/userToday';
import { zonedInstant } from '../../time/zoned';
import { fromStoredLb, type WeightUnit } from '../../../shared/pure/units';
import type { EntryRow } from '../../../shared/nutrition';
import type { ToolContext } from './registry';

const MAX_QUERIES = 10;
const MAX_RANGE_DAYS = 366;
const DEFAULT_LIMIT = 20;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const date = z.string().regex(DATE, 'must be YYYY-MM-DD');
const querySchema = z.object({
  type: z.enum([
    'record_board', 'variation', 'workouts', 'workout', 'workout_summary', 'splits',
    'food_day', 'food_totals', 'custom_foods', 'custom_food', 'weigh_ins', 'weight_target', 'settings', 'series',
  ]),
  id: z.number().int().positive().nullish().describe('For variation, workout and custom_food.'),
  date: date.nullish().describe('For food_day.'),
  from: date.nullish().describe('For food_totals, weigh_ins, variation and series.'),
  to: date.nullish().describe('Last day included.'),
  before: date.nullish().describe('For workouts: only those started before this day.'),
  limit: z.number().int().min(1).max(50).nullish().describe('For workouts.'),
  query: z.string().max(100).nullish().describe('For custom_foods: part of the name.'),
  metric: z.string().nullish().describe('For series.'),
  bucket: z.enum(['day', 'week', 'month']).nullish().describe('For series, default day.'),
});
export type ReadQuery = z.output<typeof querySchema>;

const round = (n: number) => Math.round(n * 100) / 100;
const need = <T>(value: T | null | undefined, field: string): T => {
  if (value == null) throw new ReadError(`${field} is required for this type`);
  return value;
};

/** A query the model can fix, returned to it as { error }. */
class ReadError extends Error {}

function range(q: ReadQuery): { from: string; to: string } {
  const from = need(q.from, 'from');
  const to = need(q.to, 'to');
  const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
  if (!(days >= 0)) throw new ReadError('to must not be before from');
  if (days >= MAX_RANGE_DAYS) throw new ReadError(`a range can cover at most ${MAX_RANGE_DAYS} days`);
  return { from, to };
}

const entryView = ({ id, date: day, meal, name, calories, protein_g, carbs_g, fat_g, ingredients }: EntryRow) => ({
  id, date: day, meal, name,
  calories: round(calories), protein_g: round(protein_g), carbs_g: round(carbs_g), fat_g: round(fat_g),
  ingredients: ingredients.map(({ id: _id, ...i }) => Object.fromEntries(Object.entries(i).filter(([, v]) => v != null))),
});

/** The board with weights converted, and empty measures left out to keep it short. */
async function recordBoard(userUuid: string, unit: WeightUnit) {
  const tree = await workouts.getWorkoutTree(userUuid);
  return {
    unit,
    muscle_groups: tree.map((s) => ({
      section_id: s.id,
      label: s.label,
      exercises: s.movements.map((m) => ({
        movement_id: m.id,
        label: m.label,
        variations: m.variations.map((v) => ({
          variation_id: v.id,
          label: v.label,
          measure_type: v.measure_type,
          record: v.record && Object.fromEntries(Object.entries({
            ...v.record, weight: v.record.weight == null ? null : fromStoredLb(Number(v.record.weight), unit),
          }).filter(([, value]) => value != null)),
          ...(v.est_1rm == null ? {} : { est_1rm: fromStoredLb(v.est_1rm, unit) }),
        })),
      })),
    })),
  };
}

const IN_LIFT_UNIT = /^(exercise:\d+\.(weight|e1rm|volume)|workouts\.volume)$/;

/** Stored pounds to the user's unit; every statistic of a series scales with it except r2 and count. */
function convertSeries(series: QuerySeriesResult, unit: WeightUnit) {
  const convert = (lb: number | null) => (lb == null ? null : round(unit === 'lb' ? lb : fromStoredLb(lb, unit)));
  const { count, r2, ...stats } = series.summary;
  return {
    ...series,
    unit,
    points: series.points.map((p) => ({ ...p, value: convert(p.value)! })),
    summary: { count, r2, ...Object.fromEntries(Object.entries(stats).map(([k, v]) => [k, convert(v)])) },
  };
}

/** Plain JSON with every instant as the user's local date and time. */
function localize(value: unknown, zone: string | null): unknown {
  if (value instanceof Date) {
    const { date: day, time } = localNowIn(zone, value);
    return `${day} ${time}`;
  }
  if (Array.isArray(value)) return value.map((v) => localize(v, zone));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, localize(v, zone)]));
}

async function run(userUuid: string, q: ReadQuery, zone: string | null): Promise<unknown> {
  const units = await getUnitSettings(userUuid);
  switch (q.type) {
    case 'record_board':
      return recordBoard(userUuid, units.liftUnit);
    case 'variation': {
      const view = await getVariationHistory(userUuid, need(q.id, 'id'));
      if (!view) throw new ReadError(`Variation ${q.id} not found`);
      const day = (d: Date) => localNowIn(zone, d).date;
      const inRange = view.points.filter((p) => (!q.from || day(p.date) >= q.from) && (!q.to || day(p.date) <= q.to));
      return { ...view, points: inRange.slice(0, 100), points_in_range: inRange.length };
    }
    case 'workouts': {
      const found = await listWorkouts(userUuid, {
        ...(q.before ? { before: zonedInstant(q.before, 0, zone) } : {}), limit: q.limit ?? DEFAULT_LIMIT,
      });
      return found.workouts;
    }
    case 'workout': {
      const found = await getWorkout(userUuid, need(q.id, 'id'));
      if (!found) throw new ReadError(`Workout ${q.id} not found`);
      return found;
    }
    case 'workout_summary':
      return getWorkoutSummary(userUuid);
    case 'splits':
      return listSplits(userUuid);
    case 'food_day': {
      const day = await food.getDay(userUuid, need(q.date, 'date'));
      return { ...day, entries: day.entries.map(entryView) };
    }
    case 'food_totals': {
      const { from, to } = range(q);
      return (await dailyTotals(userUuid, from, to)).filter((d) => d.entryCount > 0);
    }
    case 'custom_foods': {
      const wanted = q.query?.trim().toLowerCase();
      const all = await food.listCustomFoods(userUuid, 'saved');
      return all.filter((f) => !wanted || f.name.toLowerCase().includes(wanted))
        .map(({ id, kind, name, calories, portions }) => ({ id, kind, name, calories: round(calories), portions: portions?.map((p) => p.label) }));
    }
    case 'custom_food': {
      const found = await food.getCustomFood(userUuid, need(q.id, 'id'));
      if (!found) throw new ReadError(`Custom food ${q.id} not found`);
      return found;
    }
    case 'weigh_ins': {
      const { from, to } = range(q);
      return {
        unit: units.bodyWeightUnit,
        weigh_ins: (await listWeighIns(userUuid))
          .map((w) => ({ id: w.id, date: localNowIn(zone, new Date(w.date)).date, weight: fromStoredLb(Number(w.weight), units.bodyWeightUnit) }))
          .filter((w) => w.date >= from && w.date <= to),
      };
    }
    case 'weight_target':
      return getTargetState(userUuid);
    case 'settings':
      return {
        units: { body_weight_unit: units.bodyWeightUnit, lift_unit: units.liftUnit },
        bio: await getBio(userUuid),
        nutrition_goals: await food.getGoals(userUuid),
        instructions: await getAgentInstructions(userUuid),
      };
    case 'series': {
      const metric = need(q.metric, 'metric');
      if (metric.startsWith('habit:')) throw new ReadError(`Unknown metric: ${metric}`);
      const series = await querySeries(userUuid, { metric, ...range(q), bucket: q.bucket ?? undefined });
      if (metric === 'body_weight') return convertSeries(series, units.bodyWeightUnit);
      return IN_LIFT_UNIT.test(metric) ? convertSeries(series, units.liftUnit) : series;
    }
  }
}

/** Answers each query in order; one that fails does not affect the others. */
export async function readAll(userUuid: string, queries: ReadQuery[]): Promise<{ type: string; data?: unknown; error?: string }[]> {
  const zone = await getUserTimeZone(userUuid);
  const out = [];
  for (const q of queries) {
    try {
      out.push({ type: q.type, data: localize(await run(userUuid, q, zone), zone) });
    } catch (error) {
      if (!(error instanceof ReadError || error instanceof AnalyticsError)) throw error;
      out.push({ type: q.type, error: error.message });
    }
  }
  return out;
}

export function readTools({ userUuid }: Pick<ToolContext, 'userUuid'>): ToolSet {
  return {
    read: tool({
      title: 'Read your data',
      description:
        'Read the user\'s own records. Put everything you need into ONE call as several queries. Types: '
        + 'record_board (every muscle group, exercise and variation with ids and records); '
        + 'variation (one variation\'s record and every logged set, newest first; optional from/to); '
        + 'workouts (past sessions, newest first); workout (one session with its exercise cards and sets); '
        + 'workout_summary (workouts per week, streak, split balance); splits; '
        + 'food_day (a day\'s entries with ids and ingredients); food_totals (per-day totals, days with food only); '
        + 'custom_foods (saved foods and recipes with portion names); custom_food (one in full); '
        + 'weigh_ins; weight_target; settings (units, bio, goals, personal instructions); '
        + 'series (a trend with statistics instead of raw rows). '
        + 'Series metrics: body_weight; nutrition.<calories|protein_g|carbs_g|fat_g|fiber_g|sugar_g|sodium_mg>; '
        + 'exercise:<variation_id>.<weight|reps|e1rm|volume>; workouts.<sessions|volume>. '
        + 'Describe a trend with summary.slopePerWeek and its r2, never summary.change, and check coverage first.',
      inputSchema: z.object({ queries: z.array(querySchema).min(1).max(MAX_QUERIES) }),
      execute: ({ queries }) => readAll(userUuid, queries),
    }),
  };
}
