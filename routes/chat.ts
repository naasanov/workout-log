import { Router } from 'express';
import { z } from 'zod';
import { UI_MESSAGE_STREAM_HEADERS } from 'ai';
import { authenticateToken } from './auth';
import { validateId } from '../utils/validation';
import handleSqlError from '../utils/handleSqlError';
import { User } from '../types';
import { streamChat, resolveAgentModel } from '../services/agent';
import { featureForRun } from '../services/nutrition/usage';
import {
  startRun, subscribe, cancelRun, getActiveRun, getRunSummary, getOwnedRunStatus, RunConflictError,
} from '../services/agent/runs';
import { parseParams, parseQuery } from '../utils/validate';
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

/**
 * Describes where in the app the user is chatting from. `tab` and
 * `focusedResource` let the agent resolve vague references ("this exercise",
 * "today") without the user naming what they mean.
 */
interface ChatContext {
  tab?: string;
  selectedDate?: string;
  focusedResource?: { type: string; id: string | number };
}

function isValidChatContext(context: unknown): context is ChatContext {
  if (context === undefined) return true;
  if (typeof context !== 'object' || context === null || Array.isArray(context)) return false;
  const c = context as Record<string, unknown>;
  if (c.tab !== undefined && typeof c.tab !== 'string') return false;
  if (c.selectedDate !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(String(c.selectedDate))) return false;
  if (c.focusedResource !== undefined) {
    const fr = c.focusedResource as Record<string, unknown> | null;
    if (typeof fr !== 'object' || fr === null) return false;
    if (typeof fr.type !== 'string') return false;
    if (typeof fr.id !== 'string' && typeof fr.id !== 'number') return false;
  }
  return true;
}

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

// GET /conversations — list the caller's conversations, most recently updated first.
router.get('/conversations', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  try {
    const data = await store.listConversations(uuid);
    return res.status(200).json({
      data,
      expiry_days: store.ARCHIVE_EXPIRY_DAYS,
      message: `Found ${data.length} conversation(s)`,
    });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

// POST /conversations — start a new chat, archiving the current active one.
router.post('/conversations', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  try {
    const id = await store.createConversation(uuid);
    const data = await store.getConversation(uuid, id);
    return res.status(201).json({ data, message: 'New conversation started' });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

// GET /conversations/:id — one conversation with its messages.
router.get('/conversations/:id', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  if (!validateId(req.params.id, res)) return;
  const id = Number(req.params.id);

  try {
    const found = await requireOwnedConversation(uuid, id, res);
    if (!found) return;
    return res.status(200).json({ data: found, message: `Successfully retrieved conversation ${id}` });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

// POST /conversations/:id/archive — archive a conversation the caller owns.
router.post('/conversations/:id/archive', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  if (!validateId(req.params.id, res)) return;
  const id = Number(req.params.id);

  try {
    if (!(await requireOwnedConversation(uuid, id, res))) return;
    await store.archiveConversation(uuid, id);
    const data = await store.getConversation(uuid, id);
    return res.status(200).json({ data, message: `Conversation ${id} archived` });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

// POST /conversations/:id/continue — make an archived conversation active again.
router.post('/conversations/:id/continue', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  if (!validateId(req.params.id, res)) return;
  const id = Number(req.params.id);

  try {
    if (!(await requireOwnedConversation(uuid, id, res))) return;
    await store.continueConversation(uuid, id);
    const data = await store.getConversation(uuid, id);
    return res.status(200).json({ data, message: `Conversation ${id} is active again` });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

// DELETE /conversations/:id — permanently delete a conversation, its messages, and its resolutions.
router.delete('/conversations/:id', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  if (!validateId(req.params.id, res)) return;
  const id = Number(req.params.id);

  try {
    if (!(await requireOwnedConversation(uuid, id, res))) return;
    await store.deleteConversation(uuid, id);
    return res.status(200).json({ message: `Conversation ${id} deleted` });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

// GET /conversations/:id/resolutions — proposal accept/deny state for a conversation.
router.get('/conversations/:id/resolutions', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  if (!validateId(req.params.id, res)) return;
  const id = Number(req.params.id);

  try {
    if (!(await requireOwnedConversation(uuid, id, res))) return;
    const data = await store.getResolutions(id);
    return res.status(200).json({ data, message: `Found ${data.length} resolution(s)` });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

// POST /conversations/:id/resolutions — record a proposal's accept/deny state.
router.post('/conversations/:id/resolutions', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  if (!validateId(req.params.id, res)) return;
  const id = Number(req.params.id);

  const { toolCallId, kind, status, displayName, result } = req.body as {
    toolCallId?: unknown;
    kind?: unknown;
    status?: unknown;
    displayName?: unknown;
    // Structured outcome of the confirmed write (e.g. { id }, or an array of
    // those for a batch) -- see store.ts's ProposalResolutionRow doc comment.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    result?: any;
  };
  if (typeof toolCallId !== 'string' || toolCallId.length === 0 || toolCallId.length > 64) {
    return res.status(400).json({ message: 'toolCallId must be a non-empty string of at most 64 characters' });
  }
  // kind is a free-form resource tag (entry, custom_food, body_weight_entry.delete,
  // ...) -- see migrations/024_generalize_proposal_kind.sql and store.ts's
  // ProposalResolutionRow -- so only its shape/length is validated here.
  if (typeof kind !== 'string' || kind.length === 0 || kind.length > 32) {
    return res.status(400).json({ message: 'kind must be a non-empty string of at most 32 characters' });
  }
  if (status !== 'confirmed' && status !== 'denied') {
    return res.status(400).json({ message: 'status must be "confirmed" or "denied"' });
  }
  if (displayName !== undefined && displayName !== null && typeof displayName !== 'string') {
    return res.status(400).json({ message: 'displayName must be a string or null' });
  }
  if (result !== undefined && result !== null && JSON.stringify(result).length > RESULT_JSON_MAX_LENGTH) {
    return res.status(400).json({ message: `result must serialize to at most ${RESULT_JSON_MAX_LENGTH} characters` });
  }

  try {
    if (!(await requireOwnedConversation(uuid, id, res))) return;
    await store.saveResolution(uuid, id, toolCallId, kind, status, (displayName as string | null) ?? null, result ?? null);
    return res.status(204).send();
  } catch (error) {
    return handleSqlError(error, res);
  }
});

// POST / — the global AI agent chat endpoint (streams a UI message stream).
// Unlike the nutrition-only chat, the thread is identified by the caller's
// active conversation rather than a calendar date; a `context` object tells
// the agent what tab/date/resource the user is currently looking at.
router.post('/', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const { messages, context, effort, deniedProposalCount, today, localTime, screen } = req.body as {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    messages: any[];
    context?: ChatContext;
    effort?: 'none' | 'minimal' | 'low' | 'medium' | 'high';
    deniedProposalCount?: number;
    today?: unknown;
    localTime?: unknown;
    /** The screen the chat was opened from; falls back to context.tab. */
    screen?: unknown;
  };

  if (!Array.isArray(messages)) {
    return res.status(400).json({ message: 'messages must be an array' });
  }
  if (!isValidChatContext(context)) {
    return res.status(400).json({ message: 'context must describe { tab?, selectedDate?, focusedResource? }' });
  }
  if (today !== undefined && (typeof today !== 'string' || !BARE_DATE.test(today))) {
    return res.status(400).json({ message: 'today must be a YYYY-MM-DD date string' });
  }

  if (localTime !== undefined && (typeof localTime !== 'string' || !LOCAL_TIME.test(localTime))) {
    return res.status(400).json({ message: 'localTime must be an HH:mm 24-hour time string' });
  }

  // The client's local date, with the server's UTC date as a fallback (wrong in
  // US evenings). `selectedDate` is the day being viewed and defaults to today.
  const resolvedToday = typeof today === 'string' && BARE_DATE.test(today) ? today : new Date().toISOString().slice(0, 10);
  const selectedDate = context?.selectedDate ?? resolvedToday;

  try {
    const conversationId = await resolveActiveConversationId(uuid);

    // One run per conversation: refuse before persisting this turn's user message.
    const running = getActiveRun(conversationId);
    if (running?.status === 'running') {
      return res.status(409).json({ message: 'An assistant run is already in progress for this conversation', runId: running.id });
    }

    // Confirmed propose_mutation resolutions that carry a structured result
    // (see store.ts's ProposalResolutionRow) feed the next turn's prompt so
    // the agent learns what it actually created -- see buildVolatileContext.
    // Fetched server-side (unlike deniedProposalCount) since it must survive
    // a reload rather than living only in the client's in-memory state.
    const resolutions = await store.getResolutions(conversationId).catch(() => []);
    const confirmedResults = resolutions
      .filter((r) => r.status === 'confirmed' && r.result !== null && r.result !== undefined)
      .slice(-MAX_CONFIRMED_RESULTS_IN_PROMPT)
      .map((r) => ({ kind: r.kind, display_name: r.display_name, result: r.result }));

    // Persist the last user message immediately (best-effort)
    const lastUserMsg = messages.length > 0 ? messages[messages.length - 1] : null;
    if (lastUserMsg && lastUserMsg.role === 'user') {
      const msgId: string = lastUserMsg.id ?? `user-${Date.now()}`;
      const parts = Array.isArray(lastUserMsg.parts) ? lastUserMsg.parts : [{ type: 'text', text: String(lastUserMsg.content ?? '') }];
      await store.appendMessage(uuid, conversationId, msgId, 'user', parts).catch(() => {});
    }

    const model = resolveAgentModel();
    const { id: runId } = await startRun({
      userUuid: uuid,
      conversationId,
      kind: 'chat',
      model,
      effort: effort ?? 'medium',
      start: (abortSignal, timing) => streamChat({
        userUuid: uuid,
        today: resolvedToday,
        localTime: typeof localTime === 'string' ? localTime : undefined,
        selectedDate,
        tab: context?.tab,
        focusedResource: context?.focusedResource,
        messages: messages as Parameters<typeof streamChat>[0]['messages'],
        effort,
        deniedProposalCount,
        confirmedResults,
        abortSignal,
        timing,
        usageFeature: featureForRun('chat', typeof screen === 'string' ? screen : context?.tab),
      }),
    });

    // The run owns the model call, buffering and persistence; this response is only a subscriber,
    // so a client disconnect just unsubscribes.
    streamRunToResponse(res, runId, 0);
  } catch (error) {
    if (error instanceof RunConflictError) {
      return res.status(409).json({ message: error.message, runId: error.runId });
    }
    // Only reached if the run could not start
    const err = error as Error;
    console.error('[chat] Stream error:', err?.message ?? String(error));
    if (err?.stack) console.error('[chat] Stack:', err.stack);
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
