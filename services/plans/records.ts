// Plan entities of the records board: muscle groups, exercises, variations and history points.
import { RowDataPacket } from 'mysql2';
import { z } from 'zod';
import pool from '../../database';
import * as store from '../workouts';
import * as points from '../workouts/points';
import { groupBodySchema } from '../../schemas/workouts';
import { idRefSchema as id } from '../../shared/plans';
import { MEASURE_TYPES, type MeasureType } from '../../shared/pure/recordRule';
import { WORKOUT_LABEL_MAX } from '../../shared/pure/limits';
import { weightUnitSchema } from '../units';
import { parseWith } from '../../utils/validate';
import { MissingRow } from './errors';
import { inLiftUnit, setFields, setInput, describeSet } from './values';
import type { Area, EntityDef, PlanContext } from './types';

const label = z.string().trim().min(1, 'must not be empty').max(WORKOUT_LABEL_MAX, `must not exceed ${WORKOUT_LABEL_MAX} characters`);
const position = z.number().int().min(0).max(10000);
const ids = z.array(id).min(1).max(500);
const measureType = z.enum(MEASURE_TYPES as unknown as [MeasureType, ...MeasureType[]]);

async function sectionName(uuid: string, sectionId: number, field = 'id'): Promise<string> {
    const row = await store.getSectionById(uuid, String(sectionId));
    if (!row) throw new MissingRow(field, `Muscle group with id ${sectionId}`);
    return row.label;
}

async function movementName(uuid: string, movementId: number, field = 'id'): Promise<string> {
    const row = await store.getMovementById(uuid, String(movementId));
    if (!row) throw new MissingRow(field, `Exercise with id ${movementId}`);
    return row.label;
}

async function variationName(uuid: string, variationId: number, field = 'id'): Promise<string> {
    const row = await store.getVariationById(uuid, String(variationId));
    if (!row) throw new MissingRow(field, `Variation with id ${variationId}`);
    return row.label;
}

async function parentOf(table: 'movements' | 'variations', column: string, key: string, rowId: number): Promise<number> {
    const [[row]] = await pool.query<RowDataPacket[]>(`SELECT ${column} AS parent FROM ${table} WHERE ${key} = ?`, [rowId]);
    return row.parent;
}

/** The variation an op means: the one named, or the only one of the named exercise. */
export async function targetVariation(ctx: PlanContext, op: { variation_id?: number; movement_id?: number }): Promise<number> {
    if (op.variation_id !== undefined) {
        await variationName(ctx.uuid, op.variation_id, 'variation_id');
        return op.variation_id;
    }
    const movementId = op.movement_id!;
    await movementName(ctx.uuid, movementId, 'movement_id');
    const variations = await store.listVariationsForMovement(String(movementId));
    if (variations.length !== 1) {
        const message = 'does not have exactly one variation; give variation_id';
        parseWith(z.object({ movement_id: z.never({ error: message }) }), { movement_id: movementId });
    }
    // A default variation in use is no longer a placeholder.
    ctx.placeholders.delete(movementId);
    return variations[0].id;
}

const section: EntityDef = {
    entity: 'section',
    fields: { label, position, ids },
    ops: {
        create: { need: ['label'], creates: true },
        update: { need: ['id', 'label'] },
        delete: { need: ['id'] },
        move: { need: ['id', 'position'] },
        reorder: { need: ['ids'] },
    },
    refs: { id: ['section'], ids: ['section'] },
    async apply(op, ctx) {
        const { uuid } = ctx;
        if (op.op === 'create') {
            const sectionId = await store.createSection(uuid, op.label);
            return { id: sectionId, name: op.label, summary: `Added muscle group ${op.label}` };
        }
        if (op.op === 'reorder') {
            if (!await store.reorderSections(uuid, op.ids)) throw new MissingRow('ids', 'One or more muscle groups');
            return { summary: 'Reordered muscle groups' };
        }
        const name = await sectionName(uuid, op.id);
        if (op.op === 'update') {
            await store.updateSection(uuid, String(op.id), { label: op.label });
            return { id: op.id, name: op.label, summary: `Renamed muscle group to ${op.label}` };
        }
        if (op.op === 'delete') {
            await store.deleteSection(uuid, String(op.id));
            return { id: op.id, name, summary: `Deleted muscle group ${name}` };
        }
        const order = (await store.listSectionsForUser(uuid)).map(s => s.id).filter(s => s !== op.id);
        order.splice(Math.min(op.position, order.length), 0, op.id);
        await store.reorderSections(uuid, order);
        return { id: op.id, name, summary: `Moved muscle group ${name}` };
    },
};

const movement: EntityDef = {
    entity: 'movement',
    fields: {
        label, position, ids, section_id: id, measure_type: measureType,
        movement_ids: ids, target_movement_id: id,
    },
    ops: {
        create: { need: ['section_id', 'label'], may: ['measure_type'], creates: true },
        update: { need: ['id', 'label'] },
        delete: { need: ['id'] },
        move: { need: ['id'], may: ['section_id', 'position'], some: true },
        reorder: { need: ['section_id', 'ids'] },
        group: { need: ['movement_ids', 'label|target_movement_id'], creates: true },
    },
    refs: { id: ['movement'], ids: ['movement'], section_id: ['section'], movement_ids: ['movement'], target_movement_id: ['movement'] },
    async apply(op, ctx) {
        const { uuid } = ctx;
        if (op.op === 'create') {
            await sectionName(uuid, op.section_id, 'section_id');
            const movementId = await store.createMovement(String(op.section_id), op.label);
            const [placeholder] = await store.listVariationsForMovement(String(movementId));
            if (op.measure_type) await store.updateVariationFields(String(placeholder.id), { measure_type: op.measure_type });
            ctx.placeholders.set(movementId, placeholder.id);
            return { id: movementId, name: op.label, variation_id: placeholder.id, summary: `Added exercise ${op.label}` };
        }
        if (op.op === 'reorder') {
            if (!await store.reorderMovements(uuid, op.section_id, op.ids)) throw new MissingRow('ids', 'The muscle group or one of its exercises');
            return { summary: 'Reordered exercises' };
        }
        if (op.op === 'group') {
            const input = parseWith(groupBodySchema, {
                movementIds: op.movement_ids,
                ...(op.label === undefined ? {} : { label: op.label }),
                ...(op.target_movement_id === undefined ? {} : { targetMovementId: op.target_movement_id }),
            });
            const grouped = await store.groupMovements(uuid, input);
            if (!grouped) throw new MissingRow('movement_ids', 'One or more exercises');
            if (input.targetMovementId !== undefined) await ctx.dropPlaceholder(input.targetMovementId);
            const name = await movementName(uuid, grouped.movementId);
            return { id: grouped.movementId, name, summary: `Grouped ${op.movement_ids.length} exercises into ${name}` };
        }
        const name = await movementName(uuid, op.id);
        if (op.op === 'update') {
            await store.updateMovement(uuid, String(op.id), op.label);
            return { id: op.id, name: op.label, summary: `Renamed exercise to ${op.label}` };
        }
        if (op.op === 'delete') {
            await store.deleteMovement(uuid, String(op.id));
            return { id: op.id, name, summary: `Deleted exercise ${name}` };
        }
        const sectionId = op.section_id ?? await parentOf('movements', 'section_id', 'movement_id', op.id);
        if (!await store.moveMovement(uuid, op.id, sectionId, op.position)) throw new MissingRow('section_id', `Muscle group with id ${sectionId}`);
        return { id: op.id, name, summary: `Moved exercise ${name}` };
    },
};

const variation: EntityDef = {
    entity: 'variation',
    fields: {
        label, position, ids, movement_id: id, measure_type: measureType,
        note: z.string().max(2000, 'must not exceed 2000 characters'),
    },
    ops: {
        create: { need: ['movement_id', 'label'], may: ['measure_type', 'note'], creates: true },
        update: { need: ['id'], may: ['label', 'note', 'measure_type'], some: true },
        delete: { need: ['id'] },
        move: { need: ['id'], may: ['movement_id', 'position'], some: true },
        reorder: { need: ['movement_id', 'ids'] },
        reset_record: { need: ['id'] },
    },
    refs: { id: ['variation'], ids: ['variation'], movement_id: ['movement'] },
    async apply(op, ctx) {
        const { uuid } = ctx;
        const notes = op.note === undefined ? undefined : op.note || null;
        if (op.op === 'create') {
            await movementName(uuid, op.movement_id, 'movement_id');
            const variationId = await store.createVariation(String(op.movement_id), op.label, undefined, 0, ctx.now, op.measure_type);
            if (notes) await store.updateVariationFields(String(variationId), { notes });
            await ctx.dropPlaceholder(op.movement_id);
            return { id: variationId, name: op.label, summary: `Added variation ${op.label}` };
        }
        if (op.op === 'reorder') {
            if (!await store.reorderVariations(uuid, op.movement_id, op.ids)) throw new MissingRow('ids', 'The exercise or one of its variations');
            return { summary: 'Reordered variations' };
        }
        const name = await variationName(uuid, op.id);
        if (op.op === 'update') {
            const fields = { label: op.label, notes, measure_type: op.measure_type };
            await store.updateVariation(uuid, String(op.id), Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)));
            return { id: op.id, name: op.label ?? name, summary: `Updated variation ${op.label ?? name}` };
        }
        if (op.op === 'delete') {
            await store.deleteVariation(uuid, String(op.id));
            return { id: op.id, name, summary: `Deleted variation ${name}` };
        }
        if (op.op === 'reset_record') {
            await points.resetRecord(uuid, op.id, ctx.now);
            return { id: op.id, name, summary: `Reset the record of ${name}` };
        }
        const movementId = op.movement_id ?? await parentOf('variations', 'movement_id', 'variation_id', op.id);
        if (!await store.moveVariation(uuid, op.id, movementId, op.position)) throw new MissingRow('movement_id', `Exercise with id ${movementId}`);
        if (op.movement_id !== undefined) await ctx.dropPlaceholder(movementId);
        return { id: op.id, name, summary: `Moved variation ${name}` };
    },
};

const historyPoint: EntityDef = {
    entity: 'history_point',
    fields: {
        ...setFields,
        unit: weightUnitSchema,
        variation_id: id,
        movement_id: id,
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD'),
    },
    ops: {
        create: { need: ['variation_id|movement_id'], may: ['weight', 'reps', 'duration_s', 'distance_m', 'note', 'date', 'unit'], creates: true },
        update: { need: ['id'], may: ['weight', 'reps', 'duration_s', 'distance_m', 'note', 'date', 'unit'], some: true },
        delete: { need: ['id'] },
    },
    refs: { id: ['history_point', 'set'], variation_id: ['variation'], movement_id: ['movement'] },
    async apply(op, ctx) {
        const { uuid } = ctx;
        if (op.op === 'delete') {
            await points.deletePoint(uuid, op.id);
            return { id: op.id, summary: 'Deleted a history entry' };
        }
        const input = { ...setInput(await inLiftUnit(uuid, op)), date: op.date };
        const result = op.op === 'create'
            ? await points.createPoint(uuid, await targetVariation(ctx, op), input, ctx.now)
            : await points.updatePoint(uuid, op.id, input);
        const name = describeSet(result.point, result.unit);
        return { id: result.point.history_id, name, summary: `${op.op === 'create' ? 'Logged' : 'Updated to'} ${name}` };
    },
};

const OWNED_MOVEMENTS = 'JOIN sections s ON s.section_id = m.section_id WHERE s.user_uuid = UUID_TO_BIN(?)';
const OWNED_VARIATIONS = `JOIN movements m ON m.movement_id = v.movement_id ${OWNED_MOVEMENTS}`;

export const records: Area = {
    group: 'workouts',
    entities: [section, movement, variation, historyPoint],
    tables: [
        {
            table: 'sections', pk: 'section_id', order: 10, softDelete: true, ownerColumn: 'user_uuid',
            selects: ['SELECT t.* FROM sections t WHERE t.user_uuid = UUID_TO_BIN(?)'],
            children: [{ table: 'movements', column: 'section_id' }],
        },
        {
            table: 'movements', pk: 'movement_id', order: 20, softDelete: true,
            selects: [`SELECT m.* FROM movements m ${OWNED_MOVEMENTS}`],
            parents: [{ column: 'section_id', table: 'sections' }],
            children: [{ table: 'variations', column: 'movement_id' }],
        },
        {
            table: 'variations', pk: 'variation_id', order: 30, softDelete: true,
            selects: [`SELECT v.* FROM variations v ${OWNED_VARIATIONS}`],
            floats: ['weight'],
            derived: ['weight', 'reps', 'date', 'record_duration_s', 'record_distance_m', 'record_history_id'],
            parents: [{ column: 'movement_id', table: 'movements' }],
            children: [{ table: 'variation_history', column: 'variation_id' }, { table: 'workout_exercises', column: 'variation_id' }],
        },
        {
            table: 'variation_record_resets', pk: 'reset_id', order: 35, softDelete: false,
            selects: [`SELECT r.* FROM variation_record_resets r JOIN variations v ON v.variation_id = r.variation_id ${OWNED_VARIATIONS}`],
            parents: [{ column: 'variation_id', table: 'variations' }],
        },
        {
            table: 'variation_history', pk: 'history_id', order: 70, softDelete: true,
            selects: [
                `SELECT h.* FROM variation_history h JOIN variations v ON v.variation_id = h.variation_id ${OWNED_VARIATIONS}`,
                'SELECT h.* FROM variation_history h JOIN workouts w ON w.workout_id = h.workout_id WHERE w.user_uuid = UUID_TO_BIN(?)',
            ],
            floats: ['weight'],
            derived: ['was_pr'],
            parents: [
                // A workout set outlives its variation, so only a manual point needs one.
                { column: 'variation_id', table: 'variations', when: row => row.workout_id == null },
                { column: 'workout_id', table: 'workouts' },
                { column: 'workout_exercise_id', table: 'workout_exercises' },
            ],
        },
    ],
};
