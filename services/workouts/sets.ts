// Sets: the points logged inside a workout's exercise cards (variation_history rows with a workout).
// The exercise's measure type decides which fields a set needs. Every write recalculates the variation's
// record in the same transaction and returns the set plus the variation's new `best`.
import { ResultSetHeader, RowDataPacket } from 'mysql2';
import pool from '../../database';
import withTransaction from '../../utils/withTransaction';
import { ValidationError } from '../../utils/validate';
import type { MeasureType } from '../../shared/pure/recordRule';
import { toStoredLb, type WeightUnit } from '../../shared/pure/units';
import { getUnitSettings } from '../units';
import { NotFoundError } from './errors';
import { ensureBaselinePoint, recalculateRecord } from './records';
import { lockWorkout, refreshSnapshot, toBest, toSetOut, type RecordOut, type SetOut } from './sessions';

export type SetInput = {
    weight?: number | null;
    reps?: number | null;
    duration_s?: number | null;
    distance_m?: number | null;
    note?: string | null;
};

export type SetValues = { weight: number | null; reps: number | null; duration_s: number | null; distance_m: number | null };

export type SetResult = { set: SetOut; best: RecordOut | null; unit: WeightUnit };

const FIELDS = ['weight', 'reps', 'duration_s', 'distance_m'] as const;
const USED_FIELDS: Record<MeasureType, readonly (typeof FIELDS[number])[]> = {
    weight_reps: ['weight', 'reps'],
    bodyweight_reps: ['weight', 'reps'],
    time: ['duration_s'],
    distance: ['weight', 'distance_m'],
};

function fail(field: string, message: string): never {
    throw new ValidationError(`Invalid value for ${field}: ${message}`, { [field]: message });
}

/** Validates a complete set (weight in pounds) for its type; fields the type does not use must be empty. */
export function validateSetValues(type: MeasureType, values: SetValues): SetValues {
    for (const field of FIELDS) {
        const value = values[field];
        if (value != null && !Number.isFinite(value)) fail(field, 'must be a finite number');
        if (value != null && !USED_FIELDS[type].includes(field)) fail(field, `is not used by ${type} exercises`);
    }
    const positive = (field: typeof FIELDS[number]) => {
        const value = values[field];
        if (value == null) fail(field, 'is required');
        if (value <= 0) fail(field, 'must be greater than 0');
    };
    if (type === 'weight_reps') {
        positive('reps');
        if (values.weight == null) fail('weight', 'is required');
        if (values.weight < 0) fail('weight', 'must not be negative');
    } else if (type === 'bodyweight_reps') {
        positive('reps');
    } else if (type === 'time') {
        positive('duration_s');
    } else {
        positive('distance_m');
        if (values.weight != null && values.weight < 0) fail('weight', 'must not be negative');
    }
    return values;
}

/** The input's weight is in `unit`; a field absent from the input keeps its `base` value. */
export function mergeInput(base: SetValues, input: SetInput, unit: WeightUnit): SetValues {
    const merged = { ...base };
    for (const field of FIELDS) {
        const value = input[field];
        if (value === undefined) continue;
        merged[field] = value === null ? null : field === 'weight' ? toStoredLb(value, unit) : value;
    }
    return merged;
}

export const EMPTY: SetValues = { weight: null, reps: null, duration_s: null, distance_m: null };

async function loadResult(uuid: string, setId: number, unit: WeightUnit): Promise<SetResult> {
    const [[row]] = await pool.query<RowDataPacket[]>(`
        SELECT h.history_id AS id, h.position, h.weight, h.reps, h.duration_s, h.distance_m, h.date, h.note, h.was_pr,
            (v.variation_id IS NOT NULL AND v.deleted_at IS NULL AND m.deleted_at IS NULL AND s.deleted_at IS NULL) AS is_live,
            v.measure_type AS variation_measure_type, v.weight AS record_weight, v.reps AS record_reps,
            v.record_duration_s, v.record_distance_m, v.record_history_id, v.date AS record_date
        FROM variation_history h
        JOIN workouts w ON w.workout_id = h.workout_id AND w.user_uuid = UUID_TO_BIN(?)
        LEFT JOIN variations v ON v.variation_id = h.variation_id
        LEFT JOIN movements m ON m.movement_id = v.movement_id
        LEFT JOIN sections s ON s.section_id = m.section_id
        WHERE h.history_id = ?
    `, [uuid, setId]);
    return { set: toSetOut(row, unit), best: row.is_live ? toBest(row, unit) : null, unit };
}

/** Logs a set on an exercise card. Running workouts date it now; others continue from the workout's start. */
export async function addSet(
    uuid: string,
    workoutId: number,
    exerciseId: number,
    input: SetInput,
    now: Date = new Date(),
): Promise<SetResult> {
    const { liftUnit } = await getUnitSettings(uuid);
    const setId = await withTransaction(async (conn) => {
        const workout = await lockWorkout(conn, uuid, workoutId);
        const [[exercise]] = await conn.query<RowDataPacket[]>(
            'SELECT variation_id, measure_type FROM workout_exercises WHERE workout_exercise_id = ? AND workout_id = ? AND deleted_at IS NULL FOR UPDATE',
            [exerciseId, workoutId],
        );
        if (!exercise) throw new NotFoundError(`Exercise with id ${exerciseId} not found`);
        const type = exercise.measure_type as MeasureType;
        const values = validateSetValues(type, mergeInput(EMPTY, input, liftUnit));

        let date: Date;
        if (!workout.ended_at && !workout.logged_past) {
            date = new Date(Math.floor(now.getTime() / 1000) * 1000);
        } else {
            const [[last]] = await conn.query<RowDataPacket[]>('SELECT MAX(date) AS last_date FROM variation_history WHERE workout_id = ?', [workoutId]);
            date = last.last_date ? new Date(last.last_date.getTime() + 1000) : workout.started_at;
        }
        const [[{ next }]] = await conn.query<RowDataPacket[]>(
            'SELECT COALESCE(MAX(position) + 1, 0) AS next FROM variation_history WHERE workout_exercise_id = ?',
            [exerciseId],
        );
        if (exercise.variation_id != null) await ensureBaselinePoint(conn, exercise.variation_id, type);
        const [result] = await conn.query<ResultSetHeader>(`
            INSERT INTO variation_history
                (variation_id, workout_id, workout_exercise_id, measure_type, weight, reps, duration_s, distance_m, note, position, date)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [exercise.variation_id, workoutId, exerciseId, type, values.weight, values.reps, values.duration_s, values.distance_m, input.note ?? null, next, date]);
        if (exercise.variation_id != null) await recalculateRecord(conn, exercise.variation_id);
        await refreshSnapshot(conn, exerciseId);
        return result.insertId;
    });
    return loadResult(uuid, setId, liftUnit);
}

/**
 * A point the caller owns, locked, as a set (it belongs to a live workout card) or, with `any`, also a manual
 * point under a live variation. `deleted` selects live or removed points.
 */
export async function lockPoint(
    conn: import('mysql2/promise').PoolConnection,
    uuid: string,
    pointId: number,
    deleted: boolean,
    any = false,
): Promise<RowDataPacket> {
    const [[row]] = await conn.query<RowDataPacket[]>(`
        SELECT h.* FROM variation_history h
        LEFT JOIN workouts w ON w.workout_id = h.workout_id
        LEFT JOIN workout_exercises we ON we.workout_exercise_id = h.workout_exercise_id
        LEFT JOIN variations v ON v.variation_id = h.variation_id
        LEFT JOIN movements m ON m.movement_id = v.movement_id
        LEFT JOIN sections s ON s.section_id = m.section_id
        WHERE h.history_id = ? AND h.deleted_at IS ${deleted ? 'NOT NULL' : 'NULL'}
            AND ((h.workout_id IS NOT NULL AND w.user_uuid = UUID_TO_BIN(?) AND w.deleted_at IS NULL AND we.deleted_at IS NULL)
                ${any ? 'OR (h.workout_id IS NULL AND s.user_uuid = UUID_TO_BIN(?) AND v.deleted_at IS NULL AND m.deleted_at IS NULL AND s.deleted_at IS NULL)' : ''})
        FOR UPDATE OF h
    `, any ? [pointId, uuid, uuid] : [pointId, uuid]);
    if (!row) throw new NotFoundError(`${any ? 'History point' : 'Set'} with id ${pointId} not found`);
    return row;
}

/** Edits a locked point's numbers, note and optionally date; unsent fields keep their value. Recalculates. */
export async function editPoint(
    conn: import('mysql2/promise').PoolConnection,
    row: RowDataPacket,
    input: SetInput,
    unit: WeightUnit,
    date?: Date,
): Promise<void> {
    const type = row.measure_type as MeasureType;
    const current: SetValues = { weight: row.weight, reps: row.reps, duration_s: row.duration_s, distance_m: row.distance_m };
    const values = validateSetValues(type, mergeInput(current, input, unit));
    await conn.query(
        'UPDATE variation_history h SET weight = ?, reps = ?, duration_s = ?, distance_m = ?, note = ?, date = ? WHERE history_id = ?',
        [values.weight, values.reps, values.duration_s, values.distance_m, input.note === undefined ? row.note : input.note, date ?? row.date, row.history_id],
    );
    if (row.variation_id != null) await recalculateRecord(conn, row.variation_id);
    if (row.workout_exercise_id != null) await refreshSnapshot(conn, row.workout_exercise_id);
}

/** Soft-deletes or restores a locked point and recalculates its variation's record. */
export async function setPointDeleted(conn: import('mysql2/promise').PoolConnection, row: RowDataPacket, deleted: boolean): Promise<void> {
    await conn.query(`UPDATE variation_history SET deleted_at = ${deleted ? 'NOW()' : 'NULL'} WHERE history_id = ?`, [row.history_id]);
    if (row.variation_id != null) await recalculateRecord(conn, row.variation_id);
}

/** Edits a set's numbers or note; fields not sent keep their value. The record recalculates. */
export async function updateSet(uuid: string, setId: number, input: SetInput): Promise<SetResult> {
    const { liftUnit } = await getUnitSettings(uuid);
    await withTransaction(async (conn) => editPoint(conn, await lockPoint(conn, uuid, setId, false), input, liftUnit));
    return loadResult(uuid, setId, liftUnit);
}

/** Soft-deletes a set; the record falls back to the next best. */
export async function deleteSet(uuid: string, setId: number): Promise<SetResult> {
    const { liftUnit } = await getUnitSettings(uuid);
    await withTransaction(async (conn) => setPointDeleted(conn, await lockPoint(conn, uuid, setId, false), true));
    return loadResult(uuid, setId, liftUnit);
}

/** Restores a deleted set into its still-present exercise card. */
export async function restoreSet(uuid: string, setId: number): Promise<SetResult> {
    const { liftUnit } = await getUnitSettings(uuid);
    await withTransaction(async (conn) => setPointDeleted(conn, await lockPoint(conn, uuid, setId, true), false));
    return loadResult(uuid, setId, liftUnit);
}
