// Display order, moves and grouping for the records board. Each level stores a
// `position` (sections per user, movements per section, variations per movement);
// reads sort by (position, id). Every write here runs in one transaction and
// locks the sibling rows it rewrites. A null result means the id is not the
// caller's, which routes answer with 404.
import { ResultSetHeader, RowDataPacket } from 'mysql2';
import type { PoolConnection } from 'mysql2/promise';
import withTransaction from '../../utils/withTransaction';
import { ValidationError } from '../../utils/validate';
import { WORKOUT_LABEL_MAX } from '../../shared/pure/limits';

type Level = { table: 'sections' | 'movements' | 'variations'; idCol: string };
const SECTIONS: Level = { table: 'sections', idCol: 'section_id' };
const MOVEMENTS: Level = { table: 'movements', idCol: 'movement_id' };
const VARIATIONS: Level = { table: 'variations', idCol: 'variation_id' };

export class ConflictError extends Error {
    readonly status = 409;
}

async function writePositions(conn: PoolConnection, level: Level, ids: number[]): Promise<void> {
    for (let i = 0; i < ids.length; i++) {
        await conn.query<ResultSetHeader>(
            `UPDATE ${level.table} SET position = ? WHERE ${level.idCol} = ?`,
            [i, ids[i]],
        );
    }
}

/** Live child ids of one parent in display order, row-locked. */
async function lockedChildren(conn: PoolConnection, level: Level, where: string, param: string | number): Promise<number[]> {
    const [rows] = await conn.query<RowDataPacket[]>(
        `SELECT ${level.idCol} AS id FROM ${level.table} WHERE ${where} AND deleted_at IS NULL ORDER BY position, ${level.idCol} FOR UPDATE`,
        [param],
    );
    return rows.map(r => r.id as number);
}

/** Validates a full ordered list against the current children: null when an id is not a child, else throws on duplicates or gaps. */
function checkFullOrder(current: number[], requested: number[], noun: string): boolean {
    const known = new Set(current);
    if (requested.some(id => !known.has(id))) return false;
    if (new Set(requested).size !== requested.length) {
        throw new ValidationError('ids must not contain duplicates', { ids: 'must not contain duplicates' });
    }
    if (requested.length !== current.length) {
        const message = `must list every ${noun}`;
        throw new ValidationError(`ids ${message}`, { ids: message });
    }
    return true;
}

/** Persists the full order of the user's sections. False if an id is not theirs. */
export async function reorderSections(uuid: string, ids: number[]): Promise<boolean> {
    return withTransaction(async (conn) => {
        const current = await lockedChildren(conn, SECTIONS, 'user_uuid = UUID_TO_BIN(?)', uuid);
        if (!checkFullOrder(current, ids, 'muscle group')) return false;
        await writePositions(conn, SECTIONS, ids);
        return true;
    });
}

/** Persists the full order of a section's exercises. False if the section or an id is not the caller's. */
export async function reorderMovements(uuid: string, sectionId: number, ids: number[]): Promise<boolean> {
    return withTransaction(async (conn) => {
        if (!(await lockOwnedSection(conn, uuid, sectionId))) return false;
        const current = await lockedChildren(conn, MOVEMENTS, 'section_id = ?', sectionId);
        if (!checkFullOrder(current, ids, 'exercise in the muscle group')) return false;
        await writePositions(conn, MOVEMENTS, ids);
        return true;
    });
}

/** Persists the full order of an exercise's variations. False if the exercise or an id is not the caller's. */
export async function reorderVariations(uuid: string, movementId: number, ids: number[]): Promise<boolean> {
    return withTransaction(async (conn) => {
        if (!(await lockOwnedMovement(conn, uuid, movementId))) return false;
        const current = await lockedChildren(conn, VARIATIONS, 'movement_id = ?', movementId);
        if (!checkFullOrder(current, ids, 'variation of the exercise')) return false;
        await writePositions(conn, VARIATIONS, ids);
        return true;
    });
}

async function lockOwnedSection(conn: PoolConnection, uuid: string, sectionId: number): Promise<boolean> {
    const [rows] = await conn.query<RowDataPacket[]>(
        'SELECT 1 FROM sections WHERE section_id = ? AND user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL FOR UPDATE',
        [sectionId, uuid],
    );
    return rows.length > 0;
}

async function lockOwnedMovement(conn: PoolConnection, uuid: string, movementId: number): Promise<{ sectionId: number } | null> {
    const [rows] = await conn.query<RowDataPacket[]>(`
        SELECT m.section_id FROM movements m
        JOIN sections s ON s.section_id = m.section_id
        WHERE m.movement_id = ? AND s.user_uuid = UUID_TO_BIN(?)
            AND m.deleted_at IS NULL AND s.deleted_at IS NULL
        FOR UPDATE
    `, [movementId, uuid]);
    return rows.length > 0 ? { sectionId: rows[0].section_id as number } : null;
}

function insertAt(list: number[], id: number, position: number | undefined): number {
    const index = position === undefined ? list.length : Math.min(position, list.length);
    list.splice(index, 0, id);
    return index;
}

export type MoveResult = { id: number; parentId: number; position: number };

/** Moves an exercise to a section (end by default, else a 0-based index), keeping its variations and history. Null if either is not the caller's. */
export async function moveMovement(uuid: string, movementId: number, sectionId: number, position?: number): Promise<MoveResult | null> {
    return withTransaction(async (conn) => {
        const source = await lockOwnedMovement(conn, uuid, movementId);
        if (!source || !(await lockOwnedSection(conn, uuid, sectionId))) return null;

        const target = (await lockedChildren(conn, MOVEMENTS, 'section_id = ?', sectionId)).filter(id => id !== movementId);
        const index = insertAt(target, movementId, position);
        if (source.sectionId !== sectionId) {
            await conn.query('UPDATE movements SET section_id = ? WHERE movement_id = ?', [sectionId, movementId]);
            const rest = (await lockedChildren(conn, MOVEMENTS, 'section_id = ?', source.sectionId)).filter(id => id !== movementId);
            await writePositions(conn, MOVEMENTS, rest);
        }
        await writePositions(conn, MOVEMENTS, target);
        return { id: movementId, parentId: sectionId, position: index };
    });
}

/**
 * Moves a variation, with its history, to another exercise of the same user
 * (end by default, else a 0-based index). An exercise keeps at least one
 * variation, so moving its last one throws a 409.
 */
export async function moveVariation(uuid: string, variationId: number, movementId: number, position?: number): Promise<MoveResult | null> {
    return withTransaction(async (conn) => {
        const [rows] = await conn.query<RowDataPacket[]>(`
            SELECT v.movement_id FROM variations v
            JOIN movements m ON m.movement_id = v.movement_id
            JOIN sections s ON s.section_id = m.section_id
            WHERE v.variation_id = ? AND s.user_uuid = UUID_TO_BIN(?)
                AND v.deleted_at IS NULL AND m.deleted_at IS NULL AND s.deleted_at IS NULL
            FOR UPDATE
        `, [variationId, uuid]);
        if (rows.length === 0 || !(await lockOwnedMovement(conn, uuid, movementId))) return null;
        const sourceId = rows[0].movement_id as number;

        const target = (await lockedChildren(conn, VARIATIONS, 'movement_id = ?', movementId)).filter(id => id !== variationId);
        const index = insertAt(target, variationId, position);
        if (sourceId !== movementId) {
            const rest = (await lockedChildren(conn, VARIATIONS, 'movement_id = ?', sourceId)).filter(id => id !== variationId);
            if (rest.length === 0) throw new ConflictError('An exercise must keep at least one variation');
            await conn.query('UPDATE variations SET movement_id = ? WHERE variation_id = ?', [movementId, variationId]);
            await writePositions(conn, VARIATIONS, rest);
        }
        await writePositions(conn, VARIATIONS, target);
        return { id: variationId, parentId: movementId, position: index };
    });
}

export type GroupInput = { movementIds: number[]; label?: string; targetMovementId?: number };
export type GroupResult = { movementId: number; variationIds: number[]; removedMovementIds: number[] };

// The default variation every new exercise starts with is unnamed or called "Variation".
const isPlaceholderLabel = (label: string) => ['', 'variation'].includes(label.trim().toLowerCase());

function fitLabel(label: string): string {
    return label.length > WORKOUT_LABEL_MAX ? label.slice(0, WORKOUT_LABEL_MAX) : label;
}

/**
 * Turns exercises into variations of one exercise. With `label` a new exercise
 * takes the place of the first listed one; with `targetMovementId` the sources
 * join that existing exercise. Every variation of a source moves over with its
 * history and record (named after the exercise, or "Exercise - Variation" when
 * it already had a name), then the emptied source exercises are deleted.
 * Null if any exercise is not the caller's.
 */
export async function groupMovements(uuid: string, input: GroupInput): Promise<GroupResult | null> {
    const { movementIds, label, targetMovementId } = input;
    return withTransaction(async (conn) => {
        const wanted = targetMovementId === undefined ? movementIds : [...movementIds, targetMovementId];
        const [found] = await conn.query<RowDataPacket[]>(`
            SELECT m.movement_id, m.label, m.section_id FROM movements m
            JOIN sections s ON s.section_id = m.section_id
            WHERE m.movement_id IN (?) AND s.user_uuid = UUID_TO_BIN(?)
                AND m.deleted_at IS NULL AND s.deleted_at IS NULL
            FOR UPDATE
        `, [wanted, uuid]);
        if (found.length !== wanted.length) return null;
        const byId = new Map(found.map(r => [r.movement_id as number, r]));

        const affectedSections = new Set<number>(found.map(r => r.section_id as number));
        const first = byId.get(movementIds[0])!;
        const parentSectionId = targetMovementId === undefined ? first.section_id as number : byId.get(targetMovementId)!.section_id as number;
        const slotsBefore = await lockedChildren(conn, MOVEMENTS, 'section_id = ?', parentSectionId);

        let parentId: number;
        let nextPosition: number;
        if (targetMovementId === undefined) {
            const [created] = await conn.query<ResultSetHeader>(
                'INSERT INTO movements (section_id, label, position) VALUES (?, ?, 0)',
                [parentSectionId, label],
            );
            parentId = created.insertId;
            nextPosition = 0;
        } else {
            parentId = targetMovementId;
            const existing = await lockedChildren(conn, VARIATIONS, 'movement_id = ?', parentId);
            nextPosition = existing.length;
            // A target holding only its default variation names that variation after itself.
            if (existing.length === 1) {
                await conn.query(
                    'UPDATE variations SET label = ? WHERE variation_id = ? AND (TRIM(label) = \'\' OR LOWER(TRIM(label)) = \'variation\')',
                    [byId.get(parentId)!.label, existing[0]],
                );
            }
        }

        const variationIds: number[] = [];
        for (const sourceId of movementIds) {
            const exerciseName = byId.get(sourceId)!.label as string;
            const [variations] = await conn.query<RowDataPacket[]>(
                'SELECT variation_id, label FROM variations WHERE movement_id = ? AND deleted_at IS NULL ORDER BY position, variation_id FOR UPDATE',
                [sourceId],
            );
            for (const v of variations) {
                const name = isPlaceholderLabel(v.label as string) ? exerciseName : `${exerciseName} - ${v.label}`;
                await conn.query(
                    'UPDATE variations SET movement_id = ?, label = ?, position = ? WHERE variation_id = ?',
                    [parentId, fitLabel(name), nextPosition++, v.variation_id],
                );
                variationIds.push(v.variation_id as number);
            }
        }

        await conn.query('DELETE FROM movements WHERE movement_id IN (?)', [movementIds]);

        const removed = new Set(movementIds);
        const slots = slotsBefore.map(id => (targetMovementId === undefined && id === movementIds[0] ? parentId : id));
        await writePositions(conn, MOVEMENTS, slots.filter(id => !removed.has(id)));
        for (const sectionId of affectedSections) {
            if (sectionId === parentSectionId) continue;
            await writePositions(conn, MOVEMENTS, await lockedChildren(conn, MOVEMENTS, 'section_id = ?', sectionId));
        }
        return { movementId: parentId, variationIds, removedMovementIds: movementIds };
    });
}
