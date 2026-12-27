// The variation view: history points (manual points and workout sets in one list), record resets and
// chart data. A point from a workout is that workout's set; editing it here edits the same row.
import { ResultSetHeader, RowDataPacket } from 'mysql2';
import pool from '../../database';
import withTransaction from '../../utils/withTransaction';
import { ValidationError } from '../../utils/validate';
import { compareRecord, type MeasureType, type RecordPoint } from '../../shared/pure/recordRule';
import { estimate1RM } from '../../shared/pure/oneRepMax';
import { fromStoredLb, type WeightUnit } from '../../shared/pure/units';
import { getUnitSettings } from '../units';
import { getUserTimeZone, localNowIn } from '../time/userToday';
import { zonedInstant } from '../time/zoned';
import { NotFoundError } from './errors';
import { activePoint, afterReset, ensureBaselinePoint, insertReset, recalculateRecord, type ResetReason } from './records';
import { EMPTY, editPoint, lockPoint, mergeInput, setPointDeleted, validateSetValues, type SetInput } from './sets';
import { toBest, type RecordOut } from './sessions';
import { ownsVariation } from './variations';

export type PointView = {
    history_id: number;
    date: Date;
    weight: number | null;
    reps: number | null;
    duration_s: number | null;
    distance_m: number | null;
    note: string | null;
    measure_type: MeasureType;
    was_pr: boolean;
    before_reset: boolean;
    source: { workout_id: number; started_at: Date; split_label: string | null } | null;
};

export type ResetOut = { reset_id: number; reset_at: Date; reason: ResetReason };

export type PointInput = SetInput & { date?: string };

const num = (n: unknown): number | null => (n == null ? null : Number(n));
const lift = (lb: unknown, unit: WeightUnit): number | null => (lb == null ? null : fromStoredLb(Number(lb), unit));

function toPointView(row: RowDataPacket, unit: WeightUnit): PointView {
    return {
        history_id: row.history_id,
        date: row.date,
        weight: lift(row.weight, unit),
        reps: num(row.reps),
        duration_s: num(row.duration_s),
        distance_m: num(row.distance_m),
        note: row.note ?? null,
        measure_type: row.measure_type,
        was_pr: !!row.was_pr,
        before_reset: !row.counts,
        source: row.workout_id == null ? null : { workout_id: row.workout_id, started_at: row.started_at, split_label: row.split_label ?? null },
    };
}

/**
 * The instant a manual point is dated. A date that is the user's today means now (so it sorts after a
 * reset placed earlier today); any other day is that day at noon in the user's zone. Future days fail.
 */
export function pointDate(timeZone: string | null, date: string | undefined, now: Date = new Date()): Date {
    const today = localNowIn(timeZone, now).date;
    if (date === undefined || date === today) return new Date(Math.floor(now.getTime() / 1000) * 1000);
    if (date > today) throw new ValidationError('Invalid value for date: must not be in the future', { date: 'must not be in the future' });
    return zonedInstant(date, 12, timeZone);
}

async function lockVariation(conn: import('mysql2/promise').PoolConnection, uuid: string, variationId: number): Promise<RowDataPacket> {
    if (!(await ownsVariation(uuid, String(variationId)))) throw new NotFoundError(`Variation with id ${variationId} not found`);
    const [[row]] = await conn.query<RowDataPacket[]>('SELECT variation_id, measure_type FROM variations WHERE variation_id = ? FOR UPDATE', [variationId]);
    if (!row) throw new NotFoundError(`Variation with id ${variationId} not found`);
    return row;
}

async function loadRecord(variationId: number | null, unit: WeightUnit): Promise<RecordOut | null> {
    if (variationId == null) return null;
    const [[row]] = await pool.query<RowDataPacket[]>(`
        SELECT measure_type AS variation_measure_type, weight AS record_weight, reps AS record_reps,
            record_duration_s, record_distance_m, record_history_id, date AS record_date
        FROM variations WHERE variation_id = ? AND deleted_at IS NULL
    `, [variationId]);
    return row ? toBest(row, unit) : null;
}

async function loadResets(variationId: number): Promise<ResetOut[]> {
    const [rows] = await pool.query<RowDataPacket[]>(
        'SELECT reset_id, reset_at, reason FROM variation_record_resets WHERE variation_id = ? ORDER BY reset_at DESC, reset_id DESC',
        [variationId],
    );
    return rows as ResetOut[];
}

const POINT_COLUMNS = `h.history_id, h.date, h.weight, h.reps, h.duration_s, h.distance_m, h.note, h.measure_type, h.was_pr,
    h.workout_id, aw.started_at, aw.split_label`;

/** The variation view: details, the record, est. 1RM, resets and every point, newest first. Null when not owned. */
export async function getVariationHistory(uuid: string, variationId: number) {
    if (!(await ownsVariation(uuid, String(variationId)))) return null;
    const { liftUnit: unit } = await getUnitSettings(uuid);
    const [[v]] = await pool.query<RowDataPacket[]>(`
        SELECT v.variation_id, v.label, v.notes, v.measure_type, m.label AS movement_label, s.label AS section_label
        FROM variations v JOIN movements m ON m.movement_id = v.movement_id JOIN sections s ON s.section_id = m.section_id
        WHERE v.variation_id = ?
    `, [variationId]);
    const active = activePoint('h');
    const reset = afterReset('h');
    const [rows] = await pool.query<RowDataPacket[]>(`
        SELECT ${POINT_COLUMNS}, (${reset.where}) AS counts
        FROM variation_history h ${active.joins} ${reset.join}
        WHERE h.variation_id = ? AND ${active.where}
        ORDER BY h.date DESC, h.history_id DESC
    `, [variationId]);
    const points = rows.map(r => toPointView(r, unit));
    const est1rm = v.measure_type !== 'weight_reps' ? null : points
        .filter(p => !p.before_reset && p.measure_type === 'weight_reps')
        .reduce<number | null>((best, p) => {
            const e = estimate1RM(p.weight, p.reps);
            return e != null && (best == null || e > best) ? e : best;
        }, null);
    return {
        unit,
        variation: { id: v.variation_id as number, name: v.label as string, movement: v.movement_label as string, section: v.section_label as string, measure_type: v.measure_type as MeasureType, note: (v.notes ?? null) as string | null },
        record: await loadRecord(variationId, unit),
        est_1rm: est1rm,
        resets: await loadResets(variationId),
        points,
    };
}

async function loadPoint(uuid: string, pointId: number, unit: WeightUnit) {
    const reset = afterReset('h');
    const [[row]] = await pool.query<RowDataPacket[]>(`
        SELECT ${POINT_COLUMNS}, h.variation_id, (${reset.where}) AS counts
        FROM variation_history h LEFT JOIN workouts aw ON aw.workout_id = h.workout_id ${reset.join}
        WHERE h.history_id = ?
    `, [pointId]);
    return { point: toPointView(row, unit), record: await loadRecord(row.variation_id, unit), unit };
}

/** "Record set": a manual point dated `date` (the user's local day, default today), validated by the variation's type. */
export async function createPoint(uuid: string, variationId: number, input: PointInput, now: Date = new Date()) {
    const { liftUnit } = await getUnitSettings(uuid);
    const timeZone = await getUserTimeZone(uuid);
    const id = await withTransaction(async (conn) => {
        const v = await lockVariation(conn, uuid, variationId);
        const type = v.measure_type as MeasureType;
        const values = validateSetValues(type, mergeInput(EMPTY, input, liftUnit));
        const date = pointDate(timeZone, input.date, now);
        await ensureBaselinePoint(conn, variationId, type);
        const [result] = await conn.query<ResultSetHeader>(`
            INSERT INTO variation_history (variation_id, measure_type, weight, reps, duration_s, distance_m, note, date)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `, [variationId, type, values.weight, values.reps, values.duration_s, values.distance_m, input.note ?? null, date]);
        await recalculateRecord(conn, variationId);
        return result.insertId;
    });
    return loadPoint(uuid, id, liftUnit);
}

/** Edits any point; a workout's set is the same row its card edits. Only manual points take a new date. */
export async function updatePoint(uuid: string, pointId: number, input: PointInput) {
    const { liftUnit } = await getUnitSettings(uuid);
    const timeZone = await getUserTimeZone(uuid);
    await withTransaction(async (conn) => {
        const row = await lockPoint(conn, uuid, pointId, false, true);
        let date: Date | undefined;
        if (input.date !== undefined) {
            if (row.workout_id != null) throw new ValidationError('Invalid value for date: edit the date on the workout', { date: 'is edited on the workout' });
            if (localNowIn(timeZone, row.date).date !== input.date) date = pointDate(timeZone, input.date);
        }
        await editPoint(conn, row, input, liftUnit, date);
    });
    return loadPoint(uuid, pointId, liftUnit);
}

export async function deletePoint(uuid: string, pointId: number) {
    const { liftUnit } = await getUnitSettings(uuid);
    await withTransaction(async (conn) => setPointDeleted(conn, await lockPoint(conn, uuid, pointId, false, true), true));
    return loadPoint(uuid, pointId, liftUnit);
}

export async function restorePoint(uuid: string, pointId: number) {
    const { liftUnit } = await getUnitSettings(uuid);
    await withTransaction(async (conn) => setPointDeleted(conn, await lockPoint(conn, uuid, pointId, true, true), false));
    return loadPoint(uuid, pointId, liftUnit);
}

/** Places a manual reset marker at now; the record starts over. */
export async function resetRecord(uuid: string, variationId: number, now: Date = new Date()) {
    const { liftUnit } = await getUnitSettings(uuid);
    const resetId = await withTransaction(async (conn) => {
        await lockVariation(conn, uuid, variationId);
        const id = await insertReset(conn, variationId, 'manual', now);
        await recalculateRecord(conn, variationId);
        return id;
    });
    const [[reset]] = await pool.query<RowDataPacket[]>('SELECT reset_id, reset_at, reason FROM variation_record_resets WHERE reset_id = ?', [resetId]);
    return { reset: reset as ResetOut, record: await loadRecord(variationId, liftUnit) };
}

/** Undoes a reset by deleting its marker; the record counts the points it had cut off. */
export async function undoReset(uuid: string, variationId: number, resetId: number) {
    const { liftUnit } = await getUnitSettings(uuid);
    await withTransaction(async (conn) => {
        await lockVariation(conn, uuid, variationId);
        const [result] = await conn.query<ResultSetHeader>(
            'DELETE FROM variation_record_resets WHERE reset_id = ? AND variation_id = ?',
            [resetId, variationId],
        );
        if (result.affectedRows === 0) throw new NotFoundError(`Reset with id ${resetId} not found`);
        await recalculateRecord(conn, variationId);
    });
    return { reset_id: resetId, record: await loadRecord(variationId, liftUnit) };
}

type ChartPoint = Omit<PointView, 'source' | 'note' | 'measure_type'> & { est_1rm: number | null };

/**
 * Chart data for the variation's current measure type, oldest first, points before the latest reset
 * flagged. One point per local day (the best by the record rule, the earliest of equals) unless `allSets`.
 */
export async function getChart(uuid: string, variationId: number, allSets: boolean) {
    if (!(await ownsVariation(uuid, String(variationId)))) return null;
    const { liftUnit: unit } = await getUnitSettings(uuid);
    const timeZone = await getUserTimeZone(uuid);
    const [[v]] = await pool.query<RowDataPacket[]>('SELECT measure_type FROM variations WHERE variation_id = ?', [variationId]);
    const type = v.measure_type as MeasureType;
    const active = activePoint('h');
    const reset = afterReset('h');
    const [rows] = await pool.query<RowDataPacket[]>(`
        SELECT ${POINT_COLUMNS}, (${reset.where}) AS counts
        FROM variation_history h ${active.joins} ${reset.join}
        WHERE h.variation_id = ? AND h.measure_type = ? AND ${active.where}
        ORDER BY h.date, h.history_id
    `, [variationId, type]);

    let chosen = rows;
    if (!allSets) {
        const byDay = new Map<string, RowDataPacket>();
        for (const row of rows) {
            const day = localNowIn(timeZone, row.date).date;
            const best = byDay.get(day);
            if (!best || compareRecord(type, row as RecordPoint, best as RecordPoint) > 0) byDay.set(day, row);
        }
        chosen = [...byDay.values()].sort((a, b) => a.date.getTime() - b.date.getTime() || a.history_id - b.history_id);
    }
    const points: ChartPoint[] = chosen.map((row) => {
        const { source: _s, note: _n, measure_type: _t, ...p } = toPointView(row, unit);
        return { ...p, est_1rm: type === 'weight_reps' ? estimate1RM(p.weight, p.reps) : null };
    });
    return { unit, measure_type: type, resets: await loadResets(variationId), points };
}
