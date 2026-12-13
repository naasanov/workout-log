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
