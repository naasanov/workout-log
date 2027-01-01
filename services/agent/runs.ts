// Assistant run manager: one server-owned run per assistant turn, detached from the HTTP request.
// A run drains the model's UI message stream into a numbered in-memory buffer, persists the assistant
// message, and records per-step timing. Clients attach with subscribe(); detaching never affects the run.
import crypto from 'crypto';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import type { StreamTextResult, ToolSet, UIMessageChunk } from 'ai';
import pool from '../../database';
import * as store from '../conversations/store';
import { tryCleanArchived } from '../conversations/archive';
import { scheduleTitle } from '../conversations/titles';
import { partsForUnfinishedReply } from './history';
import type { ChatTimingHooks } from './index';

export type RunKind = 'chat' | 'quick_add' | 'shortcut';
export type RunStatus = 'running' | 'completed' | 'cancelled' | 'failed';

/** Tunable limits, mutable so tests can shrink the windows. */
export const runConfig = {
  retentionMs: 2 * 60_000,
  maxChunks: 10_000,
  heartbeatMs: 10_000,
  staleAfterMs: 2 * 60_000,
};

export const RESTART_ERROR = 'server restarted';

/** Random per process boot; names the process that owns a running row. */
export const INSTANCE_ID = crypto.randomBytes(8).toString('hex');

export class RunConflictError extends Error {
  readonly runId: number;
  constructor(runId: number) {
    super('An assistant run is already in progress for this conversation');
    this.name = 'RunConflictError';
    this.runId = runId;
  }
}

/** The slice of a streamText result the manager needs. */
export type RunStreamResult = Pick<StreamTextResult<ToolSet, any, any>, 'toUIMessageStream'>;

export interface StartRunOptions {
  userUuid: string;
  conversationId: number;
  kind?: RunKind;
  model: string;
  effort?: string | null;
  start: (signal: AbortSignal, timing: ChatTimingHooks, runId: number) => Promise<RunStreamResult>;
  /** Runs after the reply is stored and before the run reads as ended; `error` is safe to show. */
  onSettled?: (runId: number, status: RunStatus, error: string | null) => Promise<void>;
}

export interface RunSummary {
  id: number;
  status: RunStatus;
  lastSeq: number;
  error: string | null;
}

interface Subscriber {
  onChunk: (seq: number, chunk: UIMessageChunk) => void;
  onEnd: (status: RunStatus, error: string | null) => void;
}

interface StepRow {
  kind: 'model' | 'tool';
  toolName: string | null;
  startedAtMs: number;
  durationMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  ok: boolean;
  error: string | null;
}

interface Run {
  id: number;
  userUuid: string;
  conversationId: number;
  kind: RunKind;
  status: RunStatus;
  error: string | null;
  onSettled?: StartRunOptions['onSettled'];
  buffer: UIMessageChunk[];
  subscribers: Set<Subscriber>;
  controller: AbortController;
  cancelReason: 'user' | 'restart' | 'overflow' | null;
  startedAtMs: number;
  firstTokenMs: number | null;
  steps: StepRow[];
  /** Resolves once the run is finalized and subscribers were told. */
  done: Promise<void>;
  endedAtMs: number | null;
  heartbeat: NodeJS.Timeout | null;
  retention: NodeJS.Timeout | null;
}

const runs = new Map<number, Run>();
// Conversation id -> the run holding its single running slot (id 0 until the row is inserted).
const slots = new Map<number, { runId: number }>();

function errorText(error: unknown): string {
  if (error == null) return 'Unknown error';
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  try { return JSON.stringify(error); } catch { return String(error); }
}

const ERROR_MAX_LENGTH = 300;

/** A provider or driver error as plain text fit to show: one line, with keys, tokens and URLs removed. */
export function sanitizeError(message: string): string {
  return message
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[url]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/\b(sk|rk|pk|ghp|gho|github_pat)[-_][A-Za-z0-9_*-]{4,}/g, '[redacted]')
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, ERROR_MAX_LENGTH);
}

function summarize(run: Run): RunSummary {
  return { id: run.id, status: run.status, lastSeq: run.buffer.length, error: run.error };
}

function buildTiming(run: Run): ChatTimingHooks {
  const modelStarts = new Map<string, number>();
  return {
    onLanguageModelCallStart: (event) => { modelStarts.set(event.callId, Date.now()); },
    onLanguageModelCallEnd: (event) => {
      const startedAtMs = modelStarts.get(event.callId) ?? Date.now() - event.performance.responseTimeMs;
      modelStarts.delete(event.callId);
      run.steps.push({
        kind: 'model',
        toolName: null,
        startedAtMs,
        durationMs: Math.max(0, Date.now() - startedAtMs),
        inputTokens: event.usage.inputTokens ?? null,
        outputTokens: event.usage.outputTokens ?? null,
        ok: true,
        error: null,
      });
    },
    onToolExecutionEnd: (event) => {
      const failed = event.toolOutput.type === 'tool-error';
      run.steps.push({
        kind: 'tool',
        toolName: event.toolCall.toolName,
        startedAtMs: Date.now() - event.toolExecutionMs,
        durationMs: Math.round(event.toolExecutionMs),
        inputTokens: null,
        outputTokens: null,
        ok: !failed,
        error: failed ? errorText((event.toolOutput as { error?: unknown }).error) : null,
      });
    },
  };
}

async function writeSteps(run: Run): Promise<void> {
  if (run.steps.length === 0) return;
  const placeholders = run.steps.map(() => '(?, ?, ?, ?, FROM_UNIXTIME(?), ?, ?, ?, ?, ?)').join(', ');
  const params: unknown[] = [];
  run.steps.forEach((s, i) => {
    params.push(run.id, i + 1, s.kind, s.toolName, (s.startedAtMs / 1000).toFixed(3), s.durationMs,
      s.inputTokens, s.outputTokens, s.ok ? 1 : 0, s.error);
  });
  await pool.query(
    `INSERT INTO assistant_run_steps
       (run_id, seq, kind, tool_name, started_at, duration_ms, input_tokens, output_tokens, ok, error)
     VALUES ${placeholders}`,
    params,
  );
}

/** Writes the terminal row (only while still running), the timing rows, then tells subscribers. */
async function finalize(run: Run, status: RunStatus, rawError: string | null, messageRowId: number | null): Promise<void> {
  const error = rawError === null ? null : sanitizeError(rawError);
  try {
    await run.onSettled?.(run.id, status, error);
  } catch (err) {
    console.error('[runs] onSettled failed:', err);
  }
  // A chat archived while its reply ran still gets the archive rules.
  await tryCleanArchived(run.conversationId);
  run.status = status;
  run.error = error;
  run.endedAtMs = Date.now();
  if (run.heartbeat) clearInterval(run.heartbeat);
  run.heartbeat = null;
  try {
    await pool.query(
      `UPDATE assistant_runs
       SET status = ?, error = ?, finished_at = NOW(3), heartbeat_at = NOW(3), total_ms = ?,
           first_token_ms = ?, assistant_message_row_id = ?
       WHERE id = ? AND status = 'running'`,
      [status, error, run.endedAtMs - run.startedAtMs, run.firstTokenMs, messageRowId, run.id],
    );
    await writeSteps(run);
  } catch (err) {
    console.error('[runs] finalize failed:', err);
  }
  if (status === 'completed' && run.kind === 'chat') scheduleTitle(run.conversationId, 'reply');
  const slot = slots.get(run.conversationId);
  if (slot && slot.runId === run.id) slots.delete(run.conversationId);
  for (const sub of [...run.subscribers]) {
    try { sub.onEnd(status, error); } catch { /* a broken subscriber never affects the run */ }
  }
  run.subscribers.clear();
  run.retention = setTimeout(() => { runs.delete(run.id); }, runConfig.retentionMs);
  run.retention.unref();
}

function abortRun(run: Run, reason: NonNullable<Run['cancelReason']>): void {
  if (run.status !== 'running' || run.cancelReason) return;
  run.cancelReason = reason;
  run.controller.abort();
}

function pushChunk(run: Run, chunk: UIMessageChunk): void {
  if (run.cancelReason === 'overflow') return;
  if (run.buffer.length >= runConfig.maxChunks) {
    abortRun(run, 'overflow');
    return;
  }
  run.buffer.push(chunk);
  if (run.firstTokenMs === null && chunk.type === 'text-delta') run.firstTokenMs = Date.now() - run.startedAtMs;
  const seq = run.buffer.length;
  for (const sub of [...run.subscribers]) {
    try { sub.onChunk(seq, chunk); } catch { /* ignore */ }
  }
}

async function drain(run: Run, result: RunStreamResult): Promise<void> {
  let responseMessage: { id?: string; parts?: unknown[] } | null = null;
  let isAborted = false;
  let streamError: string | null = null;
  const toError = (error: unknown): string => { streamError = errorText(error); return sanitizeError(streamError); };
  try {
    const ui = result.toUIMessageStream({
      sendReasoning: true,
      // Sent in the start chunk, so the client's copy and the stored row share an id.
      generateMessageId: () => `asst-${crypto.randomUUID()}`,
      onEnd: (event: { responseMessage: { id?: string; parts?: unknown[] }; isAborted: boolean }) => { responseMessage = event.responseMessage; isAborted = event.isAborted; },
      onError: toError,
    });
    const reader = ui.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      pushChunk(run, value);
    }
  } catch (err) {
    if (!run.cancelReason) streamError = streamError ?? errorText(err);
  }

  let rowId: number | null = null;
  const msg = responseMessage as { id?: string; parts?: unknown[] } | null;
  const stopped = run.cancelReason === 'user';
  if (msg || stopped) {
    try {
      const msgId = msg?.id || `asst-${run.id}`;
      let parts: unknown[] = Array.isArray(msg?.parts) ? msg!.parts! : [];
      if (isAborted || run.cancelReason || streamError !== null) parts = partsForUnfinishedReply(parts, stopped);
      rowId = await store.appendMessage(run.userUuid, run.conversationId, msgId, 'assistant', parts as never[]);
      if ((isAborted || run.cancelReason) && rowId !== null) await store.markInterrupted(rowId).catch(() => {});
    } catch {
      // best-effort, like the persistence this replaced
    }
  }

  if (run.cancelReason === 'restart') await finalize(run, 'failed', RESTART_ERROR, rowId);
  else if (run.cancelReason === 'overflow') {
    await finalize(run, 'failed', `Run exceeded the ${runConfig.maxChunks} chunk buffer limit`, rowId);
  } else if (run.cancelReason === 'user') await finalize(run, 'cancelled', null, rowId);
  else if (streamError !== null) await finalize(run, 'failed', streamError, rowId);
  else await finalize(run, 'completed', null, rowId);
}

/** Starts a run and returns once the row exists and the model call has been kicked off. */
export async function startRun(opts: StartRunOptions): Promise<{ id: number }> {
  const existing = slots.get(opts.conversationId);
  if (existing) throw new RunConflictError(existing.runId);
  const slot = { runId: 0 };
  slots.set(opts.conversationId, slot);

  const startedAtMs = Date.now();
  let id: number;
  try {
    const [res] = await pool.query<ResultSetHeader>(
      `INSERT INTO assistant_runs
         (user_uuid, conversation_id, kind, status, model, effort, instance_id, started_at, heartbeat_at)
       VALUES (UUID_TO_BIN(?), ?, ?, 'running', ?, ?, ?, NOW(3), NOW(3))`,
      [opts.userUuid, opts.conversationId, opts.kind ?? 'chat', opts.model, opts.effort ?? null, INSTANCE_ID],
    );
    id = res.insertId;
  } catch (err) {
    slots.delete(opts.conversationId);
    throw err;
  }
  slot.runId = id;

  const run: Run = {
    id,
    userUuid: opts.userUuid,
    conversationId: opts.conversationId,
    kind: opts.kind ?? 'chat',
    status: 'running',
    error: null,
    onSettled: opts.onSettled,
    buffer: [],
    subscribers: new Set(),
    controller: new AbortController(),
    cancelReason: null,
    startedAtMs,
    firstTokenMs: null,
    steps: [],
    done: Promise.resolve(),
    endedAtMs: null,
    heartbeat: null,
    retention: null,
  };
  runs.set(id, run);
  run.heartbeat = setInterval(() => {
    pool.query(`UPDATE assistant_runs SET heartbeat_at = NOW(3) WHERE id = ? AND status = 'running'`, [id]).catch(() => {});
  }, runConfig.heartbeatMs);
  run.heartbeat.unref();

  let result: RunStreamResult;
  try {
    result = await opts.start(run.controller.signal, buildTiming(run), id);
  } catch (err) {
    await finalize(run, 'failed', errorText(err), null);
    throw err;
  }
  run.done = drain(run, result).catch((err) => { console.error('[runs] drain failed:', err); });
  return { id };
}

/** Starts a run nobody watches (quick add, shortcuts) and returns its id immediately. */
export async function runInBackground(opts: StartRunOptions): Promise<number> {
  const { id } = await startRun({ ...opts, kind: opts.kind ?? 'quick_add' });
  return id;
}

/**
 * Replays buffered chunks with seq > afterSeq, then delivers live ones. An already-ended run calls
 * onEnd right after the replay. Returns an unsubscribe that never affects the run; null if unknown.
 */
export function subscribe(
  runId: number,
  afterSeq: number,
  onChunk: Subscriber['onChunk'],
  onEnd: Subscriber['onEnd'],
): (() => void) | null {
  const run = runs.get(runId);
  if (!run) return null;
  for (let i = Math.max(0, afterSeq); i < run.buffer.length; i++) onChunk(i + 1, run.buffer[i]);
  if (run.status !== 'running') {
    onEnd(run.status, run.error);
    return () => {};
  }
  const sub: Subscriber = { onChunk, onEnd };
  run.subscribers.add(sub);
  return () => { run.subscribers.delete(sub); };
}

/** Aborts a running run; resolves once it is finalized (or after a short cap). Returns false if not running. */
export async function cancelRun(runId: number): Promise<boolean> {
  const run = runs.get(runId);
  if (!run || run.status !== 'running') return false;
  abortRun(run, 'user');
  await Promise.race([run.done, new Promise((resolve) => setTimeout(resolve, 10_000).unref())]);
  return true;
}

/** The running run for a conversation, else the most recent one still inside the retention window. */
export function getActiveRun(conversationId: number): RunSummary | null {
  let latest: Run | null = null;
  for (const run of runs.values()) {
    if (run.conversationId !== conversationId) continue;
    if (run.status === 'running') return summarize(run);
    if (!latest || run.id > latest.id) latest = run;
  }
  return latest ? summarize(latest) : null;
}

export function getRunSummary(runId: number): RunSummary | null {
  const run = runs.get(runId);
  return run ? summarize(run) : null;
}

/** The status of a conversation's newest run, from any process. */
export async function getLatestRun(conversationId: number): Promise<{ status: RunStatus; messageRowId: number | null } | null> {
  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT status, assistant_message_row_id AS messageRowId FROM assistant_runs WHERE conversation_id = ? ORDER BY id DESC LIMIT 1',
    [conversationId],
  );
  return rows.length > 0 ? { status: rows[0].status as RunStatus, messageRowId: rows[0].messageRowId as number | null } : null;
}

/** The owner's run row (ownership scoped by user_uuid), or null when it is not theirs, missing or in a deleted chat. */
export async function getOwnedRunStatus(userUuid: string, runId: number): Promise<RunStatus | null> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT r.status FROM assistant_runs r JOIN conversations c ON c.id = r.conversation_id
     WHERE r.id = ? AND r.user_uuid = UUID_TO_BIN(?) AND c.deleted_at IS NULL`,
    [runId, userUuid],
  );
  return rows.length > 0 ? (rows[0].status as RunStatus) : null;
}

/** Fails every run this process still owns (SIGTERM path) and aborts their model calls. */
export async function failInstanceRuns(waitMs = 10_000): Promise<void> {
  const mine = [...runs.values()].filter((r) => r.status === 'running');
  for (const run of mine) abortRun(run, 'restart');
  await Promise.race([
    Promise.all(mine.map((r) => r.done)),
    new Promise((resolve) => setTimeout(resolve, waitMs).unref()),
  ]);
  await pool.query(
    `UPDATE assistant_runs
     SET status = 'failed', error = ?, finished_at = NOW(3), heartbeat_at = NOW(3)
     WHERE instance_id = ? AND status = 'running'`,
    [RESTART_ERROR, INSTANCE_ID],
  );
}

/** Fails running rows whose heartbeat is stale (a crashed process). Returns how many it failed. */
export async function sweepStaleRuns(staleAfterMs = runConfig.staleAfterMs): Promise<number> {
  const [res] = await pool.query<ResultSetHeader>(
    `UPDATE assistant_runs
     SET status = 'failed', error = ?, finished_at = NOW(3)
     WHERE status = 'running' AND heartbeat_at < DATE_SUB(NOW(3), INTERVAL ? MICROSECOND)`,
    [RESTART_ERROR, staleAfterMs * 1000],
  );
  return res.affectedRows;
}

/** Boot hook for index.ts: sweep stale rows and fail this instance's runs on SIGTERM. */
export function installRunLifecycle(): void {
  sweepStaleRuns().catch((err) => console.error('[runs] boot sweep failed:', err));
  process.once('SIGTERM', () => {
    failInstanceRuns()
      .catch((err) => console.error('[runs] shutdown failed:', err))
      .finally(() => process.exit(0));
  });
}

/** Test helper: drops every registry entry and timer. */
export function resetRunRegistryForTests(): void {
  for (const run of runs.values()) {
    if (run.heartbeat) clearInterval(run.heartbeat);
    if (run.retention) clearTimeout(run.retention);
  }
  runs.clear();
  slots.clear();
}
