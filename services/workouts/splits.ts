// Splits: the flat, user-ordered list of workout day labels (push, pull, upper...). A split is only a
// label; workouts keep their own split_label snapshot, so deleting a split never changes past workouts.
import { ResultSetHeader, RowDataPacket } from 'mysql2';
import pool from '../../database';
import withTransaction from '../../utils/withTransaction';
import { ValidationError } from '../../utils/validate';
import { SPLIT_PRESETS } from '../../schemas/workoutSessions';
import { makeRoomAt } from './restore';

export type SplitOut = {
    id: number;
    label: string;
    position: number;
    last_workout: { workout_id: number; started_at: Date } | null;
};

const SELECT_SPLITS = `
    SELECT s.split_id AS id, s.label, s.position, w.workout_id AS last_workout_id, w.started_at AS last_started_at
    FROM splits s
    LEFT JOIN workouts w ON w.workout_id = (
        SELECT w2.workout_id FROM workouts w2
        WHERE w2.split_id = s.split_id AND w2.deleted_at IS NULL
        ORDER BY w2.started_at DESC, w2.workout_id DESC LIMIT 1
    )
`;

function toSplit(row: RowDataPacket): SplitOut {
    return {
        id: row.id,
        label: row.label,
        position: row.position,
        last_workout: row.last_workout_id == null ? null : { workout_id: row.last_workout_id, started_at: row.last_started_at },
    };
}

/** The user's live splits in display order, each with its most recent workout. */
export async function listSplits(uuid: string): Promise<SplitOut[]> {
    const [rows] = await pool.query<RowDataPacket[]>(
        `${SELECT_SPLITS} WHERE s.user_uuid = UUID_TO_BIN(?) AND s.deleted_at IS NULL ORDER BY s.position, s.split_id`,
        [uuid],
    );
    return rows.map(toSplit);
}

async function getSplit(uuid: string, splitId: number): Promise<SplitOut | null> {
    const [rows] = await pool.query<RowDataPacket[]>(
        `${SELECT_SPLITS} WHERE s.split_id = ? AND s.user_uuid = UUID_TO_BIN(?) AND s.deleted_at IS NULL`,
        [splitId, uuid],
    );
    return rows[0] ? toSplit(rows[0]) : null;
}

/** Appends splits with the given labels after the user's last live split. */
async function appendSplits(uuid: string, labels: readonly string[]): Promise<number[]> {
    return withTransaction(async (conn) => {
        const [[{ next }]] = await conn.query<RowDataPacket[]>(
            'SELECT COALESCE(MAX(position) + 1, 0) AS next FROM splits WHERE user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL FOR UPDATE',
            [uuid],
        );
        const ids: number[] = [];
        for (let i = 0; i < labels.length; i++) {
            const [result] = await conn.query<ResultSetHeader>(
                'INSERT INTO splits (user_uuid, label, position) VALUES (UUID_TO_BIN(?), ?, ?)',
                [uuid, labels[i], next + i],
            );
            ids.push(result.insertId);
        }
        return ids;
    });
}

export async function createSplit(uuid: string, label: string): Promise<SplitOut> {
    const [id] = await appendSplits(uuid, [label]);
    return (await getSplit(uuid, id))!;
}

/** Adds every day of a preset at the end of the list and returns the new splits. */
export async function addPresetSplits(uuid: string, preset: keyof typeof SPLIT_PRESETS): Promise<SplitOut[]> {
    const ids = await appendSplits(uuid, SPLIT_PRESETS[preset]);
    const all = await listSplits(uuid);
    return all.filter(s => ids.includes(s.id));
}

/** Renames a split, and the label snapshots of the workouts linked to it. Null if not the caller's. */
export async function renameSplit(uuid: string, splitId: number, label: string): Promise<SplitOut | null> {
    const renamed = await withTransaction(async (conn) => {
        const [result] = await conn.query<ResultSetHeader>(
            'UPDATE splits SET label = ? WHERE split_id = ? AND user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL',
            [label, splitId, uuid],
        );
        if (result.affectedRows === 0) return false;
        await conn.query('UPDATE workouts SET split_label = ? WHERE split_id = ?', [label, splitId]);
        return true;
    });
    return renamed ? getSplit(uuid, splitId) : null;
}

/** Persists the full order of the user's live splits. False if an id is not theirs. */
export async function reorderSplits(uuid: string, ids: number[]): Promise<boolean> {
    return withTransaction(async (conn) => {
        const [rows] = await conn.query<RowDataPacket[]>(
            'SELECT split_id AS id FROM splits WHERE user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL ORDER BY position, split_id FOR UPDATE',
            [uuid],
        );
        const current = new Set(rows.map(r => r.id as number));
        if (ids.some(id => !current.has(id))) return false;
        if (new Set(ids).size !== ids.length) {
            throw new ValidationError('split_ids must not contain duplicates', { split_ids: 'must not contain duplicates' });
        }
        if (ids.length !== current.size) {
            throw new ValidationError('split_ids must list every split', { split_ids: 'must list every split' });
        }
        for (let i = 0; i < ids.length; i++) {
            await conn.query('UPDATE splits SET position = ? WHERE split_id = ?', [i, ids[i]]);
        }
        return true;
    });
}

/** Soft-deletes a live split. Past workouts keep their split_label. False if not the caller's. */
export async function deleteSplit(uuid: string, splitId: number): Promise<boolean> {
    const [result] = await pool.query<ResultSetHeader>(
        'UPDATE splits SET deleted_at = NOW() WHERE split_id = ? AND user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL',
        [splitId, uuid],
    );
    return result.affectedRows > 0;
}

/** Restores a soft-deleted split at its old position. Null if not found, not the caller's or not deleted. */
export async function restoreSplit(uuid: string, splitId: number): Promise<SplitOut | null> {
    const restored = await withTransaction(async (conn) => {
        const [[row]] = await conn.query<RowDataPacket[]>(
            'SELECT position FROM splits WHERE split_id = ? AND user_uuid = UUID_TO_BIN(?) AND deleted_at IS NOT NULL FOR UPDATE',
            [splitId, uuid],
        );
        if (!row) return false;
        await makeRoomAt(conn, { table: 'splits', where: 'user_uuid = UUID_TO_BIN(?)', param: uuid }, row.position as number);
        await conn.query('UPDATE splits SET deleted_at = NULL WHERE split_id = ?', [splitId]);
        return true;
    });
    return restored ? getSplit(uuid, splitId) : null;
}
