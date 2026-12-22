import { randomBytes } from 'crypto';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import pool from '../../database';
import { hashApiKey } from '../../middleware/apiKey';
import type { KeyTemplate } from '../../middleware/apiKeyScope';

const TEMPLATE_LABEL: Record<KeyTemplate, string> = {
    log_food: 'Log food shortcut',
    log_weight: 'Log weight shortcut',
};

export interface TemplateKey {
    id: number;
    key: string;
    label: string;
    scope: KeyTemplate;
    /** True when the user already had a key for this template and its secret was re-issued. */
    existed: boolean;
}

/**
 * Creates the user's key for a Shortcut template, or re-issues the secret on the existing one. Only the
 * hash is stored, so reuse means a fresh secret on the same row: same id and label, old secret revoked.
 * The unique (user_uuid, scope) index makes concurrent taps converge on one row.
 */
export async function issueTemplateKey(userUuid: string, template: KeyTemplate): Promise<TemplateKey> {
    const rawKey = randomBytes(32).toString('hex');
    const label = TEMPLATE_LABEL[template];
    const [result] = await pool.query<ResultSetHeader>(
        `INSERT INTO api_keys (key_hash, label, scope, user_uuid)
         VALUES (?, ?, ?, UUID_TO_BIN(?))
         ON DUPLICATE KEY UPDATE key_hash = VALUES(key_hash), last_used_at = NULL`,
        [hashApiKey(rawKey), label, template, userUuid],
    );
    const [[row]] = await pool.query<RowDataPacket[]>(
        `SELECT id, label FROM api_keys WHERE user_uuid = UUID_TO_BIN(?) AND scope = ?`,
        [userUuid, template],
    );
    return { id: row.id, key: rawKey, label: row.label, scope: template, existed: result.affectedRows !== 1 };
}
