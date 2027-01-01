// Suggested daily targets from body measurements, activity and aim (Mifflin-St Jeor).
import { lbToKg } from './units';

export type Gender = 'male' | 'female' | 'other';
export type Aim = 'lose' | 'maintain' | 'gain';
export type Activity = 'light' | 'moderate' | 'active';

export const ACTIVITY_FACTORS: Record<Activity, number> = { light: 1.375, moderate: 1.55, active: 1.725 };
export const DEFAULT_PACE_LB: Record<Aim, number> = { lose: 1, maintain: 0, gain: 0.5 };
export const CALORIE_FLOORS: Record<Gender, number> = { female: 1200, male: 1500, other: 1350 };
const GENDER_CONSTANTS: Record<Gender, number> = { male: 5, female: -161, other: (5 - 161) / 2 };

export interface TargetInput {
  weightLb: number;
  heightCm: number;
  age: number;
  gender: Gender;
  aim: Aim;
  activity: Activity;
  /** Pounds per week; ignored for maintain. */
  pace?: number;
}

export function suggestTargets(input: TargetInput) {
  const { weightLb, heightCm, age, gender, aim, activity } = input;
  const bmr = 10 * lbToKg(weightLb) + 6.25 * heightCm - 5 * age + GENDER_CONSTANTS[gender];
  const activityFactor = ACTIVITY_FACTORS[activity];
  const maintenance = bmr * activityFactor;
  const pace = aim === 'maintain' ? 0 : input.pace ?? DEFAULT_PACE_LB[aim];
  const adjustment = (aim === 'lose' ? -1 : 1) * pace * 500;
  const beforeFloor = maintenance + adjustment;
  const floor = CALORIE_FLOORS[gender];
  const floorApplied = beforeFloor < floor;
  const calories = Math.round(Math.max(beforeFloor, floor));
  const protein = Math.round(0.8 * weightLb);
  const fat = Math.round((calories * 0.25) / 9);
  const carbs = Math.max(0, Math.round((calories - protein * 4 - fat * 9) / 4));
  return {
    goals: { calories, protein_g: protein, carbs_g: carbs, fat_g: fat, fiber_g: Math.round((14 * calories) / 1000) },
    steps: {
      bmr: Math.round(bmr),
      activity_factor: activityFactor,
      maintenance: Math.round(maintenance),
      pace_lb_per_week: pace,
      adjustment: Math.round(adjustment) || 0,
      before_floor: Math.round(beforeFloor),
      floor,
    },
    floor_applied: floorApplied,
  };
}
