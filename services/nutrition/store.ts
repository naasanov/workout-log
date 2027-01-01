// Nutrition data access — the single place that touches the food_* / nutrition_goals
// tables. Called by BOTH routes/nutrition.ts and (Phase 2) the agent tools.
//
// CONTRACT (signatures fixed in design; S1 fills in the bodies):
//   - Use the mysql2 promise pool from ../../database and utils/withTransaction
//     for multi-table writes (entry + ingredients).
//   - Scope every query to the user: `WHERE user_uuid = UUID_TO_BIN(?)`.
//   - Entry-level totals are RECOMPUTED server-side as the SUM of the entry's
//     ingredient rows (do not trust a client-sent entry total).
//   - Normalize DATE columns to 'YYYY-MM-DD' before returning.
import { RowDataPacket, ResultSetHeader } from 'mysql2';
import { PoolConnection } from 'mysql2/promise';
import pool from '../../database';
import withTransaction from '../../utils/withTransaction';
import { EntryInput, EntryRow, DayResponse, Goals } from '../../shared/nutrition';
import { sumIngredientsFull, fetchIngredients, insertIngredientRows } from './ingredients';

export * from './customFoods';

export const ENTRY_COLUMNS = `id, date, logged_at, meal, name, source, calories, protein_g, carbs_g, fat_g,
            fiber_g, sugar_g, sodium_mg, barcode`;

/** Builds response entries from food_entries rows, totals recomputed from their ingredients. */
export async function toEntries(rows: RowDataPacket[]): Promise<EntryRow[]> {
  const entries: EntryRow[] = [];
  for (const row of rows) {
    const ingredients = await fetchIngredients(row.id as number);
    const totals = sumIngredientsFull(ingredients);
    entries.push({
      id: row.id as number,
      date: (row.date instanceof Date ? row.date.toISOString() : String(row.date)).slice(0, 10),
      logged_at: row.logged_at as string,
      meal: row.meal,
      name: row.name,
      source: row.source,
      calories: totals.calories,
      protein_g: totals.protein_g,
      carbs_g: totals.carbs_g,
      fat_g: totals.fat_g,
      fiber_g: totals.fiber_g,
      sugar_g: totals.sugar_g,
      sodium_mg: totals.sodium_mg,
      barcode: row.barcode ?? null,
      ingredients,
    });
  }
  return entries;
}

/** Day view: overall totals + entries (each with ingredients) for one local date. */
export async function getDay(userUuid: string, date: string): Promise<DayResponse> {
  const [entryRows] = await pool.query<RowDataPacket[]>(
    `SELECT ${ENTRY_COLUMNS}
     FROM food_entries
     WHERE user_uuid = UUID_TO_BIN(?) AND date = ? AND deleted_at IS NULL
     ORDER BY logged_at ASC, id ASC`,
    [userUuid, date],
  );

  const entries = await toEntries(entryRows);

  const dayTotals = {
    calories: entries.reduce((s, e) => s + e.calories, 0),
    protein_g: entries.reduce((s, e) => s + e.protein_g, 0),
    carbs_g: entries.reduce((s, e) => s + e.carbs_g, 0),
    fat_g: entries.reduce((s, e) => s + e.fat_g, 0),
    fiber_g: entries.reduce((s, e) => s + (e.fiber_g ?? 0), 0),
    sugar_g: entries.reduce((s, e) => s + (e.sugar_g ?? 0), 0),
    sodium_mg: entries.reduce((s, e) => s + (e.sodium_mg ?? 0), 0),
  };

  return { date, totals: dayTotals, entries };
}

/** Single live entry with its ingredients, or null if not found, deleted or not owned. */
export async function getEntry(userUuid: string, id: number): Promise<EntryRow | null> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT ${ENTRY_COLUMNS}
     FROM food_entries
     WHERE id = ? AND user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL`,
    [id, userUuid],
  );
  return (await toEntries(rows))[0] ?? null;
}

/** Insert one entry and its ingredients on an open connection; returns the new entry id. */
async function insertEntry(conn: PoolConnection, userUuid: string, input: EntryInput): Promise<number> {
  const totals = sumIngredientsFull(input.ingredients);
  const [result] = await conn.query<ResultSetHeader>(
    `INSERT INTO food_entries
       (user_uuid, date, meal, name, source, calories, protein_g, carbs_g, fat_g,
        fiber_g, sugar_g, sodium_mg, barcode, from_custom_food_id)
     VALUES (UUID_TO_BIN(?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      userUuid,
      input.localDate,
      input.meal,
      input.name,
      input.source,
      totals.calories,
      totals.protein_g,
      totals.carbs_g,
      totals.fat_g,
      totals.fiber_g,
      totals.sugar_g,
      totals.sodium_mg,
      input.barcode ?? null,
      input.from_custom_food_id ?? null,
    ],
  );
  const entryId = result.insertId;

  await insertIngredientRows(conn, 'entry', entryId, input.ingredients);

  return entryId;
}

/** Insert entry + ingredients in one transaction; totals = sum of ingredients. */
export async function createEntry(
  userUuid: string,
  input: EntryInput,
): Promise<{ id: number; totals: EntryRow }> {
  const id = await withTransaction((conn) => insertEntry(conn, userUuid, input));

  const entry = await getEntry(userUuid, id);
  return { id, totals: entry! };
}

/** Replace an entry's fields + ingredient rows (delete children + reinsert) in a txn. Null if not found. */
export async function updateEntry(
  userUuid: string,
  id: number,
  input: EntryInput,
): Promise<EntryRow | null> {
  const totals = sumIngredientsFull(input.ingredients);

  const updated = await withTransaction(async (conn) => {
    const [check] = await conn.query<ResultSetHeader>(
      `UPDATE food_entries
       SET date = ?, meal = ?, name = ?, source = ?,
           calories = ?, protein_g = ?, carbs_g = ?, fat_g = ?,
           fiber_g = ?, sugar_g = ?, sodium_mg = ?,
           barcode = ?, from_custom_food_id = ?
       WHERE id = ? AND user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL`,
      [
        input.localDate,
        input.meal,
        input.name,
        input.source,
        totals.calories,
        totals.protein_g,
        totals.carbs_g,
        totals.fat_g,
        totals.fiber_g,
        totals.sugar_g,
        totals.sodium_mg,
        input.barcode ?? null,
        input.from_custom_food_id ?? null,
        id,
        userUuid,
      ],
    );
    if (check.affectedRows === 0) return false;

    await conn.query(`DELETE FROM food_entry_ingredients WHERE entry_id = ?`, [id]);

    await insertIngredientRows(conn, 'entry', id, input.ingredients);
    return true;
  });

  if (!updated) return null;
  return getEntry(userUuid, id);
}

/** Soft delete; false when there is no live entry of the user's with this id. */
export async function deleteEntry(userUuid: string, id: number): Promise<boolean> {
  const [result] = await pool.query<ResultSetHeader>(
    `UPDATE food_entries SET deleted_at = NOW()
     WHERE id = ? AND user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL`,
    [id, userUuid],
  );
  return result.affectedRows > 0;
}

/** Inverse of deleteEntry; false when there is no deleted entry of the user's with this id. */
export async function restoreEntry(userUuid: string, id: number): Promise<boolean> {
  const [result] = await pool.query<ResultSetHeader>(
    `UPDATE food_entries SET deleted_at = NULL
     WHERE id = ? AND user_uuid = UUID_TO_BIN(?) AND deleted_at IS NOT NULL`,
    [id, userUuid],
  );
  return result.affectedRows > 0;
}

const GOAL_FIELDS = ['calories', 'protein_g', 'carbs_g', 'fat_g', 'fiber_g', 'sugar_g', 'sodium_mg'] as const;

/** Read goals (returns an all-null object if none set). */
export async function getGoals(userUuid: string): Promise<Goals> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT ${GOAL_FIELDS.join(', ')} FROM nutrition_goals WHERE user_uuid = UUID_TO_BIN(?)`,
    [userUuid],
  );
  return Object.fromEntries(GOAL_FIELDS.map((f) => [f, rows[0]?.[f] ?? null])) as Goals;
}

/**
 * Upsert goals with merge semantics: a field left `undefined` keeps its stored
 * value and an explicit `null` clears it, which is why the current row is read
 * first (bound params can't tell "absent" from "null" for COALESCE).
 */
export async function putGoals(userUuid: string, goals: Goals): Promise<Goals> {
  const current = await getGoals(userUuid);
  const values = GOAL_FIELDS.map((f) => (goals[f] !== undefined ? goals[f] : current[f]));
  await pool.query(
    `INSERT INTO nutrition_goals (user_uuid, ${GOAL_FIELDS.join(', ')})
     VALUES (UUID_TO_BIN(?), ${GOAL_FIELDS.map(() => '?').join(', ')})
     ON DUPLICATE KEY UPDATE ${GOAL_FIELDS.map((f) => `${f} = VALUES(${f})`).join(', ')}`,
    [userUuid, ...values],
  );
  return getGoals(userUuid);
}

// ---- Memory (Phase 2/3) — signatures defined now, implemented later ----
/** Last `days` days of entries for agent context injection (newest first). */
export async function recentEntries(userUuid: string, days: number): Promise<EntryRow[]> {
  const [entryRows] = await pool.query<RowDataPacket[]>(
    `SELECT ${ENTRY_COLUMNS}
     FROM food_entries
     WHERE user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL
       AND date >= CURDATE() - INTERVAL ? DAY
     ORDER BY date DESC, logged_at DESC`,
    [userUuid, days],
  );

  return toEntries(entryRows);
}

/**
 * Past entries where every query token (2+ chars, case-insensitive) appears in the
 * entry name or in any of its ingredient names, newest first, up to 10 with ingredients.
 * Ingredient names carry the branded identity that colloquial entry names drop.
 * Tokens match as substrings, so "corepower" does not match "core power".
 */
export async function searchFoodHistory(userUuid: string, query: string): Promise<EntryRow[]> {
  const trimmed = query.trim();
  const split = trimmed.split(/\s+/).filter((tok) => tok.length >= 2);
  const tokens = split.length > 0 ? split : trimmed ? [trimmed] : [];
  if (tokens.length === 0) return [];

  const tokenClause = `(name LIKE ? OR EXISTS (
           SELECT 1 FROM food_entry_ingredients i
           WHERE i.entry_id = food_entries.id AND i.name LIKE ?))`;
  const params: string[] = [userUuid];
  for (const tok of tokens) {
    const pattern = `%${tok.replace(/[%_\\]/g, '\\$&')}%`;
    params.push(pattern, pattern);
  }
  const [entryRows] = await pool.query<RowDataPacket[]>(
    `SELECT ${ENTRY_COLUMNS}
     FROM food_entries
     WHERE user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL
       AND ${tokens.map(() => tokenClause).join(' AND ')}
     ORDER BY date DESC, logged_at DESC
     LIMIT 10`,
    params,
  );

  return toEntries(entryRows);
}

/** Batched food-history search — runs searchFoodHistory for each query in parallel, grouped per query. */
export async function searchFoodHistoryBatch(
  userUuid: string,
  queries: string[],
): Promise<{ query: string; results: EntryRow[] }[]> {
  return Promise.all(
    queries.map(async (query) => ({
      query,
      results: await searchFoodHistory(userUuid, query),
    })),
  );
}
