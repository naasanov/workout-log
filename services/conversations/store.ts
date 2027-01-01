// Conversation persistence for the AI chat, unlinked from any specific date.
// A conversation can span an arbitrarily long stretch of time; "starting a
// new chat" archives whichever conversation was previously active rather
// than deleting it, and a user has at most one active conversation at a
// time (see migrations/023_conversations.sql's active_slot column for how
// that invariant is enforced at the DB level).
//
// All writes are best-effort where they sit on the hot chat path (message
// append) -- callers should not let a persistence failure break the stream.
import { RowDataPacket, ResultSetHeader } from 'mysql2';
import pool from '../../database';
import { tryCleanArchived } from './archive';
import { scheduleTitle } from './titles';
import { HIDDEN_ASSISTANT_TOOLS } from '../../shared/pure/assistantTools';
import { escapeLike, previewOf, snippetAround } from './preview';

// How long an archived conversation is kept before a retention job may purge
// it. Continuing a chat clears its expiry; archiving it again restarts the clock.
export const ARCHIVE_EXPIRY_DAYS = 30;

// Tool part types whose stored input/output is pure noise -- a production
// incident found 2,114 stored tool-calculator parts alone with no UI ever
// reading them back. Dropped at write time rather than trimmed later.
const DROPPED_TOOL_TYPES = new Set(HIDDEN_ASSISTANT_TOOLS.map((name) => `tool-${name}`));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Part = any;

export interface Conversation {
  id: number;
  title: string | null;
  active: boolean;
  archived_at: string | null;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
  /** 'shortcut' and 'quick_add' are background chats; everything else is 'chat'. */
  source: ConversationKind;
  kind: ConversationKind;
}

export type ConversationKind = 'chat' | 'quick_add' | 'shortcut';

/** One Chat History row. `match` marks the search term inside `preview`. */
export interface ConversationListing extends Conversation {
  preview: string;
  match?: { start: number; length: number };
  last_error: string | null;
}

/** A stored chat message row as returned to the client. */
export interface StoredChatMessage {
  id: number;
  message_id: string;
  role: 'user' | 'assistant' | 'system';
  parts: Part[];
  interrupted: boolean;
  /** The user stopped this reply. */
  stopped: boolean;
  created_at: string;
}

export type ResolutionStatus = 'confirmed' | 'denied' | 'dismissed' | 'replaced' | 'expired';

/**
 * A stored proposal resolution row as returned to the client. `kind` is a
 * free-form resource tag (e.g. 'entry', 'custom_food', 'section',
 * 'body_weight_entry.delete') rather than a closed union -- one resolution
 * mechanism now covers proposals from any resource, not just nutrition's
 * original two kinds. See migrations/024_generalize_proposal_kind.sql.
 *
 * `result` is whatever structured outcome the client's write produced --
 * typically `{ id }` for a single mutation, or an array of one such object
 * per item for a confirmed batch (see services/agent/tools/mutations.ts and
 * migrations/025_proposal_resolution_result.sql). Null for a denial, or for
 * a write with nothing worth echoing back.
 */
export interface ProposalResolutionRow {
  tool_call_id: string;
  kind: string;
  status: ResolutionStatus;
  display_name: string | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  result?: any;
}

function toConversation(row: RowDataPacket): Conversation {
  return {
    id: row.id as number,
    title: (row.title as string | null) ?? null,
    active: row.archived_at === null,
    archived_at: row.archived_at ? String(row.archived_at) : null,
    expires_at: row.expires_at ? String(row.expires_at) : null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    source: row.source as ConversationKind,
    kind: row.source as ConversationKind,
  };
}

/**
 * Truncate a message's text down to a conversation title. Trims whitespace
 * first so a title never starts/ends mid-blank-space, and marks truncation
 * with an ellipsis rather than silently cutting a word in half.
 */
export function deriveTitle(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  return trimmed.length > 80 ? `${trimmed.slice(0, 80).trimEnd()}…` : trimmed;
}

/** The first plain-text part's text in a UIMessage parts array, if any. */
function firstText(parts: Part[]): string | null {
  if (!Array.isArray(parts)) return null;
  const part = parts.find((p) => p && typeof p === 'object' && p.type === 'text' && typeof p.text === 'string');
  return part ? (part.text as string) : null;
}

/**
 * Drop tool parts whose payload is worthless to keep (calculator and unit
 * conversion calls -- see DROPPED_TOOL_TYPES above). The UI already hides
 * these part types, so nothing downstream ever reads the dropped data.
 */
function dropWorthlessToolParts(parts: Part[]): Part[] {
  if (!Array.isArray(parts)) return parts;
  return parts.filter((part) => !(part && typeof part === 'object' && DROPPED_TOOL_TYPES.has(part.type)));
}

// Auto-archive threshold (#354): a conversation is stale once it is both
// from an earlier local day than the client's current date AND its last
// activity is older than this. Both must hold together, which is what lets
// a still-active midnight-snack conversation survive the day boundary.
const AUTO_ARCHIVE_MIN_AGE_MS = 60 * 60 * 1000;

/**
 * Whether an active conversation should be auto-archived (#354): true only
 * when `updatedAt` falls on a local day before `clientLocalDate` AND is more
 * than an hour old. `updatedAt` is a UTC instant; the client's local day is
 * derived by shifting it with `clientOffsetMinutes`, using the same sign
 * convention as `Date.prototype.getTimezoneOffset()` (local = utc - offset).
 * Pure and DB-free so the day-boundary/age rule is unit-testable on its own.
 */
export function shouldAutoArchive(
  updatedAt: Date,
  clientLocalDate: string,
  clientOffsetMinutes: number,
  now: Date = new Date(),
): boolean {
  const localUpdatedAt = new Date(updatedAt.getTime() - clientOffsetMinutes * 60_000);
  const updatedLocalDate = localUpdatedAt.toISOString().slice(0, 10);
  const isEarlierDay = updatedLocalDate < clientLocalDate;
  const isStale = now.getTime() - updatedAt.getTime() > AUTO_ARCHIVE_MIN_AGE_MS;
  return isEarlierDay && isStale;
}

// Archiving keeps updated_at, so a chat stays where its last message put it in history.
const ARCHIVE_SET = 'archived_at = NOW(), expires_at = DATE_ADD(NOW(), INTERVAL ? DAY), updated_at = updated_at';

async function afterArchive(conversationId: number): Promise<void> {
  await tryCleanArchived(conversationId);
  scheduleTitle(conversationId, 'archive');
}

/**
 * Archive whichever conversation is currently active for a user, if any.
 * Sets an expiry so a later retention pass can eventually purge it. No-op
 * when the user has no active conversation.
 */
async function archiveActiveConversation(userUuid: string): Promise<void> {
  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT id FROM conversations WHERE user_uuid = UUID_TO_BIN(?) AND archived_at IS NULL',
    [userUuid],
  );
  for (const row of rows) await archiveConversation(userUuid, row.id as number);
}

/**
 * Start a new conversation for a user, archiving their current active one
 * first. At most one active conversation per user is a DB-enforced
 * invariant (active_slot's unique index), not just an application check.
 */
export async function createConversation(userUuid: string): Promise<number> {
  await archiveActiveConversation(userUuid);
  const [result] = await pool.query<ResultSetHeader>(
    `INSERT INTO conversations (user_uuid) VALUES (UUID_TO_BIN(?))`,
    [userUuid],
  );
  return result.insertId;
}

/** "New chat": an active chat with no messages is reused rather than archived. */
export async function startNewConversation(userUuid: string): Promise<number> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT c.id FROM conversations c
     WHERE c.user_uuid = UUID_TO_BIN(?) AND c.archived_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM chat_messages m WHERE m.conversation_id = c.id)`,
    [userUuid],
  );
  return rows.length > 0 ? (rows[0].id as number) : createConversation(userUuid);
}

/**
 * Creates an already-archived chat for a background run (quick add, Shortcut), so it appears in Chat
 * History without taking over the active chat. Its title is templated, never AI-written.
 */
export async function createBackgroundConversation(
  userUuid: string,
  source: 'quick_add' | 'shortcut',
  title: string | null = null,
): Promise<number> {
  const [result] = await pool.query<ResultSetHeader>(
    `INSERT INTO conversations (user_uuid, source, title, title_source, archived_at, expires_at)
     VALUES (UUID_TO_BIN(?), ?, ?, 'template', NOW(), DATE_ADD(NOW(), INTERVAL ? DAY))`,
    [userUuid, source, title, ARCHIVE_EXPIRY_DAYS],
  );
  return result.insertId;
}

const CONVERSATION_COLUMNS = 'id, title, archived_at, expires_at, created_at, updated_at, source';

/** Every conversation the user has not deleted, empty ones included, most recently updated first. */
export async function listConversations(userUuid: string): Promise<Conversation[]> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT ${CONVERSATION_COLUMNS}
     FROM conversations
     WHERE user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL
     ORDER BY updated_at DESC`,
    [userUuid],
  );
  return rows.map(toConversation);
}

const TEXT_PARTS = `JSON_TABLE(IF(JSON_VALID(m.parts), m.parts, '[]'), '$[*]'
  COLUMNS (type VARCHAR(64) PATH '$.type', text LONGTEXT PATH '$.text')) t`;
// Case-insensitive and accent-sensitive, matching how the snippet locates the term.
const SEARCH_COLLATION = 'utf8mb4_0900_as_ci';

/**
 * Chat History: chats with at least one message. With `query`, only those whose title or message text
 * contains it, each previewing the newest match.
 */
export async function listHistory(userUuid: string, query?: string): Promise<ConversationListing[]> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT c.id, c.title, c.archived_at, c.expires_at, c.created_at, c.updated_at, c.source,
            r.status AS run_status, r.error AS run_error
     FROM conversations c
     LEFT JOIN assistant_runs r ON r.id = (SELECT MAX(id) FROM assistant_runs WHERE conversation_id = c.id)
     WHERE c.user_uuid = UUID_TO_BIN(?) AND c.deleted_at IS NULL
       AND EXISTS (SELECT 1 FROM chat_messages m WHERE m.conversation_id = c.id)
     ORDER BY c.updated_at DESC, c.id DESC`,
    [userUuid],
  );
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id as number);
  const listing = (row: RowDataPacket, preview: string): ConversationListing => ({
    ...toConversation(row),
    preview,
    last_error: row.run_status === 'failed' ? (row.run_error as string | null) ?? 'Something went wrong' : null,
  });

  if (!query) {
    const [last] = await pool.query<RowDataPacket[]>(
      `SELECT m.conversation_id, m.parts FROM chat_messages m
       JOIN (SELECT MAX(id) AS id FROM chat_messages
             WHERE conversation_id IN (?) AND JSON_VALID(parts) AND JSON_CONTAINS(parts, '{"type":"text"}')
             GROUP BY conversation_id) newest ON newest.id = m.id`,
      [ids],
    );
    const texts = new Map(last.map((m) => {
      const parts = (JSON.parse(m.parts as string) as Part[]).filter((p) => p?.type === 'text' && p.text?.trim());
      return [m.conversation_id as number, (parts[parts.length - 1]?.text as string) ?? ''];
    }));
    return rows.map((row) => listing(row, previewOf(texts.get(row.id as number) ?? '')));
  }

  const pattern = `%${escapeLike(query)}%`;
  const [hits] = await pool.query<RowDataPacket[]>(
    `SELECT m.conversation_id, t.text FROM chat_messages m, ${TEXT_PARTS}
     WHERE m.conversation_id IN (?) AND t.type = 'text' AND t.text COLLATE ${SEARCH_COLLATION} LIKE ?
     ORDER BY m.id DESC`,
    [ids, pattern],
  );
  const [titleHits] = await pool.query<RowDataPacket[]>(
    `SELECT id FROM conversations WHERE id IN (?) AND title COLLATE ${SEARCH_COLLATION} LIKE ?`,
    [ids, pattern],
  );
  const textHits = new Map<number, string>();
  for (const hit of hits) if (!textHits.has(hit.conversation_id)) textHits.set(hit.conversation_id, hit.text as string);
  const titled = new Set(titleHits.map((r) => r.id as number));

  return rows.filter((row) => textHits.has(row.id) || titled.has(row.id)).map((row) => {
    const source = textHits.get(row.id) ?? String(row.title);
    const snippet = snippetAround(source, query);
    return { ...listing(row, snippet?.preview ?? previewOf(source)), ...(snippet ? { match: snippet.match } : {}) };
  });
}

async function getMessages(conversationId: number): Promise<StoredChatMessage[]> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT id, message_id, role, parts, interrupted, created_at
     FROM chat_messages WHERE conversation_id = ? ORDER BY id ASC`,
    [conversationId],
  );
  return rows.map((row) => {
    const parts = JSON.parse(row.parts as string) as Part[];
    return {
      id: row.id as number,
      message_id: row.message_id as string,
      role: row.role as 'user' | 'assistant' | 'system',
      parts,
      interrupted: Boolean(row.interrupted),
      stopped: parts.some((p) => p?.type === 'data-stopped'),
      created_at: row.created_at as string,
    };
  });
}

/** Fetch one conversation (scoped to its owner) together with its messages; null if missing, deleted or not theirs. */
export async function getConversation(
  userUuid: string,
  conversationId: number,
): Promise<{ conversation: Conversation; messages: StoredChatMessage[] } | null> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT ${CONVERSATION_COLUMNS}
     FROM conversations WHERE id = ? AND user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL`,
    [conversationId, userUuid],
  );
  if (rows.length === 0) return null;
  const messages = await getMessages(conversationId);
  return { conversation: toConversation(rows[0]), messages };
}

/** Archive a conversation the user owns. No-op if not found/owned; repeating it changes nothing. */
export async function archiveConversation(userUuid: string, conversationId: number): Promise<void> {
  const [result] = await pool.query<ResultSetHeader>(
    `UPDATE conversations SET ${ARCHIVE_SET}
     WHERE id = ? AND user_uuid = UUID_TO_BIN(?) AND archived_at IS NULL`,
    [ARCHIVE_EXPIRY_DAYS, conversationId, userUuid],
  );
  if (result.affectedRows > 0) await afterArchive(conversationId);
}

/**
 * Make an archived conversation active again, resetting its expiry.
 * Archives whichever conversation is currently active first, so the
 * one-active-conversation invariant holds even when continuing a
 * conversation other than the one presently active.
 */
export async function continueConversation(userUuid: string, conversationId: number): Promise<void> {
  // Applies the archive rules to chats archived without them, so no stale proposal comes back.
  await tryCleanArchived(conversationId);
  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT id FROM conversations WHERE user_uuid = UUID_TO_BIN(?) AND archived_at IS NULL AND id <> ?',
    [userUuid, conversationId],
  );
  for (const row of rows) await archiveConversation(userUuid, row.id as number);
  await pool.query(
    `UPDATE conversations SET archived_at = NULL, expires_at = NULL
     WHERE id = ? AND user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL`,
    [conversationId, userUuid],
  );
}

export async function renameConversation(userUuid: string, conversationId: number, title: string): Promise<void> {
  await pool.query(
    `UPDATE conversations SET title = ?, title_source = 'user', updated_at = updated_at
     WHERE id = ? AND user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL`,
    [title, conversationId, userUuid],
  );
}

/** Hides a conversation until maintenance purges it. An active one gives up the active slot. */
export async function softDeleteConversation(userUuid: string, conversationId: number): Promise<void> {
  // MySQL assigns left to right, so deleted_was_active reads archived_at before it changes.
  await pool.query(
    `UPDATE conversations
     SET deleted_at = NOW(), deleted_was_active = (archived_at IS NULL),
         expires_at = IF(archived_at IS NULL, DATE_ADD(NOW(), INTERVAL ? DAY), expires_at),
         archived_at = COALESCE(archived_at, NOW()), updated_at = updated_at
     WHERE id = ? AND user_uuid = UUID_TO_BIN(?) AND deleted_at IS NULL`,
    [ARCHIVE_EXPIRY_DAYS, conversationId, userUuid],
  );
}

/**
 * Undoes a soft delete. A chat that was active takes the slot back unless another chat with messages
 * holds it, in which case it returns archived. False when there is nothing of the user's to restore.
 */
export async function restoreConversation(userUuid: string, conversationId: number): Promise<boolean> {
  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT deleted_at, deleted_was_active FROM conversations WHERE id = ? AND user_uuid = UUID_TO_BIN(?)',
    [conversationId, userUuid],
  );
  if (rows.length === 0) return false;
  if (rows[0].deleted_at === null) return true;
  await pool.query(
    'UPDATE conversations SET deleted_at = NULL, deleted_was_active = 0, updated_at = updated_at WHERE id = ?',
    [conversationId],
  );
  if (!rows[0].deleted_was_active) return true;

  // An untouched chat opened since the delete gives way.
  await pool.query(
    `DELETE FROM conversations
     WHERE user_uuid = UUID_TO_BIN(?) AND archived_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM chat_messages m WHERE m.conversation_id = conversations.id)`,
    [userUuid],
  );
  const [active] = await pool.query<RowDataPacket[]>(
    'SELECT id FROM conversations WHERE user_uuid = UUID_TO_BIN(?) AND archived_at IS NULL',
    [userUuid],
  );
  if (active.length > 0) await afterArchive(conversationId);
  else {
    await pool.query(
      'UPDATE conversations SET archived_at = NULL, expires_at = NULL, updated_at = updated_at WHERE id = ?',
      [conversationId],
    );
  }
  return true;
}

/** Permanently delete a conversation the user owns, and everything filed under it. */
export async function deleteConversation(userUuid: string, conversationId: number): Promise<void> {
  await pool.query(
    `DELETE FROM chat_messages WHERE conversation_id = ? AND user_uuid = UUID_TO_BIN(?)`,
    [conversationId, userUuid],
  );
  await pool.query(
    `DELETE FROM proposal_resolutions WHERE conversation_id = ? AND user_uuid = UUID_TO_BIN(?)`,
    [conversationId, userUuid],
  );
  await pool.query(
    `DELETE FROM conversations WHERE id = ? AND user_uuid = UUID_TO_BIN(?)`,
    [conversationId, userUuid],
  );
}

/**
 * Append a message to a conversation. The row's legacy date column is left NULL.
 * Returns the inserted row id, or null on failure.
 */
export async function appendMessage(
  userUuid: string,
  conversationId: number,
  messageId: string,
  role: 'user' | 'assistant' | 'system',
  parts: Part[],
): Promise<number | null> {
  try {
    const safeParts = dropWorthlessToolParts(JSON.parse(JSON.stringify(parts)));
    const [result] = await pool.query<ResultSetHeader>(
      `INSERT INTO chat_messages (user_uuid, conversation_id, message_id, role, parts)
       VALUES (UUID_TO_BIN(?), ?, ?, ?, ?)`,
      [userUuid, conversationId, messageId, role, JSON.stringify(safeParts)],
    );

    // Bump recency on every message, and set the title once from the
    // conversation's first user message (COALESCE leaves an existing title
    // untouched).
    if (role === 'user') {
      const text = firstText(safeParts);
      const title = text ? deriveTitle(text) : null;
      await pool.query(
        `UPDATE conversations SET updated_at = NOW(), title = COALESCE(title, ?) WHERE id = ?`,
        [title, conversationId],
      );
    } else {
      await pool.query(`UPDATE conversations SET updated_at = NOW() WHERE id = ?`, [conversationId]);
    }

    return result.insertId;
  } catch (err) {
    console.error('[conversations] appendMessage failed:', err);
    return null;
  }
}

/** Mark a message row as interrupted (e.g. client disconnected before onFinish). Swallows errors. */
export async function markInterrupted(rowId: number): Promise<void> {
  try {
    await pool.query(`UPDATE chat_messages SET interrupted = 1 WHERE id = ?`, [rowId]);
  } catch (err) {
    console.error('[conversations] markInterrupted failed:', err);
  }
}

/**
 * Parse a JSON column value defensively: mysql2 returns a native JSON column
 * already parsed, but guard against a driver that hands back the raw string
 * (mirrors services/tabPreferences.ts's parseTabArray for the same reason).
 */
function parseJsonColumn(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/**
 * Fetch every proposal resolution recorded for a conversation, oldest first.
 * Returns [] on any error.
 */
export async function getResolutions(conversationId: number): Promise<ProposalResolutionRow[]> {
  try {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT tool_call_id, kind, status, display_name, result
       FROM proposal_resolutions WHERE conversation_id = ? ORDER BY id ASC`,
      [conversationId],
    );
    return rows.map((row) => ({
      tool_call_id: row.tool_call_id as string,
      kind: row.kind as string,
      status: row.status as ResolutionStatus,
      display_name: (row.display_name as string | null) ?? null,
      result: parseJsonColumn(row.result),
    }));
  } catch (err) {
    console.error('[conversations] getResolutions failed:', err);
    return [];
  }
}

/**
 * Record (or overwrite) a proposal's resolution for a conversation, upserting on
 * (conversation_id, tool_call_id): one proposal card per toolCallId per chat.
 *
 * `result` is an arbitrary JSON-serializable value describing what the
 * confirmed write actually did (e.g. `{ id: 42 }`, or an array of those for
 * a batch) -- see ProposalResolutionRow's doc comment. A new `note`, or a new
 * dismissal, is queued for the model until the user's next message carries it.
 */
export async function saveResolution(
  userUuid: string,
  conversationId: number,
  toolCallId: string,
  kind: string,
  status: ResolutionStatus,
  displayName: string | null,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  result: any = null,
  note: string | null = null,
): Promise<void> {
  const resultJson = result === null || result === undefined ? null : JSON.stringify(result);
  try {
    const [existing] = await pool.query<RowDataPacket[]>(
      `SELECT id, status, note FROM proposal_resolutions WHERE conversation_id = ? AND tool_call_id = ?`,
      [conversationId, toolCallId],
    );
    const prior = existing[0];
    const queue = (note !== null && (note !== prior?.note || status !== prior?.status))
      || (status === 'dismissed' && prior?.status !== 'dismissed');
    if (prior) {
      await pool.query(
        `UPDATE proposal_resolutions
         SET kind = ?, status = ?, display_name = ?, result = CAST(? AS JSON),
             note = COALESCE(?, note), note_pending = GREATEST(note_pending, ?)
         WHERE id = ?`,
        [kind, status, displayName, resultJson, note, queue ? 1 : 0, prior.id],
      );
    } else {
      await pool.query(
        `INSERT INTO proposal_resolutions
           (user_uuid, conversation_id, tool_call_id, kind, status, display_name, result, note, note_pending)
         VALUES (UUID_TO_BIN(?), ?, ?, ?, ?, ?, CAST(? AS JSON), ?, ?)`,
        [userUuid, conversationId, toolCallId, kind, status, displayName, resultJson, note, queue ? 1 : 0],
      );
    }
  } catch (err) {
    console.error('[conversations] saveResolution failed:', err);
  }
}

export async function getResolutionStatus(conversationId: number, toolCallId: string): Promise<ResolutionStatus | null> {
  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT status FROM proposal_resolutions WHERE conversation_id = ? AND tool_call_id = ?',
    [conversationId, toolCallId],
  );
  return rows.length > 0 ? (rows[0].status as ResolutionStatus) : null;
}

const NOTE_VERBS: Record<ResolutionStatus, string> = {
  confirmed: 'Confirmed', denied: 'Denied', dismissed: 'Dismissed', replaced: 'Replaced', expired: 'Expired',
};

export interface PendingNote {
  id: number;
  toolCallId: string;
  status: ResolutionStatus;
  text: string;
}

/** Resolution notes and dismissals the model has not been told about yet, oldest first. */
export async function getPendingNotes(conversationId: number): Promise<PendingNote[]> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT id, tool_call_id, kind, status, display_name, note FROM proposal_resolutions
     WHERE conversation_id = ? AND note_pending = 1 ORDER BY id`,
    [conversationId],
  );
  return rows.map((row) => {
    const status = row.status as ResolutionStatus;
    const subject = `the proposal "${row.display_name ?? row.kind}"`;
    return {
      id: row.id as number,
      toolCallId: row.tool_call_id as string,
      status,
      text: `${NOTE_VERBS[status]} ${subject}${row.note ? `: ${row.note}` : ''}`,
    };
  });
}

export async function markNotesSent(ids: number[]): Promise<void> {
  if (ids.length > 0) await pool.query('UPDATE proposal_resolutions SET note_pending = 0 WHERE id IN (?)', [ids]);
}

/** Delete all proposal resolutions recorded for a conversation. Swallows errors. */
export async function clearResolutions(conversationId: number): Promise<void> {
  try {
    await pool.query(`DELETE FROM proposal_resolutions WHERE conversation_id = ?`, [conversationId]);
  } catch (err) {
    console.error('[conversations] clearResolutions failed:', err);
  }
}
