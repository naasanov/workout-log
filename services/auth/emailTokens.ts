// Single-use emailed links for address verification and password reset. Only a SHA-256 of the
// token is stored; a new token of a kind replaces the user's older ones; expiry uses the database clock.
import { randomBytes } from 'crypto';
import { RowDataPacket } from 'mysql2';
import pool from '../../database';
import { external } from '../external';
import type { EmailMessage } from '../external';
import { hashToken } from './sessions';

export type EmailTokenKind = 'verify' | 'reset';

export const TOKEN_TTL_HOURS: Record<EmailTokenKind, number> = { verify: 24, reset: 1 };
export const RESEND_COOLDOWN_SECONDS = 60;

/** Creates a token for the user, or returns null while the last one of this kind is under a minute old. */
export async function issueEmailToken(uuid: string, kind: EmailTokenKind): Promise<string | null> {
  const [recent] = await pool.query<RowDataPacket[]>(
    `SELECT 1 FROM email_tokens
     WHERE user_uuid = UUID_TO_BIN(?) AND kind = ? AND created_at > DATE_SUB(NOW(), INTERVAL ? SECOND) LIMIT 1`,
    [uuid, kind, RESEND_COOLDOWN_SECONDS],
  );
  if (recent.length > 0) return null;
  const raw = randomBytes(32).toString('base64url');
  await pool.query('DELETE FROM email_tokens WHERE user_uuid = UUID_TO_BIN(?) AND kind = ?', [uuid, kind]);
  await pool.query(
    'INSERT INTO email_tokens (user_uuid, kind, token_hash, expires_at) VALUES (UUID_TO_BIN(?), ?, ?, DATE_ADD(NOW(), INTERVAL ? HOUR))',
    [uuid, kind, hashToken(raw), TOKEN_TTL_HOURS[kind]],
  );
  return raw;
}

export type ConsumeResult =
  | { status: 'ok'; uuid: string }
  | { status: 'used'; uuid: string }
  | { status: 'expired' | 'invalid' };

/** Marks the token used exactly once. 'used' means it was already consumed (and has not expired). */
export async function consumeEmailToken(raw: string, kind: EmailTokenKind): Promise<ConsumeResult> {
  const [[row]] = await pool.query<RowDataPacket[]>(
    `SELECT id, BIN_TO_UUID(user_uuid) AS uuid, used_at IS NOT NULL AS used, expires_at <= NOW() AS expired
     FROM email_tokens WHERE token_hash = ? AND kind = ?`,
    [hashToken(raw), kind],
  );
  if (!row) return { status: 'invalid' };
  if (row.expired) return { status: 'expired' };
  if (row.used) return { status: 'used', uuid: row.uuid };
  const [result] = await pool.query<any>('UPDATE email_tokens SET used_at = NOW() WHERE id = ? AND used_at IS NULL', [row.id]);
  if (result.affectedRows !== 1) return { status: 'used', uuid: row.uuid };
  return { status: 'ok', uuid: row.uuid };
}

/**
 * Sends without awaiting delivery, so a response never waits on (or reveals) whether mail went out.
 * A missing RESEND_API_KEY or a provider failure is logged, never thrown.
 */
export function sendEmailInBackground(message: EmailMessage): void {
  const email = external().email;
  if (!email.isConfigured()) {
    console.error('[email] RESEND_API_KEY is not set; not sending', message.subject);
    return;
  }
  email.send(message).then(
    (result) => { if (!result.ok) console.error('[email] send failed', message.subject, result.status ?? ''); },
    (error) => console.error('[email] send threw', message.subject, error),
  );
}
