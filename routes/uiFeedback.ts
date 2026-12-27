import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { z } from 'zod';
import { authenticateToken } from './auth';
import { external } from '../services/external';
import handleSqlError from '../utils/handleSqlError';
import { parseBody } from '../utils/validate';
import { callerIsOwner } from '../utils/owner';
import { User } from '../types';

const router = Router();
router.use(authenticateToken);

const MARKER = '<!-- peak-ui-feedback v1 -->';

const uiFeedbackSchema = z.object({
  note: z.string().trim().min(1).max(4000),
  page: z.string().min(1).max(500),
  viewport: z.object({
    width: z.number().int().min(1).max(10000),
    height: z.number().int().min(1).max(10000),
  }).optional(),
  theme: z.enum(['light', 'dark']).optional(),
});

export interface UiFeedbackCommentInput {
  note: string;
  page: string;
  build: string;
  viewport?: { width: number; height: number };
  theme?: 'light' | 'dark';
}

// Standing issue number, or null when the feature is not configured.
function configuredIssue(): number | null {
  const n = Number(process.env.UI_FEEDBACK_ISSUE);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function inline(value: string): string {
  return value.replace(/`/g, "'").replace(/[\r\n]/g, ' ');
}

// Heroku exposes SOURCE_VERSION only while building, so heroku-postbuild writes it beside the compiled server.
function builtCommit(): string {
  try {
    return readFileSync(path.join(__dirname, '..', 'build-commit.txt'), 'utf8').trim();
  } catch {
    return '';
  }
}

function currentBuild(): string {
  const raw = process.env.HEROKU_BUILD_COMMIT || process.env.HEROKU_SLUG_COMMIT || process.env.SOURCE_VERSION || builtCommit();
  return raw ? raw.slice(0, 12) : 'unknown';
}

// The note is escaped and quoted line by line, so it cannot forge the marker or the fields.
export function buildUiFeedbackComment({ note, page, build, viewport, theme }: UiFeedbackCommentInput): string {
  const lines = [MARKER, `- Page: \`${inline(page)}\``, `- Build: \`${inline(build.slice(0, 12))}\``];
  const parts: string[] = [];
  if (viewport) parts.push(`${viewport.width}x${viewport.height}`);
  if (theme) parts.push(theme);
  if (parts.length > 0) lines.push(`- Viewport: \`${inline(parts.join(', '))}\``);
  const escaped = note.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const quoted = escaped.replace(/\r\n?/g, '\n').split('\n').map((l) => (l === '' ? '>' : `> ${l}`));
  return [...lines, '', ...quoted].join('\n');
}

// GET: 200 when enabled for the owner, 404 otherwise.
router.get('/', async (_req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  try {
    const issue = configuredIssue();
    if (issue === null || !(await callerIsOwner(uuid))) return res.status(404).json({ message: 'Not found' });
    return res.status(200).json({ enabled: true, issue });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

// POST: comments the note on the standing issue so an agent can watch it.
router.post('/', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  try {
    const issue = configuredIssue();
    if (issue === null || !(await callerIsOwner(uuid))) return res.status(404).json({ message: 'Not found' });
    const body = parseBody(uiFeedbackSchema, req);
    if (!external().github.isConfigured()) return res.status(503).json({ message: 'Feedback is not configured' });

    const comment = buildUiFeedbackComment({ ...body, build: currentBuild() });
    let result;
    try {
      result = await external().github.createIssueComment({
        repo: process.env.GITHUB_REPO ?? 'naasanov/workout-log',
        issue,
        body: comment,
      });
    } catch (error) {
      console.error('UI feedback comment failed:', (error as Error).message);
      return res.status(502).json({ message: 'Could not send feedback' });
    }
    if (!result.ok) {
      console.error(`UI feedback comment failed (status ${result.status ?? 'unknown'})`);
      return res.status(502).json({ message: 'Could not send feedback' });
    }
    return res.status(201).json({ ok: true, url: result.url });
  } catch (error) {
    if (error instanceof Error && error.name === 'ValidationError') throw error;
    return handleSqlError(error, res);
  }
});

export default router;
