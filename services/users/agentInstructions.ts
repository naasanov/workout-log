// The user's free-text instructions for the assistant. NULL means none are set.
import { RowDataPacket } from 'mysql2';
import pool from '../../database';

export async function getAgentInstructions(uuid: string): Promise<string | null> {
    const [[row]] = await pool.query<RowDataPacket[]>(
        'SELECT agent_instructions FROM users WHERE user_uuid = UUID_TO_BIN(?)',
        [uuid],
    );
    return row?.agent_instructions ?? null;
}

/** Stores already-trimmed text; an empty string is stored as NULL. Returns the stored value. */
export async function setAgentInstructions(uuid: string, text: string): Promise<string | null> {
    const instructions = text.length > 0 ? text : null;
    await pool.query('UPDATE users SET agent_instructions = ? WHERE user_uuid = UUID_TO_BIN(?)', [instructions, uuid]);
    return instructions;
}
