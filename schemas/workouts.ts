// Request shapes for reordering, moving and grouping on the records board.
import { z } from 'zod';
import { WORKOUT_LABEL_MAX } from '../shared/pure/limits';

const MAX_IDS = 500;
const idSchema = z.number().int().positive();
// Route params arrive as strings; `Number` of a non-numeric string fails the int check.
const idParamSchema = z.string().regex(/^\d+$/, 'must be a positive integer').transform(Number).pipe(idSchema);

export const orderBodySchema = z.object({ ids: z.array(idSchema).max(MAX_IDS) }).strict();

export const sectionParamsSchema = z.object({ sectionId: idParamSchema });
export const movementParamsSchema = z.object({ movementId: idParamSchema });
export const variationParamsSchema = z.object({ variationId: idParamSchema });

const positionSchema = z.number().int().min(0).optional();

export const moveMovementBodySchema = z.object({ sectionId: idSchema, position: positionSchema }).strict();
export const moveVariationBodySchema = z.object({ movementId: idSchema, position: positionSchema }).strict();

export const groupBodySchema = z.object({
    movementIds: z.array(idSchema).min(1).max(MAX_IDS),
    label: z.string().min(1, 'must not be empty').max(WORKOUT_LABEL_MAX, `must not exceed ${WORKOUT_LABEL_MAX} characters`).optional(),
    targetMovementId: idSchema.optional(),
}).strict().superRefine((v, ctx) => {
    if ((v.label === undefined) === (v.targetMovementId === undefined)) {
        ctx.addIssue({ code: 'custom', path: ['label'], message: 'provide exactly one of label (new exercise) or targetMovementId (existing exercise)' });
    }
    if (new Set(v.movementIds).size !== v.movementIds.length) {
        ctx.addIssue({ code: 'custom', path: ['movementIds'], message: 'must not contain duplicates' });
    }
    if (v.targetMovementId !== undefined && v.movementIds.includes(v.targetMovementId)) {
        ctx.addIssue({ code: 'custom', path: ['targetMovementId'], message: 'must not also be listed in movementIds' });
    }
    if (v.label !== undefined && v.movementIds.length < 2) {
        ctx.addIssue({ code: 'custom', path: ['movementIds'], message: 'grouping under a new name needs at least two exercises' });
    }
});
