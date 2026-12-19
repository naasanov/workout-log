import { DAY_MS, dayMs } from './format';

export type Density = 'few' | 'some' | 'years';
export const DENSITIES: { key: Density; label: string }[] = [
  { key: 'few', label: '3 points' },
  { key: 'some', label: 'About 10 points' },
  { key: 'years', label: '2+ years of daily data' },
];

/** The fixed "today" of every generator, so output never changes between runs. */
export const END_DAY = '2026-12-19';
export const END_MS = dayMs(END_DAY);

/** Small seeded PRNG so fake data is deterministic. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type NutritionDay = { date: number; calories: number | null; protein: number; carbs: number; fat: number; fiber: number };

export const NUTRITION_GOALS = { calories: 2200, protein: 160, carbs: 230, fat: 70, fiber: 30 };

const SLOTS: Record<Density, number> = { few: 7, some: 14, years: 760 };

function day(date: number, calories: number | null, r: () => number): NutritionDay {
  const cal = calories ?? 0;
  return {
    date,
    calories,
    protein: Math.round((cal * (0.25 + r() * 0.06)) / 4),
    carbs: Math.round((cal * (0.42 + r() * 0.08)) / 4),
    fat: Math.round((cal * (0.26 + r() * 0.06)) / 9),
    fiber: Math.round(calories ? 16 + r() * 18 : 0),
  };
}

/** Day slots ending today; unlogged days have `calories: null`. */
export function nutritionDays(density: Density): NutritionDay[] {
  const r = rng(11 + SLOTS[density]);
  const n = SLOTS[density];
  const out: NutritionDay[] = [];
  const fewValues: Record<number, number> = { 2: 2350, 4: 1980, 6: 2610 };
  for (let i = 0; i < n; i++) {
    const date = END_MS - (n - 1 - i) * DAY_MS;
    let cal: number | null;
    if (density === 'few') cal = fewValues[i] ?? null;
    else if (density === 'some') cal = [3, 5, 9, 12].includes(i) ? null : Math.round(1750 + r() * 900);
    else cal = r() < 0.04 ? null : Math.round(2150 + Math.sin(i / 55) * 330 + (r() - 0.5) * 760);
    out.push(day(date, cal, r));
  }
  return out;
}

export type WeighIn = { date: number; lb: number };

export const WEIGHT_GOALS: Record<Density, number> = { few: 170, some: 168, years: 160 };

type WeightSpec = { days: number; keepEvery: number; from: number; to: number; noise: number; seed: number };
const WEIGHT_SPECS: Record<Density, WeightSpec> = {
  few: { days: 7, keepEvery: 3, from: 183.4, to: 182.2, noise: 0.15, seed: 3 },
  some: { days: 22, keepEvery: 2, from: 175.2, to: 171.4, noise: 0.9, seed: 5 },
  years: { days: 760, keepEvery: 1.5, from: 192, to: 164.6, noise: 1.3, seed: 8 },
};

function genWeights(spec: WeightSpec, end = END_MS): WeighIn[] {
  const r = rng(spec.seed);
  const out: WeighIn[] = [];
  for (let i = 0; i < spec.days; i += 1) {
    const keep = spec.keepEvery <= 1 ? true : spec.days <= 30 ? i % spec.keepEvery === 0 : r() < 1 / spec.keepEvery;
    if (!keep && i !== spec.days - 1) continue;
    const t = i / (spec.days - 1);
    const arc = spec.from + (spec.to - spec.from) * (1 - Math.pow(1 - t, 1.3));
    const plateau = spec.days > 300 ? Math.sin(t * 12) * 1.2 : 0;
    const lb = Math.round((arc + plateau + (r() - 0.5) * 2 * spec.noise) * 5) / 5;
    out.push({ date: end - (spec.days - 1 - i) * DAY_MS, lb: i === spec.days - 1 ? Math.round(spec.to * 5) / 5 : lb });
  }
  return out;
}

export function weighIns(density: Density): WeighIn[] {
  const spec = WEIGHT_SPECS[density];
  if (density === 'some') {
    // About 10 weigh-ins over three weeks.
    return genWeights({ ...spec, days: 22, keepEvery: 2 }).slice(-10);
  }
  return genWeights(spec);
}

/** About 10 weigh-ins that end at or below the 160 lb target, for the goal reached state. */
export function weighInsGoalReached(): WeighIn[] {
  return genWeights({ days: 22, keepEvery: 2, from: 165, to: 159.6, noise: 0.5, seed: 21 }).slice(-10);
}
export const REACHED_GOAL_LB = 160;

/** Weigh-ins on the same calendar as `nutritionDays(density)`, for the two-series charts. */
export function weighInsFor(density: Density): WeighIn[] {
  const span = SLOTS[density];
  const start = END_MS - (span - 1) * DAY_MS;
  const all = genWeights({ days: span, keepEvery: density === 'years' ? 1.6 : 2, from: density === 'years' ? 188 : density === 'few' ? 177.6 : 176.8, to: density === 'years' ? 166 : density === 'few' ? 176.4 : 174.6, noise: density === 'years' ? 1.1 : 0.2, seed: 31 + span }, END_MS);
  if (density === 'few') return all.filter((w) => w.date >= start).slice(-3);
  return all;
}

export type LiftSession = { date: number; weight: number; reps: number };

/** Plate-friendly weights: rounded to 5 lb. */
const r5 = (v: number) => Math.round(v / 5) * 5;

export type LiftSet = { sessions: LiftSession[]; resetDate: number | null };

export function liftSessions(density: Density): LiftSet {
  if (density === 'few') {
    return {
      sessions: [
        { date: END_MS - 13 * DAY_MS, weight: 135, reps: 8 },
        { date: END_MS - 6 * DAY_MS, weight: 140, reps: 8 },
        { date: END_MS, weight: 145, reps: 6 },
      ],
      resetDate: null,
    };
  }
  if (density === 'some') {
    const w = [135, 135, 140, 140, 115, 120, 125, 125, 130, 135];
    const reps = [8, 10, 8, 6, 10, 10, 8, 10, 8, 9];
    return {
      sessions: w.map((weight, i) => ({ date: END_MS - (9 - i) * 4 * DAY_MS, weight, reps: reps[i] })),
      resetDate: END_MS - 5 * 4 * DAY_MS - 2 * DAY_MS,
    };
  }
  const r = rng(77);
  const sessions: LiftSession[] = [];
  const total = 250;
  const resetIdx = 150;
  for (let i = 0; i < total; i++) {
    const date = END_MS - Math.round((total - 1 - i) * 3.6) * DAY_MS;
    const seg = i < resetIdx ? i / resetIdx : (i - resetIdx) / (total - resetIdx);
    const base = i < resetIdx ? 125 + 105 * Math.pow(seg, 0.55) : 175 + 55 * Math.pow(seg, 0.6);
    const weight = r5(base + (r() - 0.6) * 10);
    const repsN = Math.max(1, Math.round(9 - seg * 3 + (r() - 0.5) * 3));
    sessions.push({ date, weight, reps: repsN });
  }
  return { sessions, resetDate: sessions[resetIdx].date - DAY_MS };
}
