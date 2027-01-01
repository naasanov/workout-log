// Ingredient rows shared by food entries and custom foods: batch totals and inserts.
import { RowDataPacket } from 'mysql2';
import { PoolConnection } from 'mysql2/promise';
import pool from '../../database';
import { IngredientRow, IngredientInput as IngredientInputSchema } from '../../shared/nutrition';

/**
 * Sum ingredient macros INCLUDING micros (for custom foods/meals).
 *
 * why null-safe total_grams: calories/protein_g/carbs_g/fat_g are each row's
 * ALREADY-COMPUTED contribution, independent of grams, so they sum correctly
 * (via plain `+=`) whether a row is weight-basis or serving-basis (UNC dining,
 * #? — grams is null on serving rows, see migrations/018_unc_dining.sql).
 * `total_grams`, though, is a physical weight: if even one ingredient has no
 * grams (a serving row), the group's total weight is genuinely unknown, NOT
 * partially known — `null + null` in JS is a NaN trap (`a += null` silently
 * treats null as 0, so a naive sum would produce a number that LOOKS valid
 * but understates the true batch weight). So total_grams is null whenever ANY
 * row lacks grams, matching the fiber/sugar/sodium "at least one had it"
 * pattern below but inverted (here, ALL must have it for the total to mean
 * anything).
 */
export function sumIngredientsFull(ingredients: IngredientInputFull[]): {
  calories: number; protein_g: number; carbs_g: number; fat_g: number;
  fiber_g: number | null; sugar_g: number | null; sodium_mg: number | null;
  total_grams: number | null;
} {
  let calories = 0, protein_g = 0, carbs_g = 0, fat_g = 0;
  let fiber_g = 0, sugar_g = 0, sodium_mg = 0;
  let hasFiber = false, hasSugar = false, hasSodium = false;
  let total_grams = 0;
  let allHaveGrams = true;

  for (const ing of ingredients) {
    calories += ing.calories;
    protein_g += ing.protein_g;
    carbs_g += ing.carbs_g;
    fat_g += ing.fat_g;
    if (ing.grams != null) {
      total_grams += ing.grams;
    } else {
      allHaveGrams = false;
    }
    if (ing.fiber_g != null) { fiber_g += ing.fiber_g; hasFiber = true; }
    if (ing.sugar_g != null) { sugar_g += ing.sugar_g; hasSugar = true; }
    if (ing.sodium_mg != null) { sodium_mg += ing.sodium_mg; hasSodium = true; }
  }

  // Empty ingredient list: allHaveGrams stays true (vacuously), so total_grams
  // is 0, not null — matches prior behaviour for e.g. a freshly-created draft.
  return {
    calories, protein_g, carbs_g, fat_g,
    total_grams: allHaveGrams ? total_grams : null,
    fiber_g: hasFiber ? fiber_g : null,
    sugar_g: hasSugar ? sugar_g : null,
    sodium_mg: hasSodium ? sodium_mg : null,
  };
}

type IngredientInputFull = {
  calories: number; protein_g: number; carbs_g: number; fat_g: number;
  // Optional (not just nullable) so callers passing zod-inferred IngredientInput
  // arrays typecheck directly — that field is `.nullable().optional()` there too.
  grams?: number | null;
  fiber_g?: number | null; sugar_g?: number | null; sodium_mg?: number | null;
};

/** Fetch ingredients for a given entry id using the provided connection or pool. */
export async function fetchIngredients(entryId: number): Promise<IngredientRow[]> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT id, name, grams, source, source_ref, calories, protein_g, carbs_g, fat_g,
            fiber_g, sugar_g, sodium_mg, serving_qty, serving_label
     FROM food_entry_ingredients
     WHERE entry_id = ?
     ORDER BY id ASC`,
    [entryId],
  );
  return rows as IngredientRow[];
}

/**
 * The ingredient tables share one column list; only the parent key differs.
 * Each target names its own table and parent column explicitly.
 */
const INGREDIENT_TARGETS = {
  entry: { table: 'food_entry_ingredients', parentCol: 'entry_id' },
  customFood: { table: 'custom_food_ingredients', parentCol: 'custom_food_id' },
} as const;

export const INGREDIENT_COLUMNS = [
  'name', 'grams', 'source', 'source_ref', 'calories', 'protein_g', 'carbs_g', 'fat_g',
  'fiber_g', 'sugar_g', 'sodium_mg', 'serving_qty', 'serving_label',
] as const;

/** Row values in INGREDIENT_COLUMNS order; optional fields coerce to null because mysql2 rejects undefined. */
function ingredientValues(ing: IngredientInputSchema): unknown[] {
  return [
    ing.name, ing.grams ?? null, ing.source, ing.source_ref ?? null,
    ing.calories, ing.protein_g, ing.carbs_g, ing.fat_g,
    ing.fiber_g ?? null, ing.sugar_g ?? null, ing.sodium_mg ?? null,
    ing.serving_qty ?? null, ing.serving_label ?? null,
  ];
}

/** Insert every ingredient row for one parent (entry or custom food) in a single statement. */
export async function insertIngredientRows(
  conn: PoolConnection,
  target: keyof typeof INGREDIENT_TARGETS,
  parentId: number,
  ingredients: IngredientInputSchema[],
): Promise<void> {
  if (ingredients.length === 0) return;
  const { table, parentCol } = INGREDIENT_TARGETS[target];
  const rowPlaceholders = `(${['?', ...INGREDIENT_COLUMNS.map(() => '?')].join(', ')})`;
  const values = ingredients.flatMap((ing) => [parentId, ...ingredientValues(ing)]);
  await conn.query(
    `INSERT INTO ${table} (${[parentCol, ...INGREDIENT_COLUMNS].join(', ')})
     VALUES ${ingredients.map(() => rowPlaceholders).join(', ')}`,
    values,
  );
}
