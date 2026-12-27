// Workout sessions: a workout holds exercise cards, each holding sets (variation_history rows with a
// workout). Writes recalculate the records they touch in-transaction. Weights cross this API in the
// user's lift unit, stored in pounds; a missing or foreign id throws NotFoundError (404).
import { ResultSetHeader, RowDataPacket } from 'mysql2';
import type { Pool, PoolConnection } from 'mysql2/promise';
import pool from '../../database';
import withTransaction from '../../utils/withTransaction';
import { ValidationError } from '../../utils/validate';
import { bestPoint, type MeasureType } from '../../shared/pure/recordRule';
import { fromStoredLb, type WeightUnit } from '../../shared/pure/units';
import { getUnitSettings } from '../units';
import { getUserTimeZone } from '../time/userToday';
import { zonedInstant } from '../time/zoned';
import { ConflictError, NotFoundError } from './errors';
import { makeRoomAt } from './restore';
import { recalculateRecords } from './records';

export type Db = Pool | PoolConnection;

export const AUTO_FINISH_HOURS = 6;
export const CONFIRM_DURATION_HOURS = 3;
const HOUR_MS = 3_600_000;

/** Thrown when a workout is already running; carries the running one's id. */
export class RunningWorkoutError extends ConflictError {
    constructor(readonly workoutId: number) {
        super('A workout is already running');
    }
}

const truncateToSecond = (d: Date) => new Date(Math.floor(d.getTime() / 1000) * 1000);
const num = (n: unknown): number | null => (n == null ? null : Number(n));

// ---------------------------------------------------------------------------------------------
// Forgotten workouts

/** Auto-finishes a running workout started over 6 hours ago, at its last set (or its start), and flags it. */
export async function autoFinishForgotten(db: Db, uuid: string, now: Date = new Date()): Promise<void> {
    await db.query(`
        UPDATE workouts w
        SET w.ended_at = GREATEST(w.started_at, COALESCE((
                SELECT MAX(h.date) FROM variation_history h
                JOIN workout_exercises we ON we.workout_exercise_id = h.workout_exercise_id
                WHERE h.workout_id = w.workout_id AND h.deleted_at IS NULL AND we.deleted_at IS NULL
            ), w.started_at)),
            w.auto_finished_at = ?
        WHERE w.user_uuid = UUID_TO_BIN(?) AND w.ended_at IS NULL AND w.deleted_at IS NULL AND w.started_at < ?
    `, [truncateToSecond(now), uuid, new Date(now.getTime() - AUTO_FINISH_HOURS * HOUR_MS)]);
}

// ---------------------------------------------------------------------------------------------
// Reading

export type WorkoutSummary = {
    id: number;
    started_at: Date;
    ended_at: Date | null;
    duration_min: number | null;
    split_id: number | null;
    split_label: string | null;
    exercise_count: number;
    set_count: number;
    pr_count: number;
    logged_past: boolean;
    running: boolean;
    note: string | null;
    auto_finish: { at: Date } | null;
};

const SUMMARY_SELECT = `
    SELECT w.workout_id AS id, w.started_at, w.ended_at, w.split_id, w.split_label, w.logged_past, w.note,
        w.auto_finished_at, w.auto_finish_dismissed,
        (SELECT COUNT(*) FROM workout_exercises we WHERE we.workout_id = w.workout_id AND we.deleted_at IS NULL) AS exercise_count,
        (SELECT COUNT(*) FROM variation_history h JOIN workout_exercises we ON we.workout_exercise_id = h.workout_exercise_id
            WHERE h.workout_id = w.workout_id AND h.deleted_at IS NULL AND we.deleted_at IS NULL) AS set_count,
        (SELECT COUNT(*) FROM variation_history h JOIN workout_exercises we ON we.workout_exercise_id = h.workout_exercise_id
            WHERE h.workout_id = w.workout_id AND h.deleted_at IS NULL AND we.deleted_at IS NULL AND h.was_pr = 1) AS pr_count
    FROM workouts w
`;

function toSummary(row: RowDataPacket): WorkoutSummary {
    const endedAt: Date | null = row.ended_at ?? null;
    return {
        id: row.id,
        started_at: row.started_at,
        ended_at: endedAt,
        duration_min: endedAt ? Math.round((endedAt.getTime() - row.started_at.getTime()) / 60_000) : null,
        split_id: row.split_id ?? null,
        split_label: row.split_label ?? null,
        exercise_count: Number(row.exercise_count),
        set_count: Number(row.set_count),
        pr_count: Number(row.pr_count),
        logged_past: !!row.logged_past,
        running: endedAt === null,
        note: row.note ?? null,
        auto_finish: row.auto_finished_at && !row.auto_finish_dismissed ? { at: endedAt as Date } : null,
    };
}

/** Newest-first page of the user's workouts started before `before`, plus the cursor for the next page. */
export async function listWorkouts(
    uuid: string,
    opts: { before?: Date; limit?: number } = {},
    now: Date = new Date(),
): Promise<{ workouts: WorkoutSummary[]; next_before: Date | null }> {
    await autoFinishForgotten(pool, uuid, now);
    const limit = opts.limit ?? 20;
    const params: unknown[] = [uuid];
    let cursor = '';
    if (opts.before) {
        cursor = 'AND w.started_at < ?';
        params.push(opts.before);
    }
    params.push(limit);
    const [rows] = await pool.query<RowDataPacket[]>(
        `${SUMMARY_SELECT} WHERE w.user_uuid = UUID_TO_BIN(?) AND w.deleted_at IS NULL ${cursor}
         ORDER BY w.started_at DESC, w.workout_id DESC LIMIT ?`,
        params,
    );
    const workouts = rows.map(toSummary);
    return { workouts, next_before: workouts.length === limit ? workouts[workouts.length - 1].started_at : null };
}

type PointOut = { weight: number | null; reps: number | null; duration_s: number | null; distance_m: number | null; date: Date };

export type SetOut = PointOut & { id: number; position: number; note: string | null; is_pr: boolean };

export type RecordOut = PointOut & { measure_type: MeasureType };

export type ExerciseOut = {
    id: number;
    variation_id: number | null;
    section_label: string | null;
    movement_label: string | null;
    variation_label: string | null;
    variation_deleted: boolean;
    measure_type: MeasureType;
    position: number;
    last: (PointOut & { workout_id: number }) | null;
    best: RecordOut | null;
    sets: SetOut[];
};

export type WorkoutOut = WorkoutSummary & { unit: WeightUnit; exercises: ExerciseOut[] };

const convertWeight = (lb: unknown, unit: WeightUnit): number | null => (lb == null ? null : fromStoredLb(Number(lb), unit));

export function toSetOut(row: RowDataPacket, unit: WeightUnit): SetOut {
    return {
        id: row.id,
        position: row.position,
        weight: convertWeight(row.weight, unit),
        reps: num(row.reps),
        duration_s: num(row.duration_s),
        distance_m: num(row.distance_m),
        date: row.date,
        note: row.note ?? null,
        is_pr: !!row.was_pr,
    };
}

/** The exercise's variation record as the card's `best`, or null when it has none. */
export function toBest(row: RowDataPacket, unit: WeightUnit): RecordOut | null {
    if (row.record_history_id == null) return null;
    return {
        measure_type: row.variation_measure_type,
        weight: convertWeight(row.record_weight, unit),
        reps: num(row.record_reps),
        duration_s: num(row.record_duration_s),
        distance_m: num(row.record_distance_m),
        date: row.record_date,
    };
}

/** The top set of the most recent other workout that has a set of this variation, as the card's `last`. */
async function loadLast(workoutId: number, uuid: string, variationId: number, type: MeasureType, unit: WeightUnit): Promise<ExerciseOut['last']> {
    const [[latest]] = await pool.query<RowDataPacket[]>(`
        SELECT w.workout_id FROM variation_history h
        JOIN workouts w ON w.workout_id = h.workout_id
        JOIN workout_exercises we ON we.workout_exercise_id = h.workout_exercise_id
        WHERE h.variation_id = ? AND h.measure_type = ? AND h.deleted_at IS NULL AND we.deleted_at IS NULL
            AND w.deleted_at IS NULL AND w.user_uuid = UUID_TO_BIN(?) AND w.workout_id <> ?
        ORDER BY w.started_at DESC, w.workout_id DESC LIMIT 1
    `, [variationId, type, uuid, workoutId]);
    if (!latest) return null;
    const [sets] = await pool.query<RowDataPacket[]>(`
        SELECT h.weight, h.reps, h.duration_s, h.distance_m, h.date FROM variation_history h
        JOIN workout_exercises we ON we.workout_exercise_id = h.workout_exercise_id
        WHERE h.workout_id = ? AND h.variation_id = ? AND h.measure_type = ? AND h.deleted_at IS NULL AND we.deleted_at IS NULL
        ORDER BY h.date, h.history_id
    `, [latest.workout_id, variationId, type]);
    const top = bestPoint(type, sets as unknown as PointOut[]);
    if (!top) return null;
    return {
        weight: convertWeight(top.weight, unit),
        reps: num(top.reps),
        duration_s: num(top.duration_s),
        distance_m: num(top.distance_m),
        date: top.date,
        workout_id: latest.workout_id,
    };
}

/** The workout's live exercise cards with their sets, or just the one named by `onlyExerciseId`. */
async function loadExercises(uuid: string, workoutId: number, unit: WeightUnit, onlyExerciseId?: number): Promise<ExerciseOut[]> {
    const [rows] = await pool.query<RowDataPacket[]>(`
        SELECT we.workout_exercise_id AS id, we.position, we.measure_type, we.variation_id,
            we.section_label AS snap_section, we.movement_label AS snap_movement, we.variation_label AS snap_variation,
            v.label AS live_variation, m.label AS live_movement, s.label AS live_section,
            (v.variation_id IS NOT NULL AND v.deleted_at IS NULL AND m.deleted_at IS NULL AND s.deleted_at IS NULL) AS is_live,
            v.measure_type AS variation_measure_type, v.weight AS record_weight, v.reps AS record_reps,
            v.record_duration_s, v.record_distance_m, v.record_history_id, v.date AS record_date
        FROM workout_exercises we
        LEFT JOIN variations v ON v.variation_id = we.variation_id
        LEFT JOIN movements m ON m.movement_id = v.movement_id
        LEFT JOIN sections s ON s.section_id = m.section_id
        WHERE we.workout_id = ? AND we.deleted_at IS NULL ${onlyExerciseId ? 'AND we.workout_exercise_id = ?' : ''}
        ORDER BY we.position, we.workout_exercise_id
    `, onlyExerciseId ? [workoutId, onlyExerciseId] : [workoutId]);
    const [setRows] = await pool.query<RowDataPacket[]>(`
        SELECT h.history_id AS id, h.workout_exercise_id, h.position, h.weight, h.reps, h.duration_s, h.distance_m,
            h.date, h.note, h.was_pr
        FROM variation_history h
        WHERE h.workout_id = ? AND h.deleted_at IS NULL ${onlyExerciseId ? 'AND h.workout_exercise_id = ?' : ''}
        ORDER BY h.workout_exercise_id, h.position, h.history_id
    `, onlyExerciseId ? [workoutId, onlyExerciseId] : [workoutId]);
    const setsByExercise = new Map<number, SetOut[]>();
    for (const row of setRows) {
        const list = setsByExercise.get(row.workout_exercise_id) ?? [];
        list.push(toSetOut(row, unit));
        setsByExercise.set(row.workout_exercise_id, list);
    }

    const exercises: ExerciseOut[] = [];
    for (const row of rows) {
        const live = !!row.is_live;
        exercises.push({
            id: row.id,
            variation_id: live ? row.variation_id : null,
            section_label: live ? row.live_section : row.snap_section,
            movement_label: live ? row.live_movement : row.snap_movement,
            variation_label: live ? row.live_variation : row.snap_variation,
            variation_deleted: !live,
            measure_type: row.measure_type,
            position: row.position,
            last: live ? await loadLast(workoutId, uuid, row.variation_id, row.measure_type, unit) : null,
            best: live ? toBest(row, unit) : null,
            sets: setsByExercise.get(row.id) ?? [],
        });
    }
    return exercises;
}

async function loadSummary(db: Db, uuid: string, workoutId: number, includeDeleted = false): Promise<WorkoutSummary | null> {
    const [rows] = await db.query<RowDataPacket[]>(
        `${SUMMARY_SELECT} WHERE w.workout_id = ? AND w.user_uuid = UUID_TO_BIN(?) ${includeDeleted ? '' : 'AND w.deleted_at IS NULL'}`,
        [workoutId, uuid],
    );
    return rows[0] ? toSummary(rows[0]) : null;
}

async function buildWorkout(uuid: string, summary: WorkoutSummary): Promise<WorkoutOut> {
    const { liftUnit } = await getUnitSettings(uuid);
    return { ...summary, unit: liftUnit, exercises: await loadExercises(uuid, summary.id, liftUnit) };
}

/** The full workout, or null when it is not the caller's or is deleted. */
export async function getWorkout(uuid: string, workoutId: number, now: Date = new Date()): Promise<WorkoutOut | null> {
    await autoFinishForgotten(pool, uuid, now);
    const summary = await loadSummary(pool, uuid, workoutId);
    return summary ? buildWorkout(uuid, summary) : null;
}

/** The user's running workout in full, or null. */
export async function getActiveWorkout(uuid: string, now: Date = new Date()): Promise<WorkoutOut | null> {
    await autoFinishForgotten(pool, uuid, now);
    const [[row]] = await pool.query<RowDataPacket[]>(
        'SELECT workout_id FROM workouts WHERE user_uuid = UUID_TO_BIN(?) AND ended_at IS NULL AND deleted_at IS NULL',
        [uuid],
    );
    if (!row) return null;
    const summary = await loadSummary(pool, uuid, row.workout_id);
    return summary ? buildWorkout(uuid, summary) : null;
}

/** One exercise card in full. Null when the workout or exercise is not the caller's or is deleted. */
export async function getExercise(uuid: string, workoutId: number, exerciseId: number): Promise<ExerciseOut | null> {
    if (!(await loadSummary(pool, uuid, workoutId))) return null;
    const { liftUnit } = await getUnitSettings(uuid);
    return (await loadExercises(uuid, workoutId, liftUnit, exerciseId))[0] ?? null;
}

// ---------------------------------------------------------------------------------------------
// Exercise cards

type VariationInfo = {
    variation_id: number;
    measure_type: MeasureType;
    section_label: string;
    movement_label: string;
    variation_label: string;
};

/** The caller's live variation with the labels a workout exercise snapshots. Null if not theirs or deleted. */
export async function findLiveVariation(db: Db, uuid: string, variationId: number): Promise<VariationInfo | null> {
    const [[row]] = await db.query<RowDataPacket[]>(`
        SELECT v.variation_id, v.measure_type, v.label AS variation_label, m.label AS movement_label, s.label AS section_label
        FROM variations v
        JOIN movements m ON m.movement_id = v.movement_id
        JOIN sections s ON s.section_id = m.section_id
        WHERE v.variation_id = ? AND s.user_uuid = UUID_TO_BIN(?)
            AND v.deleted_at IS NULL AND m.deleted_at IS NULL AND s.deleted_at IS NULL
    `, [variationId, uuid]);
    return (row as VariationInfo | undefined) ?? null;
}

/** Refreshes an exercise's name snapshot from its variation while that variation is live. */
export async function refreshSnapshot(conn: PoolConnection, exerciseId: number): Promise<void> {
    await conn.query(`
        UPDATE workout_exercises we
        JOIN variations v ON v.variation_id = we.variation_id AND v.deleted_at IS NULL
        JOIN movements m ON m.movement_id = v.movement_id AND m.deleted_at IS NULL
        JOIN sections s ON s.section_id = m.section_id AND s.deleted_at IS NULL
        SET we.variation_label = v.label, we.movement_label = m.label, we.section_label = s.label
        WHERE we.workout_exercise_id = ?
    `, [exerciseId]);
}

async function insertExercise(conn: PoolConnection, workoutId: number, info: VariationInfo, position: number): Promise<number> {
    const [result] = await conn.query<ResultSetHeader>(`
        INSERT INTO workout_exercises
            (workout_id, variation_id, section_label, movement_label, variation_label, measure_type, position)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    `, [workoutId, info.variation_id, info.section_label, info.movement_label, info.variation_label, info.measure_type, position]);
    return result.insertId;
}

/** Locks and returns a live workout of the caller's, or throws NotFoundError. */
export async function lockWorkout(conn: PoolConnection, uuid: string, workoutId: number): Promise<RowDataPacket> {
    const [[row]] = await conn.query<RowDataPacket[]>(
        'SELECT * FROM workouts WHERE workout_id = ? AND user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL FOR UPDATE',
        [workoutId, uuid],
    );
    if (!row) throw new NotFoundError(`Workout with id ${workoutId} not found`);
    return row;
}

/** Appends an exercise card for one of the caller's live variations. */
export async function addExercise(uuid: string, workoutId: number, variationId: number): Promise<ExerciseOut> {
    const exerciseId = await withTransaction(async (conn) => {
        await lockWorkout(conn, uuid, workoutId);
        const info = await findLiveVariation(conn, uuid, variationId);
        if (!info) throw new NotFoundError(`Variation with id ${variationId} not found`);
        const [[{ next }]] = await conn.query<RowDataPacket[]>(
            'SELECT COALESCE(MAX(position) + 1, 0) AS next FROM workout_exercises WHERE workout_id = ? AND deleted_at IS NULL',
            [workoutId],
        );
        return insertExercise(conn, workoutId, info, next);
    });
    return (await getExercise(uuid, workoutId, exerciseId))!;
}

type ExerciseTotals = { set_count: number; pr_count: number };

async function exerciseTotals(conn: PoolConnection, exerciseId: number): Promise<ExerciseTotals> {
    const [[row]] = await conn.query<RowDataPacket[]>(
        'SELECT COUNT(*) AS set_count, COALESCE(SUM(was_pr), 0) AS pr_count FROM variation_history WHERE workout_exercise_id = ? AND deleted_at IS NULL',
        [exerciseId],
    );
    return { set_count: Number(row.set_count), pr_count: Number(row.pr_count) };
}

/** Soft-deletes an exercise card; its sets leave the records until it is restored. */
export async function removeExercise(uuid: string, workoutId: number, exerciseId: number): Promise<ExerciseTotals & { id: number }> {
    return withTransaction(async (conn) => {
        await lockWorkout(conn, uuid, workoutId);
        const [[row]] = await conn.query<RowDataPacket[]>(
            'SELECT variation_id FROM workout_exercises WHERE workout_exercise_id = ? AND workout_id = ? AND deleted_at IS NULL FOR UPDATE',
            [exerciseId, workoutId],
        );
        if (!row) throw new NotFoundError(`Exercise with id ${exerciseId} not found`);
        const totals = await exerciseTotals(conn, exerciseId);
        await conn.query('UPDATE workout_exercises SET deleted_at = NOW() WHERE workout_exercise_id = ?', [exerciseId]);
        await recalculateRecords(conn, [row.variation_id]);
        return { id: exerciseId, ...totals };
    });
}

/** Restores a removed exercise card at its old position. */
export async function restoreExercise(uuid: string, workoutId: number, exerciseId: number): Promise<ExerciseOut> {
    await withTransaction(async (conn) => {
        await lockWorkout(conn, uuid, workoutId);
        const [[row]] = await conn.query<RowDataPacket[]>(
            'SELECT variation_id, position FROM workout_exercises WHERE workout_exercise_id = ? AND workout_id = ? AND deleted_at IS NOT NULL FOR UPDATE',
            [exerciseId, workoutId],
        );
        if (!row) throw new NotFoundError(`No removed exercise with id ${exerciseId}`);
        await makeRoomAt(conn, { table: 'workout_exercises', where: 'workout_id = ?', param: workoutId }, row.position);
        await conn.query('UPDATE workout_exercises SET deleted_at = NULL WHERE workout_exercise_id = ?', [exerciseId]);
        await recalculateRecords(conn, [row.variation_id]);
    });
    return (await getExercise(uuid, workoutId, exerciseId))!;
}

/** Persists the full order of a workout's live exercise cards. */
export async function reorderExercises(uuid: string, workoutId: number, ids: number[]): Promise<void> {
    await withTransaction(async (conn) => {
        await lockWorkout(conn, uuid, workoutId);
        const [rows] = await conn.query<RowDataPacket[]>(
            'SELECT workout_exercise_id AS id FROM workout_exercises WHERE workout_id = ? AND deleted_at IS NULL ORDER BY position, workout_exercise_id FOR UPDATE',
            [workoutId],
        );
        const current = new Set(rows.map(r => r.id as number));
        if (ids.some(id => !current.has(id))) throw new NotFoundError('One or more exercises not found');
        if (new Set(ids).size !== ids.length) {
            throw new ValidationError('workout_exercise_ids must not contain duplicates', { workout_exercise_ids: 'must not contain duplicates' });
        }
        if (ids.length !== current.size) {
            throw new ValidationError('workout_exercise_ids must list every exercise', { workout_exercise_ids: 'must list every exercise' });
        }
        for (let i = 0; i < ids.length; i++) {
            await conn.query('UPDATE workout_exercises SET position = ? WHERE workout_exercise_id = ?', [i, ids[i]]);
        }
    });
}

// ---------------------------------------------------------------------------------------------
// Starting, finishing and editing workouts

async function ownedLiveSplit(conn: Db, uuid: string, splitId: number): Promise<{ label: string }> {
    const [[row]] = await conn.query<RowDataPacket[]>(
        'SELECT label FROM splits WHERE split_id = ? AND user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL',
        [splitId, uuid],
    );
    if (!row) throw new NotFoundError(`Split with id ${splitId} not found`);
    return { label: row.label };
}

function isDuplicateEntry(error: unknown): boolean {
    return (error as { errno?: number } | null)?.errno === 1062;
}

/**
 * Starts a workout now, optionally on a split and with that split's last exercises as empty cards.
 * A running workout throws RunningWorkoutError.
 */
export async function startWorkout(
    uuid: string,
    input: { split_id?: number; same_as_last?: boolean },
    now: Date = new Date(),
): Promise<WorkoutOut> {
    if (input.same_as_last && input.split_id === undefined) {
        throw new ValidationError('same_as_last needs a split_id', { same_as_last: 'needs a split_id' });
    }
    let workoutId: number;
    try {
        workoutId = await withTransaction(async (conn) => {
            await autoFinishForgotten(conn, uuid, now);
            const [[running]] = await conn.query<RowDataPacket[]>(
                'SELECT workout_id FROM workouts WHERE user_uuid = UUID_TO_BIN(?) AND ended_at IS NULL AND deleted_at IS NULL FOR UPDATE',
                [uuid],
            );
            if (running) throw new RunningWorkoutError(running.workout_id);
            const split = input.split_id === undefined ? null : await ownedLiveSplit(conn, uuid, input.split_id);
            const [result] = await conn.query<ResultSetHeader>(
                'INSERT INTO workouts (user_uuid, split_id, split_label, started_at) VALUES (UUID_TO_BIN(?), ?, ?, ?)',
                [uuid, input.split_id ?? null, split?.label ?? null, truncateToSecond(now)],
            );
            if (input.same_as_last) await copyLastExercises(conn, uuid, result.insertId, input.split_id!);
            return result.insertId;
        });
    } catch (error) {
        if (!isDuplicateEntry(error)) throw error;
        const [[running]] = await pool.query<RowDataPacket[]>(
            'SELECT workout_id FROM workouts WHERE user_uuid = UUID_TO_BIN(?) AND ended_at IS NULL AND deleted_at IS NULL',
            [uuid],
        );
        throw new RunningWorkoutError(running?.workout_id);
    }
    return (await getWorkout(uuid, workoutId, now))!;
}

/** Copies the exercises of the split's most recent other workout, in order, as empty cards. Gone variations are skipped. */
async function copyLastExercises(conn: PoolConnection, uuid: string, workoutId: number, splitId: number): Promise<void> {
    const [[last]] = await conn.query<RowDataPacket[]>(`
        SELECT workout_id FROM workouts
        WHERE user_uuid = UUID_TO_BIN(?) AND split_id = ? AND deleted_at IS NULL AND workout_id <> ?
        ORDER BY started_at DESC, workout_id DESC LIMIT 1
    `, [uuid, splitId, workoutId]);
    if (!last) return;
    const [rows] = await conn.query<RowDataPacket[]>(`
        SELECT variation_id FROM workout_exercises
        WHERE workout_id = ? AND deleted_at IS NULL AND variation_id IS NOT NULL
        ORDER BY position, workout_exercise_id
    `, [last.workout_id]);
    let position = 0;
    for (const row of rows) {
        const info = await findLiveVariation(conn, uuid, row.variation_id);
        if (info) await insertExercise(conn, workoutId, info, position++);
    }
}

/** Logs a finished workout on a past date: no timer, no active styling. */
export async function logPastWorkout(
    uuid: string,
    input: { date: string; start_time: string; duration_min: number; split_id?: number },
    now: Date = new Date(),
): Promise<WorkoutOut> {
    const [hours, minutes] = input.start_time.split(':').map(Number);
    const zone = await getUserTimeZone(uuid);
    const calendar = new Date(`${input.date}T00:00:00Z`);
    if (Number.isNaN(calendar.getTime()) || calendar.toISOString().slice(0, 10) !== input.date) {
        throw new ValidationError('Invalid value for date: must be a real calendar date', { date: 'must be a real calendar date' });
    }
    const startedAt = new Date(zonedInstant(input.date, hours, zone).getTime() + minutes * 60_000);
    if (startedAt.getTime() > now.getTime()) {
        throw new ValidationError('Invalid value for date: a past workout cannot start in the future', { date: 'a past workout cannot start in the future' });
    }
    const endedAt = new Date(startedAt.getTime() + Math.round(input.duration_min * 60_000));
    const workoutId = await withTransaction(async (conn) => {
        const split = input.split_id === undefined ? null : await ownedLiveSplit(conn, uuid, input.split_id);
        const [result] = await conn.query<ResultSetHeader>(`
            INSERT INTO workouts (user_uuid, split_id, split_label, started_at, ended_at, logged_past)
            VALUES (UUID_TO_BIN(?), ?, ?, ?, ?, 1)
        `, [uuid, input.split_id ?? null, split?.label ?? null, startedAt, endedAt]);
        return result.insertId;
    });
    return (await getWorkout(uuid, workoutId, now))!;
}

/** The date of the workout's latest live set, or null with none. */
async function lastSetDate(db: Db, workoutId: number): Promise<Date | null> {
    const [[row]] = await db.query<RowDataPacket[]>(`
        SELECT MAX(h.date) AS last_date FROM variation_history h
        JOIN workout_exercises we ON we.workout_exercise_id = h.workout_exercise_id
        WHERE h.workout_id = ? AND h.deleted_at IS NULL AND we.deleted_at IS NULL
    `, [workoutId]);
    return row?.last_date ?? null;
}

/** Finishes the running workout. Over three hours the response suggests the last set's time to confirm. */
export async function finishWorkout(
    uuid: string,
    workoutId: number,
    endedAtInput: Date | undefined,
    now: Date = new Date(),
): Promise<WorkoutOut & { confirm_duration?: { suggested_ended_at: Date } }> {
    const endedAt = endedAtInput ?? truncateToSecond(now);
    await withTransaction(async (conn) => {
        await autoFinishForgotten(conn, uuid, now);
        const workout = await lockWorkout(conn, uuid, workoutId);
        if (workout.ended_at) throw new ConflictError('Workout is already finished');
        if (endedAt.getTime() < workout.started_at.getTime()) {
            throw new ValidationError('Invalid value for ended_at: must not be before the workout started', { ended_at: 'must not be before the workout started' });
        }
        await conn.query('UPDATE workouts SET ended_at = ? WHERE workout_id = ?', [endedAt, workoutId]);
    });
    const full = (await getWorkout(uuid, workoutId, now))!;
    const ranMs = endedAt.getTime() - full.started_at.getTime();
    if (ranMs <= CONFIRM_DURATION_HOURS * HOUR_MS) return full;
    return { ...full, confirm_duration: { suggested_ended_at: (await lastSetDate(pool, workoutId)) ?? endedAt } };
}

export type WorkoutPatch = {
    started_at?: Date;
    duration_min?: number;
    ended_at?: Date;
    note?: string | null;
    split_id?: number | null;
    dismiss_auto_finish?: boolean;
};

/** Edits a workout's start, end or duration, note and split. Past workouts stay fully editable. */
export async function updateWorkout(uuid: string, workoutId: number, patch: WorkoutPatch, now: Date = new Date()): Promise<WorkoutOut> {
    if (patch.duration_min !== undefined && patch.ended_at !== undefined) {
        throw new ValidationError('Provide either duration_min or ended_at', { duration_min: 'provide either duration_min or ended_at' });
    }
    await withTransaction(async (conn) => {
        await autoFinishForgotten(conn, uuid, now);
        const workout = await lockWorkout(conn, uuid, workoutId);
        const sets: string[] = [];
        const params: unknown[] = [];
        const startedAt: Date = patch.started_at ?? workout.started_at;
        let endedAt: Date | null = workout.ended_at;

        if (patch.duration_min !== undefined || patch.ended_at !== undefined) {
            if (!workout.ended_at) {
                throw new ConflictError('A running workout has no end time yet; finish it first');
            }
            endedAt = patch.ended_at ?? new Date(startedAt.getTime() + Math.round(patch.duration_min! * 60_000));
        }
        if (patch.started_at) {
            sets.push('started_at = ?');
            params.push(patch.started_at);
        }
        if (endedAt) {
            if (endedAt.getTime() < startedAt.getTime()) {
                throw new ValidationError('Invalid value for ended_at: must not be before the workout started', { ended_at: 'must not be before the workout started' });
            }
            if (patch.duration_min !== undefined || patch.ended_at !== undefined || patch.started_at) {
                sets.push('ended_at = ?');
                params.push(endedAt);
            }
        }
        if (patch.note !== undefined) {
            sets.push('note = ?');
            params.push(patch.note);
        }
        if (patch.split_id !== undefined) {
            const split = patch.split_id === null ? null : await ownedLiveSplit(conn, uuid, patch.split_id);
            sets.push('split_id = ?', 'split_label = ?');
            params.push(patch.split_id, split?.label ?? null);
        }
        if (patch.dismiss_auto_finish) sets.push('auto_finish_dismissed = 1');
        if (sets.length > 0) {
            await conn.query(`UPDATE workouts SET ${sets.join(', ')} WHERE workout_id = ?`, [...params, workoutId]);
        }
    });
    return (await getWorkout(uuid, workoutId, now))!;
}

/** Variations that have a live set in the workout, so their records can be recalculated. */
async function workoutVariationIds(conn: PoolConnection, workoutId: number): Promise<number[]> {
    const [rows] = await conn.query<RowDataPacket[]>(
        'SELECT DISTINCT variation_id FROM variation_history WHERE workout_id = ? AND variation_id IS NOT NULL',
        [workoutId],
    );
    return rows.map(r => r.variation_id as number);
}

/** Soft-deletes a workout with its sets; reports how many sets and PRs went with it. */
export async function deleteWorkout(uuid: string, workoutId: number): Promise<{ id: number; set_count: number; pr_count: number }> {
    return withTransaction(async (conn) => {
        await lockWorkout(conn, uuid, workoutId);
        const summary = (await loadSummary(conn, uuid, workoutId))!;
        await conn.query('UPDATE workouts SET deleted_at = NOW() WHERE workout_id = ?', [workoutId]);
        await recalculateRecords(conn, await workoutVariationIds(conn, workoutId));
        return { id: workoutId, set_count: summary.set_count, pr_count: summary.pr_count };
    });
}

/** Restores a deleted workout. A workout that was running cannot come back while another one runs. */
export async function restoreWorkout(uuid: string, workoutId: number, now: Date = new Date()): Promise<WorkoutOut> {
    try {
        await withTransaction(async (conn) => {
            const [[row]] = await conn.query<RowDataPacket[]>(
                'SELECT workout_id FROM workouts WHERE workout_id = ? AND user_uuid = UUID_TO_BIN(?) AND deleted_at IS NOT NULL FOR UPDATE',
                [workoutId, uuid],
            );
            if (!row) throw new NotFoundError(`No deleted workout with id ${workoutId}`);
            await conn.query('UPDATE workouts SET deleted_at = NULL WHERE workout_id = ?', [workoutId]);
            await recalculateRecords(conn, await workoutVariationIds(conn, workoutId));
        });
    } catch (error) {
        if (isDuplicateEntry(error)) throw new ConflictError('Another workout is already running');
        throw error;
    }
    return (await getWorkout(uuid, workoutId, now))!;
}
