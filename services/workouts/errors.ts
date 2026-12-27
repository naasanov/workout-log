// Errors the session services throw and the error middleware answers by status.
export { ConflictError } from './order';

/** 404 for anything missing or owned by someone else, so ids stay unenumerable. */
export class NotFoundError extends Error {
    readonly status = 404;
}
