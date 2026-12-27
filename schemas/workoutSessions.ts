// Request shapes for splits, workouts, their exercises and sets.
import { z } from 'zod';
import { WORKOUT_LABEL_MAX } from '../shared/pure/limits';

const MAX_IDS = 500;
const idSchema = z.number().int().positive();
const idParamSchema = z.string().regex(/^\d+$/, 'must be a positive integer').transform(Number).pipe(idSchema);

export const SPLIT_PRESETS = {
    push_pull_legs: ['Push', 'Pull', 'Legs'],
    upper_lower: ['Upper', 'Lower'],
} as const;

const labelSchema = z.string().trim().min(1, 'must not be empty').max(WORKOUT_LABEL_MAX, `must not exceed ${WORKOUT_LABEL_MAX} characters`);

export const splitParamsSchema = z.object({ splitId: idParamSchema });
export const workoutParamsSchema = z.object({ workoutId: idParamSchema });
export const exerciseParamsSchema = z.object({ workoutId: idParamSchema, exerciseId: idParamSchema });
export const setParamsSchema = z.object({ setId: idParamSchema });

export const createSplitBodySchema = z.object({ label: labelSchema }).strict();
export const renameSplitBodySchema = z.object({ label: labelSchema }).strict();
export const presetBodySchema = z.object({ preset: z.enum(['push_pull_legs', 'upper_lower']) }).strict();
export const splitOrderBodySchema = z.object({ split_ids: z.array(idSchema).max(MAX_IDS) }).strict();

const dateTimeSchema = z.string().refine(v => !Number.isNaN(Date.parse(v)), 'must be an ISO 8601 date and time').transform(v => new Date(v));

export const listWorkoutsQuerySchema = z.object({
    before: dateTimeSchema.optional(),
    limit: z.string().regex(/^\d+$/, 'must be a positive integer').transform(Number).pipe(z.number().int().min(1).max(100)).optional(),
});

export const startWorkoutBodySchema = z.object({
    split_id: idSchema.optional(),
    same_as_last: z.boolean().optional(),
}).strict();

export const pastWorkoutBodySchema = z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD'),
    start_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:MM'),
    duration_min: z.number().positive('must be greater than 0').max(24 * 60, 'must be at most 24 hours'),
    split_id: idSchema.optional(),
}).strict();

export const finishWorkoutBodySchema = z.object({ ended_at: dateTimeSchema.optional() }).strict();

export const patchWorkoutBodySchema = z.object({
    started_at: dateTimeSchema.optional(),
    duration_min: z.number().positive('must be greater than 0').max(24 * 60, 'must be at most 24 hours').optional(),
    ended_at: dateTimeSchema.optional(),
    note: z.string().max(2000, 'must not exceed 2000 characters').nullable().optional(),
    split_id: idSchema.nullable().optional(),
    dismiss_auto_finish: z.boolean().optional(),
}).strict();

export const addExerciseBodySchema = z.object({ variation_id: idSchema }).strict();
export const exerciseOrderBodySchema = z.object({ workout_exercise_ids: z.array(idSchema).max(MAX_IDS) }).strict();

const optionalNumber = z.number({ error: 'must be a number' }).nullable().optional();
const noteSchema = z.string().max(1000, 'must not exceed 1000 characters').nullable().optional();
export const createSetBodySchema = z.object({
    weight: optionalNumber,
    reps: optionalNumber,
    duration_s: optionalNumber,
    distance_m: optionalNumber,
    note: noteSchema,
}).strict();
export const patchSetBodySchema = createSetBodySchema;

export const exerciseSearchQuerySchema = z.object({
    q: z.string().max(100).default(''),
    split_id: z.string().regex(/^\d+$/, 'must be a positive integer').transform(Number).pipe(idSchema).optional(),
});

export const historyParamsSchema = z.object({ historyId: idParamSchema });
export const resetParamsSchema = z.object({ variationId: idParamSchema, resetId: idParamSchema });

export const createPointBodySchema = createSetBodySchema.extend({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD').optional(),
}).strict();
export const patchPointBodySchema = createPointBodySchema;

export const chartQuerySchema = z.object({ all_sets: z.enum(['0', '1']).default('0') });
