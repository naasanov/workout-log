// Type-ahead search for adding an exercise to a workout: the user's live exercises (movements) with
// their variations. Exercises done before in the chosen split rank first, then by most recent use, then
// by name. An empty query lists the exercises most used in the split (or overall without a split).
import { RowDataPacket } from 'mysql2';
import pool from '../../database';
import type { MeasureType } from '../../shared/pure/recordRule';

export type SearchVariation = { id: number; label: string; measure_type: MeasureType };
export type SearchResult = {
    movement_id: number;
    label: string;
    section_label: string;
    variations: SearchVariation[];
    uses_in_split: number;
    last_used_at: Date | null;
};

const EMPTY_QUERY_LIMIT = 10;
const SEARCH_LIMIT = 50;

export async function searchExercises(uuid: string, query: string, splitId?: number): Promise<SearchResult[]> {
    const needle = query.trim().toLowerCase();
    const [rows] = await pool.query<RowDataPacket[]>(`
        SELECT m.movement_id, m.label AS movement_label, s.label AS section_label,
            v.variation_id, v.label AS variation_label, v.measure_type
        FROM movements m
        JOIN sections s ON s.section_id = m.section_id
        JOIN variations v ON v.movement_id = m.movement_id AND v.deleted_at IS NULL
        WHERE s.user_uuid = UUID_TO_BIN(?) AND s.deleted_at IS NULL AND m.deleted_at IS NULL
        ORDER BY s.position, s.section_id, m.position, m.movement_id, v.position, v.variation_id
    `, [uuid]);
    const [usage] = await pool.query<RowDataPacket[]>(`
        SELECT v.movement_id,
            COUNT(DISTINCT CASE WHEN w.split_id = ? THEN w.workout_id END) AS split_uses,
            COUNT(DISTINCT w.workout_id) AS uses,
            MAX(w.started_at) AS last_used
        FROM workout_exercises we
        JOIN workouts w ON w.workout_id = we.workout_id AND w.user_uuid = UUID_TO_BIN(?) AND w.deleted_at IS NULL
        JOIN variations v ON v.variation_id = we.variation_id
        WHERE we.deleted_at IS NULL
        GROUP BY v.movement_id
    `, [splitId ?? null, uuid]);
    const usageByMovement = new Map(usage.map(u => [u.movement_id as number, u]));

    const results = new Map<number, SearchResult & { movementMatches: boolean }>();
    for (const row of rows) {
        let entry = results.get(row.movement_id);
        if (!entry) {
            const u = usageByMovement.get(row.movement_id);
            entry = {
                movement_id: row.movement_id,
                label: row.movement_label,
                section_label: row.section_label,
                variations: [],
                uses_in_split: Number(u?.split_uses ?? 0),
                last_used_at: u?.last_used ?? null,
                movementMatches: needle === '' || String(row.movement_label).toLowerCase().includes(needle),
            };
            results.set(row.movement_id, entry);
        }
        const variationMatches = String(row.variation_label).toLowerCase().includes(needle);
        // A matching exercise name lists every variation; otherwise only the matching ones.
        if (entry.movementMatches || variationMatches) {
            entry.variations.push({ id: row.variation_id, label: row.variation_label, measure_type: row.measure_type });
        }
    }

    let list = [...results.values()].filter(r => r.variations.length > 0);
    const useCount = (r: SearchResult) => (splitId !== undefined ? r.uses_in_split : Number(usageByMovement.get(r.movement_id)?.uses ?? 0));
    if (needle === '') {
        list = list.filter(r => useCount(r) > 0);
    }
    const lastUsed = (r: SearchResult) => r.last_used_at?.getTime() ?? 0;
    list.sort((a, b) => {
        if (needle === '') return useCount(b) - useCount(a) || lastUsed(b) - lastUsed(a) || a.label.localeCompare(b.label);
        return (b.uses_in_split > 0 ? 1 : 0) - (a.uses_in_split > 0 ? 1 : 0)
            || lastUsed(b) - lastUsed(a)
            || a.label.localeCompare(b.label);
    });
    return list.slice(0, needle === '' ? EMPTY_QUERY_LIMIT : SEARCH_LIMIT)
        .map(({ movementMatches: _m, ...r }) => r);
}
