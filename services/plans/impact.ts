// What a delete destroys, for the confirmation text. Another user's item is a 404.
import { RowDataPacket } from 'mysql2';
import pool from '../../database';
import { activePoint } from '../workouts/records';
import { NotFoundError } from '../workouts/errors';
import type { DeleteImpact, DELETE_IMPACT_ENTITIES } from '../../shared/plans';

type Entity = typeof DELETE_IMPACT_ENTITIES[number];

const NONE: DeleteImpact = { exercises: 0, variations: 0, history_points: 0, sets: 0, prs: 0 };

const BOARD = {
    section: 's.section_id',
    movement: 'm.movement_id',
    variation: 'v.variation_id',
} as const;

const OWNS: Record<Entity, string> = {
    section: 'SELECT 1 FROM sections WHERE section_id = ? AND user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL',
    movement: `SELECT 1 FROM movements m JOIN sections s ON s.section_id = m.section_id
        WHERE m.movement_id = ? AND s.user_uuid = UUID_TO_BIN(?) AND m.deleted_at IS NULL AND s.deleted_at IS NULL`,
    variation: `SELECT 1 FROM variations v JOIN movements m ON m.movement_id = v.movement_id JOIN sections s ON s.section_id = m.section_id
        WHERE v.variation_id = ? AND s.user_uuid = UUID_TO_BIN(?) AND v.deleted_at IS NULL AND m.deleted_at IS NULL AND s.deleted_at IS NULL`,
    split: 'SELECT 1 FROM splits WHERE split_id = ? AND user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL',
    workout: 'SELECT 1 FROM workouts WHERE workout_id = ? AND user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL',
    workout_exercise: `SELECT 1 FROM workout_exercises we JOIN workouts w ON w.workout_id = we.workout_id
        WHERE we.workout_exercise_id = ? AND w.user_uuid = UUID_TO_BIN(?) AND we.deleted_at IS NULL AND w.deleted_at IS NULL`,
};

async function counts(sql: string, id: number): Promise<Partial<DeleteImpact>> {
    const [[row]] = await pool.query<RowDataPacket[]>(sql, [id]);
    return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, Number(v ?? 0)]));
}

export async function deleteImpact(uuid: string, entity: Entity, id: number): Promise<DeleteImpact> {
    const [owned] = await pool.query<RowDataPacket[]>(OWNS[entity], [id, uuid]);
    if (owned.length === 0) throw new NotFoundError(`${entity} with id ${id} not found`);
    if (entity === 'split') return { ...NONE };
    const { joins, where } = activePoint('h');
    if (entity === 'workout' || entity === 'workout_exercise') {
        const column = entity === 'workout' ? 'we.workout_id' : 'we.workout_exercise_id';
        return { ...NONE, ...await counts(`
            SELECT COUNT(DISTINCT we.workout_exercise_id) AS exercises, COUNT(h.history_id) AS sets, SUM(h.was_pr) AS prs
            FROM workout_exercises we
            LEFT JOIN variation_history h ON h.workout_exercise_id = we.workout_exercise_id AND h.deleted_at IS NULL
            WHERE ${column} = ? AND we.deleted_at IS NULL
        `, id) };
    }
    const scope = `FROM sections s
        JOIN movements m ON m.section_id = s.section_id AND m.deleted_at IS NULL
        JOIN variations v ON v.movement_id = m.movement_id AND v.deleted_at IS NULL`;
    const tree = await counts(`SELECT COUNT(DISTINCT m.movement_id) AS exercises, COUNT(*) AS variations ${scope} WHERE ${BOARD[entity]} = ?`, id);
    const history = await counts(`
        SELECT COUNT(*) AS history_points, SUM(h.workout_id IS NOT NULL) AS sets, SUM(h.was_pr) AS prs ${scope}
        JOIN variation_history h ON h.variation_id = v.variation_id ${joins}
        WHERE ${BOARD[entity]} = ? AND ${where}
    `, id);
    // A variation delete leaves its exercise in place.
    return { ...NONE, ...tree, ...history, ...(entity === 'variation' ? { exercises: 0 } : {}) };
}
