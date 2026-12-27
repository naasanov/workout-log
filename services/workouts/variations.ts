// Variations data access -- the single place that touches the `variations`
// and `variation_history` tables. Called by routes/variations.ts and
// (later) directly by the AI agent feature, which needs exercise history
// over a date window for context.
// Variations are owned transitively: variation -> movement -> section ->
// user. Every lookup here confirms that chain via a join.
import { ResultSetHeader, RowDataPacket } from 'mysql2';
import type { PoolConnection } from 'mysql2/promise';
import { parseISO } from 'date-fns';
import pool from '../../database';
import withTransaction from '../../utils/withTransaction';
import { makeRoomAt } from './restore';
import { activePoint, insertReset, recalculateRecord } from './records';
import type { MeasureType } from '../../shared/pure/recordRule';

export type VariationSummary = {
    id: number;
    label: string;
    weight: number | null;
    reps: number;
    date: Date | string;
    notes: string | null;
};
export type VariationBatchRow = VariationSummary & { movement_id: number };
export type HistoryEntry = { weight: number | null; reps: number; date: Date | string };
export type DetailedHistoryEntry = HistoryEntry & {
    history_id: number;
    measure_type: MeasureType;
    duration_s: number | null;
    distance_m: number | null;
    note: string | null;
    was_pr: boolean;
};

/** True if variationId is owned (via its movement/section chain) by uuid. */
export async function ownsVariation(uuid: string, variationId: string): Promise<boolean> {
    const [rows] = await pool.query<RowDataPacket[]>(`
        SELECT 1 FROM variations v
        JOIN movements m ON m.movement_id = v.movement_id
        JOIN sections s ON s.section_id = m.section_id
        WHERE v.variation_id = ? AND s.user_uuid = UUID_TO_BIN(?)
            AND v.deleted_at IS NULL AND m.deleted_at IS NULL AND s.deleted_at IS NULL
    `, [variationId, uuid]);
    return rows.length > 0;
}

/**
 * Insert a variation under movementId. weight/reps are always bound
 * positionally, so an omitted reps sends a literal SQL NULL (mysql2's
 * handling of a JS `undefined` bind param) which throws against the
 * NOT NULL column -- preserved intentionally; see tests/workouts.test.js.
 */
export async function createVariation(
    movementId: string,
    label: string,
    weight: number | undefined,
    reps: number | undefined,
    date: Date,
    measureType: MeasureType = 'weight_reps',
): Promise<number> {
    const [result] = await pool.query<ResultSetHeader>(`
        INSERT INTO variations (movement_id, label, weight, reps, date, position, measure_type)
        SELECT ?, ?, ?, ?, ?, COALESCE(MAX(position) + 1, 0), ?
        FROM variations
        WHERE movement_id = ?
    `, [movementId, label, weight, reps, date, measureType, movementId]);
    return result.insertId;
}

/** True only if every id in movementIds is owned by uuid (checked all-or-nothing). */
export async function allMovementsOwned(uuid: string, movementIds: string[]): Promise<boolean> {
    const [owned] = await pool.query<RowDataPacket[]>(`
        SELECT m.movement_id FROM movements m
        JOIN sections s ON s.section_id = m.section_id
        WHERE m.movement_id IN (?) AND s.user_uuid = UUID_TO_BIN(?)
            AND m.deleted_at IS NULL AND s.deleted_at IS NULL
    `, [movementIds, uuid]);
    return owned.length === movementIds.length;
}

/** Variations for a batch of movements, each row tagged with its movement_id. */
export async function listVariationsByMovementIds(movementIds: string[]): Promise<VariationBatchRow[]> {
    const [rows] = await pool.query<RowDataPacket[]>(`
        SELECT movement_id, variation_id as id, label, weight, reps, date, notes
        FROM variations
        WHERE movement_id IN (?) AND deleted_at IS NULL
        ORDER BY movement_id, position, variation_id
    `, [movementIds]);
    return rows as VariationBatchRow[];
}

/** All variations for a single movement. Callers must verify ownership (ownsMovement) first. */
export async function listVariationsForMovement(movementId: string): Promise<VariationSummary[]> {
    const [rows] = await pool.query<RowDataPacket[]>(`
        SELECT variation_id as id, label, weight, reps, date, notes
        FROM variations
        WHERE movement_id = ? AND deleted_at IS NULL
        ORDER BY position, variation_id
    `, [movementId]);
    return rows as VariationSummary[];
}

/** Single variation, scoped to uuid via its movement/section chain. Null if not found / not owned. */
export async function getVariationById(uuid: string, variationId: string): Promise<VariationSummary | null> {
    const [[data]] = await pool.query<RowDataPacket[]>(`
        SELECT v.variation_id as id, v.label, v.weight, v.reps, v.date, v.notes
        FROM variations v
        JOIN movements m ON m.movement_id = v.movement_id
        JOIN sections s ON s.section_id = m.section_id
        WHERE v.variation_id = ? AND s.user_uuid = UUID_TO_BIN(?)
            AND v.deleted_at IS NULL AND m.deleted_at IS NULL AND s.deleted_at IS NULL
    `, [variationId, uuid]);
    return (data as VariationSummary | undefined) ?? null;
}

// A bare 'YYYY-MM-DD' string, with no time component.
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Parse an ISO date/datetime string as an exact instant. A bare 'YYYY-MM-DD'
 * value is anchored to UTC midnight rather than date-fns's parseISO (which
 * treats a bare date as midnight in the SERVER's local time zone) -- a range
 * boundary parsed from an API query param shouldn't shift with wherever this
 * process happens to be deployed.
 */
function parseBound(value: string): Date {
    return DATE_ONLY_RE.test(value) ? new Date(`${value}T00:00:00.000Z`) : parseISO(value);
}

/**
 * variation_history for one variation, ordered oldest-first, optionally
 * bounded to a [from, to] window. When neither bound is given this is
 * identical to the unbounded query the route always used.
 *
 * Both bounds are inclusive. `from` needs no special handling: a bare date
 * parses to UTC midnight, already the earliest instant of that day, so a
 * plain `>=` is correct whether or not a time was given. `to` is different --
 * variation_history.date is a DATETIME, so a bare `to` date compared with a
 * plain `<=` would exclude later rows from that same UTC day. To keep
 * "to: '2024-01-15'" meaning "through the end of Jan 15 UTC", a date-only
 * `to` is bumped forward exactly one day and compared with `<` instead; a
 * `to` that already carries a time component is compared as an exact
 * inclusive cutoff with `<=`.
 */
export async function getHistory(variationId: string, from?: string, to?: string): Promise<HistoryEntry[]> {
    return (await getHistoryDetailed(variationId, from, to)).map(({ weight, reps, date }) => ({ weight, reps, date }));
}

/** Like getHistory, with every column of each point (type, duration, distance, note, PR flag). */
export async function getHistoryDetailed(variationId: string, from?: string, to?: string): Promise<DetailedHistoryEntry[]> {
    const { joins, where } = activePoint('h');
    const conditions = ['h.variation_id = ?', where];
    const params: unknown[] = [variationId];

    if (from) {
        conditions.push('h.date >= ?');
        params.push(parseBound(from));
    }
    if (to) {
        if (DATE_ONLY_RE.test(to)) {
            conditions.push('h.date < ?');
            params.push(new Date(parseBound(to).getTime() + ONE_DAY_MS));
        } else {
            conditions.push('h.date <= ?');
            params.push(parseBound(to));
        }
    }

    const [rows] = await pool.query<RowDataPacket[]>(`
        SELECT h.weight, h.reps, h.date, h.history_id, h.measure_type, h.duration_s, h.distance_m, h.note, h.was_pr
        FROM variation_history h
        ${joins}
        WHERE ${conditions.join(' AND ')}
        ORDER BY h.date ASC, h.history_id ASC
    `, params);
    return rows.map(r => ({ ...r, was_pr: !!r.was_pr })) as DetailedHistoryEntry[];
}

/** Apply a partial field update (SET ?) to a variation. Returns whether a row was affected. */
export async function updateVariationFields(variationId: string, fields: Record<string, unknown>): Promise<boolean> {
    const [result] = await pool.query<ResultSetHeader>(`
        UPDATE variations
        SET ?
        WHERE variation_id = ? AND deleted_at IS NULL
    `, [fields, variationId]);
    return result.affectedRows > 0;
}

/**
 * Soft-delete a live variation owned by uuid (the join enforces ownership); its history is kept.
 * Deleting an exercise's last live variation is allowed, unlike moving it away (moveVariation 409s).
 * Returns whether a row was affected.
 */
export async function deleteVariation(uuid: string, variationId: string): Promise<boolean> {
    const [result] = await pool.query<ResultSetHeader>(`
        UPDATE variations v
        JOIN movements m ON m.movement_id = v.movement_id
        JOIN sections s ON s.section_id = m.section_id
        SET v.deleted_at = NOW()
        WHERE v.variation_id = ? AND s.user_uuid = UUID_TO_BIN(?)
            AND v.deleted_at IS NULL AND m.deleted_at IS NULL AND s.deleted_at IS NULL
    `, [variationId, uuid]);
    return result.affectedRows > 0;
}

/** Restore a soft-deleted variation at its old position under a live exercise. Null if not found, not owned, not deleted or an ancestor is deleted. */
export async function restoreVariation(uuid: string, variationId: string): Promise<VariationSummary | null> {
    return withTransaction(async (conn) => {
        const [[row]] = await conn.query<RowDataPacket[]>(`
            SELECT v.variation_id AS id, v.label, v.weight, v.reps, v.date, v.notes, v.position, v.movement_id
            FROM variations v
            JOIN movements m ON m.movement_id = v.movement_id
            JOIN sections s ON s.section_id = m.section_id
            WHERE v.variation_id = ? AND s.user_uuid = UUID_TO_BIN(?)
                AND v.deleted_at IS NOT NULL AND m.deleted_at IS NULL AND s.deleted_at IS NULL
            FOR UPDATE
        `, [variationId, uuid]);
        if (!row) return null;
        await makeRoomAt(conn, { table: 'variations', where: 'movement_id = ?', param: row.movement_id as number }, row.position as number);
        await conn.query('UPDATE variations SET deleted_at = NULL WHERE variation_id = ?', [variationId]);
        const { position: _p, movement_id: _m, ...summary } = row;
        return summary as VariationSummary;
    });
}

/**
 * Records edited weight/reps as a manual point (a history row with no workout); unsent fields keep the
 * record's values. Nothing is written without a weight, or when the numbers equal the latest point.
 */
async function recordEditedNumbers(
    conn: PoolConnection,
    variationId: number,
    weight: number | undefined,
    reps: number | undefined,
    date: Date,
): Promise<void> {
    const [[current]] = await conn.query<RowDataPacket[]>(
        'SELECT weight, reps, date, measure_type FROM variations WHERE variation_id = ? FOR UPDATE',
        [variationId],
    );
    const type = current.measure_type as MeasureType;
    if (type !== 'weight_reps' && type !== 'bodyweight_reps') return;
    const newWeight = weight ?? current.weight;
    const newReps = reps ?? current.reps ?? 0;
    // A history point needs a weight to be plottable.
    if (newWeight == null) return;

    const { joins, where } = activePoint('h');
    const [latestRows] = await conn.query<RowDataPacket[]>(`
        SELECT h.weight, h.reps FROM variation_history h ${joins}
        WHERE h.variation_id = ? AND ${where}
        ORDER BY h.date DESC, h.history_id DESC
        LIMIT 1
    `, [variationId]);
    const latest = latestRows[0];
    // Legacy rows predate reps tracking and have reps NULL, the same "no reps" as 0.
    if (latest && latest.weight === newWeight && (latest.reps ?? 0) === newReps) return;

    await conn.query(
        'INSERT INTO variation_history (variation_id, weight, reps, date, measure_type) VALUES (?, ?, ?, ?, ?)',
        [variationId, newWeight, newReps, date, type],
    );
}

/**
 * The one variation-edit path for the app and the public API. New weight/reps become a manual point
 * (the variation's numbers cache the record, so they are never written directly) and a measure type
 * change recalculates. `date` dates that point. False when not found or not owned.
 */
export async function updateVariation(uuid: string, variationId: string, fields: Record<string, unknown>): Promise<boolean> {
    if (!(await ownsVariation(uuid, variationId))) return false;
    const { weight, reps, date, ...columns } = fields;
    const id = Number(variationId);
    return withTransaction(async (conn) => {
        if (typeof columns.measure_type === 'string') {
            const [[current]] = await conn.query<RowDataPacket[]>('SELECT measure_type FROM variations WHERE variation_id = ? FOR UPDATE', [id]);
            if (current && current.measure_type === columns.measure_type) delete columns.measure_type;
            else if (current) await insertReset(conn, id, 'type_change');
        }
        if (Object.keys(columns).length > 0) {
            await conn.query('UPDATE variations SET ? WHERE variation_id = ? AND deleted_at IS NULL', [columns, id]);
        }
        if (weight !== undefined || reps !== undefined) {
            await recordEditedNumbers(conn, id, weight as number | undefined, reps as number | undefined, (date as Date | undefined) ?? new Date(Math.floor(Date.now() / 1000) * 1000));
        }
        if (weight !== undefined || reps !== undefined || 'measure_type' in columns) {
            await recalculateRecord(conn, id);
        }
        return true;
    });
}
