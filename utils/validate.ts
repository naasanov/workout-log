import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { z } from 'zod';

// Thrown by the parse helpers below; the central error middleware answers it
// with 400 and `{ message, fieldErrors }`.
export class ValidationError extends Error {
    readonly fieldErrors: Record<string, string>;

    constructor(message: string, fieldErrors: Record<string, string>) {
        super(message);
        this.name = 'ValidationError';
        this.fieldErrors = fieldErrors;
    }
}

const ROOT_KEY = '_root';

function pathKey(path: ReadonlyArray<PropertyKey>): string {
    return path.length === 0 ? ROOT_KEY : path.map(String).join('.');
}

// Builds the error from a zod failure: fieldErrors holds the first message per
// dotted path, and `message` is a sentence naming the first issue's field.
export function toValidationError(error: z.ZodError): ValidationError {
    const fieldErrors: Record<string, string> = {};
    for (const issue of error.issues) {
        const key = pathKey(issue.path);
        if (!(key in fieldErrors)) fieldErrors[key] = issue.message;
    }
    const first = error.issues[0];
    const key = first ? pathKey(first.path) : ROOT_KEY;
    const message = !first
        ? 'Invalid request'
        : key === ROOT_KEY
            ? `Invalid request: ${first.message}`
            : `Invalid value for ${key}: ${first.message}`;
    return new ValidationError(message, fieldErrors);
}

export function parseWith<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
    const result = schema.safeParse(value);
    if (!result.success) throw toValidationError(result.error);
    return result.data;
}

export function parseBody<S extends z.ZodType>(schema: S, req: Request): z.output<S> {
    return parseWith(schema, req.body);
}

export function parseQuery<S extends z.ZodType>(schema: S, req: Request): z.output<S> {
    return parseWith(schema, req.query);
}

export function parseParams<S extends z.ZodType>(schema: S, req: Request): z.output<S> {
    return parseWith(schema, req.params);
}

interface ValidateSchemas {
    body?: z.ZodType;
    query?: z.ZodType;
    params?: z.ZodType;
}

// Middleware form. Parsed values land in `res.locals.validated`, and
// `req.body` is replaced with the parsed body (req.query is read-only in Express 5).
export function validate(schemas: ValidateSchemas): RequestHandler {
    return (req: Request, res: Response, next: NextFunction) => {
        try {
            const validated: { body?: unknown; query?: unknown; params?: unknown } = {};
            if (schemas.body) validated.body = parseBody(schemas.body, req);
            if (schemas.query) validated.query = parseQuery(schemas.query, req);
            if (schemas.params) validated.params = parseParams(schemas.params, req);
            if ('body' in validated) req.body = validated.body;
            res.locals.validated = validated;
            next();
        } catch (error) {
            next(error);
        }
    };
}
