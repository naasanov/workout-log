// The "Did you mean that?" rule for a new weigh-in, as plain functions of the data. The app asks the
// user to confirm; the public API cannot ask, so it rejects. Hard stops are checked separately.
export const MAX_WEIGH_IN_LB = 1500;
export const MAX_YEARS_BACK = 20;

export interface PlausibilityInput {
    weightLb: number;
    /** The most recent stored weigh-in in pounds, or null with no history. */
    latestLb: number | null;
    /** The weigh-in's calendar day, YYYY-MM-DD. */
    date: string;
    /** The user's local today, YYYY-MM-DD. */
    today: string;
}

export interface Implausible {
    field: 'weight' | 'date';
    reason: 'double' | 'half' | 'old';
}

export function findImplausible({ weightLb, latestLb, date, today }: PlausibilityInput): Implausible | null {
    if (latestLb !== null && latestLb > 0) {
        if (weightLb > latestLb * 2) return { field: 'weight', reason: 'double' };
        if (weightLb < latestLb / 2) return { field: 'weight', reason: 'half' };
    }
    const [y, m, d] = today.split('-').map(Number);
    const cutoff = new Date(Date.UTC(y - MAX_YEARS_BACK, m - 1, d)).toISOString().slice(0, 10);
    if (date < cutoff) return { field: 'date', reason: 'old' };
    return null;
}
