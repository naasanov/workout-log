import type { NextFunction, Request, Response } from 'express';

export const KEY_TEMPLATES = ['log_food', 'log_weight'] as const;
export type KeyTemplate = (typeof KEY_TEMPLATES)[number];

// The single endpoint each limited key may call, as `METHOD path` relative to /api/v1.
const TEMPLATE_ENDPOINT: Record<KeyTemplate, { method: string; path: string; what: string }> = {
    log_food: { method: 'POST', path: '/nutrition/entry', what: 'logging food' },
    log_weight: { method: 'POST', path: '/body-weight', what: 'logging weight' },
};

/**
 * A key with a scope may call only its template's endpoint. This is a 403 (not a 404) because the
 * refused resource is the key's own permission, not another user's data.
 */
export function enforceKeyScope(req: Request, res: Response, next: NextFunction): any {
    const scope = res.locals.apiKeyScope as string | null | undefined;
    if (!scope) return next();
    const allowed = TEMPLATE_ENDPOINT[scope as KeyTemplate];
    if (allowed && req.method === allowed.method && req.path === allowed.path) return next();
    const limit = allowed
        ? `This API key is limited to ${allowed.what} (${allowed.method} /api/v1${allowed.path})`
        : 'This API key has an unrecognized scope';
    return res.status(403).json({
        message: `${limit} and cannot call ${req.method} /api/v1${req.path}. Use a full-access API key for other endpoints.`,
    });
}
