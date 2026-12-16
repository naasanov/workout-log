import { randomInt } from 'crypto';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import type { Pool, PoolConnection } from 'mysql2/promise';
import pool from '../../database';

// 31 characters: A-Z and 2-9 without 0, O, 1, I, L. Stored bare (8 chars), shown as XXXX-XXXX.
export const INVITE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const INVITE_CODE_LENGTH = 8;
const MAX_COLLISION_RETRIES = 5;

export function generateInviteCode(): string {
  let code = '';
  for (let i = 0; i < INVITE_CODE_LENGTH; i++) code += INVITE_ALPHABET[randomInt(INVITE_ALPHABET.length)];
  return code;
}

/** Storage form of user input: trimmed, uppercase, one internal dash removed. */
export function normalizeInviteCode(input: string): string {
  return input.trim().toUpperCase().replace(/-/, '');
}

/** Display form of a stored code. */
export function formatInviteCode(stored: string): string {
  return `${stored.slice(0, 4)}-${stored.slice(4)}`;
}

/** True when a MySQL error is a duplicate on the users.invite_code unique key. */
export function isInviteCodeCollision(error: unknown): boolean {
  const e = error as { code?: string; message?: string };
  return e?.code === 'ER_DUP_ENTRY' && Boolean(e.message?.includes('uq_users_invite_code'));
}

/** Runs an insert/update that writes a fresh code, retrying on the rare unique collision. */
export async function withFreshInviteCode<T>(write: (code: string) => Promise<T>): Promise<{ result: T; code: string }> {
  for (let attempt = 1; ; attempt++) {
    const code = generateInviteCode();
    try {
      return { result: await write(code), code };
    } catch (error) {
      if (!isInviteCodeCollision(error) || attempt >= MAX_COLLISION_RETRIES) throw error;
    }
  }
}

/** The uuid of the user who owns this (raw, unnormalized) code, or null. */
export async function findInviterUuid(raw: string, db: Pool | PoolConnection = pool as unknown as Pool): Promise<string | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    'SELECT BIN_TO_UUID(user_uuid) AS uuid FROM users WHERE invite_code = ?',
    [normalizeInviteCode(raw)],
  );
  return rows[0]?.uuid ?? null;
}

/** Replaces the user's code with a new one and returns it in display form. */
export async function regenerateInviteCode(uuid: string): Promise<string> {
  const { code } = await withFreshInviteCode(async (candidate) => {
    const [result] = await pool.query<ResultSetHeader>(
      'UPDATE users SET invite_code = ? WHERE user_uuid = UUID_TO_BIN(?)',
      [candidate, uuid],
    );
    return result;
  });
  return formatInviteCode(code);
}

/** Gives a user created without a code (by pre-overhaul code) one, and returns it stored-form. */
export async function assignMissingInviteCode(uuid: string): Promise<string> {
  await withFreshInviteCode((candidate) => pool.query<ResultSetHeader>(
    'UPDATE users SET invite_code = ? WHERE user_uuid = UUID_TO_BIN(?) AND invite_code IS NULL',
    [candidate, uuid],
  ));
  const [[row]] = await pool.query<RowDataPacket[]>(
    'SELECT invite_code FROM users WHERE user_uuid = UUID_TO_BIN(?)',
    [uuid],
  );
  return row.invite_code;
}
