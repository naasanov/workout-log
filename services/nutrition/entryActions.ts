// Actions over several food entries at once (each one transaction), and recently logged foods.
import { ResultSetHeader, RowDataPacket } from 'mysql2';
import type { PoolConnection } from 'mysql2/promise';
import pool from '../../database';
import withTransaction from '../../utils/withTransaction';
import { ValidationError } from '../../utils/validate';
import { userToday } from '../time/userToday';
import type { Meal } from '../../shared/nutrition';
import { INGREDIENT_COLUMNS } from './ingredients';
import { ENTRY_COLUMNS, toEntries } from './store';

const MAX_IDS = 200;

/** Copies one entry and its ingredients onto `date`, in its own meal unless `meal` is given. */
async function copyEntry(conn: PoolConnection, id: number, date: string, meal: Meal | null): Promise<number> {
  const [result] = await conn.query<ResultSetHeader>(
    `INSERT INTO food_entries
       (user_uuid, date, meal, name, source, calories, protein_g, carbs_g, fat_g,
        fiber_g, sugar_g, sodium_mg, barcode, from_custom_food_id)
     SELECT user_uuid, ?, COALESCE(?, meal), name, source, calories, protein_g, carbs_g, fat_g,
            fiber_g, sugar_g, sodium_mg, barcode, from_custom_food_id
     FROM food_entries WHERE id = ?`,
    [date, meal, id],
  );
  const columns = INGREDIENT_COLUMNS.join(', ');
  await conn.query(
    `INSERT INTO food_entry_ingredients (entry_id, ${columns})
     SELECT ?, ${columns} FROM food_entry_ingredients WHERE entry_id = ? ORDER BY id`,
    [result.insertId, id],
  );
  return result.insertId;
}

/** Null when the entry isn't a live one of the user's. */
export async function logAgain(userUuid: string, id: number, date?: string, meal?: Meal): Promise<number[] | null> {
  const target = date ?? (await userToday(userUuid)).date;
  return withTransaction(async (conn) => {
    const [rows] = await conn.query<RowDataPacket[]>(
      'SELECT id FROM food_entries WHERE id = ? AND user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL',
      [id, userUuid],
    );
    return rows.length === 0 ? null : [await copyEntry(conn, id, target, meal ?? null)];
  });
}

/** Ids of the live entries on a day, optionally of one meal, in the order logged. */
async function dayIds(conn: PoolConnection, userUuid: string, date: string, meal?: Meal): Promise<number[]> {
  const [rows] = await conn.query<RowDataPacket[]>(
    `SELECT id FROM food_entries
     WHERE user_uuid = UUID_TO_BIN(?) AND date = ? AND deleted_at IS NULL ${meal ? 'AND meal = ?' : ''}
     ORDER BY logged_at, id FOR UPDATE`,
    meal ? [userUuid, date, meal] : [userUuid, date],
  );
  return rows.map((r) => r.id as number);
}

/** Adds a day's (or meal's) entries to another day; returns the new ids. */
export async function copyEntries(userUuid: string, from: string, to: string, meal?: Meal): Promise<number[]> {
  return withTransaction(async (conn) => {
    const source = await dayIds(conn, userUuid, from, meal);
    if (source.length === 0) {
      throw new ValidationError('There is nothing to copy from that day', { from_date: 'There is nothing to copy from that day' });
    }
    if (source.length > MAX_IDS) {
      throw new ValidationError(`At most ${MAX_IDS} entries can be copied at once`, { from_date: 'Too many entries' });
    }
    const ids: number[] = [];
    for (const id of source) ids.push(await copyEntry(conn, id, to, null));
    return ids;
  });
}

export async function clearEntries(userUuid: string, date: string, meal?: Meal): Promise<number[]> {
  return withTransaction(async (conn) => {
    const ids = await dayIds(conn, userUuid, date, meal);
    if (ids.length > 0) await conn.query('UPDATE food_entries SET deleted_at = NOW() WHERE id IN (?)', [ids]);
    return ids;
  });
}

/** The user's rows among `ids`, locked. Null unless every id is theirs. */
async function lockOwned(conn: PoolConnection, userUuid: string, ids: number[]) {
  const [rows] = await conn.query<RowDataPacket[]>(
    `SELECT id, deleted_at FROM food_entries WHERE id IN (?) AND user_uuid = UUID_TO_BIN(?) FOR UPDATE`,
    [ids, userUuid],
  );
  return rows.length === ids.length ? rows : null;
}

/** Soft deletes every id. Null, changing nothing, unless all are live entries of the user's. */
export async function deleteEntries(userUuid: string, ids: number[]): Promise<number[] | null> {
  const unique = [...new Set(ids)];
  return withTransaction(async (conn) => {
    const rows = await lockOwned(conn, userUuid, unique);
    if (!rows || rows.some((r) => r.deleted_at != null)) return null;
    await conn.query('UPDATE food_entries SET deleted_at = NOW() WHERE id IN (?)', [unique]);
    return unique;
  });
}

/** Restores the deleted entries among `ids` and returns them. Null unless all are the user's. */
export async function restoreEntries(userUuid: string, ids: number[]): Promise<number[] | null> {
  const unique = [...new Set(ids)];
  return withTransaction(async (conn) => {
    const rows = await lockOwned(conn, userUuid, unique);
    if (!rows) return null;
    const restored = rows.filter((r) => r.deleted_at != null).map((r) => r.id as number);
    if (restored.length > 0) await conn.query('UPDATE food_entries SET deleted_at = NULL WHERE id IN (?)', [restored]);
    return restored;
  });
}

/** How much of a single-ingredient food was eaten, such as "150 g" or "2 x 1 slice"; null for several. */
export function amountLabel(ingredients: Array<{ grams?: number | null; serving_qty?: number | null; serving_label?: string | null }>): string | null {
  if (ingredients.length !== 1) return null;
  const { grams, serving_qty, serving_label } = ingredients[0];
  const round = (n: number) => Math.round(n * 100) / 100;
  if (grams != null) return `${round(grams)} g`;
  if (serving_qty == null || !serving_label) return null;
  return serving_qty === 1 ? serving_label : `${round(serving_qty)} x ${serving_label}`;
}

/** One row per entry name, the newest entry of each, newest first. */
export async function recentFoods(userUuid: string, limit: number) {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT ${ENTRY_COLUMNS} FROM (
       SELECT ${ENTRY_COLUMNS}, ROW_NUMBER() OVER (PARTITION BY name ORDER BY logged_at DESC, id DESC) AS rn
       FROM food_entries WHERE user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL
     ) latest
     WHERE rn = 1 ORDER BY logged_at DESC, id DESC LIMIT ?`,
    [userUuid, limit],
  );
  return (await toEntries(rows)).map((e) => ({
    entry_id: e.id,
    name: e.name,
    calories: e.calories,
    amount: amountLabel(e.ingredients),
    last_logged: e.logged_at,
    ingredients: e.ingredients,
  }));
}
