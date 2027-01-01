// Plan entities of body weight: weigh-ins and the target. Weights default to the body weight unit.
import { RowDataPacket } from 'mysql2';
import { z } from 'zod';
import pool from '../../database';
import * as store from '../bodyWeight/store';
import * as target from '../bodyWeight/target';
import { findImplausible, MAX_WEIGH_IN_LB } from '../bodyWeight/plausibility';
import { resolveApiUnit, weightUnitSchema } from '../units';
import { getUserTimeZone, localNowIn } from '../time/userToday';
import { zonedInstant } from '../time/zoned';
import { fromStoredLb, toStoredLb, type WeightUnit } from '../../shared/pure/units';
import { ValidationError } from '../../utils/validate';
import { MissingRow } from './errors';
import type { Area, EntityDef } from './types';

const weight = z.number({ error: 'must be a number' }).positive('must be greater than 0');

function fail(field: string, message: string): never {
    throw new ValidationError(`Invalid value for ${field}: ${message}`, { [field]: message });
}

async function ownedEntry(uuid: string, entryId: number): Promise<{ weight: number; date: Date }> {
    const [[row]] = await pool.query<RowDataPacket[]>(
        'SELECT weight, date FROM body_weight WHERE id = ? AND user_uuid = UUID_TO_BIN(?)',
        [entryId, uuid],
    );
    if (!row) throw new MissingRow('id', `Weigh-in with id ${entryId}`);
    return row as { weight: number; date: Date };
}

/** The same hard stops and "Did you mean that?" rule a new weigh-in gets; a plan cannot ask, so it rejects. */
async function checkWeighIn(uuid: string, weightLb: number, date: string, today: string, unit: WeightUnit, except?: number) {
    if (date > today) fail('date', 'must not be in the future');
    if (weightLb > MAX_WEIGH_IN_LB) fail('weight', 'is too large');
    const [[latest]] = await pool.query<RowDataPacket[]>(
        'SELECT weight FROM body_weight WHERE user_uuid = UUID_TO_BIN(?) AND id <> ? ORDER BY date DESC, id DESC LIMIT 1',
        [uuid, except ?? 0],
    );
    const problem = findImplausible({ weightLb, latestLb: latest ? Number(latest.weight) : null, date, today });
    if (!problem) return;
    if (problem.field === 'date') fail('date', 'is more than 20 years ago');
    const relation = problem.reason === 'double' ? 'more than double' : 'less than half';
    fail('weight', `is ${relation} your latest weigh-in (${fromStoredLb(Number(latest.weight), unit)} ${unit}); check the value and unit`);
}

const entry: EntityDef = {
    entity: 'body_weight_entry',
    fields: { weight, unit: weightUnitSchema, date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD') },
    ops: {
        create: { need: ['weight'], may: ['date', 'unit'], creates: true },
        update: { need: ['id'], may: ['weight', 'date', 'unit'], some: true },
        delete: { need: ['id'] },
    },
    refs: { id: ['body_weight_entry'] },
    async apply(op, { uuid, now }) {
        const unit = await resolveApiUnit(uuid, op.unit, 'bodyWeight');
        const current = op.op === 'create' ? null : await ownedEntry(uuid, op.id);
        if (op.op === 'delete') {
            await store.deleteEntry(uuid, op.id);
            const name = `${fromStoredLb(current!.weight, unit)} ${unit}`;
            return { id: op.id, name, summary: `Deleted the ${name} weigh-in` };
        }
        const zone = await getUserTimeZone(uuid);
        const today = localNowIn(zone, now).date;
        const currentDay = current ? localNowIn(zone, current.date).date : today;
        const day: string = op.date ?? currentDay;
        const weightLb = op.weight === undefined ? current!.weight : toStoredLb(op.weight, unit);
        await checkWeighIn(uuid, weightLb, day, today, unit, current ? op.id : undefined);
        const name = `${fromStoredLb(weightLb, unit)} ${unit}`;
        // Noon in the user's zone keeps the stored instant on the intended calendar day.
        if (!current) {
            return { id: await store.createEntry(uuid, weightLb, zonedInstant(day, 12, zone)), name, summary: `Logged ${name}` };
        }
        await store.updateEntry(uuid, op.id, {
            weight: op.weight === undefined ? undefined : weightLb,
            date: day === currentDay ? undefined : zonedInstant(day, 12, zone),
        });
        if (op.weight === undefined && day === currentDay) return { id: op.id, name, summary: 'No change to the weigh-in' };
        return { id: op.id, name, summary: `Updated the weigh-in to ${name}` };
    },
};

const targetWeight: EntityDef = {
    entity: 'body_weight_target',
    fields: { weight, unit: weightUnitSchema },
    ops: { set: { need: ['weight'], may: ['unit'] }, clear: {} },
    refs: {},
    async apply(op, { uuid }) {
        if (op.op === 'clear') {
            await target.clearTarget(uuid);
            return { summary: 'Removed the target weight' };
        }
        const unit = await resolveApiUnit(uuid, op.unit, 'bodyWeight');
        const lb = toStoredLb(op.weight, unit);
        if (lb > MAX_WEIGH_IN_LB) fail('weight', 'is too large');
        await target.setTarget(uuid, fromStoredLb(lb, 'lb'));
        const name = `${fromStoredLb(lb, unit)} ${unit}`;
        return { name, summary: `Set the target weight to ${name}` };
    },
};

export const bodyWeight: Area = {
    group: 'bodyWeight',
    entities: [entry, targetWeight],
    tables: [{
        table: 'body_weight', pk: 'id', order: 80, softDelete: false, ownerColumn: 'user_uuid', floats: ['weight'],
        selects: ['SELECT t.* FROM body_weight t WHERE t.user_uuid = UUID_TO_BIN(?)'],
    }],
};
