// Custom foods and recipes (custom_foods and its child tables). Re-exported by ./store.
import { RowDataPacket, ResultSetHeader } from 'mysql2';
import { PoolConnection } from 'mysql2/promise';
import pool from '../../database';
import withTransaction from '../../utils/withTransaction';
import { ValidationError } from '../../utils/validate';
import { BUILTIN_PORTION_LABELS, ResolvedPortion, resolvePortions } from '../../shared/pure/recipePortions';
import {
  CustomFoodInput,
  CustomFoodRow,
  CustomServing,
  FoodSearchResult,
  IngredientInput as IngredientInputSchema,
  PerServing,
  RecipePortion,
} from '../../shared/nutrition';
import { sumIngredientsFull, insertIngredientRows } from './ingredients';

type StoredServing = CustomServing & { id: number; sort_order: number; base_label: string | null; base_qty: number | null };

/**
 * Derive per100g from total batch macros + total_grams.
 * `total_grams: null` means the batch contains at least one serving-basis
 * ingredient (UNC dining), so there's no total weight to normalize against —
 * a per-100g rate would be fabricated, not derived, so this returns null
 * rather than guessing (previously only guarded against total_grams === 0).
 */
function derivePer100g(
  calories: number, protein_g: number, carbs_g: number, fat_g: number,
  fiber_g: number | null, sugar_g: number | null, sodium_mg: number | null,
  total_grams: number | null,
) {
  if (total_grams == null) return null;
  const scale = total_grams > 0 ? 100 / total_grams : 0;
  return {
    calories: calories * scale,
    protein_g: protein_g * scale,
    carbs_g: carbs_g * scale,
    fat_g: fat_g * scale,
    fiber_g: fiber_g != null ? fiber_g * scale : null,
    sugar_g: sugar_g != null ? sugar_g * scale : null,
    sodium_mg: sodium_mg != null ? sodium_mg * scale : null,
  };
}

/** Fetch custom_food_ingredients for a given custom_food_id. */
async function fetchCustomIngredients(customFoodId: number): Promise<Array<IngredientInputSchema & { id: number }>> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT id, name, grams, source, source_ref, calories, protein_g, carbs_g, fat_g,
            fiber_g, sugar_g, sodium_mg, serving_qty, serving_label
     FROM custom_food_ingredients
     WHERE custom_food_id = ?
     ORDER BY id ASC`,
    [customFoodId],
  );
  return rows as Array<IngredientInputSchema & { id: number }>;
}

/** Fetch custom_food_servings for a given custom_food_id. */
async function fetchCustomServings(customFoodId: number): Promise<StoredServing[]> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT id, label, def_type, def_value, grams, sort_order, base_label, base_qty
     FROM custom_food_servings
     WHERE custom_food_id = ?
     ORDER BY sort_order ASC, id ASC`,
    [customFoodId],
  );
  return rows as StoredServing[];
}

/**
 * #229 — build the FoodSearchResult portions list for a custom food/meal.
 * Defined servings come FIRST so `rowFromFood`'s "portions[1] is the default
 * unit" heuristic (ingredientMath.ts) picks a real serving instead of the
 * full batch. If there are no defined servings, 'full batch' is the only
 * non-gram option and remains the default — that's correct, since there's
 * nothing else it could mean.
 */
function buildCustomFoodPortions(
  servings: StoredServing[],
  total_grams: number | null,
): FoodSearchResult['portions'] {
  // foodPortionSchema requires grams > 0, which a fraction of a weightless batch has not.
  const portions = servings.filter((s) => s.grams > 0).map((s) => ({ label: s.label, grams: s.grams }));
  if (total_grams == null) {
    // No derivable weight (the batch contains a serving-basis ingredient) --
    // foodPortionSchema requires grams > 0, so there's no honest "full batch"
    // portion to offer; omit it rather than fabricate a number.
    return portions;
  }
  // foodPortionSchema requires grams > 0, so a genuinely-empty batch (0
  // ingredients) falls back to 1 rather than offering a 0g "full batch" option.
  portions.push({ label: 'full batch', grams: total_grams > 0 ? total_grams : 1 });
  return portions;
}

// Six digits is what a FLOAT column holds, so a third of a batch survives being read and saved again.
const floatDigits = (n: number) => Number(n.toPrecision(6));
const NUTRIENTS = ['calories', 'protein_g', 'carbs_g', 'fat_g', 'fiber_g', 'sugar_g', 'sodium_mg'] as const;
type Nutrients = Record<(typeof NUTRIENTS)[number], number | null>;

/** `values` times `factor`; all null without a factor. */
function scaled(values: Nutrients, factor: number | null): Nutrients {
  return Object.fromEntries(
    NUTRIENTS.map((k) => [k, factor == null || values[k] == null ? null : (values[k] as number) * factor]),
  ) as Nutrients;
}

/** The built-in Gram and Whole batch portions followed by the custom ones, each with its values. */
function recipePortions(batch: Nutrients, weight: number | null, servings: StoredServing[]): RecipePortion[] {
  const portion = (
    key: string, label: string, def: Pick<RecipePortion, 'def_type' | 'def_value' | 'base_label'>,
    grams: number | null, fraction: number | null,
  ): RecipePortion => ({
    key, label, builtin: !key.startsWith('custom:'), ...def, grams, ...scaled(batch, fraction),
  });
  const out: RecipePortion[] = [];
  const hasWeight = weight != null && weight > 0;
  if (hasWeight) {
    out.push(portion('gram', BUILTIN_PORTION_LABELS.gram, { def_type: 'grams', def_value: 1, base_label: null }, 1, 1 / weight));
  }
  out.push(portion('batch', BUILTIN_PORTION_LABELS.batch, { def_type: 'fraction', def_value: 1, base_label: null }, hasWeight ? weight : null, 1));
  for (const s of servings) {
    const fraction = s.def_type === 'fraction' ? s.def_value : hasWeight ? s.grams / weight : null;
    const def = s.base_label != null
      ? { def_type: 'portion' as const, def_value: floatDigits(s.base_qty!), base_label: s.base_label }
      : { def_type: s.def_type, def_value: floatDigits(s.def_value), base_label: null };
    out.push(portion(`custom:${s.label}`, s.label, def, s.grams > 0 ? s.grams : null, fraction));
  }
  return out;
}

/** The label values of one serving of a custom food (kind 'food'); null for recipes. */
function perServing(
  kind: string, batch: Nutrients, ingredients: IngredientInputSchema[], weight: number | null,
): PerServing | null {
  if (kind !== 'food') return null;
  const ing = ingredients[0];
  return {
    grams: ing?.serving_label != null ? null : weight,
    label: ing?.serving_label ?? null,
    ...(scaled(batch, 1 / (ing?.serving_qty ?? 1)) as Omit<PerServing, 'grams' | 'label'>),
  };
}

const CUSTOM_FOOD_COLUMNS = `id, kind, status, name, notes, total_grams, calories, protein_g, carbs_g, fat_g,
            fiber_g, sugar_g, sodium_mg, batch_grams, needs_check, created_at, updated_at`;

/** Assemble a full CustomFoodRow from a raw DB row + its children. */
async function buildCustomFoodRow(row: RowDataPacket): Promise<CustomFoodRow> {
  const id = row.id as number;
  const ingredients = await fetchCustomIngredients(id);
  const stored = await fetchCustomServings(id);

  // NULL whenever the batch has no known weight (a serving-basis ingredient and no batch_grams).
  const total_grams = row.total_grams as number | null;
  const batch = Object.fromEntries(NUTRIENTS.map((k) => [k, row[k] as number | null])) as Nutrients;
  const calories = row.calories as number;
  const protein_g = row.protein_g as number;
  const carbs_g = row.carbs_g as number;
  const fat_g = row.fat_g as number;
  const fiber_g = row.fiber_g as number | null;
  const sugar_g = row.sugar_g as number | null;
  const sodium_mg = row.sodium_mg as number | null;

  return {
    id,
    kind: row.kind as 'food' | 'meal',
    status: row.status as 'draft' | 'saved',
    name: row.name as string,
    notes: (row.notes as string | null) ?? null,
    total_grams,
    calories,
    protein_g,
    carbs_g,
    fat_g,
    fiber_g,
    sugar_g,
    sodium_mg,
    per100g: derivePer100g(calories, protein_g, carbs_g, fat_g, fiber_g, sugar_g, sodium_mg, total_grams),
    per_serving: perServing(row.kind as string, batch, ingredients, total_grams),
    ingredients,
    // Only portions with a weight: readers of this list do arithmetic on `grams`.
    servings: stored
      .filter((s) => s.def_type !== 'fraction' || total_grams != null)
      .map(({ base_label: _label, base_qty: _qty, ...s }) => s),
    portions: recipePortions(batch, total_grams, stored),
    batch_grams: row.batch_grams as number | null,
    needs_check: (typeof row.needs_check === 'string' ? JSON.parse(row.needs_check) : row.needs_check) ?? null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

/**
 * Delete empty drafts (name blank AND no ingredients) for a user.
 * Called as best-effort cleanup — errors are silently swallowed.
 */
async function cleanupEmptyDrafts(userUuid: string): Promise<void> {
  try {
    const [drafts] = await pool.query<RowDataPacket[]>(
      `SELECT cf.id FROM custom_foods cf
       WHERE cf.user_uuid = UUID_TO_BIN(?)
         AND cf.status = 'draft' AND cf.deleted_at IS NULL
         AND (cf.name = '' OR cf.name IS NULL)
         AND NOT EXISTS (
           SELECT 1 FROM custom_food_ingredients cfi WHERE cfi.custom_food_id = cf.id
         )`,
      [userUuid],
    );
    for (const draft of drafts) {
      const draftId = draft.id as number;
      await pool.query(`DELETE FROM custom_food_servings WHERE custom_food_id = ?`, [draftId]);
      await pool.query(`DELETE FROM custom_food_ingredients WHERE custom_food_id = ?`, [draftId]);
      await pool.query(`DELETE FROM custom_foods WHERE id = ?`, [draftId]);
    }
  } catch {
    // best-effort; don't break the caller
  }
}

/**
 * Compute batch totals for a custom food input, depending on kind.
 * - meal: sums ingredient rows (including micros).
 * - food: uses macro values from the single ingredient row (if present).
 */
function computeBatchTotals(input: CustomFoodInput): {
  total_grams: number | null; calories: number; protein_g: number; carbs_g: number; fat_g: number;
  fiber_g: number | null; sugar_g: number | null; sodium_mg: number | null;
} {
  if (input.kind === 'meal') {
    return sumIngredientsFull(input.ingredients);
  }
  // food mode: macro values come from the single ingredient row (if present).
  // ing.grams is null for a serving-basis food (e.g. a single UNC item saved
  // as a custom "food") — `?? null` just normalizes undefined -> null, it
  // doesn't invent a value.
  if (input.ingredients.length > 0) {
    const ing = input.ingredients[0];
    return {
      total_grams: ing.grams ?? null,
      calories: ing.calories,
      protein_g: ing.protein_g,
      carbs_g: ing.carbs_g,
      fat_g: ing.fat_g,
      fiber_g: ing.fiber_g ?? null,
      sugar_g: ing.sugar_g ?? null,
      sodium_mg: ing.sodium_mg ?? null,
    };
  }
  return { total_grams: 0, calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0, fiber_g: null, sugar_g: null, sodium_mg: null };
}

/** Insert ingredient and serving child rows inside an open transaction connection. */
async function upsertChildren(
  conn: PoolConnection,
  customFoodId: number,
  input: CustomFoodInput,
  portions: ResolvedPortion[],
): Promise<void> {
  await conn.query(`DELETE FROM custom_food_ingredients WHERE custom_food_id = ?`, [customFoodId]);
  await insertIngredientRows(conn, 'customFood', customFoodId, input.ingredients);

  await conn.query(`DELETE FROM custom_food_servings WHERE custom_food_id = ?`, [customFoodId]);
  if (portions.length > 0) {
    await conn.query(
      `INSERT INTO custom_food_servings (custom_food_id, label, def_type, def_value, grams, sort_order, base_label, base_qty)
       VALUES ?`,
      [portions.map((p, i) => [customFoodId, p.label, p.def_type, p.def_value, p.grams, i, p.base_label, p.base_qty])],
    );
  }
}

/**
 * Column values and resolved portions for a save. A batch with a gramless ingredient weighs
 * batch_grams; `storedBatchGrams` stands in when the input omits it. Throws on bad portions.
 */
function prepare(input: CustomFoodInput, storedBatchGrams: number | null = null) {
  const totals = computeBatchTotals(input);
  const given = input.batch_grams !== undefined ? input.batch_grams : storedBatchGrams;
  const batchGrams = totals.total_grams == null ? given : null;
  const weight = totals.total_grams ?? batchGrams;
  const { resolved, errors } = resolvePortions(input.servings, weight);
  const first = Object.values(errors)[0];
  if (first) throw new ValidationError(first, errors);
  const columns = {
    name: input.name, notes: input.notes ?? null, total_grams: weight,
    calories: totals.calories, protein_g: totals.protein_g, carbs_g: totals.carbs_g, fat_g: totals.fat_g,
    fiber_g: totals.fiber_g, sugar_g: totals.sugar_g, sodium_mg: totals.sodium_mg,
    batch_grams: batchGrams,
    needs_check: input.needs_check?.length ? JSON.stringify(input.needs_check) : null,
  };
  return { columns, portions: resolved };
}

/** Inserts a new row with its children; returns its id. */
async function insertCustomFood(userUuid: string, input: CustomFoodInput, status: 'draft' | 'saved'): Promise<number> {
  const { columns, portions } = prepare(input);
  return withTransaction(async (conn) => {
    const names = Object.keys(columns);
    const [result] = await conn.query<ResultSetHeader>(
      `INSERT INTO custom_foods (user_uuid, kind, status, ${names.join(', ')})
       VALUES (UUID_TO_BIN(?), ?, ?, ${names.map(() => '?').join(', ')})`,
      [userUuid, input.kind, status, ...Object.values(columns)],
    );
    await upsertChildren(conn, result.insertId, input, portions);
    return result.insertId;
  });
}

/**
 * Create a custom food/meal.
 * If status='draft', upserts a single draft per (user, kind) to avoid duplicates.
 */
export async function createCustomFood(userUuid: string, input: CustomFoodInput): Promise<CustomFoodRow> {
  if (input.status === 'draft') {
    const [existingRows] = await pool.query<RowDataPacket[]>(
      `SELECT id FROM custom_foods
       WHERE user_uuid = UUID_TO_BIN(?) AND status = 'draft' AND kind = ? AND deleted_at IS NULL
       ORDER BY id ASC LIMIT 1`,
      [userUuid, input.kind],
    );
    if (existingRows.length > 0) {
      return (await updateCustomFood(userUuid, existingRows[0].id as number, input))!;
    }
  }
  const id = await insertCustomFood(userUuid, input, input.status);
  return (await getCustomFood(userUuid, id))!;
}

/** Fetch a single custom food/meal by id, scoped to the user. Returns null if not found. */
export async function getCustomFood(userUuid: string, id: number): Promise<CustomFoodRow | null> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT ${CUSTOM_FOOD_COLUMNS}
     FROM custom_foods
     WHERE id = ? AND user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL`,
    [id, userUuid],
  );
  if (rows.length === 0) return null;
  const [[used]] = await pool.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS n FROM food_entries
     WHERE user_uuid = UUID_TO_BIN(?) AND from_custom_food_id = ? AND deleted_at IS NULL`,
    [userUuid, id],
  );
  return { ...(await buildCustomFoodRow(rows[0])), used_in_entries: Number(used.n) };
}

/** List all custom foods/meals for a user, optionally filtered by status. */
export async function listCustomFoods(userUuid: string, status?: 'draft' | 'saved'): Promise<CustomFoodRow[]> {
  await cleanupEmptyDrafts(userUuid);

  const params: unknown[] = [userUuid];
  let where = 'WHERE user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL';
  if (status) {
    where += ' AND status = ?';
    params.push(status);
  }

  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT ${CUSTOM_FOOD_COLUMNS}
     FROM custom_foods
     ${where}
     ORDER BY updated_at DESC`,
    params,
  );

  const results: CustomFoodRow[] = [];
  for (const row of rows) {
    results.push(await buildCustomFoodRow(row));
  }
  return results;
}

/** Update a custom food/meal. Returns null if not found, deleted or not owned. */
export async function updateCustomFood(
  userUuid: string,
  id: number,
  input: CustomFoodInput,
): Promise<CustomFoodRow | null> {
  const updated = await withTransaction(async (conn) => {
    const [rows] = await conn.query<RowDataPacket[]>(
      `SELECT batch_grams FROM custom_foods
       WHERE id = ? AND user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL FOR UPDATE`,
      [id, userUuid],
    );
    if (rows.length === 0) return false;
    const { columns, portions } = prepare(input, rows[0].batch_grams as number | null);
    await conn.query(
      `UPDATE custom_foods SET kind = ?, status = ?, ${Object.keys(columns).map((k) => `${k} = ?`).join(', ')}
       WHERE id = ?`,
      [input.kind, input.status, ...Object.values(columns), id],
    );
    await upsertChildren(conn, id, input, portions);
    return true;
  });

  if (!updated) return null;
  return getCustomFood(userUuid, id);
}

/** Soft delete; false when there is no live custom food of the user's with this id. */
export async function deleteCustomFood(userUuid: string, id: number): Promise<boolean> {
  const [result] = await pool.query<ResultSetHeader>(
    `UPDATE custom_foods SET deleted_at = NOW(), updated_at = updated_at
     WHERE id = ? AND user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL`,
    [id, userUuid],
  );
  return result.affectedRows > 0;
}

/** Inverse of deleteCustomFood; false when there is no deleted custom food of the user's with this id. */
export async function restoreCustomFood(userUuid: string, id: number): Promise<boolean> {
  const [result] = await pool.query<ResultSetHeader>(
    `UPDATE custom_foods SET deleted_at = NULL, updated_at = updated_at
     WHERE id = ? AND user_uuid = UUID_TO_BIN(?) AND deleted_at IS NOT NULL`,
    [id, userUuid],
  );
  return result.affectedRows > 0;
}

/**
 * Clone a custom food/meal into a new draft row (duplicate-as-template).
 * Always inserts a fresh row (does not merge into any existing draft).
 * Returns null if the source is not found / not owned.
 */
export async function duplicateCustomFood(userUuid: string, id: number): Promise<CustomFoodRow | null> {
  const source = await getCustomFood(userUuid, id);
  if (!source) return null;

  const newId = await insertCustomFood(userUuid, {
    kind: source.kind,
    name: source.name,
    notes: source.notes,
    status: 'draft',
    ingredients: source.ingredients,
    servings: source.portions!.filter((p) => !p.builtin).map(({ label, def_type, def_value, base_label }) => ({ label, def_type, def_value, base_label })),
    batch_grams: source.batch_grams,
    needs_check: source.needs_check,
  }, 'draft');

  return getCustomFood(userUuid, newId);
}

/**
 * FULLTEXT/LIKE search over saved custom foods/meals.
 * Returns FoodSearchResult-shaped objects (source='custom') with portions attached.
 */
export async function searchCustomFoods(userUuid: string, query: string): Promise<FoodSearchResult[]> {
  const likePattern = `%${query.replace(/[%_\\]/g, '\\$&')}%`;

  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT id, kind, name, total_grams, calories, protein_g, carbs_g, fat_g,
            fiber_g, sugar_g, sodium_mg
     FROM custom_foods
     WHERE user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL
       AND status = 'saved'
       AND name LIKE ?
     ORDER BY updated_at DESC
     LIMIT 10`,
    [userUuid, likePattern],
  );

  const results: FoodSearchResult[] = [];
  for (const row of rows) {
    const id = row.id as number;
    const total_grams = row.total_grams as number | null;
    const per100g = derivePer100g(
      row.calories as number, row.protein_g as number, row.carbs_g as number, row.fat_g as number,
      row.fiber_g as number | null, row.sugar_g as number | null, row.sodium_mg as number | null,
      total_grams,
    );
    const servings = await fetchCustomServings(id);
    const portions = buildCustomFoodPortions(servings, total_grams);

    results.push({
      name: row.name as string,
      source: 'custom',
      source_ref: String(id),
      per100g,
      portions,
      tier: 'own',
      // why: row.kind is already SELECTed above — without this, food.kind is
      // always undefined on the client and every custom item (food or meal)
      // renders as "Custom · Food" and can never trigger meal expansion.
      kind: row.kind as 'food' | 'meal',
    });
  }

  return results;
}

/**
 * Most recently logged custom items by joining food_entries.from_custom_food_id.
 * Returns FoodSearchResult-shaped objects for the "Recently used" row in the UI.
 */
export async function recentCustomFoods(userUuid: string, limit = 5): Promise<FoodSearchResult[]> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT cf.id, cf.kind, cf.name, cf.total_grams, cf.calories, cf.protein_g, cf.carbs_g,
            cf.fat_g, cf.fiber_g, cf.sugar_g, cf.sodium_mg,
            MAX(fe.logged_at) as last_logged
     FROM food_entries fe
     INNER JOIN custom_foods cf ON cf.id = fe.from_custom_food_id
     WHERE fe.user_uuid = UUID_TO_BIN(?)
       AND cf.user_uuid = UUID_TO_BIN(?)
       AND cf.status = 'saved'
       AND fe.deleted_at IS NULL AND cf.deleted_at IS NULL
     GROUP BY cf.id, cf.kind, cf.name, cf.total_grams, cf.calories, cf.protein_g,
              cf.carbs_g, cf.fat_g, cf.fiber_g, cf.sugar_g, cf.sodium_mg
     ORDER BY last_logged DESC
     LIMIT ?`,
    [userUuid, userUuid, limit],
  );

  const results: FoodSearchResult[] = [];
  for (const row of rows) {
    const id = row.id as number;
    const total_grams = row.total_grams as number | null;
    const per100g = derivePer100g(
      row.calories as number, row.protein_g as number, row.carbs_g as number, row.fat_g as number,
      row.fiber_g as number | null, row.sugar_g as number | null, row.sodium_mg as number | null,
      total_grams,
    );
    const servings = await fetchCustomServings(id);
    const portions = buildCustomFoodPortions(servings, total_grams);

    results.push({
      name: row.name as string,
      source: 'custom',
      source_ref: String(id),
      per100g,
      portions,
      tier: 'own',
      // why: same as searchCustomFoods above — row.kind is already SELECTed
      // (cf.kind) but was never attached, so this row is added for parity.
      kind: row.kind as 'food' | 'meal',
    });
  }

  return results;
}
