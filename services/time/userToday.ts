import { RowDataPacket } from 'mysql2';
import pool from '../../database';

// True for a real IANA zone name that Intl accepts. UTC offsets and other
// non-IANA spellings Intl tolerates are rejected by the shape check.
export function isValidTimeZone(zone: unknown): zone is string {
    if (typeof zone !== 'string' || zone.length === 0 || zone.length > 64) return false;
    if (!/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/.test(zone)) return false;
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: zone });
        return true;
    } catch {
        return false;
    }
}

export interface LocalNow {
    /** Local calendar date, YYYY-MM-DD. */
    date: string;
    /** Local wall-clock time, HH:mm (24-hour). */
    time: string;
    /** The zone used; 'UTC' when the user has none stored. */
    timeZone: string;
}

// The instant `now` as a local date and time in `timeZone` (UTC when null).
export function localNowIn(timeZone: string | null, now: Date = new Date()): LocalNow {
    const zone = timeZone && isValidTimeZone(timeZone) ? timeZone : 'UTC';
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
    }).formatToParts(now);
    const get = (type: string) => parts.find(p => p.type === type)?.value ?? '00';
    return {
        date: `${get('year')}-${get('month')}-${get('day')}`,
        time: `${get('hour')}:${get('minute')}`,
        timeZone: zone,
    };
}

export async function getUserTimeZone(userUuid: string): Promise<string | null> {
    const [rows] = await pool.query<RowDataPacket[]>(
        'SELECT time_zone FROM users WHERE user_uuid = UUID_TO_BIN(?)',
        [userUuid],
    );
    return rows[0]?.time_zone ?? null;
}

// The user's local date and time right now, falling back to UTC without a stored zone.
export async function userToday(userUuid: string, now: Date = new Date()): Promise<LocalNow> {
    return localNowIn(await getUserTimeZone(userUuid), now);
}

// A well-formed YYYY-MM-DD `date` is kept; anything else becomes the user's local today.
export async function resolveEntryDate(userUuid: string, date: unknown, now: Date = new Date()): Promise<string> {
    if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
    return (await userToday(userUuid, now)).date;
}
