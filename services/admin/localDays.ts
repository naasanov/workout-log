// Local-calendar-day helpers for the admin dashboard, which reports in the owner's time zone
// while ai_usage and the DATETIME log columns are stored in UTC.
import { isValidTimeZone, localNowIn } from '../time/userToday';

const DAY_MS = 24 * 60 * 60 * 1000;

export function safeZone(zone: string | null | undefined): string {
  return zone && isValidTimeZone(zone) ? zone : 'UTC';
}

/** Milliseconds to add to a UTC instant to get the wall clock in `zone`. */
function zoneOffsetMs(zone: string, instantMs: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(instantMs));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const wall = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return wall - Math.floor(instantMs / 1000) * 1000;
}

export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

export function eachDay(from: string, to: string): string[] {
  const days: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  return days;
}

/** The UTC instant (ms) at which local calendar day `day` begins in `zone`. */
export function localDayStartMs(day: string, zone: string): number {
  const guess = Date.parse(`${day}T00:00:00Z`);
  const first = guess - zoneOffsetMs(zone, guess);
  const second = guess - zoneOffsetMs(zone, first);
  return second;
}

/** The local calendar day containing the UTC instant. */
export function localDayOf(ms: number, zone: string): string {
  return localNowIn(zone, new Date(ms)).date;
}

/** Parses a 'YYYY-MM-DD HH:mm' (or with seconds) UTC string from DATE_FORMAT into ms. */
export function utcStringToMs(value: string): number {
  return Date.parse(`${value.replace(' ', 'T')}${value.length <= 16 ? ':00' : ''}Z`);
}

/** Formats ms as the 'YYYY-MM-DD HH:mm:ss' UTC string MySQL DATETIME comparisons take. */
export function msToSqlUtc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

/** Monday of the week containing `day`. */
export function weekStart(day: string): string {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
  return addDays(day, -((dow + 6) % 7));
}

export function daysInMonth(day: string): number {
  const [y, m] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export const PRESETS = ['last7', 'last30', 'mtd'] as const;
export type RangePreset = (typeof PRESETS)[number];

/** Resolves a preset (ending today in `zone`) or an explicit from/to into local days. */
export function resolveRange(
  input: { range?: RangePreset; from?: string; to?: string },
  zone: string,
  now: Date = new Date(),
): { from: string; to: string } {
  const today = localNowIn(zone, now).date;
  if (input.from && input.to) return { from: input.from, to: input.to };
  switch (input.range ?? 'last30') {
    case 'last7': return { from: addDays(today, -6), to: today };
    case 'mtd': return { from: `${today.slice(0, 8)}01`, to: today };
    default: return { from: addDays(today, -29), to: today };
  }
}
