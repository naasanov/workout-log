import { localNowIn } from './userToday';

/** `date` (YYYY-MM-DD) shifted by whole days, as YYYY-MM-DD. */
export function shiftDateString(date: string, days: number): string {
    const [y, m, d] = date.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

// Milliseconds the zone's wall clock is ahead of UTC at the instant `at`.
function offsetMs(timeZone: string | null, at: Date): number {
    const local = localNowIn(timeZone, at);
    const [y, m, d] = local.date.split('-').map(Number);
    const [h, min] = local.time.split(':').map(Number);
    return Date.UTC(y, m - 1, d, h, min) - Math.floor(at.getTime() / 60_000) * 60_000;
}

/** The instant at `hour`:00 on calendar day `date` in `timeZone` (UTC when null). */
export function zonedInstant(date: string, hour: number, timeZone: string | null): Date {
    const [y, m, d] = date.split('-').map(Number);
    const guess = Date.UTC(y, m - 1, d, hour);
    const first = guess - offsetMs(timeZone, new Date(guess));
    return new Date(guess - offsetMs(timeZone, new Date(first)));
}
