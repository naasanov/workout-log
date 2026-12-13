// Weight unit conversion. Workout and body weights are stored in pounds.
export type WeightUnit = 'lb' | 'kg';

export const KG_PER_LB = 0.45359237;
export const LB_PER_KG = 1 / KG_PER_LB;

export function lbToKg(lb: number): number {
  return lb * KG_PER_LB;
}

export function kgToLb(kg: number): number {
  return kg * LB_PER_KG;
}

// Converts a stored-pounds value to `unit` for display, rounded to one decimal.
export function toDisplayWeight(storedLb: number, unit: WeightUnit): number {
  const value = unit === 'kg' ? lbToKg(storedLb) : storedLb;
  return Math.round(value * 10) / 10;
}

export const WEIGHT_UNITS: readonly WeightUnit[] = ['lb', 'kg'];

// Typed input in `unit` to the pounds that get stored. Unrounded, so a kg
// value converted to pounds and back is exact to display precision.
export function toStoredLb(value: number, unit: WeightUnit): number {
  return unit === 'kg' ? kgToLb(value) : value;
}

// A stored-pounds value in `unit`, rounded to three decimals to hide
// floating point noise. API responses use this; the UI uses toDisplayWeight.
export function fromStoredLb(storedLb: number, unit: WeightUnit): number {
  const value = unit === 'kg' ? lbToKg(storedLb) : storedLb;
  return Math.round(value * 1000) / 1000;
}
