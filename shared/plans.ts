// The proposal plan contract: envelope, id and ref shapes and responses. The per-entity operation
// branches live in services/plans/. A null field means "not sent"; an empty string clears a note.
import { z } from 'zod';

export const MAX_PLAN_OPERATIONS = 150;

const REF_NAME = /^[A-Za-z0-9_-]{1,40}$/;
export const refNameSchema = z.string().regex(REF_NAME, 'must be 1 to 40 letters, digits, - or _');

/** An id, or "ref:<name>" of an item an earlier operation creates. Refs are real ids by apply time. */
export const idRefSchema = z.union(
    [z.number().int().positive().max(2147483647), z.string().regex(/^ref:[A-Za-z0-9_-]{1,40}$/)],
    { error: 'must be an id or ref:<name>' },
) as unknown as z.ZodType<number>;

export const planIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, 'must be 8 to 64 url-safe characters');

export const applyPlanBodySchema = z.object({
    plan_id: planIdSchema,
    operations: z.array(z.record(z.string(), z.unknown()))
        .min(1, 'must not be empty')
        .max(MAX_PLAN_OPERATIONS, `must hold at most ${MAX_PLAN_OPERATIONS} operations`),
    conversation_id: z.number().int().positive().nullable().optional(),
    tool_call_id: z.string().min(1).max(128).nullable().optional(),
}).strict();

export const planParamsSchema = z.object({ planId: planIdSchema });

export const DELETE_IMPACT_ENTITIES = ['section', 'movement', 'variation', 'split', 'workout', 'workout_exercise'] as const;

export const deleteImpactBodySchema = z.object({
    entity: z.enum(DELETE_IMPACT_ENTITIES),
    id: z.number().int().positive().max(2147483647),
}).strict();

export type PlanResult = {
    op: string;
    entity: string;
    id: number | null;
    ref?: string;
    name?: string;
    /** The default variation of an exercise the plan created, when it keeps it. */
    variation_id?: number;
    /** Calories of a food entry the operation logs or changes. */
    calories?: number;
};

export type ApplyPlanResponse = {
    plan_id: string;
    results: PlanResult[];
    summary: string;
    already_applied?: boolean;
    undone?: boolean;
};

/** What deleting the item at `index` destroys with it. */
export type PlanImpact = DeleteImpact & { index: number };

export type PlanPreview = {
    /** The operations with null fields dropped, as POST /api/plans/apply takes them. */
    operations: Record<string, unknown>[];
    /** One per operation; an item the plan would create has a null id. */
    results: PlanResult[];
    /** A line for a batch; null for a single operation, whose summary only fits once applied. */
    summary: string | null;
    impacts: PlanImpact[];
};

export type UndoPlanResponse = { plan_id: string; undone: true; already_undone: boolean };

/** history_points are every record point under the deleted item; sets are the workout sets among them. */
export type DeleteImpact = { exercises: number; variations: number; history_points: number; sets: number; prs: number };
