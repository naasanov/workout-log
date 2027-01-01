// What happens to a chat once it is archived: images and tool calls go, confirmed proposals leave a
// one-line note with the created ids, and proposals nobody acted on become 'expired' for good.
import { RowDataPacket } from 'mysql2';
import pool from '../../database';
import { stripForArchive } from '../../scripts/chatImageRedaction';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Part = any;

export const EXPIRED_LABEL = 'Proposal expired';

export interface UnresolvedProposal {
  toolCallId: string;
  kind: string;
}

function proposalKind(part: Part): string {
  const name = String(part.type).slice('tool-'.length);
  const kind = name === 'propose_mutation' ? part.input?.type ?? 'mutation' : name.slice('propose_'.length);
  return String(kind).slice(0, 32);
}

/** propose_* calls that reached the user and have no resolution. Cancelled calls never reached them. */
export function unresolvedProposals(messages: Array<{ parts: Part[] }>, resolved: Set<string>): UnresolvedProposal[] {
  const out: UnresolvedProposal[] = [];
  for (const message of messages) {
    for (const part of Array.isArray(message.parts) ? message.parts : []) {
      if (typeof part?.type !== 'string' || !part.type.startsWith('tool-propose_')) continue;
      if (part.state === 'output-error' || !part.toolCallId || resolved.has(part.toolCallId)) continue;
      out.push({ toolCallId: part.toolCallId, kind: proposalKind(part) });
    }
  }
  return out;
}

/** Record ids anywhere in a resolution's result: `id`, `*_id` and `*Id` numbers. */
export function createdIds(result: unknown): number[] {
  const ids: number[] = [];
  const walk = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') {
      for (const [key, v] of Object.entries(value)) {
        if (typeof v === 'number' && /^id$|_id$|Id$/.test(key)) ids.push(v);
        else walk(v);
      }
    }
  };
  walk(result);
  return [...new Set(ids)];
}

/** Applies the archive rules to a conversation if it is archived. Safe to run any number of times. */
export async function cleanArchivedConversation(conversationId: number): Promise<void> {
  const [[conversation]] = await pool.query<RowDataPacket[]>(
    'SELECT user_uuid, archived_at FROM conversations WHERE id = ?',
    [conversationId],
  );
  if (!conversation || conversation.archived_at === null) return;
  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT id, parts FROM chat_messages WHERE conversation_id = ? ORDER BY id',
    [conversationId],
  );
  const messages = rows.map((r) => ({ id: r.id as number, parts: JSON.parse(r.parts as string) as Part[] }));
  const [resolutions] = await pool.query<RowDataPacket[]>(
    'SELECT tool_call_id, kind, status, display_name, result FROM proposal_resolutions WHERE conversation_id = ? ORDER BY id',
    [conversationId],
  );

  const resolved = new Set(resolutions.map((r) => r.tool_call_id as string));
  for (const { toolCallId, kind } of unresolvedProposals(messages, resolved)) {
    await pool.query(
      `INSERT INTO proposal_resolutions (user_uuid, conversation_id, tool_call_id, kind, status, display_name)
       VALUES (?, ?, ?, ?, 'expired', ?)`,
      [conversation.user_uuid, conversationId, toolCallId, kind, EXPIRED_LABEL],
    );
  }

  const summaries = new Map(resolutions.filter((r) => r.status === 'confirmed').map((r) => {
    const result = typeof r.result === 'string' ? JSON.parse(r.result) : r.result;
    const text = String(r.display_name ?? `Confirmed ${r.kind}`).replace(/\s+/g, ' ');
    return [r.tool_call_id as string, { kind: r.kind as string, text, ids: createdIds(result) }];
  }));
  for (const message of messages) {
    const { parts, changed } = stripForArchive(message.parts, summaries);
    if (changed) await pool.query('UPDATE chat_messages SET parts = ? WHERE id = ?', [JSON.stringify(parts), message.id]);
  }
}

/** cleanArchivedConversation for paths where a failure must not break the request. */
export async function tryCleanArchived(conversationId: number): Promise<void> {
  try {
    await cleanArchivedConversation(conversationId);
  } catch (err) {
    console.error('[conversations] archive cleanup failed:', err);
  }
}
