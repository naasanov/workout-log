import { Router } from 'express';
import { z } from 'zod';
import { UI_MESSAGE_STREAM_HEADERS } from 'ai';
import { authenticateToken } from './auth';
import handleSqlError from '../utils/handleSqlError';
import { User } from '../types';
import { RowDataPacket } from 'mysql2';
import pool from '../database';
import { streamChat, resolveAgentModel } from '../services/agent';
import { featureForRun } from '../services/nutrition/usage';
import {
  startRun, subscribe, cancelRun, getActiveRun, getRunSummary, getOwnedRunStatus, getLatestRun, RunConflictError,
} from '../services/agent/runs';
import { overlayStoredHistory } from '../services/agent/history';
import { unresolvedProposals, EXPIRED_LABEL } from '../services/conversations/archive';
import {
  startBackgroundFood, getQuickAdd, loggedEntries, undoQuickAdd, IMAGE_DATA_URL, MAX_ENTRY_IMAGES,
} from '../services/apiV1/shortcutFood';
import { parseBody, parseParams, parseQuery } from '../utils/validate';
import * as store from '../services/conversations/store';

const router = Router();
router.use(authenticateToken);

// Caps how large a resolution's `result` JSON can be -- it is echoed back
// into a future system prompt (see buildVolatileContext), so an unbounded
// blob from a misbehaving client would otherwise inflate every later turn.
const RESULT_JSON_MAX_LENGTH = 4000;

// How many recent confirmed results to fold into the prompt (see
// buildVolatileContext's "Recently confirmed changes" block) -- bounds
// prompt growth for a long-running conversation with many confirmed writes.
const MAX_CONFIRMED_RESULTS_IN_PROMPT = 20;

// Conversations are owned directly by user_uuid (no ownership chain to walk),
// but every id-scoped route still confirms the row belongs to the caller
// before acting on it, and reports 404 rather than 403 on a mismatch so ids
// stay unenumerable -- matching the convention in routes/movements.ts and
// routes/variations.ts.

// Matches the client's local date param on GET /active (#354). Same bare-date
// shape isValidChatContext and routes/admin.ts already validate against.
const BARE_DATE = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

// Generous sanity bound around real-world UTC offsets (Kiribati at UTC+14 is
// -840, Baker Island at UTC-12 is +720) -- anything outside this is treated
// as malformed rather than trusted.
const MAX_OFFSET_MINUTES = 1000;

/**
 * Pull the client's local date/UTC-offset off GET /active's query string
 * (#354). Anything missing or malformed resolves to undefined so the caller
 * skips auto-archiving entirely rather than guessing a timezone server-side.
 */
function parseAutoArchiveParams(query: Record<string, unknown>): {
  clientLocalDate?: string;
  clientOffsetMinutes?: number;
} {
  const dateParam = query.clientLocalDate;
  const offsetParam = query.clientOffsetMinutes;
  const clientLocalDate = typeof dateParam === 'string' && BARE_DATE.test(dateParam) ? dateParam : undefined;
  const offsetNum = typeof offsetParam === 'string' ? Number(offsetParam) : NaN;
  const clientOffsetMinutes = Number.isInteger(offsetNum) && Math.abs(offsetNum) <= MAX_OFFSET_MINUTES
    ? offsetNum
    : undefined;
  return { clientLocalDate, clientOffsetMinutes };
}

/**
 * Resolve the user's currently-active conversation, creating one if they
 * have none. Kept separate from the streaming handler below so conversation
 * resolution is testable without a live model call (see GET /active).
 *
 * `clientLocalDate`/`clientOffsetMinutes`, when both present, auto-archive
 * the active conversation and start a fresh one if it is stale (#354) --
 * see store.shouldAutoArchive for the exact rule. Omitting either leaves
 * behavior exactly as before (no auto-archive), which is how the streaming
 * POST / handler below calls this -- it has no reliable client-local-date
 * signal of its own to pass.
 */
export async function resolveActiveConversationId(
  userUuid: string,
  clientLocalDate?: string,
  clientOffsetMinutes?: number,
): Promise<number> {
  const list = await store.listConversations(userUuid);
  const active = list.find((c) => c.active);
  if (!active) return store.createConversation(userUuid);

  // A brand-new, never-touched conversation has created_at === updated_at
  // (nothing has bumped updated_at yet). Auto-archiving it would just swap
  // one empty conversation for another, so it's left alone regardless of age.
  const isEmpty = active.created_at === active.updated_at;
  if (
    clientLocalDate !== undefined
    && clientOffsetMinutes !== undefined
    && !isEmpty
    && store.shouldAutoArchive(new Date(active.updated_at), clientLocalDate, clientOffsetMinutes)
  ) {
    await store.archiveConversation(userUuid, active.id);
    return store.createConversation(userUuid);
  }

  return active.id;
}

const idParamsSchema = z.object({ id: z.coerce.number().int().positive() });

/** Fetch a conversation the caller owns, or send 404 and return null. */
async function requireOwnedConversation(userUuid: string, conversationId: number, res: import('express').Response) {
  const found = await store.getConversation(userUuid, conversationId);
  if (!found) {
    res.status(404).json({ message: `Conversation ${conversationId} not found` });
    return null;
  }
  return found;
}

// GET /active — resolve (or create) the caller's active conversation, with its messages.
// clientLocalDate/clientOffsetMinutes (optional query params) let this
// auto-archive a stale conversation from an earlier local day (#354).
router.get('/active', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  try {
    const { clientLocalDate, clientOffsetMinutes } = parseAutoArchiveParams(req.query as Record<string, unknown>);
    const conversationId = await resolveActiveConversationId(uuid, clientLocalDate, clientOffsetMinutes);
    const found = await store.getConversation(uuid, conversationId);
    return res.status(200).json({ data: found, message: 'Active conversation resolved' });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

const listQuerySchema = z.object({ q: z.string().trim().max(200).optional() });
const renameSchema = z.object({ title: z.string().trim().min(1).max(120) });

// GET /conversations?q= -- Chat History: non-empty chats, newest first, optionally searched.
router.get('/conversations', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const { q } = parseQuery(listQuerySchema, req);
  try {
    const data = await store.listHistory(uuid, q || undefined);
    return res.status(200).json({
      data,
      expiry_days: store.ARCHIVE_EXPIRY_DAYS,
      message: `Found ${data.length} conversation(s)`,
    });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

// POST /conversations — start a new chat, archiving the current active one unless it is empty.
router.post('/conversations', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  try {
    const id = await store.startNewConversation(uuid);
    const data = await store.getConversation(uuid, id);
    return res.status(201).json({ data, message: 'New conversation started' });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

/** Answers with the conversation after running `change` on it, or 404 when it is not the caller's. */
async function changeConversation(
  req: import('express').Request,
  res: import('express').Response,
  message: (id: number) => string,
  change: (uuid: string, id: number) => Promise<void>,
): Promise<any> {
  const { uuid }: User = res.locals.user;
  const { id } = parseParams(idParamsSchema, req);
  try {
    if (!(await requireOwnedConversation(uuid, id, res))) return;
    await change(uuid, id);
    const data = await store.getConversation(uuid, id);
    return res.status(200).json({ data, message: message(id) });
  } catch (error) {
    return handleSqlError(error, res);
  }
}

// GET /conversations/:id — one conversation with its messages.
router.get('/conversations/:id', (req, res) =>
  changeConversation(req, res, (id) => `Successfully retrieved conversation ${id}`, async () => {}));

// PATCH /conversations/:id -- rename; a renamed chat is never re-titled.
router.patch('/conversations/:id', (req, res) => {
  const { title } = parseBody(renameSchema, req);
  return changeConversation(req, res, (id) => `Conversation ${id} renamed`,
    (uuid, id) => store.renameConversation(uuid, id, title));
});

// POST /conversations/:id/archive — archive a conversation the caller owns.
router.post('/conversations/:id/archive', (req, res) =>
  changeConversation(req, res, (id) => `Conversation ${id} archived`, store.archiveConversation));

// POST /conversations/:id/continue — make an archived conversation active again.
router.post('/conversations/:id/continue', (req, res) =>
  changeConversation(req, res, (id) => `Conversation ${id} is active again`, store.continueConversation));

// DELETE /conversations/:id -- hidden at once, purged by maintenance a day later.
router.delete('/conversations/:id', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const { id } = parseParams(idParamsSchema, req);
  try {
    if (!(await requireOwnedConversation(uuid, id, res))) return;
    const run = getActiveRun(id);
    if (run?.status === 'running') await cancelRun(run.id);
    await store.softDeleteConversation(uuid, id);
    return res.status(200).json({ message: `Conversation ${id} deleted` });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

// POST /conversations/:id/restore -- undoes the delete.
router.post('/conversations/:id/restore', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const { id } = parseParams(idParamsSchema, req);
  try {
    if (!(await store.restoreConversation(uuid, id))) {
      return res.status(404).json({ message: `Conversation ${id} not found` });
    }
    const data = await store.getConversation(uuid, id);
    return res.status(200).json({ data, message: `Conversation ${id} restored` });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

// GET /conversations/:id/resolutions -- proposal state. Unacted proposals of an archived chat read as expired.
router.get('/conversations/:id/resolutions', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const { id } = parseParams(idParamsSchema, req);
  try {
    const found = await requireOwnedConversation(uuid, id, res);
    if (!found) return;
    const data = await store.getResolutions(id);
    if (!found.conversation.active && found.conversation.kind === 'chat') {
      const resolved = new Set(data.map((r) => r.tool_call_id));
      for (const { toolCallId, kind } of unresolvedProposals(found.messages, resolved)) {
        data.push({ tool_call_id: toolCallId, kind, status: 'expired', display_name: EXPIRED_LABEL, result: null });
      }
    }
    return res.status(200).json({ data, message: `Found ${data.length} resolution(s)` });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

const resolutionSchema = z.object({
  toolCallId: z.string().min(1).max(64),
  kind: z.string({ error: 'kind must be a non-empty string of at most 32 characters' })
    .min(1, 'kind must be a non-empty string of at most 32 characters')
    .max(32, 'kind must be a non-empty string of at most 32 characters'),
  status: z.enum(['confirmed', 'denied', 'dismissed', 'replaced']),
  displayName: z.string().nullable().optional(),
  // Structured outcome of the confirmed write, echoed into later prompts.
  result: z.unknown().refine(
    (v) => v === undefined || v === null || JSON.stringify(v).length <= RESULT_JSON_MAX_LENGTH,
    `result must serialize to at most ${RESULT_JSON_MAX_LENGTH} characters`,
  ).optional(),
  note: z.string().trim().max(1000).nullable().optional(),
});

// POST /conversations/:id/resolutions -- record what the user did with a proposal.
router.post('/conversations/:id/resolutions', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const { id } = parseParams(idParamsSchema, req);
  const { toolCallId, kind, status, displayName, result, note } = parseBody(resolutionSchema, req);
  try {
    const found = await requireOwnedConversation(uuid, id, res);
    if (!found) return;
    const current = await store.getResolutionStatus(id, toolCallId);
    if (current === 'expired' || (current === null && !found.conversation.active)) {
      return res.status(409).json({ message: 'This proposal expired when the chat was archived' });
    }
    await store.saveResolution(uuid, id, toolCallId, kind, status, displayName?.slice(0, 255) ?? null, result ?? null, note || null);
    return res.status(204).send();
  } catch (error) {
    return handleSqlError(error, res);
  }
});

const contextSchema = z.object({
  tab: z.string().optional(),
  selectedDate: z.string().regex(BARE_DATE).optional(),
  focusedResource: z.object({ type: z.string(), id: z.union([z.string(), z.number()]) }).optional(),
});

// Where in the app the user is chatting from, so vague references ("this exercise", "today") resolve.
const turnShape = {
  context: contextSchema.optional(),
  effort: z.enum(['none', 'minimal', 'low', 'medium', 'high']).optional(),
  today: z.string().regex(BARE_DATE, 'must be a YYYY-MM-DD date string').optional(),
  localTime: z.string().regex(LOCAL_TIME, 'must be an HH:mm 24-hour time string').optional(),
  /** 'plans' asks for propose_changes cards applied through /api/plans; the old web client omits it. */
  toolset: z.enum(['classic', 'plans']).optional(),
  /** The screen the chat was opened from; falls back to context.tab. */
  screen: z.unknown().optional(),
};
const chatSchema = z.object({
  ...turnShape,
  messages: z.array(z.any(), { error: 'messages must be an array' }),
  deniedProposalCount: z.number().optional(),
});
const retrySchema = z.object(turnShape);

/** Starts a chat reply over `history` and streams it to the response. */
async function startChatRun(
  res: import('express').Response,
  conversationId: number,
  history: unknown[],
  turn: z.output<typeof retrySchema> & { deniedProposalCount?: number },
): Promise<void> {
  const { uuid }: User = res.locals.user;
  const { context, effort, deniedProposalCount, today, localTime, screen, toolset } = turn;
  // The client's local date, with the server's UTC date as a fallback (wrong in
  // US evenings). `selectedDate` is the day being viewed and defaults to today.
  const resolvedToday = today ?? new Date().toISOString().slice(0, 10);

  // Confirmed resolutions with a result are fetched server-side so they survive a reload.
  const resolutions = await store.getResolutions(conversationId).catch(() => []);
  const confirmedResults = resolutions
    .filter((r) => r.status === 'confirmed' && r.result !== null && r.result !== undefined)
    .slice(-MAX_CONFIRMED_RESULTS_IN_PROMPT)
    .map((r) => ({ kind: r.kind, display_name: r.display_name, result: r.result }));

  const { id: runId } = await startRun({
    userUuid: uuid,
    conversationId,
    kind: 'chat',
    model: resolveAgentModel(),
    effort: effort ?? 'medium',
    start: (abortSignal, timing) => streamChat({
      userUuid: uuid,
      today: resolvedToday,
      localTime,
      selectedDate: context?.selectedDate ?? resolvedToday,
      tab: context?.tab,
      focusedResource: context?.focusedResource,
      messages: history as Parameters<typeof streamChat>[0]['messages'],
      effort,
      deniedProposalCount,
      confirmedResults,
      toolset,
      abortSignal,
      timing,
      usageFeature: featureForRun('chat', typeof screen === 'string' ? screen : context?.tab),
    }),
  });

  // The run owns the model call, buffering and persistence; this response is only a subscriber,
  // so a client disconnect just unsubscribes.
  streamRunToResponse(res, runId, 0);
}

function sendRunError(error: unknown, res: import('express').Response): unknown {
  if (error instanceof RunConflictError) {
    return res.status(409).json({ message: error.message, runId: error.runId });
  }
  // Only reached if the run could not start
  const err = error as Error;
  console.error('[chat] Stream error:', err?.message ?? String(error));
  if (err?.stack) console.error('[chat] Stack:', err.stack);
  return handleSqlError(error, res);
}

// POST / — the global AI agent chat endpoint (streams a UI message stream).
// The thread is the caller's active conversation; `context` says what tab,
// date and resource the user is looking at.
router.post('/', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const { messages, ...turn } = parseBody(chatSchema, req);

  try {
    const conversationId = await resolveActiveConversationId(uuid);

    // One run per conversation: refuse before persisting this turn's user message.
    const running = getActiveRun(conversationId);
    if (running?.status === 'running') {
      return res.status(409).json({ message: 'An assistant run is already in progress for this conversation', runId: running.id });
    }

    const stored = (await store.getConversation(uuid, conversationId))?.messages ?? [];
    let history = overlayStoredHistory(messages, stored);

    // Persist the last user message immediately (best-effort), with any unsent proposal notes on it.
    const last = history.length > 0 ? history[history.length - 1] : null;
    if (last && last.role === 'user') {
      const msgId: string = String(last.id ?? `user-${Date.now()}`);
      let parts = Array.isArray(last.parts) ? last.parts : [{ type: 'text', text: String(last.content ?? '') }];
      const notes = await store.getPendingNotes(conversationId).catch(() => []);
      if (notes.length > 0) {
        const data = { notes: notes.map(({ toolCallId, status, text }) => ({ toolCallId, status, text })) };
        parts = [{ type: 'data-proposalNotes', data }, ...parts.filter((p: any) => p?.type !== 'data-proposalNotes')];
        history = [...history.slice(0, -1), { ...last, parts }];
      }
      const rowId = await store.appendMessage(uuid, conversationId, msgId, 'user', parts).catch(() => null);
      if (rowId !== null) await store.markNotesSent(notes.map((n) => n.id));
    }

    await startChatRun(res, conversationId, history, turn);
  } catch (error) {
    return sendRunError(error, res);
  }
});

// POST /conversations/:id/retry -- runs the last user message again after a failed or stopped reply.
router.post('/conversations/:id/retry', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const { id } = parseParams(idParamsSchema, req);
  const turn = parseBody(retrySchema, req);
  try {
    const found = await requireOwnedConversation(uuid, id, res);
    if (!found) return;
    const latest = await getLatestRun(id);
    const running = getActiveRun(id);
    if (running?.status === 'running' || latest?.status === 'running') {
      return res.status(409).json({ message: 'An assistant run is already in progress for this conversation', runId: running?.id });
    }
    if (!found.conversation.active) {
      return res.status(400).json({ message: 'Continue this chat before retrying' });
    }
    const { messages } = found;
    let lastUser = messages.length - 1;
    while (lastUser >= 0 && messages[lastUser].role !== 'user') lastUser -= 1;
    const unanswered = lastUser === messages.length - 1;
    if (lastUser < 0 || (!unanswered && latest?.status !== 'failed' && latest?.status !== 'cancelled')) {
      return res.status(400).json({ message: 'There is no failed or stopped reply to retry' });
    }
    await startChatRun(res, id, messages.slice(0, lastUser + 1), turn);
  } catch (error) {
    return sendRunError(error, res);
  }
});

const quickAddSchema = z.object({
  text: z.string().trim().max(4000).optional(),
  photos: z.array(z.string().regex(IMAGE_DATA_URL, 'must be a base64 image data URL'))
    .max(MAX_ENTRY_IMAGES, `at most ${MAX_ENTRY_IMAGES} photos`).optional(),
  today: z.string().regex(BARE_DATE, 'must be a YYYY-MM-DD date string'),
  localTime: z.string().regex(LOCAL_TIME, 'must be an HH:mm 24-hour time string'),
}).refine((v) => !!v.text || !!v.photos?.length, { message: 'add a description or a photo', path: ['text'] });

// Users whose quick add is being started, covering the gap before its run row exists.
const startingQuickAdds = new Set<string>();

// POST /quick-add -- logs food in the background, in its own chat, without touching the active one.
router.post('/quick-add', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const { text, photos = [], today, localTime } = parseBody(quickAddSchema, req);
  const busy = () => res.status(409).json({ message: 'A quick add is already running' });
  if (startingQuickAdds.has(uuid)) return busy();
  startingQuickAdds.add(uuid);
  try {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id FROM assistant_runs
       WHERE user_uuid = UUID_TO_BIN(?) AND kind = 'quick_add' AND status = 'running'
         AND heartbeat_at > DATE_SUB(NOW(3), INTERVAL 2 MINUTE)`,
      [uuid],
    );
    if (rows.length > 0) return busy();
    const data = await startBackgroundFood({
      userUuid: uuid,
      kind: 'quick_add',
      prompt: text || 'Log the food in the attached photos.',
      title: text ? undefined : 'Quick add',
      images: photos,
      selectedDate: today,
      localTime,
    });
    return res.status(202).json({ data, message: 'Logging in the background' });
  } catch (error) {
    return handleSqlError(error, res);
  } finally {
    startingQuickAdds.delete(uuid);
  }
});

const quickAddParamsSchema = z.object({ runId: z.coerce.number().int().positive() });

// GET /quick-add/:runId -- status, what it logged, the chat title, and the error if it failed.
router.get('/quick-add/:runId', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const { runId } = parseParams(quickAddParamsSchema, req);
  try {
    const run = await getQuickAdd(uuid, runId);
    if (!run) return res.status(404).json({ message: `Quick add ${runId} not found` });
    const data = {
      status: run.status,
      conversationId: run.conversationId,
      entries: await loggedEntries(uuid, runId),
      title: run.title,
      error: run.error,
    };
    return res.status(200).json({ data, message: 'Successfully retrieved the quick add' });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

// POST /quick-add/:runId/undo -- removes everything that run logged; safe to repeat.
router.post('/quick-add/:runId/undo', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const { runId } = parseParams(quickAddParamsSchema, req);
  try {
    const run = await getQuickAdd(uuid, runId);
    if (!run) return res.status(404).json({ message: `Quick add ${runId} not found` });
    await cancelRun(runId);
    const removed = await undoQuickAdd(uuid, runId, run.conversationId);
    return res.status(200).json({ data: { removed }, message: 'Quick add undone' });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

const runIdParamsSchema = z.object({ id: z.coerce.number().int().positive() });
const runStreamQuerySchema = z.object({ after: z.coerce.number().int().min(0).default(0) });

/**
 * Pipes a run's chunks to the response as UI message stream SSE, with an `id:` line per event
 * carrying its sequence number. The AI SDK client parser (eventsource-parser) ignores `id:`.
 */
function streamRunToResponse(res: import('express').Response, runId: number, afterSeq: number): void {
  res.status(200);
  for (const [name, value] of Object.entries(UI_MESSAGE_STREAM_HEADERS)) res.setHeader(name, value);
  res.setHeader('X-Peak-Run-Id', String(runId));
  res.flushHeaders();

  let unsubscribe: (() => void) | null = null;
  const stop = () => { unsubscribe?.(); };
  res.on('close', stop);
  unsubscribe = subscribe(
    runId,
    afterSeq,
    (seq, chunk) => { res.write(`id: ${seq}\ndata: ${JSON.stringify(chunk)}\n\n`); },
    () => {
      res.write('data: [DONE]\n\n');
      res.end();
    },
  );
  if (!unsubscribe) res.end();
}

// GET /conversations/:id/run -- the active run, or the latest one still inside the replay window.
router.get('/conversations/:id/run', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const { id } = parseParams(runIdParamsSchema, req);
  try {
    if (!(await requireOwnedConversation(uuid, id, res))) return;
    return res.status(200).json({ run: getActiveRun(id) });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

// GET /runs/:id/stream?after=N -- replay buffered events after N, then continue live.
router.get('/runs/:id/stream', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const { id } = parseParams(runIdParamsSchema, req);
  const { after } = parseQuery(runStreamQuerySchema, req);
  try {
    if ((await getOwnedRunStatus(uuid, id)) === null) {
      return res.status(404).json({ message: `Run ${id} not found` });
    }
    if (!getRunSummary(id)) return res.status(204).send();
    streamRunToResponse(res, id, after);
  } catch (error) {
    return handleSqlError(error, res);
  }
});

// POST /runs/:id/cancel -- stop a running run; idempotent for runs that already ended.
router.post('/runs/:id/cancel', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const { id } = parseParams(runIdParamsSchema, req);
  try {
    if ((await getOwnedRunStatus(uuid, id)) === null) {
      return res.status(404).json({ message: `Run ${id} not found` });
    }
    await cancelRun(id);
    const status = await getOwnedRunStatus(uuid, id);
    return res.status(200).json({ status });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

export default router;
