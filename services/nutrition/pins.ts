// Pinned foods (a snapshot of an entry's ingredients, logged with one tap) and pin suggestions.
import { ResultSetHeader, RowDataPacket } from 'mysql2';
import pool from '../../database';
import withTransaction from '../../utils/withTransaction';
import { ValidationError } from '../../utils/validate';
import { userToday } from '../time/userToday';
import { shiftDateString } from '../time/zoned';
import type { EntryRow, EntrySource, IngredientInput, Meal } from '../../shared/nutrition';
import { INGREDIENT_COLUMNS, sumIngredientsFull } from './ingredients';
import { amountLabel } from './entryActions';
import * as store from './store';

const SUGGEST_DAYS = 14;
const SUGGEST_MIN_LOGS = 3;
const SUGGEST_MAX = 5;

const PIN_COLUMNS = `id, name, source, barcode, from_custom_food_id, ingredients, calories, protein_g, carbs_g,
  fat_g, fiber_g, sugar_g, sodium_mg, position, pinned_meal, last_meal`;

const parseIngredients = (value: unknown): IngredientInput[] =>
  (typeof value === 'string' ? JSON.parse(value) : value) as IngredientInput[];

function toPin(row: RowDataPacket) {
  const ingredients = parseIngredients(row.ingredients);
  return {
    id: row.id as number,
    name: row.name as string,
    ...sumIngredientsFull(ingredients),
    amount: amountLabel(ingredients),
    ingredients,
    position: row.position as number,
    pinned_meal: row.pinned_meal as Meal,
    last_meal: (row.last_meal as Meal | null) ?? null,
  };
}

/** Ingredients in a fixed column order, so identical snapshots compare equal as strings. */
const fingerprint = (ingredients: IngredientInput[]) =>
  JSON.stringify(ingredients.map((i) => INGREDIENT_COLUMNS.map((c) => i[c] ?? null)));

async function livePins(userUuid: string, lock = false): Promise<RowDataPacket[]> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT ${PIN_COLUMNS} FROM food_pins
     WHERE user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL
     ORDER BY position, id ${lock ? 'FOR UPDATE' : ''}`,
    [userUuid],
  );
  return rows;
}

export async function listPins(userUuid: string) {
  return (await livePins(userUuid)).map(toPin);
}

/** Pins an entry's ingredients; an identical live pin is returned as is. Null when the entry isn't the user's. */
export async function createPin(userUuid: string, entryId: number) {
  return withTransaction(async (conn) => {
    const entry = await store.getEntry(userUuid, entryId);
    if (!entry) return null;
    const [[extra]] = await conn.query<RowDataPacket[]>('SELECT from_custom_food_id FROM food_entries WHERE id = ?', [entryId]);
    const ingredients = entry.ingredients.map(({ id: _id, ...ingredient }) => ingredient);
    const pins = await livePins(userUuid, true);
    const same = pins.find((p) => p.name === entry.name && fingerprint(parseIngredients(p.ingredients)) === fingerprint(ingredients));
    if (same) return { created: false, pin: toPin(same) };

    const totals = sumIngredientsFull(ingredients);
    const [result] = await conn.query<ResultSetHeader>(
      `INSERT INTO food_pins
         (user_uuid, name, source, barcode, from_custom_food_id, ingredients, calories, protein_g, carbs_g, fat_g,
          fiber_g, sugar_g, sodium_mg, position, pinned_meal)
       VALUES (UUID_TO_BIN(?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        userUuid, entry.name, entry.source, entry.barcode, extra.from_custom_food_id, JSON.stringify(ingredients),
        totals.calories, totals.protein_g, totals.carbs_g, totals.fat_g, totals.fiber_g, totals.sugar_g, totals.sodium_mg,
        pins.length ? (pins[pins.length - 1].position as number) + 1 : 0, entry.meal,
      ],
    );
    const added = (await livePins(userUuid)).find((p) => p.id === result.insertId)!;
    return { created: true, pin: toPin(added) };
  });
}

export async function deletePin(userUuid: string, id: number): Promise<boolean> {
  const [result] = await pool.query<ResultSetHeader>(
    'UPDATE food_pins SET deleted_at = NOW() WHERE id = ? AND user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL',
    [id, userUuid],
  );
  return result.affectedRows > 0;
}

export async function restorePin(userUuid: string, id: number): Promise<boolean> {
  const [result] = await pool.query<ResultSetHeader>(
    'UPDATE food_pins SET deleted_at = NULL WHERE id = ? AND user_uuid = UUID_TO_BIN(?) AND deleted_at IS NOT NULL',
    [id, userUuid],
  );
  return result.affectedRows > 0;
}

/** `ids` must be exactly the live pins. False when one isn't; throws on duplicates or gaps. */
export async function orderPins(userUuid: string, ids: number[]): Promise<boolean> {
  return withTransaction(async (conn) => {
    const current = (await livePins(userUuid, true)).map((p) => p.id as number);
    if (ids.some((id) => !current.includes(id))) return false;
    const problem = new Set(ids).size !== ids.length ? 'must not contain duplicates'
      : ids.length !== current.length ? 'must list every pin' : null;
    if (problem) throw new ValidationError(`ids ${problem}`, { ids: problem });
    for (let i = 0; i < ids.length; i++) {
      await conn.query('UPDATE food_pins SET position = ? WHERE id = ?', [i, ids[i]]);
    }
    return true;
  });
}

/** Creates an entry from a pin, in `meal`, else the meal it last went to. Null when the pin isn't the user's. */
export async function logPin(userUuid: string, id: number, date?: string, meal?: Meal): Promise<EntryRow | null> {
  const target = date ?? (await userToday(userUuid)).date;
  return withTransaction(async (conn) => {
    const pin = (await livePins(userUuid, true)).find((p) => p.id === id);
    if (!pin) return null;
    const chosen = meal ?? ((pin.last_meal ?? pin.pinned_meal) as Meal);
    const { totals } = await store.createEntry(userUuid, {
      localDate: target,
      meal: chosen,
      name: pin.name as string,
      source: pin.source as EntrySource,
      barcode: pin.barcode as string | null,
      from_custom_food_id: pin.from_custom_food_id as number | null,
      ingredients: parseIngredients(pin.ingredients),
    });
    await conn.query('UPDATE food_pins SET last_meal = ? WHERE id = ?', [chosen, id]);
    return totals;
  });
}

const nameKey = (name: string) => name.trim().toLowerCase();

/** Foods logged 3 or more times in the last 14 local days that are neither pinned nor dismissed. */
export async function suggestions(userUuid: string) {
  const today = (await userToday(userUuid)).date;
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT ${store.ENTRY_COLUMNS} FROM food_entries
     WHERE user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL AND date BETWEEN ? AND ?
     ORDER BY logged_at DESC, id DESC`,
    [userUuid, shiftDateString(today, 1 - SUGGEST_DAYS), today],
  );
  const [dismissed] = await pool.query<RowDataPacket[]>(
    'SELECT name FROM food_pin_dismissals WHERE user_uuid = UUID_TO_BIN(?)',
    [userUuid],
  );
  const hidden = new Set([...dismissed, ...(await livePins(userUuid))].map((r) => nameKey(r.name as string)));
  // Newest first, so a group's first row is its latest entry and ties keep the most recent ahead.
  const groups = new Map<string, { row: RowDataPacket; count: number }>();
  for (const row of rows) {
    const key = nameKey(row.name as string);
    const group = groups.get(key);
    if (group) group.count += 1;
    else if (!hidden.has(key)) groups.set(key, { row, count: 1 });
  }
  const top = [...groups.values()]
    .filter((g) => g.count >= SUGGEST_MIN_LOGS)
    .sort((a, b) => b.count - a.count)
    .slice(0, SUGGEST_MAX);
  const entries = await store.toEntries(top.map((g) => g.row));
  return entries.map((e, i) => ({
    entry_id: e.id,
    name: e.name,
    calories: e.calories,
    amount: amountLabel(e.ingredients),
    times_logged: top[i].count,
    ingredients: e.ingredients,
  }));
}

export async function dismissSuggestion(userUuid: string, name: string): Promise<void> {
  await pool.query('INSERT IGNORE INTO food_pin_dismissals (user_uuid, name) VALUES (UUID_TO_BIN(?), ?)', [userUuid, nameKey(name)]);
}
