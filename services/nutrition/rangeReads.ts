// Range reads for the public API: food entries per day (via getDay) and one grouped query for daily totals.
import type { RowDataPacket } from 'mysql2';
import pool from '../../database';
import { shiftDateString } from '../time/zoned';
import { getDay } from './store';

export const MAX_ENTRY_RANGE_DAYS = 31;
export const MAX_TOTALS_RANGE_DAYS = 366;

/** Every YYYY-MM-DD from..to inclusive. */
export function datesInRange(from: string, to: string): string[] {
    const out: string[] = [];
    for (let d = from; d <= to; d = shiftDateString(d, 1)) out.push(d);
    return out;
}

export async function listDays(userUuid: string, from: string, to: string) {
    const days = [];
    for (const date of datesInRange(from, to)) days.push(await getDay(userUuid, date));
    return days;
}

export interface DailyTotals {
    date: string;
    calories: number;
    protein_g: number;
    carbs_g: number;
    fat_g: number;
    fiber_g: number;
    sugar_g: number;
    sodium_mg: number;
    entryCount: number;
}

/** One row per day in from..to, zeros for days with no entries. */
export async function dailyTotals(userUuid: string, from: string, to: string): Promise<DailyTotals[]> {
    const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT DATE_FORMAT(date, '%Y-%m-%d') AS day,
                SUM(calories) AS calories, SUM(protein_g) AS protein_g, SUM(carbs_g) AS carbs_g, SUM(fat_g) AS fat_g,
                COALESCE(SUM(fiber_g), 0) AS fiber_g, COALESCE(SUM(sugar_g), 0) AS sugar_g,
                COALESCE(SUM(sodium_mg), 0) AS sodium_mg, COUNT(*) AS entry_count
         FROM food_entries
         WHERE user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL AND date >= ? AND date <= ?
         GROUP BY date`,
        [userUuid, from, to],
    );
    const byDay = new Map(rows.map((r) => [r.day as string, r]));
    return datesInRange(from, to).map((date) => {
        const r = byDay.get(date);
        return {
            date,
            calories: Number(r?.calories ?? 0),
            protein_g: Number(r?.protein_g ?? 0),
            carbs_g: Number(r?.carbs_g ?? 0),
            fat_g: Number(r?.fat_g ?? 0),
            fiber_g: Number(r?.fiber_g ?? 0),
            sugar_g: Number(r?.sugar_g ?? 0),
            sodium_mg: Number(r?.sodium_mg ?? 0),
            entryCount: Number(r?.entry_count ?? 0),
        };
    });
}
