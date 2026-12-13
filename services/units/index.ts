// Per-user weight unit settings. App routes exchange pounds; the public API
// converts at its boundary using these helpers.
import { RowDataPacket } from 'mysql2';
import { z } from 'zod';
import pool from '../../database';
import { WEIGHT_UNITS, type WeightUnit } from '../../shared/pure/units';

export const weightUnitSchema = z.enum(WEIGHT_UNITS as [WeightUnit, ...WeightUnit[]]);

export type UnitSettings = { bodyWeightUnit: WeightUnit; liftUnit: WeightUnit };

export async function getUnitSettings(uuid: string): Promise<UnitSettings> {
    const [[row]] = await pool.query<RowDataPacket[]>(`
        SELECT body_weight_unit AS bodyWeightUnit, lift_unit AS liftUnit
        FROM users
        WHERE user_uuid = UUID_TO_BIN(?);
    `, [uuid]);
    return { bodyWeightUnit: row?.bodyWeightUnit ?? 'lb', liftUnit: row?.liftUnit ?? 'lb' };
}

export async function updateUnitSettings(uuid: string, changes: Partial<UnitSettings>): Promise<UnitSettings> {
    const sets: string[] = [];
    const params: string[] = [];
    if (changes.bodyWeightUnit) { sets.push('body_weight_unit = ?'); params.push(changes.bodyWeightUnit); }
    if (changes.liftUnit) { sets.push('lift_unit = ?'); params.push(changes.liftUnit); }
    if (sets.length > 0) {
        await pool.query(`UPDATE users SET ${sets.join(', ')} WHERE user_uuid = UUID_TO_BIN(?);`, [...params, uuid]);
    }
    return getUnitSettings(uuid);
}

// The unit a public API call uses: the explicit `unit` param, else the user's
// setting for that kind of weight.
export async function resolveApiUnit(
    uuid: string,
    explicit: WeightUnit | undefined,
    kind: 'lift' | 'bodyWeight' = 'lift',
): Promise<WeightUnit> {
    if (explicit) return explicit;
    const settings = await getUnitSettings(uuid);
    return kind === 'lift' ? settings.liftUnit : settings.bodyWeightUnit;
}
