// Shared by the restore functions: a restored row returns to the position it held, and live
// siblings at or after that position move down one when one of them already occupies it.
import { RowDataPacket } from 'mysql2';
import type { PoolConnection } from 'mysql2/promise';

export type SiblingScope = { table: 'sections' | 'movements' | 'variations' | 'splits' | 'workout_exercises'; where: string; param: string | number };

/** Frees `position` among the live siblings in scope. Call before clearing the restored row's deleted_at. */
export async function makeRoomAt(conn: PoolConnection, scope: SiblingScope, position: number): Promise<void> {
    const [taken] = await conn.query<RowDataPacket[]>(
        `SELECT 1 FROM ${scope.table} WHERE ${scope.where} AND deleted_at IS NULL AND position = ? FOR UPDATE`,
        [scope.param, position],
    );
    if (taken.length === 0) return;
    await conn.query(
        `UPDATE ${scope.table} SET position = position + 1 WHERE ${scope.where} AND deleted_at IS NULL AND position >= ?`,
        [scope.param, position],
    );
}
