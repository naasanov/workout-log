// The records-page summary card: workouts this week, the weekly streak, the last 8 weeks and the
// split balance. Weeks start on Monday in the user's time zone; running and finished workouts count.
import { RowDataPacket } from 'mysql2';
import pool from '../../database';
import { getUserTimeZone, localNowIn } from '../time/userToday';
import { shiftDateString } from '../time/zoned';

export type WorkoutSummaryCard = {
    this_week: { count: number; days: boolean[] };
    streak_weeks: number;
    weeks: { week_start: string; count: number }[];
    split_balance: { split_label: string; count: number }[];
};

const WEEKS_SHOWN = 8;
const BALANCE_WEEKS = 4;

/** The Monday on or before `date` (YYYY-MM-DD). */
function mondayOf(date: string): string {
    const [y, m, d] = date.split('-').map(Number);
    const sinceMonday = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
    return shiftDateString(date, -sinceMonday);
}

export async function getWorkoutSummary(uuid: string, now: Date = new Date()): Promise<WorkoutSummaryCard> {
    const timeZone = await getUserTimeZone(uuid);
    const [rows] = await pool.query<RowDataPacket[]>(
        'SELECT started_at, split_label FROM workouts WHERE user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL',
        [uuid],
    );
    const today = localNowIn(timeZone, now).date;
    const thisWeek = mondayOf(today);
    const workouts = rows.map(r => {
        const day = localNowIn(timeZone, r.started_at).date;
        return { day, week: mondayOf(day), split: r.split_label as string | null };
    });

    const perWeek = new Map<string, number>();
    for (const w of workouts) perWeek.set(w.week, (perWeek.get(w.week) ?? 0) + 1);

    const days = Array.from({ length: 7 }, (_, i) => workouts.some(w => w.day === shiftDateString(thisWeek, i)));

    let cursor = perWeek.has(thisWeek) ? thisWeek : shiftDateString(thisWeek, -7);
    let streak = 0;
    while (perWeek.has(cursor)) {
        streak += 1;
        cursor = shiftDateString(cursor, -7);
    }

    const weeks = Array.from({ length: WEEKS_SHOWN }, (_, i) => {
        const week_start = shiftDateString(thisWeek, -7 * (WEEKS_SHOWN - 1 - i));
        return { week_start, count: perWeek.get(week_start) ?? 0 };
    });

    const balanceFrom = shiftDateString(thisWeek, -7 * (BALANCE_WEEKS - 1));
    const balance = new Map<string, number>();
    for (const w of workouts) {
        if (w.split && w.week >= balanceFrom) balance.set(w.split, (balance.get(w.split) ?? 0) + 1);
    }
    const split_balance = [...balance].map(([split_label, count]) => ({ split_label, count }))
        .sort((a, b) => b.count - a.count || a.split_label.localeCompare(b.split_label));

    return { this_week: { count: perWeek.get(thisWeek) ?? 0, days }, streak_weeks: streak, weeks, split_balance };
}
