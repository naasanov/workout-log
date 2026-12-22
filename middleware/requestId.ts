import type { NextFunction, Request, Response } from 'express';
import type { RowDataPacket } from 'mysql2';
import pool from '../database';

// A pending row this old belongs to a request whose process died, so a retry may take it over.
const PENDING_TAKEOVER_SECONDS = 300;
const REQUEST_ID_PATTERN = /^[\x21-\x7e]{1,128}$/;
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function badRequestId(res: Response, message: string): void {
    res.status(400).json({ message, fieldErrors: { requestId: message } });
}

async function reserve(uuid: string, id: string, method: string, path: string): Promise<boolean> {
    const [result] = await pool.query<import('mysql2').ResultSetHeader>(
        `INSERT IGNORE INTO api_request_ids (user_uuid, request_id, method, path) VALUES (UUID_TO_BIN(?), ?, ?, ?)`,
        [uuid, id, method, path],
    );
    return result.affectedRows === 1;
}

/**
 * Reads the request ID (Idempotency-Key header, else body.requestId) on a public write. A repeat of an ID
 * already completed for this user replays the stored 2xx response; only successes are stored, so a failed
 * call can be retried under the same ID. Without an ID the request runs as before.
 */
export async function acceptRequestId(req: Request, res: Response, next: NextFunction): Promise<any> {
    if (READ_METHODS.has(req.method)) return next();

    const body = req.body as Record<string, unknown> | undefined;
    const hasBodyId = !!body && typeof body === 'object' && !Array.isArray(body) && 'requestId' in body;
    const bodyId = hasBodyId ? body!.requestId : undefined;
    if (hasBodyId) delete body!.requestId;

    const headerId = req.headers['idempotency-key'];
    const raw = typeof headerId === 'string' && headerId !== '' ? headerId : bodyId;
    if (raw === undefined || raw === null) return next();
    if (typeof raw !== 'string' || !REQUEST_ID_PATTERN.test(raw)) {
        return badRequestId(res, 'requestId must be 1 to 128 printable characters with no spaces');
    }

    const { uuid } = res.locals.user;
    const method = req.method;
    const path = req.path.slice(0, 255);
    try {
        let owned = await reserve(uuid, raw, method, path);
        if (!owned) {
            const [[row]] = await pool.query<RowDataPacket[]>(
                `SELECT method, path, state, status_code, response_body,
                        TIMESTAMPDIFF(SECOND, created_at, NOW()) AS age
                 FROM api_request_ids WHERE user_uuid = UUID_TO_BIN(?) AND request_id = ?`,
                [uuid, raw],
            );
            if (row && row.state === 'pending' && row.age > PENDING_TAKEOVER_SECONDS) {
                await pool.query(
                    `DELETE FROM api_request_ids WHERE user_uuid = UUID_TO_BIN(?) AND request_id = ? AND state = 'pending'`,
                    [uuid, raw],
                );
                owned = await reserve(uuid, raw, method, path);
            } else if (row) {
                if (row.method !== method || row.path !== path) {
                    return res.status(422).json({
                        message: `requestId ${raw} was already used for ${row.method} ${row.path}; use a new ID for a different request`,
                        fieldErrors: { requestId: 'already used for a different request' },
                    });
                }
                if (row.state === 'pending') {
                    return res.status(409).json({ message: `A request with requestId ${raw} is still being processed; retry shortly` });
                }
                res.setHeader('Idempotent-Replay', 'true');
                return res.status(row.status_code).json(JSON.parse(row.response_body));
            }
            if (!owned) return res.status(409).json({ message: `A request with requestId ${raw} is still being processed; retry shortly` });
        }
    } catch (error) {
        console.error('[requestId] reserve failed:', error);
        return res.status(500).json({ message: 'Internal server error' });
    }

    res.locals.requestId = raw;
    const send = res.json.bind(res);
    res.json = (payload: unknown) => {
        const status = res.statusCode;
        const settle = status >= 200 && status < 300
            ? pool.query(
                `UPDATE api_request_ids SET state = 'done', status_code = ?, response_body = ?
                 WHERE user_uuid = UUID_TO_BIN(?) AND request_id = ?`,
                [status, JSON.stringify(payload ?? null), uuid, raw],
            )
            : pool.query(`DELETE FROM api_request_ids WHERE user_uuid = UUID_TO_BIN(?) AND request_id = ?`, [uuid, raw]);
        settle.catch((error) => console.error('[requestId] settle failed:', error)).finally(() => send(payload));
        return res;
    };
    next();
}

/** Route-level guard for endpoints that must carry a request ID. */
export function requireRequestId(req: Request, res: Response, next: NextFunction): void {
    if (res.locals.requestId) return next();
    badRequestId(res, 'requestId is required: send an Idempotency-Key header or a requestId body field');
}
