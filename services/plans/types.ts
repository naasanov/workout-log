// What an entity and a journaled table declare to the plan engine.
import { z } from 'zod';
import type { PlanResult } from '../../shared/plans';

export type OpRule = {
    /** Fields the op requires; "a|b" means exactly one of them. */
    need?: string[];
    may?: string[];
    /** At least one of `may` must be sent. */
    some?: boolean;
    /** The op makes a new item, so it may carry a `ref`. */
    creates?: boolean;
};

export type PlanContext = {
    uuid: string;
    now: Date;
    /** Exercises this plan created that still hold only their default variation: movement id to variation id. */
    placeholders: Map<number, number>;
    /** Removes the default variation of a plan-created exercise once it has a real one. */
    dropPlaceholder(movementId: number): Promise<void>;
};

export type Applied = {
    id?: number | null;
    name?: string;
    variation_id?: number;
    calories?: number;
    /** The plan's summary line when this is its only operation. */
    summary: string;
};

export type Op<F> = { op: string; entity: string; ref?: string; id: number } & F;

export type EntityDef = {
    entity: string;
    /** One field list shared by every op of the entity; `id` is included by the branch builder. */
    fields: Record<string, z.ZodType>;
    ops: Record<string, OpRule>;
    /** Fields holding ids, with the entities a ref there may name. */
    refs: Record<string, string[]>;
    apply(op: Op<any>, ctx: PlanContext): Promise<Applied>;
};

/** A table Undo covers. Selects take the user's uuid and return the user's rows, deleted ones included. */
export type TableSpec = {
    table: string;
    pk: string;
    /** Parents sort before children. */
    order: number;
    selects: string[];
    /** FLOAT columns, read as doubles so a restored value is bit-exact. */
    floats?: string[];
    /** Caches: restored by Undo but never a reason to refuse it. */
    derived?: string[];
    softDelete: boolean;
    /** Column holding the owner, set again when a hard-deleted row is reinserted. */
    ownerColumn?: string;
    /** The one row per user: updated in place, found by the owner. */
    singleton?: boolean;
    /** Parent links a live row needs after Undo. */
    parents?: { column: string; table: string; when?: (row: Record<string, unknown>) => boolean }[];
    /** A column MySQL bumps on every update, which Undo must leave alone. */
    autoUpdated?: string;
    /** Rows rewritten whole with this parent column's row, so a missing one means the parent was edited. */
    ownedBy?: string;
    /** Columns of child tables that must not point at a row Undo removes. */
    children?: { table: string; column: string }[];
};

/** Undo reads only the tables of the groups a plan touches, plus settings, which every group may change. */
export type AreaGroup = 'workouts' | 'bodyWeight' | 'nutrition' | 'settings';

export type Area = { group: AreaGroup; entities: EntityDef[]; tables: TableSpec[] };

export type ResultRow = PlanResult;
