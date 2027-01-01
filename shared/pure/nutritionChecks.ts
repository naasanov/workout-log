// Implausible but possible values: the save goes through and the user is warned.
export interface NutritionWarning {
  field: 'calories' | 'protein_g' | 'carbs_g' | 'fat_g';
  message: string;
}

type Values = Partial<Record<NutritionWarning['field'], number | null>>;

const ENTRY_LIMITS: ReadonlyArray<[NutritionWarning['field'], number, string]> = [
  ['calories', 5000, 'Calories are over 5,000 kcal for one entry'],
  ['protein_g', 500, 'Protein is over 500 g for one entry'],
  ['carbs_g', 1000, 'Carbs are over 1,000 g for one entry'],
  ['fat_g', 500, 'Fat is over 500 g for one entry'],
];

export function entryWarnings(values: Values): NutritionWarning[] {
  return ENTRY_LIMITS.filter(([field, limit]) => (values[field] ?? 0) > limit)
    .map(([field, , message]) => ({ field, message }));
}

export function goalWarnings(goals: Values): NutritionWarning[] {
  return (goals.calories ?? 0) > 10000
    ? [{ field: 'calories', message: 'The calorie goal is over 10,000 kcal a day' }]
    : [];
}
