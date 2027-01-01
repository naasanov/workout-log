// Applies a proposal plan in one transaction, at most once per (user, plan_id), and undoes it.
// Services called inside the outer withTransaction join it, so any failure writes nothing.
import { RowDataPacket } from 'mysql2';
import type { PoolConnection } from 'mysql2/promise';
import type { z } from 'zod';
import pool from '../../database';
import withTransaction from '../../utils/withTransaction';
import { parseWith, ValidationError } from '../../utils/validate';
import { autoFinishForgotten } from '../workouts/sessions';
import { NotFoundError } from '../workouts/errors';
import { DELETE_IMPACT_ENTITIES } from '../../shared/plans';
import type { ApplyPlanResponse, PlanImpact, PlanPreview, PlanResult, UndoPlanResponse, applyPlanBodySchema } from '../../shared/plans';
import { MissingRow, PlanConflict, PlanError } from './errors';
import { ENTITIES, operationsSchema, tablesFor } from './index';
import { deleteImpact } from './impact';
import { diff, revert, snapshot, type Change } from './journal';
import { summarize } from './summary';
import type { PlanContext } from './types';

type Operation = Record<string, unknown> & { op: string; entity: string; ref?: string };

const DEADLOCK_ATTEMPTS = 3;

/** Carries a preview's result out of the transaction it rolls back. */
class Previewed extends Error {
    constructor(readonly outcome: { results: PlanResult[]; summary: string; impacts: PlanImpact[] }) {
        super();
    }
}

/** Thrown when the plan id is already stored, to answer from that row outside the failed transaction. */
class Duplicate extends Error {}

/** Drops null fields and parses every operation, with errors keyed operations.<index>.<field>. */
function parseOperations(raw: Record<string, unknown>[]): Operation[] {
    const operations = raw.map(op => Object.fromEntries(Object.entries(op).filter(([, v]) => v !== null)));
    const parsed = parseWith(operationsSchema, { operations }).operations as Operation[];
    return parsed.map(op => Object.fromEntries(Object.entries(op).filter(([, v]) => v !== undefined)) as Operation);
}

/** Every ref must name an earlier creating operation of a fitting entity. */
function checkRefs(operations: Operation[]): void {
    const named = new Map<string, string>();
    const errors: Record<string, string> = {};
    operations.forEach((op, index) => {
        for (const [field, allowed] of Object.entries(ENTITIES.get(op.entity)!.refs)) {
            const value = op[field];
            (Array.isArray(value) ? value : [value]).forEach((item, i) => {
                if (typeof item !== 'string' || !item.startsWith('ref:')) return;
                const path = `operations.${index}.${field}${Array.isArray(value) ? `.${i}` : ''}`;
                const entity = named.get(item.slice(4));
                if (!entity) errors[path] = `${item} is not created by an earlier operation`;
                else if (!allowed.includes(entity)) errors[path] = `${item} is a ${entity}, not a ${allowed[0]}`;
            });
        }
        if (op.ref !== undefined) {
            if (named.has(op.ref)) errors[`operations.${index}.ref`] = `ref "${op.ref}" is already used`;
            named.set(op.ref, op.entity);
        }
    });
    const [first] = Object.entries(errors);
    if (first) throw new ValidationError(`Invalid value for ${first[0]}: ${first[1]}`, errors);
}

const FIELD_ALIASES: Record<string, string> = {
    split_ids: 'ids', workout_exercise_ids: 'ids', portion_key: 'portion', movementIds: 'movement_ids', targetMovementId: 'target_movement_id',
};

/** The error as this operation's, or itself when it is not a 400, 404 or 409. */
function asPlanError(error: unknown, index: number, op: Operation): unknown {
    const at = (field?: string) => (field && field !== '_root' ? `operations.${index}.${field}` : `operations.${index}`);
    if (error instanceof ValidationError) {
        const [key, message] = Object.entries(error.fieldErrors)[0];
        return new PlanError(400, index, at(FIELD_ALIASES[key] ?? key), message);
    }
    const status = (error as { status?: unknown }).status;
    if (status !== 404 && status !== 409) return error;
    const field = error instanceof MissingRow ? error.field
        : error instanceof NotFoundError ? ['id', ...Object.keys(ENTITIES.get(op.entity)!.refs)].find(f => op[f] !== undefined)
        : undefined;
    return new PlanError(status, index, at(field), (error as Error).message);
}

async function runOperations(uuid: string, operations: Operation[], now: Date) {
    const results: PlanResult[] = [];
    const placeholders = new Map<number, number>();
    const context: PlanContext = {
        uuid,
        now,
        placeholders,
        async dropPlaceholder(movementId) {
            const variationId = placeholders.get(movementId);
            if (variationId === undefined) return;
            placeholders.delete(movementId);
            await pool.query('DELETE FROM variations WHERE variation_id = ?', [variationId]);
            for (const result of results) if (result.variation_id === variationId) delete result.variation_id;
        },
    };
    const made = new Map<string, number>();
    const resolve = (value: unknown): unknown => {
        if (Array.isArray(value)) return value.map(resolve);
        return typeof value === 'string' && value.startsWith('ref:') ? made.get(value.slice(4)) : value;
    };
    let only = '';
    for (const [index, op] of operations.entries()) {
        const def = ENTITIES.get(op.entity)!;
        const resolved: Record<string, unknown> = { ...op };
        for (const field of Object.keys(def.refs)) if (field in resolved) resolved[field] = resolve(resolved[field]);
        try {
            const { id, summary, ...rest } = await def.apply(resolved as never, context);
            only = summary;
            results.push({ op: op.op, entity: op.entity, id: id ?? null, ...(op.ref ? { ref: op.ref } : {}), ...rest });
            if (op.ref && id != null) made.set(op.ref, id);
        } catch (error) {
            throw asPlanError(error, index, op);
        }
    }
    return { results, summary: summarize(results, only) };
}

/** JSON with sorted keys, since MySQL does not keep a JSON column's key order. */
const canonical = (value: unknown): string => JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v);

const json = <T>(value: unknown): T => (typeof value === 'string' ? JSON.parse(value) : value) as T;

type PlanRow = RowDataPacket & { operations: unknown; results: unknown; inverse: unknown; undone_at: Date | null };

async function findPlan(uuid: string, planId: string, lock = false): Promise<PlanRow | null> {
    const [[row]] = await pool.query<PlanRow[]>(
        `SELECT operations, results, inverse, undone_at FROM applied_plans
         WHERE user_uuid = UUID_TO_BIN(?) AND plan_id = ? ${lock ? 'FOR UPDATE' : ''}`,
        [uuid, planId],
    );
    return row ?? null;
}

async function withDeadlockRetry<T>(work: (conn: PoolConnection) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
        try {
            return await withTransaction(work);
        } catch (error) {
            if ((error as { errno?: number }).errno !== 1213 || attempt >= DEADLOCK_ATTEMPTS) throw error;
        }
    }
}

export async function applyPlan(
    uuid: string,
    body: z.output<typeof applyPlanBodySchema>,
    now: Date = new Date(),
): Promise<ApplyPlanResponse> {
    const { plan_id, conversation_id, tool_call_id } = body;
    const operations = parseOperations(body.operations);
    checkRefs(operations);
    try {
        return await withDeadlockRetry(async (conn) => {
            // Claiming the id first makes a concurrent repeat wait here until this plan commits or rolls back.
            try {
                await conn.query(
                    `INSERT INTO applied_plans (user_uuid, plan_id, conversation_id, tool_call_id, operations, results, inverse)
                     VALUES (UUID_TO_BIN(?), ?, ?, ?, ?, '{}', '[]')`,
                    [uuid, plan_id, conversation_id ?? null, tool_call_id ?? null, JSON.stringify(operations)],
                );
            } catch (error) {
                if ((error as { errno?: number }).errno === 1062) throw new Duplicate();
                throw error;
            }
            if (conversation_id != null) {
                const [owned] = await conn.query<RowDataPacket[]>(
                    'SELECT 1 FROM conversations WHERE id = ? AND user_uuid = UUID_TO_BIN(?)',
                    [conversation_id, uuid],
                );
                if (owned.length === 0) throw new NotFoundError(`Conversation with id ${conversation_id} not found`);
            }
            // Lazy auto-finishing happens ahead of the snapshot, so Undo never reverses it.
            await autoFinishForgotten(conn, uuid, now);
            const tables = tablesFor(operations.map(op => op.entity));
            const before = await snapshot(uuid, tables);
            const outcome = await runOperations(uuid, operations, now);
            const inverse = diff(before, await snapshot(uuid, tables));
            // Stored as one JSON string: MySQL re-parses JSON numbers and can move the last digit.
            await conn.query(
                'UPDATE applied_plans SET results = ?, inverse = ? WHERE user_uuid = UUID_TO_BIN(?) AND plan_id = ?',
                [JSON.stringify(outcome), JSON.stringify(JSON.stringify(inverse)), uuid, plan_id],
            );
            return { plan_id, ...outcome };
        });
    } catch (error) {
        if (!(error instanceof Duplicate)) throw error;
        const stored = (await findPlan(uuid, plan_id))!;
        if (canonical(json(stored.operations)) !== canonical(operations)) {
            throw new PlanConflict('This plan id was already used for different operations');
        }
        const outcome = json<{ results: PlanResult[]; summary: string }>(stored.results);
        return { plan_id, ...outcome, already_applied: true, ...(stored.undone_at ? { undone: true } : {}) };
    }
}

const hasImpact = (entity: string): entity is typeof DELETE_IMPACT_ENTITIES[number] =>
    (DELETE_IMPACT_ENTITIES as readonly string[]).includes(entity);

/** What applying the operations would do, found by running them in a transaction that is always rolled back. */
export async function previewPlan(uuid: string, raw: Record<string, unknown>[], now: Date = new Date()): Promise<PlanPreview> {
    const operations = parseOperations(raw);
    checkRefs(operations);
    try {
        return await withDeadlockRetry(async () => {
            const impacts: PlanImpact[] = [];
            for (const [index, op] of operations.entries()) {
                if (op.op !== 'delete' || !hasImpact(op.entity) || typeof op.id !== 'number') continue;
                try {
                    impacts.push({ index, ...await deleteImpact(uuid, op.entity, op.id) });
                } catch (error) {
                    throw asPlanError(error, index, op);
                }
            }
            throw new Previewed({ ...await runOperations(uuid, operations, now), impacts });
        });
    } catch (error) {
        if (!(error instanceof Previewed)) throw error;
        const { results, summary, impacts } = error.outcome;
        // Ids of items the rolled-back run created name nothing.
        return {
            operations,
            results: results.map(({ variation_id: _variation, ...r }, i) =>
                ENTITIES.get(r.entity)!.ops[r.op].creates ? { ...r, id: null } : r),
            summary: operations.length === 1 ? null : summary,
            impacts,
        };
    }
}

/** Reverses a whole plan. Undoing an undone plan changes nothing. */
export async function undoPlan(uuid: string, planId: string): Promise<UndoPlanResponse> {
    return withDeadlockRetry(async (conn) => {
        const plan = await findPlan(uuid, planId, true);
        if (!plan) throw new NotFoundError(`Plan ${planId} not found`);
        if (plan.undone_at) return { plan_id: planId, undone: true, already_undone: true };
        await revert(conn, uuid, json<Change[]>(plan.inverse));
        await conn.query('UPDATE applied_plans SET undone_at = NOW() WHERE user_uuid = UUID_TO_BIN(?) AND plan_id = ?', [uuid, planId]);
        return { plan_id: planId, undone: true, already_undone: false };
    });
}
