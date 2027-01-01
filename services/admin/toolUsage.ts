// Tool usage: per week, how many user-days had at least one log in each tool. A user-day counts
// once however many logs it holds, and logs count whether made by hand or by the assistant.
import type { RowDataPacket } from 'mysql2';
import pool from '../../database';
import { activePoint } from '../workouts/records';
import type { AdminToolWeek } from '../../shared/adminUsage';
import { addDays, eachDay, localDayOf, msToSqlUtc, safeZone, utcStringToMs, weekStart } from './localDays';

type Tool = 'workouts' | 'food' | 'weighIns';

export interface ToolUsageResult {
  weeks: AdminToolWeek[];
  totals: Record<Tool, number>;
}

// Each source yields (user, minute, zone) for DATETIME columns, or (user, local day) for DATE columns.
// Workouts union variation_history, which records weight or rep changes, with variations.date, which
// moves on every logged set. Excluded users are skipped unless the caller filters to one user.
function userClause(userUuid: string | undefined, column: string): { sql: string; params: string[] } {
  return userUuid ? { sql: `AND ${column} = UUID_TO_BIN(?)`, params: [userUuid] } : { sql: '', params: [] };
}

export async function getToolUsage(from: string, to: string, userUuid?: string): Promise<ToolUsageResult> {
  // One UTC day of padding each side covers every time zone's local days.
  const winStart = msToSqlUtc(Date.parse(`${addDays(from, -1)}T00:00:00Z`));
  const winEnd = msToSqlUtc(Date.parse(`${addDays(to, 2)}T00:00:00Z`));
  const skipExcluded = userUuid ? '' : 'AND u.exclude_from_stats = 0';

  const dated = async (table: string, userColumn: string, dateColumn: string, joins = '', extraWhere = ''): Promise<RowDataPacket[]> => {
    const uc = userClause(userUuid, userColumn);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT BIN_TO_UUID(${userColumn}) AS userUuid, u.time_zone AS timeZone,
              DATE_FORMAT(${dateColumn}, '%Y-%m-%d %H:%i') AS minute
       FROM ${table} ${joins}
       JOIN users u ON u.user_uuid = ${userColumn}
       WHERE ${dateColumn} >= ? AND ${dateColumn} < ? ${extraWhere} ${uc.sql} ${skipExcluded}
       GROUP BY ${userColumn}, u.time_zone, DATE_FORMAT(${dateColumn}, '%Y-%m-%d %H:%i')`,
      [winStart, winEnd, ...uc.params],
    );
    return rows;
  };

  const sectionJoin = `JOIN movements mo ON mo.movement_id = v.movement_id JOIN sections s ON s.section_id = mo.section_id`;
  const active = activePoint('vh');
  const [history, sessions, variations, weighIns] = await Promise.all([
    dated('variation_history vh', 's.user_uuid', 'vh.date', `JOIN variations v ON v.variation_id = vh.variation_id ${sectionJoin} ${active.joins}`, `AND ${active.where}`),
    dated('workouts w', 'w.user_uuid', 'w.started_at', '', 'AND w.deleted_at IS NULL'),
    dated('variations v', 's.user_uuid', 'v.date', sectionJoin),
    dated('body_weight bw', 'bw.user_uuid', 'bw.date'),
  ]);

  const fc = userClause(userUuid, 'f.user_uuid');
  const [foodRows] = await pool.query<RowDataPacket[]>(
    `SELECT BIN_TO_UUID(f.user_uuid) AS userUuid, DATE_FORMAT(f.date, '%Y-%m-%d') AS day
     FROM food_entries f JOIN users u ON u.user_uuid = f.user_uuid
     WHERE f.deleted_at IS NULL AND f.date >= ? AND f.date <= ? ${fc.sql} ${skipExcluded}
     GROUP BY f.user_uuid, f.date`,
    [from, to, ...fc.params],
  );

  const userDays: Record<Tool, Set<string>> = { workouts: new Set(), food: new Set(), weighIns: new Set() };
  const addLocal = (tool: Tool, rows: RowDataPacket[]) => {
    for (const r of rows) {
      const day = localDayOf(utcStringToMs(String(r.minute)), safeZone(r.timeZone as string | null));
      if (day >= from && day <= to) userDays[tool].add(`${r.userUuid}|${day}`);
    }
  };
  addLocal('workouts', history);
  addLocal('workouts', sessions);
  addLocal('workouts', variations);
  addLocal('weighIns', weighIns);
  // food_entries.date is already the user's local calendar date.
  for (const r of foodRows) userDays.food.add(`${r.userUuid}|${r.day}`);

  const weeks = new Map<string, AdminToolWeek>();
  for (const day of eachDay(from, to)) {
    const ws = weekStart(day);
    if (!weeks.has(ws)) weeks.set(ws, { weekStart: ws, workouts: 0, food: 0, weighIns: 0 });
  }
  const totals: Record<Tool, number> = { workouts: 0, food: 0, weighIns: 0 };
  for (const tool of Object.keys(userDays) as Tool[]) {
    for (const key of userDays[tool]) {
      weeks.get(weekStart(key.split('|')[1]))![tool] += 1;
      totals[tool] += 1;
    }
  }
  return { weeks: [...weeks.values()].sort((a, b) => (a.weekStart < b.weekStart ? -1 : 1)), totals };
}
