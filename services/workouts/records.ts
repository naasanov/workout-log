// A variation's record is its best active point under shared/pure/recordRule.ts, cached on the
// variation row. Every write that adds, edits, deletes or restores a point recalculates in-transaction.
import { ResultSetHeader, RowDataPacket } from 'mysql2';
import type { PoolConnection } from 'mysql2/promise';
import { bestPoint, markPRs, type MeasureType } from '../../shared/pure/recordRule';

export type PointRow = {
    history_id: number;
    weight: number | null;
    reps: number | null;
    duration_s: number | null;
    distance_m: number | null;
    date: Date;
};

/** Joins and condition for the points that count: not deleted, nor in a deleted workout or exercise. */
export function activePoint(h = 'h'): { joins: string; where: string } {
    return {
        joins: `LEFT JOIN workouts aw ON aw.workout_id = ${h}.workout_id
                LEFT JOIN workout_exercises awe ON awe.workout_exercise_id = ${h}.workout_exercise_id`,
        where: `${h}.deleted_at IS NULL AND (${h}.workout_id IS NULL OR aw.deleted_at IS NULL)
                AND (${h}.workout_exercise_id IS NULL OR awe.deleted_at IS NULL)`,
    };
}

/**
 * Joins and condition for points after the variation's latest record reset. A point counts when it is
 * dated after the reset, or in the reset's own second and created after the marker.
 */
export function afterReset(h = 'h'): { join: string; where: string } {
    return {
        join: `LEFT JOIN variation_record_resets lr ON lr.reset_id = (
                SELECT r2.reset_id FROM variation_record_resets r2 WHERE r2.variation_id = ${h}.variation_id
                ORDER BY r2.reset_at DESC, r2.reset_id DESC LIMIT 1)`,
        where: `(lr.reset_id IS NULL OR ${h}.date > lr.reset_at OR (${h}.date >= lr.reset_at AND ${h}.history_id > lr.after_history_id))`,
    };
}

export type ResetReason = 'manual' | 'type_change';

/** Places a reset marker at now (to the second) for a variation. Callers recalculate afterwards. */
export async function insertReset(conn: PoolConnection, variationId: number, reason: ResetReason, now: Date = new Date()): Promise<number> {
    const [[{ last }]] = await conn.query<RowDataPacket[]>(
        'SELECT COALESCE(MAX(history_id), 0) AS last FROM variation_history',
    );
    const at = new Date(Math.floor(now.getTime() / 1000) * 1000);
    const [result] = await conn.query<ResultSetHeader>(
        'INSERT INTO variation_record_resets (variation_id, reset_at, reason, after_history_id) VALUES (?, ?, ?, ?)',
        [variationId, at, reason, last],
    );
    return result.insertId;
}

/**
 * Rewrites the cached record from the best active point of the current measure type (NULL when none)
 * and was_pr for that chain. Earlier-type, deleted and pre-reset points keep their flags.
 */
export async function recalculateRecord(conn: PoolConnection, variationId: number): Promise<void> {
    const [[variation]] = await conn.query<RowDataPacket[]>(
        'SELECT measure_type FROM variations WHERE variation_id = ? FOR UPDATE',
        [variationId],
    );
    if (!variation) return;
    const type = variation.measure_type as MeasureType;
    const { joins, where } = activePoint('h');
    const reset = afterReset('h');
    const [rows] = await conn.query<RowDataPacket[]>(`
        SELECT h.history_id, h.weight, h.reps, h.duration_s, h.distance_m, h.date, h.was_pr
        FROM variation_history h
        ${joins}
        ${reset.join}
        WHERE h.variation_id = ? AND h.measure_type = ? AND ${where} AND ${reset.where}
        ORDER BY h.date, h.history_id
    `, [variationId, type]);
    const points = rows as (PointRow & { was_pr: number })[];

    const flags = markPRs(type, points);
    const setPr = points.filter((p, i) => flags[i] && !p.was_pr).map(p => p.history_id);
    const clearPr = points.filter((p, i) => !flags[i] && p.was_pr).map(p => p.history_id);
    if (setPr.length > 0) await conn.query('UPDATE variation_history SET was_pr = 1 WHERE history_id IN (?)', [setPr]);
    if (clearPr.length > 0) await conn.query('UPDATE variation_history SET was_pr = 0 WHERE history_id IN (?)', [clearPr]);

    const best = bestPoint(type, points);
    if (!best) {
        await conn.query(`
            UPDATE variations
            SET weight = NULL, reps = 0, record_duration_s = NULL, record_distance_m = NULL, record_history_id = NULL
            WHERE variation_id = ?
        `, [variationId]);
        return;
    }
    await conn.query(`
        UPDATE variations
        SET weight = ?, reps = ?, date = ?, record_duration_s = ?, record_distance_m = ?, record_history_id = ?
        WHERE variation_id = ?
    `, [best.weight, best.reps ?? 0, best.date, best.duration_s, best.distance_m, best.history_id, variationId]);
}

/** Recalculates each distinct, non-null variation id once. */
export async function recalculateRecords(conn: PoolConnection, variationIds: Iterable<number | null>): Promise<void> {
    const unique = [...new Set([...variationIds].filter((id): id is number => id != null))].sort((a, b) => a - b);
    for (const id of unique) await recalculateRecord(conn, id);
}

/**
 * A variation created with a starting weight has a record but no point behind it. Before its first
 * set, that record becomes a manual point, so the set can neither erase it nor be its baseline.
 */
export async function ensureBaselinePoint(conn: PoolConnection, variationId: number, setType: MeasureType): Promise<void> {
    const [[v]] = await conn.query<RowDataPacket[]>(
        'SELECT measure_type, weight, reps, date FROM variations WHERE variation_id = ? FOR UPDATE',
        [variationId],
    );
    if (!v || v.measure_type !== 'weight_reps' || setType !== 'weight_reps') return;
    if (v.weight == null || (v.weight === 0 && v.reps === 0)) return;
    const { joins, where } = activePoint('h');
    const [[existing]] = await conn.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS n FROM variation_history h ${joins} WHERE h.variation_id = ? AND h.measure_type = 'weight_reps' AND ${where}`,
        [variationId],
    );
    if (Number(existing.n) > 0) return;
    await conn.query(
        "INSERT INTO variation_history (variation_id, weight, reps, date, measure_type) VALUES (?, ?, ?, ?, 'weight_reps')",
        [variationId, v.weight, v.reps, v.date],
    );
}
