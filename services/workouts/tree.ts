// The whole sections -> movements -> variations tree for one user in a single
// query, so the agent can match reported lifts against every existing record
// without one list call per section and per exercise.
import { RowDataPacket } from 'mysql2';
import pool from '../../database';
import { estimate1RM } from '../../shared/pure/oneRepMax';
import type { MeasureType } from '../../shared/pure/recordRule';
import { getUserTimeZone, localNowIn } from '../time/userToday';
import { shiftDateString } from '../time/zoned';
import { activePoint, afterReset } from './records';

export type TreeRecord = {
    weight: number | null;
    reps: number | null;
    duration_s: number | null;
    distance_m: number | null;
    date: Date | string;
};
// Weights are pounds, like the rest of the variations API.
export type TreeVariation = {
    id: number;
    label: string;
    weight: number | null;
    reps: number;
    date: Date | string;
    measure_type: MeasureType;
    record: TreeRecord | null;
    est_1rm: number | null;
    has_note: boolean;
    record_is_new: boolean;
};
export type TreeMovement = { id: number; label: string; variations: TreeVariation[] };
export type TreeSection = { id: number; label: string; movements: TreeMovement[] };

/** Every section owned by uuid with its exercises and their variations, in display order. */
export async function getWorkoutTree(uuid: string): Promise<TreeSection[]> {
    const [rows] = await pool.query<RowDataPacket[]>(`
        SELECT
            s.section_id, s.label AS section_label,
            m.movement_id, m.label AS movement_label,
            v.variation_id, v.label AS variation_label, v.weight, v.reps, v.date,
            v.measure_type, v.record_duration_s, v.record_distance_m, v.record_history_id, (v.notes IS NOT NULL AND v.notes <> '') AS has_note
        FROM sections s
        LEFT JOIN movements m ON m.section_id = s.section_id AND m.deleted_at IS NULL
        LEFT JOIN variations v ON v.movement_id = m.movement_id AND v.deleted_at IS NULL
        WHERE s.user_uuid = UUID_TO_BIN(?) AND s.deleted_at IS NULL
        ORDER BY s.position, s.section_id, m.position, m.movement_id, v.position, v.variation_id
    `, [uuid]);

    // Best Epley estimate per weight x reps variation across the points after its latest reset.
    const active = activePoint('h');
    const reset = afterReset('h');
    const [pointRows] = await pool.query<RowDataPacket[]>(`
        SELECT DISTINCT h.variation_id, h.weight, h.reps
        FROM variation_history h
        JOIN variations v ON v.variation_id = h.variation_id AND v.measure_type = 'weight_reps' AND v.deleted_at IS NULL
        JOIN movements m ON m.movement_id = v.movement_id AND m.deleted_at IS NULL
        JOIN sections s ON s.section_id = m.section_id AND s.deleted_at IS NULL AND s.user_uuid = UUID_TO_BIN(?)
        ${active.joins} ${reset.join}
        WHERE h.measure_type = 'weight_reps' AND ${active.where} AND ${reset.where}
    `, [uuid]);
    const est = new Map<number, number>();
    for (const p of pointRows) {
        const e = estimate1RM(p.weight == null ? null : Number(p.weight), p.reps == null ? null : Number(p.reps));
        if (e != null && e > (est.get(p.variation_id) ?? -Infinity)) est.set(p.variation_id, e);
    }
    const timeZone = await getUserTimeZone(uuid);
    const newFrom = shiftDateString(localNowIn(timeZone).date, -6);

    const sections = new Map<number, TreeSection>();
    const movements = new Map<number, TreeMovement>();
    for (const row of rows) {
        let section = sections.get(row.section_id);
        if (!section) {
            section = { id: row.section_id, label: row.section_label, movements: [] };
            sections.set(row.section_id, section);
        }
        if (row.movement_id === null) continue;
        let movement = movements.get(row.movement_id);
        if (!movement) {
            movement = { id: row.movement_id, label: row.movement_label, variations: [] };
            movements.set(row.movement_id, movement);
            section.movements.push(movement);
        }
        if (row.variation_id === null) continue;
        const hasRecord = row.record_history_id != null;
        movement.variations.push({
            id: row.variation_id,
            label: row.variation_label,
            weight: row.weight,
            reps: row.reps,
            date: row.date,
            measure_type: row.measure_type,
            record: hasRecord ? {
                weight: row.weight,
                reps: row.reps,
                duration_s: row.record_duration_s,
                distance_m: row.record_distance_m,
                date: row.date,
            } : null,
            est_1rm: row.measure_type === 'weight_reps' ? est.get(row.variation_id) ?? null : null,
            has_note: !!row.has_note,
            record_is_new: hasRecord && localNowIn(timeZone, new Date(row.date)).date >= newFrom,
        });
    }
    return [...sections.values()];
}
