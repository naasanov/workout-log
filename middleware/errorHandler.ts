import type { NextFunction, Request, Response } from 'express';
import { ValidationError } from '../utils/validate';

// Mounted last. ValidationError becomes 400 `{ message, fieldErrors }`; 4xx
// errors from Express itself (bad JSON, oversize body) keep their status; the
// rest become a JSON 500 `{ message }` so async handlers can simply throw.
export function errorHandler(err: unknown, req: Request, res: Response, next: NextFunction): void {
    if (res.headersSent) {
        next(err);
        return;
    }
    if (err instanceof ValidationError) {
        res.status(400).json({ message: err.message, fieldErrors: err.fieldErrors });
        return;
    }
    const status = (err as { status?: unknown } | null)?.status;
    if (typeof status === 'number' && status >= 400 && status < 500) {
        res.status(status).json({ message: err instanceof Error ? err.message : 'Bad request' });
        return;
    }
    console.error(`[server]: Unhandled error on ${req.method} ${req.originalUrl}`, err);
    res.status(500).json({ message: 'Internal server error' });
}

// Express 5 leaves req.body undefined when no body was sent; handlers written
// for Express 4 destructure it directly, so default it to an empty object.
export function defaultEmptyBody(req: Request, res: Response, next: NextFunction): void {
    if (req.body === undefined) req.body = {};
    next();
}
