import { NotFoundError } from '../workouts/errors';

/** A missing or foreign row named by a particular field of an operation. */
export class MissingRow extends NotFoundError {
    constructor(readonly field: string, what: string) {
        super(`${what} not found`);
    }
}

/** A failed operation; nothing was written. `path` is operations.<index>[.<field>]. */
export class PlanError extends Error {
    constructor(readonly status: number, readonly index: number, readonly path: string, readonly detail: string) {
        super(`Operation ${index + 1} failed: ${detail}`);
    }
}

export class PlanConflict extends Error {
    readonly status = 409;
}
