// Public API weigh-ins: validates like the app's sheet (hard stops, then the "Did you mean that?" check,
// which the API answers with a rejection) and applies the same-day replace or add choice.
import { toStoredLb, fromStoredLb, type WeightUnit } from '../../shared/pure/units';
import { ValidationError } from '../../utils/validate';
import { getUserTimeZone, localNowIn } from '../time/userToday';
import { shiftDateString, zonedInstant } from '../time/zoned';
import * as store from './store';
import { MAX_WEIGH_IN_LB, findImplausible } from './plausibility';

export type WeighInMode = 'replace' | 'add';

/** A value the app would question with "Did you mean that?"; the route answers 422. */
export class ImplausibleWeighInError extends Error {
    readonly fieldErrors: Record<string, string>;
    constructor(field: string, message: string) {
        super(message);
        this.name = 'ImplausibleWeighInError';
        this.fieldErrors = { [field]: message };
    }
}

export interface LogWeighInInput {
    weight: number;
    unit: WeightUnit;
    date?: string;
    mode: WeighInMode;
    now?: Date;
}

export interface LoggedWeighIn {
    id: number;
    date: string;
    weight: number;
    unit: WeightUnit;
    replaced: number;
}

export async function logWeighIn(userUuid: string, input: LogWeighInInput): Promise<LoggedWeighIn> {
    const timeZone = await getUserTimeZone(userUuid);
    const today = localNowIn(timeZone, input.now).date;
    const date = input.date ?? today;
    const weightLb = toStoredLb(input.weight, input.unit);

    if (date > today) throw new ValidationError('Invalid value for date: must not be in the future', { date: 'must not be in the future' });
    if (weightLb > MAX_WEIGH_IN_LB) throw new ValidationError('Invalid value for weight: is too large', { weight: 'is too large' });

    const latest = await store.latestEntry(userUuid);
    const problem = findImplausible({ weightLb, latestLb: latest ? latest.weight : null, date, today });
    if (problem) {
        if (problem.field === 'date') {
            throw new ImplausibleWeighInError('date', `The date ${date} is more than 20 years ago. Check the date; nothing was saved.`);
        }
        const shown = `${fromStoredLb(latest!.weight, input.unit)} ${input.unit}`;
        const relation = problem.reason === 'double' ? 'more than double' : 'less than half';
        throw new ImplausibleWeighInError(
            'weight',
            `A weight of ${input.weight} ${input.unit} is ${relation} your latest weigh-in (${shown}). Check the value and unit; nothing was saved.`,
        );
    }

    // Noon in the user's zone keeps the stored instant on the intended calendar day.
    const at = zonedInstant(date, 12, timeZone);
    let id: number;
    let replaced = 0;
    if (input.mode === 'replace') {
        ({ id, replaced } = await store.replaceEntriesInRange(
            userUuid, zonedInstant(date, 0, timeZone), zonedInstant(shiftDateString(date, 1), 0, timeZone), weightLb, at,
        ));
    } else {
        id = await store.createEntry(userUuid, weightLb, at);
    }
    return { id, date, weight: fromStoredLb(weightLb, input.unit), unit: input.unit, replaced };
}

export interface WeighInRow { id: number; date: string; weight: number; unit: WeightUnit; loggedAt: string }

/** Weigh-ins whose local calendar day falls in from..to (inclusive, either optional), oldest first. */
export async function listWeighIns(
    userUuid: string,
    unit: WeightUnit,
    range: { from?: string; to?: string },
): Promise<WeighInRow[]> {
    const timeZone = await getUserTimeZone(userUuid);
    const from = range.from ? zonedInstant(range.from, 0, timeZone).toISOString() : undefined;
    const to = range.to ? new Date(zonedInstant(shiftDateString(range.to, 1), 0, timeZone).getTime() - 1).toISOString() : undefined;
    const rows = await store.listEntries(userUuid, from, to);
    return rows.map((r) => ({
        id: r.id,
        date: localNowIn(timeZone, new Date(r.date)).date,
        weight: fromStoredLb(r.weight, unit),
        unit,
        loggedAt: new Date(r.date).toISOString(),
    }));
}
