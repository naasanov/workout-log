import { createHmac, randomBytes, timingSafeEqual, createHash } from 'crypto';
import type { Request, Response } from 'express';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import pool from '../../database';
import { external } from '../external';
import { findInviterUuid, withFreshInviteCode } from './inviteCodes';
import { cookieAttributes, endAllSessions, hashToken, readCookie, type ResolvedSession } from './sessions';
import type { GoogleIdentity } from '../external/types';

export const OAUTH_COOKIE = 'peak_google_oauth';
export const PENDING_COOKIE = 'peak_google_pending';
const COOKIE_PATH = '/api/auth/google';
const OAUTH_TTL_SECONDS = 10 * 60;
const PENDING_TTL_SECONDS = 15 * 60;
// A deletion re-confirm through Google stays good this long.
export const REAUTH_WINDOW_MINUTES = 5;

export type GoogleIntent = 'signin' | 'signup' | 'reauth';
export type GoogleErrorCode = 'denied' | 'state' | 'unverified' | 'invite_required' | 'invite_invalid' | 'failed';

type OauthState = { state: string; verifier: string; intent: GoogleIntent; invite: string | null; exp: number };

// Cookie-parser has no secret here, so the OAuth state cookie carries its own HMAC.
function signingKey(): string | null {
  return process.env.REFRESH_TOKEN_SECRET || process.env.GOOGLE_CLIENT_SECRET || null;
}

function sign(payload: string, key: string): string {
  return createHmac('sha256', key).update(payload).digest('base64url');
}

export function encodeOauthState(value: OauthState): string | null {
  const key = signingKey();
  if (!key) return null;
  const payload = Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${payload}.${sign(payload, key)}`;
}

export function decodeOauthState(raw: string | undefined): OauthState | null {
  const key = signingKey();
  if (!raw || !key) return null;
  const [payload, mac] = raw.split('.');
  if (!payload || !mac) return null;
  const expected = Buffer.from(sign(payload, key));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const value = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as OauthState;
    return value.exp > Date.now() ? value : null;
  } catch {
    return null;
  }
}

export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

export function newOauthState(intent: GoogleIntent, invite: string | null) {
  const state = randomBytes(24).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  return { state, verifier, intent, invite, exp: Date.now() + OAUTH_TTL_SECONDS * 1000 };
}

export function setOauthCookie(req: Request, res: Response, value: string): void {
  res.cookie(OAUTH_COOKIE, value, { ...cookieAttributes(req), path: COOKIE_PATH, maxAge: OAUTH_TTL_SECONDS * 1000 });
}

export function clearOauthCookie(req: Request, res: Response): void {
  res.clearCookie(OAUTH_COOKIE, { ...cookieAttributes(req), path: COOKIE_PATH });
}

export function clearPendingCookie(req: Request, res: Response): void {
  res.clearCookie(PENDING_COOKIE, { ...cookieAttributes(req), path: COOKIE_PATH });
}

export function googleConfigured(): boolean {
  return external().google.isConfigured();
}

/** Where a redirect lands: FRONTEND_URL when the client runs on another origin, else same-origin. */
export function frontendPath(path: string): string {
  const base = process.env.FRONTEND_URL;
  return base ? `${base.replace(/\/+$/, '')}${path}` : path;
}

export function failureRedirect(code: GoogleErrorCode, page = '/sign-in'): string {
  return frontendPath(`${page}?google_error=${code}`);
}

export type GoogleUserRow = RowDataPacket & {
  uuid: string;
  google_sub: string | null;
  email_verified_at: Date | null;
};

const USER_COLUMNS = 'BIN_TO_UUID(user_uuid) AS uuid, google_sub, email_verified_at';

export async function findUserByGoogleSub(sub: string): Promise<GoogleUserRow | undefined> {
  const [[row]] = await pool.query<GoogleUserRow[]>(`SELECT ${USER_COLUMNS} FROM users WHERE google_sub = ?`, [sub]);
  return row;
}

export async function findUserByEmail(email: string): Promise<GoogleUserRow | undefined> {
  const [[row]] = await pool.query<GoogleUserRow[]>(`SELECT ${USER_COLUMNS} FROM users WHERE email = ?`, [email]);
  return row;
}

/** Links Google to an existing account. An unconfirmed email signup is claimed: password dropped, sessions revoked. */
export async function linkGoogleToUser(user: GoogleUserRow, sub: string): Promise<void> {
  if (user.email_verified_at) {
    await pool.query('UPDATE users SET google_sub = ? WHERE user_uuid = UUID_TO_BIN(?)', [sub, user.uuid]);
    return;
  }
  await pool.query(
    'UPDATE users SET google_sub = ?, email_verified_at = NOW(), password = NULL WHERE user_uuid = UUID_TO_BIN(?)',
    [sub, user.uuid],
  );
  await endAllSessions(user.uuid);
  await pool.query('DELETE FROM email_tokens WHERE user_uuid = UUID_TO_BIN(?)', [user.uuid]);
}

export class InvalidInviteError extends Error {}

/** Creates an invited, email-verified, password-less account and returns its uuid. */
export async function createGoogleUser(identity: { sub: string; email: string }, inviteCode: string): Promise<string> {
  const inviterUuid = await findInviterUuid(inviteCode);
  if (!inviterUuid) throw new InvalidInviteError();
  try {
    await withFreshInviteCode((code) => pool.query<ResultSetHeader>(
      `INSERT INTO users (email, password, google_sub, email_verified_at, invite_code, invited_by)
       VALUES (?, NULL, ?, NOW(), ?, UUID_TO_BIN(?))`,
      [identity.email, identity.sub, code, inviterUuid],
    ));
  } catch (error) {
    // The inviter deleted their account between the lookup and the insert.
    if ((error as { code?: string })?.code === 'ER_NO_REFERENCED_ROW_2') throw new InvalidInviteError();
    throw error;
  }
  const created = await findUserByGoogleSub(identity.sub);
  return created!.uuid;
}

export async function storePendingSignup(
  req: Request,
  res: Response,
  identity: { sub: string; email: string; name: string | null },
): Promise<void> {
  const raw = randomBytes(32).toString('base64url');
  await pool.query(
    `INSERT INTO pending_google_signups (token_hash, google_sub, email, name, expires_at)
     VALUES (?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL ? SECOND))`,
    [hashToken(raw), identity.sub, identity.email, identity.name, PENDING_TTL_SECONDS],
  );
  res.cookie(PENDING_COOKIE, raw, { ...cookieAttributes(req), path: COOKIE_PATH, maxAge: PENDING_TTL_SECONDS * 1000 });
}

export type PendingSignup = { sub: string; email: string; name: string | null; tokenHash: string };

export async function readPendingSignup(req: Request): Promise<PendingSignup | null> {
  const raw = readCookie(req, PENDING_COOKIE);
  if (!raw) return null;
  const tokenHash = hashToken(raw);
  const [[row]] = await pool.query<RowDataPacket[]>(
    'SELECT google_sub, email, name FROM pending_google_signups WHERE token_hash = ? AND expires_at > NOW()',
    [tokenHash],
  );
  return row ? { sub: row.google_sub, email: row.email, name: row.name, tokenHash } : null;
}

export async function deletePendingSignup(tokenHash: string): Promise<void> {
  await pool.query('DELETE FROM pending_google_signups WHERE token_hash = ?', [tokenHash]);
}

export async function markReauthenticated(sessionId: number): Promise<void> {
  await pool.query('UPDATE sessions SET reauthenticated_at = NOW() WHERE id = ?', [sessionId]);
}

export async function hasFreshReauth(sessionId: number): Promise<boolean> {
  const [[row]] = await pool.query<RowDataPacket[]>(
    'SELECT reauthenticated_at > DATE_SUB(NOW(), INTERVAL ? MINUTE) AS fresh FROM sessions WHERE id = ?',
    [REAUTH_WINDOW_MINUTES, sessionId],
  );
  return Boolean(row?.fresh);
}

/** Audiences native ID tokens may carry: the web client plus the comma-separated PEAK_GOOGLE_NATIVE_CLIENT_IDS. */
export function nativeAudiences(): string[] {
  const ids = [process.env.GOOGLE_CLIENT_ID, ...(process.env.PEAK_GOOGLE_NATIVE_CLIENT_IDS ?? '').split(',')];
  return [...new Set(ids.map((id) => id?.trim()).filter((id): id is string => !!id))];
}

export type IdentityOutcome =
  | { kind: 'session'; uuid: string; created: boolean }
  | { kind: 'reauthenticated' }
  | { kind: 'failed' }
  | { kind: 'invite_required' }
  | { kind: 'invite_invalid' };

/**
 * The rules shared by the web callback and native sign-in, for an identity whose email is verified:
 * reauth marks the session, otherwise sign in by sub, link by email, or create with an invite.
 */
export async function completeIdentity(
  identity: GoogleIdentity,
  { intent, invite, session }: { intent: GoogleIntent; invite: string | null; session: ResolvedSession | null },
): Promise<IdentityOutcome> {
  if (intent === 'reauth') {
    if (!session) return { kind: 'failed' };
    const [[row]] = await pool.query<RowDataPacket[]>(
      'SELECT google_sub FROM users WHERE user_uuid = UUID_TO_BIN(?)',
      [session.uuid],
    );
    if (!row?.google_sub || row.google_sub !== identity.sub) return { kind: 'failed' };
    await markReauthenticated(session.id);
    return { kind: 'reauthenticated' };
  }

  const bySub = await findUserByGoogleSub(identity.sub);
  if (bySub) return { kind: 'session', uuid: bySub.uuid, created: false };
  const byEmail = await findUserByEmail(identity.email);
  if (byEmail) {
    if (byEmail.google_sub && byEmail.google_sub !== identity.sub) return { kind: 'failed' };
    await linkGoogleToUser(byEmail, identity.sub);
    return { kind: 'session', uuid: byEmail.uuid, created: false };
  }
  if (!invite) return { kind: 'invite_required' };
  try {
    return { kind: 'session', uuid: await createGoogleUser(identity, invite), created: true };
  } catch (error) {
    if (error instanceof InvalidInviteError) return { kind: 'invite_invalid' };
    throw error;
  }
}
