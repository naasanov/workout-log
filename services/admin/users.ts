// Owner user list: sign-up, inviter, activity, this month's AI cost, feature flags and the
// exclude-from-stats switch.
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import pool from '../../database';
import { FLAG_COLUMNS, FLAG_KEYS, type UserFlags } from '../flags';
import type { AdminUserRow } from '../../shared/adminUsage';
import { addDays, localDayStartMs, msToSqlUtc } from './localDays';

export interface UserListFilters {
  search?: string;
  excluded?: boolean;
  flag?: keyof UserFlags;
  /** Required value of `flag`; true when omitted. */
  flagValue?: boolean;
  limit: number;
  offset: number;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Start of the local month containing `today` and of the next one, as UTC SQL datetimes. */
function monthBounds(today: string, zone: string): { start: string; end: string } {
  const first = `${today.slice(0, 8)}01`;
  const next = addDays(`${today.slice(0, 8)}28`, 4).slice(0, 8) + '01';
  return { start: msToSqlUtc(localDayStartMs(first, zone)), end: msToSqlUtc(localDayStartMs(next, zone)) };
}

export async function listUsers(
  filters: UserListFilters,
  today: string,
  zone: string,
): Promise<{ users: AdminUserRow[]; total: number }> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (filters.search) {
    where.push(`u.email LIKE ? ESCAPE '\\\\'`);
    params.push(`%${escapeLike(filters.search)}%`);
  }
  if (filters.excluded !== undefined) {
    where.push('u.exclude_from_stats = ?');
    params.push(filters.excluded);
  }
  if (filters.flag) {
    where.push(`u.${FLAG_COLUMNS[filters.flag]} = ?`);
    params.push(filters.flagValue ?? true);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const [[count]] = await pool.query<RowDataPacket[]>(`SELECT COUNT(*) AS total FROM users u ${whereSql}`, params);

  const { start, end } = monthBounds(today, zone);
  const flagColumns = FLAG_KEYS.map((k) => `u.${FLAG_COLUMNS[k]} AS flag_${k}`).join(', ');
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT BIN_TO_UUID(u.user_uuid) AS userUuid, u.email AS email,
            DATE_FORMAT(u.created_at, '%Y-%m-%dT%H:%i:%sZ') AS signedUpAt,
            u.exclude_from_stats AS excludeFromStats, ${flagColumns},
            BIN_TO_UUID(inv.user_uuid) AS invitedByUuid, inv.email AS invitedByEmail,
            (SELECT DATE_FORMAT(MAX(s.last_used_at), '%Y-%m-%dT%H:%i:%sZ') FROM sessions s WHERE s.user_uuid = u.user_uuid) AS lastActiveAt,
            (SELECT COALESCE(SUM(a.cost_usd), 0) FROM ai_usage a
              WHERE a.user_uuid = u.user_uuid AND a.created_at >= ? AND a.created_at < ?) AS monthCostUsd
     FROM users u
     LEFT JOIN users inv ON inv.user_uuid = u.invited_by
     ${whereSql}
     ORDER BY u.created_at DESC, u.email ASC
     LIMIT ? OFFSET ?`,
    [start, end, ...params, filters.limit, filters.offset],
  );

  return {
    total: Number(count.total),
    users: rows.map((r) => ({
      userUuid: String(r.userUuid),
      email: String(r.email),
      invitedBy: r.invitedByUuid ? { userUuid: String(r.invitedByUuid), email: String(r.invitedByEmail) } : null,
      signedUpAt: (r.signedUpAt as string | null) ?? null,
      lastActiveAt: (r.lastActiveAt as string | null) ?? null,
      monthCostUsd: Number(r.monthCostUsd),
      flags: Object.fromEntries(FLAG_KEYS.map((k) => [k, !!r[`flag_${k}`]])),
      excludeFromStats: !!r.excludeFromStats,
    })),
  };
}

/** Returns false when no user has this uuid. */
export async function setExcludeFromStats(userUuid: string, excluded: boolean): Promise<boolean> {
  const [result] = await pool.query<ResultSetHeader>(
    'UPDATE users SET exclude_from_stats = ? WHERE user_uuid = UUID_TO_BIN(?)',
    [excluded, userUuid],
  );
  return result.affectedRows > 0;
}
