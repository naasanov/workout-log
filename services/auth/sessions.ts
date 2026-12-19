import { createHash, randomBytes } from 'crypto';
import type { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import pool from '../../database';

// How long an unused session stays valid. Using a session pushes this forward.
export const SESSION_IDLE_DAYS = 90;
export const SESSION_COOKIE = 'peak_session';
// Native clients opt in to a body token with `X-Peak-Client: native` and receive rotated tokens in this header.
export const NATIVE_CLIENT_HEADER = 'x-peak-client';
export const SESSION_TOKEN_HEADER = 'X-Peak-Session-Token';
// Writes to last_used_at/expires_at happen at most this often per session.
const TOUCH_INTERVAL_SECONDS = 60 * 60;
// A session's token rotates at most this often, on use.
const ROTATE_AFTER_SECONDS = 24 * 60 * 60;
// The pre-rotation token keeps working this long so parallel requests never lose their session.
const ROTATION_GRACE_SECONDS = 5 * 60;

const LEGACY_COOKIE = 'refreshToken';

export type ResolvedSession = { id: number; uuid: string };

export function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

function newRawToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Reads one cookie from the raw header, so it works on apps without cookie-parser. */
export function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    const value = part.slice(eq + 1).trim();
    try {
      return decodeURIComponent(value) || undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

// Secure everywhere except localhost, where http dev and e2e servers could not store it.
export function cookieAttributes(req: Request) {
  const host = req.hostname;
  const local = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  return { httpOnly: true, secure: !local, sameSite: 'lax' as const, path: '/' };
}

/** The token from `Authorization: Bearer <token>`, or undefined for a missing or non-bearer header. */
export function readBearer(req: Request): string | undefined {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(req.headers.authorization ?? '');
  return match?.[1];
}

export function isNativeClient(req: Request): boolean {
  return String(req.headers[NATIVE_CLIENT_HEADER] ?? '').toLowerCase() === 'native';
}

/** Hands a rotated token to the client the way it sent its session: header for bearer requests, cookie otherwise. */
function deliverToken(req: Request, res: Response, raw: string): void {
  if (readBearer(req)) res.setHeader(SESSION_TOKEN_HEADER, raw);
  else setSessionCookie(req, res, raw);
}

export function setSessionCookie(req: Request, res: Response, raw: string): void {
  res.cookie(SESSION_COOKIE, raw, { ...cookieAttributes(req), maxAge: SESSION_IDLE_DAYS * 24 * 60 * 60 * 1000 });
}

export function clearSessionCookie(req: Request, res: Response): void {
  res.clearCookie(SESSION_COOKIE, cookieAttributes(req));
}

/** Short device label such as "iPhone, Safari" for a future device list. */
export function userAgentLabel(ua: string | undefined): string | null {
  if (!ua) return null;
  const os = /iPhone/.test(ua) ? 'iPhone'
    : /iPad/.test(ua) ? 'iPad'
    : /Android/.test(ua) ? 'Android'
    : /Windows/.test(ua) ? 'Windows'
    : /Mac OS X|Macintosh/.test(ua) ? 'Mac'
    : /Linux/.test(ua) ? 'Linux'
    : null;
  const browser = /Edg\//.test(ua) ? 'Edge'
    : /OPR\/|Opera/.test(ua) ? 'Opera'
    : /Firefox|FxiOS/.test(ua) ? 'Firefox'
    : /Chrome|CriOS|HeadlessChrome/.test(ua) ? 'Chrome'
    : /Safari/.test(ua) ? 'Safari'
    : null;
  const label = [os, browser].filter(Boolean).join(', ');
  return label || ua.slice(0, 60);
}

/** Inserts a session for the user; the raw token returned here exists nowhere else. */
export async function createSession(uuid: string, userAgent: string | undefined): Promise<{ id: number; raw: string }> {
  const raw = newRawToken();
  const [result] = await pool.query<ResultSetHeader>(
    `INSERT INTO sessions (user_uuid, token_hash, expires_at, user_agent)
     VALUES (UUID_TO_BIN(?), ?, DATE_ADD(NOW(), INTERVAL ? DAY), ?)`,
    [uuid, hashToken(raw), SESSION_IDLE_DAYS, userAgentLabel(userAgent)],
  );
  return { id: result.insertId, raw };
}

/**
 * Creates a session: the one call every sign-in path makes. Native clients (X-Peak-Client: native)
 * get the raw token back to put in the response body and no cookie; everyone else gets the cookie and null.
 */
export async function startSession(req: Request, res: Response, uuid: string): Promise<string | null> {
  const { raw } = await createSession(uuid, req.headers['user-agent']);
  if (isNativeClient(req)) return raw;
  setSessionCookie(req, res, raw);
  return null;
}

/** Deletes the session a raw token belongs to (current or in its rotation grace). */
export async function endSessionByToken(raw: string): Promise<void> {
  const hash = hashToken(raw);
  await pool.query('DELETE FROM sessions WHERE token_hash = ? OR previous_token_hash = ?', [hash, hash]);
}

export async function endAllSessions(uuid: string): Promise<void> {
  await pool.query('DELETE FROM sessions WHERE user_uuid = UUID_TO_BIN(?)', [uuid]);
  await pool.query('DELETE FROM tokens WHERE user_uuid = UUID_TO_BIN(?)', [uuid]);
}

export async function endOtherSessions(uuid: string, keepSessionId: number): Promise<void> {
  await pool.query('DELETE FROM sessions WHERE user_uuid = UUID_TO_BIN(?) AND id <> ?', [uuid, keepSessionId]);
  await pool.query('DELETE FROM tokens WHERE user_uuid = UUID_TO_BIN(?)', [uuid]);
}

/**
 * Looks the token up (one indexed query) and applies sliding expiry and rotation.
 * Returns null for a missing, unknown or expired session; a database failure throws.
 * Renewal and rotation writes are best effort: failing one never fails the request.
 */
export async function resolveSession(req: Request, res: Response, raw: string): Promise<ResolvedSession | null> {
  const hash = hashToken(raw);
  const [[row]] = await pool.query<RowDataPacket[]>(
    `SELECT id, BIN_TO_UUID(user_uuid) AS uuid,
            expires_at > NOW() AS live,
            token_hash = ? AS is_current,
            TIMESTAMPDIFF(SECOND, last_used_at, NOW()) AS since_used,
            TIMESTAMPDIFF(SECOND, COALESCE(rotated_at, created_at), NOW()) AS token_age,
            TIMESTAMPDIFF(SECOND, rotated_at, NOW()) AS since_rotated
     FROM sessions
     WHERE token_hash = ? OR previous_token_hash = ?`,
    [hash, hash, hash],
  );
  if (!row || !row.live) return null;

  const isCurrent = Boolean(row.is_current);
  if (!isCurrent) {
    // Only the grace window keeps a rotated-out token alive.
    if (row.since_rotated === null || row.since_rotated > ROTATION_GRACE_SECONDS) return null;
    if (row.since_rotated >= LOST_ROTATION_SECONDS) await reissueLostRotation(req, res, row.id, hash);
    return { id: row.id, uuid: row.uuid };
  }

  try {
    if (row.token_age >= ROTATE_AFTER_SECONDS) {
      const next = newRawToken();
      const [result] = await pool.query<ResultSetHeader>(
        `UPDATE sessions
         SET previous_token_hash = token_hash, token_hash = ?, rotated_at = NOW(),
             last_used_at = NOW(), expires_at = DATE_ADD(NOW(), INTERVAL ? DAY)
         WHERE id = ? AND token_hash = ?`,
        [hashToken(next), SESSION_IDLE_DAYS, row.id, hash],
      );
      // Zero rows means a parallel request rotated first; it sets the cookie.
      if (result.affectedRows === 1) deliverToken(req, res, next);
    } else if (row.since_used >= TOUCH_INTERVAL_SECONDS) {
      await pool.query(
        `UPDATE sessions SET last_used_at = NOW(), expires_at = DATE_ADD(NOW(), INTERVAL ? DAY) WHERE id = ?`,
        [SESSION_IDLE_DAYS, row.id],
      );
      // A bearer token is unchanged by a renewal; only the cookie's lifetime needs extending.
      if (!readBearer(req)) setSessionCookie(req, res, raw);
    }
  } catch (error) {
    console.error('[auth] session renewal failed', error);
  }
  return { id: row.id, uuid: row.uuid };
}

// The old token still in use this long after a rotation means the response carrying the
// new token never arrived (app killed, network drop): that device gets a fresh token.
const LOST_ROTATION_SECONDS = 60;

async function reissueLostRotation(req: Request, res: Response, sessionId: number, previousHash: string): Promise<void> {
  const next = newRawToken();
  try {
    const [result] = await pool.query<ResultSetHeader>(
      `UPDATE sessions SET token_hash = ?, rotated_at = NOW(), last_used_at = NOW(),
              expires_at = DATE_ADD(NOW(), INTERVAL ? DAY)
       WHERE id = ? AND previous_token_hash = ?`,
      [hashToken(next), SESSION_IDLE_DAYS, sessionId, previousHash],
    );
    if (result.affectedRows === 1) deliverToken(req, res, next);
  } catch (error) {
    console.error('[auth] session reissue failed', error);
  }
}

// One-time migration path from the old refresh-token cookie; delete this function and its
// call in sessionFromRequest once every pre-sessions cookie has expired (7 days after cutover).
async function sessionFromLegacyCookie(req: Request, res: Response): Promise<ResolvedSession | null> {
  const legacy = readCookie(req, LEGACY_COOKIE);
  const secret = process.env.REFRESH_TOKEN_SECRET;
  if (!legacy || !secret) return null;

  const [[row]] = await pool.query<RowDataPacket[]>(
    'SELECT BIN_TO_UUID(user_uuid) AS uuid FROM tokens WHERE token = ? AND expires_at > NOW()',
    [legacy],
  );
  if (!row) return null;
  try {
    const payload = jwt.verify(legacy, secret) as { uuid?: string };
    if (payload.uuid !== row.uuid) return null;
  } catch {
    return null;
  }

  const { id, raw } = await createSession(row.uuid, req.headers['user-agent']);
  setSessionCookie(req, res, raw);
  res.clearCookie(LEGACY_COOKIE, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/' });
  // The tokens row is left for the purge job so requests already in flight with the old cookie also migrate.
  return { id, uuid: row.uuid };
}

/**
 * The signed-in session for a request, or null. Throws on a database failure.
 * An Authorization bearer token wins over the cookie and is never retried against it.
 */
export async function sessionFromRequest(req: Request, res: Response): Promise<ResolvedSession | null> {
  const bearer = readBearer(req);
  if (bearer) return resolveSession(req, res, bearer);
  const raw = readCookie(req, SESSION_COOKIE);
  if (raw) {
    const session = await resolveSession(req, res, raw);
    if (!session) clearSessionCookie(req, res);
    return session;
  }
  return sessionFromLegacyCookie(req, res);
}
