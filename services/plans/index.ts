// The plan registry. A new area is one file here exporting an Area, listed in AREAS.
import { z } from 'zod';
import { refNameSchema, idRefSchema } from '../../shared/plans';
import { records } from './records';
import { training } from './training';
import { bodyWeight } from './bodyWeight';
import { nutrition } from './nutrition';
import { settings } from './settings';
import type { Area, EntityDef, TableSpec } from './types';

const AREAS: Area[] = [records, training, bodyWeight, nutrition, settings];

export const ENTITIES = new Map<string, EntityDef>(AREAS.flatMap(a => a.entities).map(e => [e.entity, e]));

export const TABLES: TableSpec[] = AREAS.flatMap(a => a.tables).sort((a, b) => a.order - b.order);

/** The tables a plan with these entities can change. */
export function tablesFor(entities: Iterable<string>): TableSpec[] {
    const named = new Set(entities);
    const groups = new Set(AREAS.filter(a => a.entities.some(e => named.has(e.entity))).map(a => a.group)).add('settings');
    const tables = new Set(AREAS.filter(a => groups.has(a.group)).flatMap(a => a.tables));
    return TABLES.filter(t => tables.has(t));
}

/** One compact branch per entity; which fields each op takes is checked on top. */
function branch(def: EntityDef) {
    const fields = Object.fromEntries(Object.entries({ id: idRefSchema, ...def.fields }).map(([k, v]) => [k, v.optional()]));
    return z.object({
        ...fields,
        entity: z.literal(def.entity),
        op: z.enum(Object.keys(def.ops) as [string, ...string[]]),
        ref: refNameSchema.optional(),
    }).strict().superRefine((value: Record<string, unknown>, ctx) => {
        const rule = def.ops[value.op as string];
        if (!rule) return;
        const issue = (field: string, message: string) => ctx.addIssue({ code: 'custom', path: [field], message });
        const allowed = new Set(['op', 'entity', ...(rule.creates ? ['ref'] : [])]);
        for (const need of rule.need ?? []) {
            const choices = need.split('|');
            choices.forEach(c => allowed.add(c));
            const sent = choices.filter(c => value[c] !== undefined).length;
            if (sent === 0) issue(choices[0], choices.length > 1 ? `one of ${choices.join(' or ')} is required` : 'is required');
            if (sent > 1) issue(choices[1], `send only one of ${choices.join(' or ')}`);
        }
        rule.may?.forEach(f => allowed.add(f));
        for (const key of Object.keys(value)) {
            if (value[key] !== undefined && !allowed.has(key)) issue(key, `is not used by ${value.op as string}`);
        }
        if (rule.some && !rule.may!.some(f => value[f] !== undefined)) issue(rule.may![0], `send at least one of ${rule.may!.join(', ')}`);
    });
}

const branches = [...ENTITIES.values()].map(branch);

export const operationSchema = z.discriminatedUnion('entity', branches as unknown as [typeof branches[number], ...typeof branches]);

export const operationsSchema = z.object({ operations: z.array(operationSchema) });
