// Set-shaped fields shared by history points and workout sets, and unit handling for plan weights.
import { z } from 'zod';
import { getUnitSettings } from '../units';
import { lbToKg, toStoredLb, type WeightUnit } from '../../shared/pure/units';

const amount = z.number({ error: 'must be a number' });

export const setFields = {
    weight: amount,
    reps: amount,
    duration_s: amount,
    distance_m: amount,
    note: z.string().max(1000, 'must not exceed 1000 characters'),
};

/** `value` typed in `from`, expressed in `to`, unrounded. */
export function convertWeight(value: number, from: WeightUnit, to: WeightUnit): number {
    if (from === to) return value;
    const lb = toStoredLb(value, from);
    return to === 'kg' ? lbToKg(lb) : lb;
}

/** The op with its weight in the user's lift unit, which the set services read. `unit` defaults to that unit. */
export async function inLiftUnit<T extends { weight?: number; unit?: WeightUnit }>(uuid: string, op: T): Promise<T> {
    if (op.weight === undefined || op.unit === undefined) return op;
    const { liftUnit } = await getUnitSettings(uuid);
    return { ...op, weight: convertWeight(op.weight, op.unit, liftUnit) };
}

type SetLike = { weight?: number; reps?: number; duration_s?: number; distance_m?: number; note?: string };

/** The service input: only the fields sent, an empty note clearing it. */
export function setInput({ weight, reps, duration_s, distance_m, note }: SetLike) {
    return { weight, reps, duration_s, distance_m, note: note === undefined ? undefined : note || null };
}

export function describeSet(
    set: { weight: number | null; reps: number | null; duration_s: number | null; distance_m: number | null },
    unit: WeightUnit,
): string {
    const weight = set.weight == null ? null : `${set.weight} ${unit}`;
    if (set.duration_s != null) return `${set.duration_s} s`;
    if (set.distance_m != null) return [weight, `${set.distance_m} m`].filter(Boolean).join(' · ');
    return [weight, set.reps == null ? null : `${set.reps}`].filter(Boolean).join(' × ') || 'a set';
}
