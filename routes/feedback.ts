import { Router } from 'express';
import { z } from 'zod';
import { randomBytes } from 'crypto';
import { RowDataPacket, ResultSetHeader } from 'mysql2';
import { authenticateToken } from './auth';
import { User } from '../types';
import pool from '../database';
import handleSqlError from '../utils/handleSqlError';
import { external } from '../services/external';
import { resolveBaseUrl } from '../utils/publicBaseUrl';
import { parseBody, ValidationError } from '../utils/validate';
import * as conversations from '../services/conversations/store';

const router = Router();
router.use(authenticateToken);

// #296: up to 3 image attachments, sent as data URLs and capped at ~5MB
// decoded each — comfortably under the 10mb express.json body limit for 3
// downscaled (max-1024px) client-side JPEGs.
const MAX_ATTACHMENTS = 3;
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const DATA_URL_RE = /^data:image\/(png|jpeg|webp);base64,/;

/** Approximate decoded byte length of a base64 data URL's payload. */
function decodedByteLength(dataUrl: string): number {
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.floor((base64.length * 3) / 4) - padding;
}

const feedbackSchema = z.object({
  category: z.enum(['bug', 'idea', 'ui', 'other']).optional(),
  // #215: which tab/tool the feedback concerns. Free-form-ish but constrained
  // to the client's known values (the four tabs, or 'other').
  tool: z.string().min(1).max(32).optional(),
  // #266: explicit messages — zod's defaults ("String must contain at
  // most 4000 character(s)") surface as-is via the 400 body below, so they
  // need to already read like something a user should see.
  message: z.string()
    .max(4000, 'Message is too long — please keep it under 4000 characters.')
    .default(''),
  // Set when launched from an agent chat; the id must be a positive integer.
  chatId: z.number().int('Invalid chat id.').positive('Invalid chat id.').optional(),
  // Attaches that chat: its id and a short text excerpt go into the issue. Must be the caller's.
  conversation_id: z.number().int('Invalid chat id.').positive('Invalid chat id.').optional(),
  // #296: same explicit-message convention as above; the first issue's message
  // is returned verbatim in the 400 body and shown to the user.
  attachments: z
    .array(
      z.string()
        .refine((val) => DATA_URL_RE.test(val), 'Attachments must be a PNG, JPEG, or WEBP image.')
        .refine(
          (val) => decodedByteLength(val) <= MAX_ATTACHMENT_BYTES,
          'Each attachment must be smaller than 5MB.',
        ),
    )
    .max(MAX_ATTACHMENTS, 'You can attach up to 3 images.')
    .optional(),
}).refine((val) => val.chatId !== undefined || val.conversation_id !== undefined || val.message.length > 0, {
  message: 'Please add a message.',
  path: ['message'],
});

type FeedbackBody = z.infer<typeof feedbackSchema>;

/** Derive the owner/repo string from the GITHUB_REPO env var or default. */
function getGithubRepo(): string {
  return process.env.GITHUB_REPO ?? 'naasanov/workout-log';
}

/** Extract the full mime type, file extension, and base64 payload from a validated attachment data URL. */
function parseDataUrl(dataUrl: string): { mimeType: string; ext: string; base64: string } {
  const match = dataUrl.match(/^data:image\/(png|jpeg|webp);base64,([\s\S]+)$/);
  if (!match) throw new Error('Invalid attachment data URL');
  const [, subtype, base64] = match;
  return { mimeType: `image/${subtype}`, ext: subtype === 'jpeg' ? 'jpg' : subtype, base64 };
}

/** The part of the email before '@', or 'unknown'. The only form of the address allowed into the public GitHub issue. */
export function submitterTag(submitterEmail: string): string {
  return submitterEmail === 'unknown' ? 'unknown' : submitterEmail.split('@')[0];
}

type AttachmentRow = { token: string };

const EXCERPT_MESSAGES = 4;
const EXCERPT_LINE_MAX = 300;

/** One line of chat text fit for a public issue: no images, data URLs or email addresses. */
function excerptLine(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/data:\S+/g, '')
    .replace(/[^\s@<>()]+@[^\s@<>()]+\.[a-z]{2,}/gi, '[email]')
    .replace(/`{3,}/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, EXCERPT_LINE_MAX);
}

/**
 * The last few messages' text and the confirmed proposals, fenced so nothing in it renders or
 * mentions anyone. Null when the chat is not the caller's.
 */
async function buildChatExcerpt(userUuid: string, conversationId: number): Promise<string | null> {
  const found = await conversations.getConversation(userUuid, conversationId);
  if (!found) return null;
  const messages = found.messages
    .map((m) => ({
      role: m.role === 'user' ? 'User' : 'Assistant',
      text: excerptLine(m.parts.filter((p) => p?.type === 'text').map((p) => p.text).join(' ')),
    }))
    .filter((m) => m.text)
    .slice(-EXCERPT_MESSAGES)
    .map((m) => `${m.role}: ${m.text}`);
  const confirmed = (await conversations.getResolutions(conversationId))
    .filter((r) => r.status === 'confirmed' && r.display_name)
    .slice(-10)
    .map((r) => `Confirmed: ${excerptLine(r.display_name!)}`);
  const lines = [...messages, ...confirmed];
  return lines.length > 0 ? `**Chat excerpt**\n\n\`\`\`text\n${lines.join('\n')}\n\`\`\`` : '';
}

/**
 * Build the GitHub issue title: `[submitter][category][tool] excerpt`.
 * `submitterEmail` is the local part before '@' only — the repo is public,
 * so the full address never goes into the title — or `unknown` when the
 * submitter's email couldn't be resolved. Newlines in the message are
 * flattened to spaces and anything past 60 characters is truncated with '...'.
 */
export function buildIssueTitle(body: Pick<FeedbackBody, 'category' | 'tool' | 'message'> & { chatId?: number; conversation_id?: number }, submitterEmail: string): string {
  const chatId = body.conversation_id ?? body.chatId;
  const excerpt = body.message === '' && chatId !== undefined
    ? `Chat #${chatId} feedback`
    : body.message.slice(0, 60).replace(/\n/g, ' ');
  const categoryLabel = body.category ?? 'other';
  const tool = body.tool ?? 'other';
  return `[${submitterTag(submitterEmail)}][${categoryLabel}][${tool}] ${excerpt}${body.message.length > 60 ? '...' : ''}`;
}

type GithubIssueResult =
  | { ok: true }
  | { ok: false };

/**
 * Create a GitHub issue for the submitted feedback and record its issue
 * number on the feedback row. Never throws; reports success/failure via
 * its return value so the caller can decide what the user sees. A failed
 * follow-up `UPDATE` (issue created, DB write failed) still reports success,
 * since the issue itself exists; that case is only logged.
 */
async function createGithubIssue(
  feedbackId: number,
  body: FeedbackBody,
  submitterEmail: string,
  attachmentRows: AttachmentRow[],
  baseUrl: string,
  chatExcerpt: string,
): Promise<GithubIssueResult> {
  if (!external().github.isConfigured()) return { ok: true };

  try {
    const repo = getGithubRepo();
    const categoryLabel = body.category ?? 'other';
    const tool = body.tool ?? 'other';
    const title = buildIssueTitle(body, submitterEmail);

    // Attachments are already saved in the DB (see the POST handler), so the
    // issue body just links back to this app's own public attachment route.
    let attachmentSection = '';
    if (attachmentRows.length > 0) {
      const links = attachmentRows.map(
        (row) => `![screenshot](${baseUrl}/api/feedback/attachments/${row.token})`,
      );
      attachmentSection += `\n\n${links.join('\n\n')}`;
    }

    const chatId = body.conversation_id ?? body.chatId;
    const chatLine = chatId !== undefined ? `**Chat ID:** ${chatId}\n` : '';
    const issueBody =
      `**Category:** ${categoryLabel}\n` +
      `**Tool:** ${tool}\n` +
      chatLine +
      `**Submitted by:** ${submitterTag(submitterEmail)}\n\n` +
      `---\n\n${body.message}${attachmentSection}${chatExcerpt ? `\n\n${chatExcerpt}` : ''}`;

    const issue = await external().github.createIssue({
      repo,
      title,
      body: issueBody,
      labels: [categoryLabel],
    });

    if (!issue.ok) {
      // Logged with the status so an expired/revoked token (401/403) is
      // obvious in Heroku logs without needing the response body.
      if (issue.status !== undefined) console.error(`[feedback] issue creation failed: ${issue.status}`);
      else console.error('[feedback] issue creation response had no number');
      return { ok: false };
    }

    try {
      await pool.query(
        `UPDATE feedback SET issue_number = ? WHERE id = ?`,
        [issue.number, feedbackId],
      );
    } catch (err) {
      // The issue exists, so this is still a success for the user; only
      // the number fails to land on the feedback row.
      console.error('[feedback] failed to record issue_number:', err);
    }
    return { ok: true };
  } catch (err) {
    console.error('[feedback] GitHub issue creation failed:', err);
    return { ok: false };
  }
}

/** POST /feedback */
router.post('/', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;

  let body: FeedbackBody;
  try {
    body = parseBody(feedbackSchema, req);
  } catch (error) {
    if (!(error instanceof ValidationError)) throw error;
    // The client shows `message` as is, so it stays the schema's own sentence.
    return res.status(400).json({ message: Object.values(error.fieldErrors)[0], fieldErrors: error.fieldErrors });
  }

  const { category, tool, message, attachments, conversation_id } = body;

  let chatExcerpt = '';
  if (conversation_id !== undefined) {
    try {
      const excerpt = await buildChatExcerpt(uuid, conversation_id);
      if (excerpt === null) return res.status(404).json({ message: `Conversation ${conversation_id} not found` });
      chatExcerpt = excerpt;
    } catch (error) {
      return handleSqlError(error, res);
    }
  }

  // Always insert into the DB (record + fallback)
  let feedbackId: number;
  try {
    const [result] = await pool.query<ResultSetHeader>(
      `INSERT INTO feedback (user_uuid, category, tool, message) VALUES (UUID_TO_BIN(?), ?, ?, ?)`,
      [uuid, category ?? null, tool ?? null, message],
    );
    feedbackId = result.insertId;
  } catch (err) {
    console.error('[feedback] DB insert failed:', err);
    return res.status(500).json({ message: 'Failed to save feedback' });
  }

  // Persist attachment bytes alongside the feedback row, each keyed by an
  // unguessable token so it can be served back publicly at
  // GET /api/feedback/attachments/:token. Best-effort: a failed insert here
  // doesn't undo the already-saved feedback message.
  const attachmentRows: AttachmentRow[] = [];
  for (const dataUrl of attachments ?? []) {
    try {
      const { mimeType, base64 } = parseDataUrl(dataUrl);
      const publicToken = randomBytes(16).toString('hex');
      await pool.query<ResultSetHeader>(
        `INSERT INTO feedback_attachments (feedback_id, mime_type, image_data, public_token) VALUES (?, ?, ?, ?)`,
        [feedbackId, mimeType, Buffer.from(base64, 'base64'), publicToken],
      );
      attachmentRows.push({ token: publicToken });
    } catch (err) {
      console.error('[feedback] attachment insert failed:', err);
    }
  }

  // Lookup submitter email for the GitHub issue body (best-effort)
  let submitterEmail = 'unknown';
  try {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT email FROM users WHERE user_uuid = UUID_TO_BIN(?)`,
      [uuid],
    );
    if (rows.length > 0) submitterEmail = rows[0].email as string;
  } catch {
    // ignore
  }

  // The DB row (and any attachments) above are kept regardless of what
  // happens next: a GitHub failure never rolls them back, so a retry after
  // an error just creates a new row with issue_number left NULL.
  const issueResult = await createGithubIssue(
    feedbackId, body, submitterEmail, attachmentRows, resolveBaseUrl(req), chatExcerpt,
  );
  if (!issueResult.ok) {
    return res.status(502).json({
      message: "We couldn't send your feedback right now. Your message is still here, please try again in a bit.",
    });
  }

  return res.status(200).json({ message: 'Feedback received. Thank you!' });
});

/**
 * GET /my-issues — the signed-in user's own feedback submissions that made
 * it to a GitHub issue, as a plain array of issue numbers. Used to badge
 * changelog bullets the user reported; deliberately minimal (no messages,
 * no other users' rows).
 */
router.get('/my-issues', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;

  try {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT issue_number FROM feedback WHERE user_uuid = UUID_TO_BIN(?) AND issue_number IS NOT NULL`,
      [uuid],
    );
    return res.status(200).json(rows.map((row) => row.issue_number as number));
  } catch (error) {
    return handleSqlError(error, res);
  }
});

export default router;
