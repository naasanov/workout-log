import { scaleLinear, scaleUtc } from 'd3-scale';
import { toDisplayWeight, type WeightUnit } from '@shared/pure';

export const DAY_MS = 86_400_000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Parses a YYYY-MM-DD day as UTC midnight, so charts never shift by time zone. */
export function dayMs(day: string): number {
  return Date.parse(`${day}T00:00:00Z`);
}

export function fmtDay(ms: number): string {
  const d = new Date(ms);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

export function fmtDayLong(ms: number): string {
  const d = new Date(ms);
  return `${WEEKDAYS[d.getUTCDay()]}, ${fmtDay(ms)}, ${d.getUTCFullYear()}`;
}

export function fmtMonthYear(ms: number): string {
  const d = new Date(ms);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** Month axis label: "Mar", or "Mar '27" for the first label on an axis and for every January. */
export function fmtMonthShort(ms: number, first = false): string {
  const d = new Date(ms);
  const m = d.getUTCMonth();
  return m === 0 || first ? `${MONTHS[m]} '${String(d.getUTCFullYear()).slice(2)}` : MONTHS[m];
}

/** True when ms starts a new year relative to the previous label, so month axes mark every year boundary. */
export function newYear(prevMs: number | undefined, ms: number): boolean {
  return prevMs == null || new Date(prevMs).getUTCFullYear() !== new Date(ms).getUTCFullYear();
}

export function fmtNum(v: number, digits = 0): string {
  const fixed = v.toFixed(digits);
  const [int, frac] = fixed.split('.');
  const withCommas = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return frac ? `${withCommas}.${frac}` : withCommas;
}

/** Axis label: thousands get commas, 10k and up shrink to "12k". */
export function fmtAxis(v: number): string {
  if (Math.abs(v) >= 10_000) return `${Math.round(v / 1000)}k`;
  return fmtNum(v, Number.isInteger(v) ? 0 : 1);
}

export function fmtWeight(storedLb: number, unit: WeightUnit): string {
  return `${fmtNum(toDisplayWeight(storedLb, unit), 1)} ${unit}`;
}

/** Rough text width in px for label collision checks (11px axis font). */
export function textWidth(s: string, size = 11): number {
  return s.length * size * 0.62 + 2;
}

export type YAxisSpec = { domain: [number, number]; ticks: number[]; labelWidth: number };

/** A nice linear domain with at most about `count` ticks, plus the width its labels need. */
export function yAxis(min: number, max: number, count = 4): YAxisSpec {
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const s = scaleLinear().domain([min, max]).nice(count);
  const ticks = s.ticks(count);
  const domain = s.domain() as [number, number];
  const labelWidth = Math.max(...ticks.map((t) => textWidth(fmtAxis(t))));
  return { domain, ticks, labelWidth };
}

export type XTick = { x: number; label: string };

/** Date ticks across [t0, t1] (UTC ms) with labels that fit `width`, thinned so none overlap. */
export function timeTicks(t0: number, t1: number, x: (ms: number) => number, width: number): XTick[] {
  const spanDays = (t1 - t0) / DAY_MS;
  if (spanDays <= 120) {
    const n = Math.max(2, Math.floor(width / 70));
    const raw = scaleUtc().domain([new Date(t0), new Date(t1)]).ticks(n);
    const mid = raw.filter((d) => Math.abs(d.getTime() - t0) > DAY_MS / 2).map((d) => ({ x: x(d.getTime()), label: fmtDay(d.getTime()) }));
    // The first and last data dates are always labeled, so the axis agrees with captions and details.
    const first = { x: x(t0), label: fmtDay(t0) };
    const last = { x: x(t1), label: fmtDay(t1) };
    const kept = thin([first, ...mid.filter((t) => t.x >= 0 && t.x <= width)], 16).filter((t) => textWidth(last.label) / 2 + textWidth(t.label) / 2 + 16 <= last.x - t.x);
    return t1 > t0 ? [...kept, last] : kept;
  }
  // Month ticks every k months (1, 2, 3, 4, 6 or 12), the smallest k that leaves room for a label.
  const pxPerMonth = (x(t1) - x(t0)) / (spanDays / 30.44);
  const k = [1, 2, 3, 4, 6, 12].find((m) => m * pxPerMonth >= 58) ?? 12;
  const out: XTick[] = [];
  const start = new Date(t0);
  let y = start.getUTCFullYear();
  let m = start.getUTCMonth();
  for (let guard = 0; guard < 400; guard++) {
    const ms = Date.UTC(y, m, 1);
    if (ms > t1) break;
    if (ms >= t0 && m % k === 0) {
      out.push({ x: x(ms), label: fmtMonthShort(ms, out.length === 0) });
    }
    m++;
    if (m > 11) {
      m = 0;
      y++;
    }
  }
  return thin(out.filter((t) => t.x >= 0 && t.x <= width), 12);
}

/** "Nov 20 to Dec 19", with years added once the span is long enough to be ambiguous. */
export function fmtSpan(t0: number, t1: number): string {
  if ((t1 - t0) / DAY_MS < 300) return `${fmtDay(t0)} to ${fmtDay(t1)}`;
  return `${fmtMonthYear(t0)} to ${fmtMonthYear(t1)}`;
}

/** Drops labels that would overlap their left neighbour (centered labels, `gap` px between). */
export function thin(ticks: XTick[], gap: number): XTick[] {
  const kept: XTick[] = [];
  let lastEnd = -Infinity;
  for (const t of ticks) {
    const w = textWidth(t.label);
    if (t.x - w / 2 >= lastEnd + gap) {
      kept.push(t);
      lastEnd = t.x + w / 2;
    }
  }
  return kept;
}

/** Evenly spaced label indices for a band axis, counting back from the newest so it is always labeled. */
export function bandLabelIndices(n: number, step: number, labelWidth: number): number[] {
  const every = Math.max(1, Math.ceil((labelWidth + 10) / step));
  const out: number[] = [];
  for (let i = n - 1; i >= 0; i -= every) out.unshift(i);
  return out;
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
