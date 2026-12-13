// Macro scaling math shared by the nutrition editors. No imports on purpose.
export interface MacroSet {
  calories: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  fiber_g?: number | null;
  sugar_g?: number | null;
  sodium_mg?: number | null;
}

export interface ScaledMacros {
  calories: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  fiber_g: number | null;
  sugar_g: number | null;
  sodium_mg: number | null;
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

// Multiplies every macro by `factor`, rounding to 2 decimals; absent optional
// micros stay null.
export function scaleMacros(macros: MacroSet, factor: number): ScaledMacros {
  return {
    calories: round2(macros.calories * factor),
    protein_g: round2(macros.protein_g * factor),
    carbs_g: round2(macros.carbs_g * factor),
    fat_g: round2(macros.fat_g * factor),
    fiber_g: macros.fiber_g != null ? round2(macros.fiber_g * factor) : null,
    sugar_g: macros.sugar_g != null ? round2(macros.sugar_g * factor) : null,
    sodium_mg: macros.sodium_mg != null ? round2(macros.sodium_mg * factor) : null,
  };
}
