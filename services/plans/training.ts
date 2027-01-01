// Plan entities of workout sessions: splits, workouts, their exercise cards and sets.
import { RowDataPacket } from 'mysql2';
import { z } from 'zod';
import pool from '../../database';
import * as sessions from '../workouts/sessions';
import * as sets from '../workouts/sets';
import * as splits from '../workouts/splits';
import { getUserTimeZone, localNowIn } from '../time/userToday';
import { zonedInstant } from '../time/zoned';
import { idRefSchema as id } from '../../shared/plans';
import { WORKOUT_LABEL_MAX } from '../../shared/pure/limits';
import { patchWorkoutBodySchema, pastWorkoutBodySchema, finishWorkoutBodySchema } from '../../schemas/workoutSessions';
import { weightUnitSchema } from '../units';
import { parseWith } from '../../utils/validate';
import { MissingRow } from './errors';
import { targetVariation } from './records';
import { describeSet, inLiftUnit, setFields, setInput } from './values';
import type { Area, EntityDef } from './types';

const label = z.string().trim().min(1, 'must not be empty').max(WORKOUT_LABEL_MAX, `must not exceed ${WORKOUT_LABEL_MAX} characters`);
const ids = z.array(id).min(1).max(500);
const past = pastWorkoutBodySchema.shape;

async function splitName(uuid: string, splitId: number): Promise<string> {
    const found = (await splits.listSplits(uuid)).find(s => s.id === splitId);
    if (!found) throw new MissingRow('id', `Split with id ${splitId}`);
    return found.label;
}

const split: EntityDef = {
    entity: 'split',
    fields: { label, ids },
    ops: {
        create: { need: ['label'], creates: true },
        update: { need: ['id', 'label'] },
        delete: { need: ['id'] },
        reorder: { need: ['ids'] },
    },
    refs: { id: ['split'], ids: ['split'] },
    async apply(op, { uuid }) {
        if (op.op === 'create') {
            const created = await splits.createSplit(uuid, op.label);
            return { id: created.id, name: op.label, summary: `Added split ${op.label}` };
        }
        if (op.op === 'reorder') {
            if (!await splits.reorderSplits(uuid, op.ids)) throw new MissingRow('ids', 'One or more splits');
            return { summary: 'Reordered splits' };
        }
        const name = await splitName(uuid, op.id);
        if (op.op === 'update') {
            await splits.renameSplit(uuid, op.id, op.label);
            return { id: op.id, name: op.label, summary: `Renamed split to ${op.label}` };
        }
        await splits.deleteSplit(uuid, op.id);
        return { id: op.id, name, summary: `Deleted split ${name}` };
    },
};

const workoutName = (w: { split_label: string | null }) => (w.split_label ? `${w.split_label} workout` : 'workout');

/** The patch for an update op. A new date or start time keeps the workout's length unless one is sent. */
async function workoutPatch(uuid: string, op: Record<string, any>): Promise<sessions.WorkoutPatch> {
    const patch = parseWith(patchWorkoutBodySchema, {
        ...(op.duration_min === undefined ? {} : { duration_min: op.duration_min }),
        ...(op.ended_at === undefined ? {} : { ended_at: op.ended_at }),
        ...(op.note === undefined ? {} : { note: op.note || null }),
        ...(op.split_id === undefined ? {} : { split_id: op.split_id === 'none' ? null : op.split_id }),
    });
    if (op.date === undefined && op.start_time === undefined) return patch;
    const current = await sessions.getWorkout(uuid, op.id);
    if (!current) throw new MissingRow('id', `Workout with id ${op.id}`);
    const zone = await getUserTimeZone(uuid);
    const local = localNowIn(zone, current.started_at);
    const [hours, minutes] = (op.start_time ?? local.time).split(':').map(Number);
    patch.started_at = new Date(zonedInstant(op.date ?? local.date, hours, zone).getTime() + minutes * 60_000);
    if (current.ended_at && patch.duration_min === undefined && patch.ended_at === undefined) {
        patch.ended_at = new Date(patch.started_at.getTime() + current.ended_at.getTime() - current.started_at.getTime());
    }
    return patch;
}

const workout: EntityDef = {
    entity: 'workout',
    fields: {
        split_id: z.union([id, z.literal('none')]),
        same_as_last: z.boolean(),
        date: past.date,
        start_time: past.start_time,
        duration_min: past.duration_min,
        ended_at: z.string(),
        note: z.string().max(2000, 'must not exceed 2000 characters'),
    },
    ops: {
        start: { may: ['split_id', 'same_as_last', 'note'], creates: true },
        finish: { need: ['id'], may: ['ended_at'] },
        log_past: { need: ['date', 'start_time', 'duration_min'], may: ['split_id', 'note'], creates: true },
        update: { need: ['id'], may: ['date', 'start_time', 'duration_min', 'ended_at', 'note', 'split_id'], some: true },
        delete: { need: ['id'] },
    },
    refs: { id: ['workout'], split_id: ['split'] },
    async apply(op, { uuid, now }) {
        const splitId: number | undefined = op.split_id === 'none' ? undefined : op.split_id;
        if (op.op === 'start' || op.op === 'log_past') {
            let created = op.op === 'start'
                ? await sessions.startWorkout(uuid, { split_id: splitId, same_as_last: op.same_as_last }, now)
                : await sessions.logPastWorkout(uuid, { date: op.date, start_time: op.start_time, duration_min: op.duration_min, split_id: splitId }, now);
            if (op.note) created = await sessions.updateWorkout(uuid, created.id, { note: op.note }, now);
            const name = workoutName(created);
            return { id: created.id, name, summary: `${op.op === 'start' ? 'Started' : 'Logged'} ${name}` };
        }
        if (op.op === 'finish') {
            const { ended_at } = parseWith(finishWorkoutBodySchema, op.ended_at === undefined ? {} : { ended_at: op.ended_at });
            const name = workoutName(await sessions.finishWorkout(uuid, op.id, ended_at, now));
            return { id: op.id, name, summary: `Finished ${name}` };
        }
        if (op.op === 'delete') {
            const current = await sessions.getWorkout(uuid, op.id, now);
            await sessions.deleteWorkout(uuid, op.id);
            const name = workoutName(current!);
            return { id: op.id, name, summary: `Deleted ${name}` };
        }
        const name = workoutName(await sessions.updateWorkout(uuid, op.id, await workoutPatch(uuid, op), now));
        return { id: op.id, name, summary: `Updated ${name}` };
    },
};

/** The workout holding a live exercise card of the user's. */
async function cardWorkout(uuid: string, cardId: number, field: string): Promise<{ workoutId: number; name: string }> {
    const [[row]] = await pool.query<RowDataPacket[]>(`
        SELECT we.workout_id, we.movement_label FROM workout_exercises we
        JOIN workouts w ON w.workout_id = we.workout_id
        WHERE we.workout_exercise_id = ? AND w.user_uuid = UUID_TO_BIN(?) AND we.deleted_at IS NULL AND w.deleted_at IS NULL
    `, [cardId, uuid]);
    if (!row) throw new MissingRow(field, `Workout exercise with id ${cardId}`);
    return { workoutId: row.workout_id, name: row.movement_label };
}

const workoutExercise: EntityDef = {
    entity: 'workout_exercise',
    fields: { workout_id: id, variation_id: id, movement_id: id, ids },
    ops: {
        create: { need: ['workout_id', 'variation_id|movement_id'], creates: true },
        delete: { need: ['id'] },
        reorder: { need: ['workout_id', 'ids'] },
    },
    refs: { id: ['workout_exercise'], ids: ['workout_exercise'], workout_id: ['workout'], variation_id: ['variation'], movement_id: ['movement'] },
    async apply(op, ctx) {
        const { uuid } = ctx;
        if (op.op === 'create') {
            const card = await sessions.addExercise(uuid, op.workout_id, await targetVariation(ctx, op));
            const name = card.movement_label ?? 'exercise';
            return { id: card.id, name, summary: `Added ${name} to the workout` };
        }
        if (op.op === 'reorder') {
            await sessions.reorderExercises(uuid, op.workout_id, op.ids);
            return { summary: 'Reordered the workout' };
        }
        const { workoutId, name } = await cardWorkout(uuid, op.id, 'id');
        await sessions.removeExercise(uuid, workoutId, op.id);
        return { id: op.id, name, summary: `Removed ${name} from the workout` };
    },
};

const set: EntityDef = {
    entity: 'set',
    fields: { ...setFields, unit: weightUnitSchema, workout_exercise_id: id },
    ops: {
        create: { need: ['workout_exercise_id'], may: ['weight', 'reps', 'duration_s', 'distance_m', 'note', 'unit'], creates: true },
        update: { need: ['id'], may: ['weight', 'reps', 'duration_s', 'distance_m', 'note', 'unit'], some: true },
        delete: { need: ['id'] },
    },
    refs: { id: ['set'], workout_exercise_id: ['workout_exercise'] },
    async apply(op, { uuid, now }) {
        if (op.op === 'delete') {
            await sets.deleteSet(uuid, op.id);
            return { id: op.id, summary: 'Deleted a set' };
        }
        const input = setInput(await inLiftUnit(uuid, op));
        let result: sets.SetResult;
        if (op.op === 'create') {
            const { workoutId } = await cardWorkout(uuid, op.workout_exercise_id, 'workout_exercise_id');
            result = await sets.addSet(uuid, workoutId, op.workout_exercise_id, input, now);
        } else {
            result = await sets.updateSet(uuid, op.id, input);
        }
        const name = describeSet(result.set, result.unit);
        return { id: result.set.id, name, summary: `${op.op === 'create' ? 'Logged' : 'Updated to'} ${name}` };
    },
};

export const training: Area = {
    group: 'workouts',
    entities: [split, workout, workoutExercise, set],
    tables: [
        {
            table: 'splits', pk: 'split_id', order: 40, softDelete: true, ownerColumn: 'user_uuid',
            selects: ['SELECT t.* FROM splits t WHERE t.user_uuid = UUID_TO_BIN(?)'],
        },
        {
            table: 'workouts', pk: 'workout_id', order: 50, softDelete: true, ownerColumn: 'user_uuid',
            selects: ['SELECT t.* FROM workouts t WHERE t.user_uuid = UUID_TO_BIN(?)'],
            children: [{ table: 'workout_exercises', column: 'workout_id' }, { table: 'variation_history', column: 'workout_id' }],
        },
        {
            table: 'workout_exercises', pk: 'workout_exercise_id', order: 60, softDelete: true,
            selects: ['SELECT we.* FROM workout_exercises we JOIN workouts w ON w.workout_id = we.workout_id WHERE w.user_uuid = UUID_TO_BIN(?)'],
            derived: ['section_label', 'movement_label', 'variation_label'],
            parents: [{ column: 'workout_id', table: 'workouts' }],
            children: [{ table: 'variation_history', column: 'workout_exercise_id' }],
        },
    ],
};
