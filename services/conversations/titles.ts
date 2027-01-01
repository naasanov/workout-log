// AI chat titles: written after the first completed reply and again on archive, always in the
// background. A renamed chat and templated background chats are never re-titled.
import { RowDataPacket } from 'mysql2';
import pool from '../../database';
import { external } from '../external';
import { recordUsage } from '../nutrition/usage';

export const DEFAULT_TITLE_MODEL = 'gpt-5.6-luna';

const TITLE_MAX = 80;
const pending = new Set<Promise<void>>();

export function resolveTitleModel(): string {
  return process.env.TITLE_MODEL?.trim() || DEFAULT_TITLE_MODEL;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const textOf = (parts: any[]): string =>
  parts.filter((p) => p?.type === 'text' && typeof p.text === 'string').map((p) => p.text).join(' ').trim();

/** The first exchange, plus later user messages on archive so a drifted chat is named for where it went. */
function buildTranscript(messages: Array<{ role: string; text: string }>, trigger: 'reply' | 'archive'): string | null {
  const firstUser = messages.findIndex((m) => m.role === 'user');
  const firstReply = messages.findIndex((m, i) => i > firstUser && m.role === 'assistant' && m.text);
  if (firstUser < 0 || firstReply < 0) return null;
  const line = (role: string, text: string, max: number) => `${role}: ${text.replace(/\s+/g, ' ').slice(0, max)}`;
  const lines = [
    line('User', messages[firstUser].text || '(photo)', 600),
    line('Assistant', messages[firstReply].text, 600),
  ];
  if (trigger === 'archive') {
    for (const m of messages.slice(firstReply + 1)) {
      if (m.role === 'user' && m.text) lines.push(line('User', m.text, 200));
    }
  }
  return lines.join('\n').slice(0, 3000);
}

async function generate(conversationId: number, trigger: 'reply' | 'archive'): Promise<void> {
  const [[conversation]] = await pool.query<RowDataPacket[]>(
    `SELECT BIN_TO_UUID(user_uuid) AS uuid, source, title_source FROM conversations
     WHERE id = ? AND deleted_at IS NULL`,
    [conversationId],
  );
  if (!conversation || conversation.source !== 'chat') return;
  const allowed = trigger === 'reply' ? ['derived'] : ['derived', 'auto'];
  if (!allowed.includes(conversation.title_source)) return;

  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT role, parts FROM chat_messages WHERE conversation_id = ? ORDER BY id',
    [conversationId],
  );
  const messages = rows.map((r) => ({ role: r.role as string, text: textOf(JSON.parse(r.parts as string)) }));
  // With one user message the archive title would repeat the call already made after the reply.
  if (conversation.title_source === 'auto' && messages.filter((m) => m.role === 'user').length <= 1) return;
  const transcript = buildTranscript(messages, trigger);
  if (!transcript) return;

  const model = resolveTitleModel();
  const result = await external().titles.generate({ model, transcript });
  await recordUsage(conversation.uuid, model, {
    inputTokens: result.inputTokens,
    cachedInputTokens: 0,
    outputTokens: result.outputTokens,
    reasoningTokens: 0,
    totalTokens: result.inputTokens + result.outputTokens,
    steps: 1,
    toolCalls: 0,
    webSearchCalls: 0,
  }, 'chat_title');

  const title = result.title.replace(/\s+/g, ' ').replace(/^["'\s]+|["'\s.]+$/g, '').slice(0, TITLE_MAX);
  if (!title) return;
  await pool.query(
    `UPDATE conversations SET title = ?, title_source = 'auto', updated_at = updated_at
     WHERE id = ? AND title_source IN ('derived', 'auto') AND deleted_at IS NULL`,
    [title, conversationId],
  );
}

/** Starts a title job and returns at once; a failure keeps the old title. */
export function scheduleTitle(conversationId: number, trigger: 'reply' | 'archive'): void {
  const job: Promise<void> = generate(conversationId, trigger)
    .catch((err) => console.error('[titles] failed:', (err as Error)?.message ?? err))
    .finally(() => { pending.delete(job); });
  pending.add(job);
}

/** Resolves once every started title job has finished. */
export async function waitForTitles(): Promise<void> {
  await Promise.all([...pending]);
}
