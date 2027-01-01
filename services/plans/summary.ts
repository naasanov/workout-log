// The one-line description of an applied plan.
import type { PlanResult } from '../../shared/plans';

const NOUNS: Record<string, string> = {
    section: 'muscle group', movement: 'exercise', variation: 'variation', history_point: 'history entry',
    split: 'split', workout: 'workout', workout_exercise: 'exercise', set: 'set', body_weight_entry: 'weigh-in',
    food_entry: 'food', custom_food: 'custom food',
};

const count = (n: number, noun: string) =>
    `${n} ${n === 1 ? noun : noun.endsWith('y') ? `${noun.slice(0, -1)}ies` : `${noun}s`}`;

export function summarize(results: PlanResult[], only: string): string {
    if (results.length === 1) return only;
    const made = (entity: string, ...ops: string[]) => results.filter(r => r.entity === entity && ops.includes(r.op)).length;
    const parts = (entries: [number, string][]) => entries.filter(([n]) => n > 0).map(([n, noun]) => count(n, noun));
    const sections = made('section', 'create');
    if (sections) {
        return ['New routine', ...parts([[sections, 'muscle group'], [made('movement', 'create'), 'exercise']])].join(' · ');
    }
    const workouts = made('workout', 'start', 'log_past');
    if (workouts) {
        const head = workouts > 1 ? count(workouts, 'workout') : results.some(r => r.op === 'start') ? 'Workout started' : 'Workout logged';
        return [head, ...parts([[made('workout_exercise', 'create'), 'exercise'], [made('set', 'create'), 'set']])].join(' · ');
    }
    const [first] = results;
    if (NOUNS[first.entity] && results.every(r => r.op === 'create' && r.entity === first.entity)) {
        return `Added ${count(results.length, NOUNS[first.entity])}`;
    }
    return count(results.length, 'change');
}
