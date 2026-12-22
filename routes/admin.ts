// Owner-only admin dashboard API, mounted at /api/admin. Every route answers 404 to a signed-in
// non-owner, before any validation runs, so the surface is indistinguishable from a missing route.
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { authenticateToken } from './auth';
import handleSqlError from '../utils/handleSqlError';
import { parseBody, parseParams, parseQuery } from '../utils/validate';
import { callerIsOwner } from '../utils/owner';
import { getUserTimeZone, localNowIn } from '../services/time/userToday';
import { FLAG_KEYS, setUserFlagByUuid, type UserFlags } from '../services/flags';
import { getAiCostReport } from '../services/admin/usageReport';
import { getDatabaseSize, getRunningCost } from '../services/admin/runningCost';
import { listUsers, setExcludeFromStats } from '../services/admin/users';
import { getToolUsage } from '../services/admin/toolUsage';
import { PRESETS, daysBetween, resolveRange, safeZone } from '../services/admin/localDays';
import type { AdminRange, AdminToolUsage, AdminUsageReport } from '../shared/adminUsage';
import type { User } from '../types';

const router = Router();
router.use(authenticateToken);

async function requireOwner(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { uuid }: User = res.locals.user;
    if (!(await callerIsOwner(uuid))) {
      res.status(404).json({ message: 'Not found' });
      return;
    }
    next();
  } catch (error) {
    handleSqlError(error, res);
  }
}
router.use(requireOwner);

const MAX_RANGE_DAYS = 366;
const UUID_FORMAT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidField = z.string().regex(UUID_FORMAT, 'must be a valid uuid');
const bareDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be in YYYY-MM-DD format')
  .refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)), 'must be a real date');
const boolString = z.enum(['true', 'false']).transform((v) => v === 'true');

const rangeFields = {
  range: z.enum(PRESETS).optional(),
  from: bareDate.optional(),
  to: bareDate.optional(),
};

// Either a preset or both ends of a custom range; the range never exceeds MAX_RANGE_DAYS days.
function validRange<T extends { range?: unknown; from?: string; to?: string }>(q: T, ctx: z.RefinementCtx): void {
  if ((q.from === undefined) !== (q.to === undefined)) {
    ctx.addIssue({ code: 'custom', message: 'from and to must be given together', path: ['from'] });
    return;
  }
  if (q.from && q.to) {
    if (q.from > q.to) ctx.addIssue({ code: 'custom', message: 'from must not be after to', path: ['from'] });
    else if (daysBetween(q.from, q.to) >= MAX_RANGE_DAYS) {
      ctx.addIssue({ code: 'custom', message: `range must be at most ${MAX_RANGE_DAYS} days`, path: ['to'] });
    }
  }
}

const rangeQuerySchema = z.object(rangeFields).superRefine(validRange);
const toolUsageQuerySchema = z.object({ ...rangeFields, userUuid: uuidField.optional() }).superRefine(validRange);

async function ownerRange(
  ownerUuid: string,
  query: { range?: (typeof PRESETS)[number]; from?: string; to?: string },
): Promise<AdminRange> {
  const timeZone = safeZone(await getUserTimeZone(ownerUuid));
  return { ...resolveRange(query, timeZone), timeZone };
}

// GET /api/admin/usage?range=last7|last30|mtd | from=&to= (owner-local days, default last30):
// the headline, AI cost (daily per user, ranking, features, unattributed, excluded), running cost
// and database size.
router.get('/usage', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const query = parseQuery(rangeQuerySchema, req);
  try {
    const range = await ownerRange(uuid, query);
    const [ai, runningCost, database] = await Promise.all([
      getAiCostReport(range.from, range.to, range.timeZone),
      getRunningCost(range.from, range.to),
      getDatabaseSize(),
    ]);
    const totalCostUsd = ai.totalUsd + runningCost.totalUsd;
    const data: AdminUsageReport = {
      range,
      headline: {
        totalCostUsd,
        costPerActiveUserUsd: ai.activeUsers > 0 ? (totalCostUsd - ai.excluded.costUsd - ai.unattributed.costUsd) / ai.activeUsers : null,
        aiCostUsd: ai.totalUsd,
        herokuCostUsd: runningCost.totalUsd,
      },
      ai,
      runningCost,
      database,
    };
    return res.status(200).json({ data, message: 'Admin usage report retrieved' });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

// GET /api/admin/running-cost: Heroku cost per day for the range plus the database size snapshot.
router.get('/running-cost', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const query = parseQuery(rangeQuerySchema, req);
  try {
    const range = await ownerRange(uuid, query);
    const [runningCost, database] = await Promise.all([getRunningCost(range.from, range.to), getDatabaseSize()]);
    return res.status(200).json({ data: { range, runningCost, database }, message: 'Running cost retrieved' });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

const usersQuerySchema = z.object({
  search: z.string().trim().min(1).max(254).optional(),
  excluded: boolString.optional(),
  flag: z.enum(FLAG_KEYS as [keyof UserFlags, ...(keyof UserFlags)[]]).optional(),
  flagValue: boolString.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

// GET /api/admin/users?search=&excluded=&flag=&flagValue=&limit=&offset=: one row per user.
router.get('/users', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const query = parseQuery(usersQuerySchema, req);
  try {
    const zone = safeZone(await getUserTimeZone(uuid));
    const data = await listUsers(query, localNowIn(zone).date, zone);
    return res.status(200).json({ data: { ...data, limit: query.limit, offset: query.offset }, message: 'Users retrieved' });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

const userParamsSchema = z.object({ userUuid: uuidField });
const flagBodySchema = z.object({
  flag: z.enum(FLAG_KEYS as [keyof UserFlags, ...(keyof UserFlags)[]]),
  enabled: z.boolean(),
});
const excludeBodySchema = z.object({ excluded: z.boolean() });

// PATCH /api/admin/users/:userUuid/flags { flag, enabled }
router.patch('/users/:userUuid/flags', async (req, res): Promise<any> => {
  const { userUuid } = parseParams(userParamsSchema, req);
  const { flag, enabled } = parseBody(flagBodySchema, req);
  try {
    if (!(await setUserFlagByUuid(userUuid, flag, enabled))) return res.status(404).json({ message: 'Not found' });
    return res.status(200).json({ data: { userUuid, flag, enabled }, message: 'Flag updated' });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

// PATCH /api/admin/users/:userUuid/exclude-from-stats { excluded }
router.patch('/users/:userUuid/exclude-from-stats', async (req, res): Promise<any> => {
  const { userUuid } = parseParams(userParamsSchema, req);
  const { excluded } = parseBody(excludeBodySchema, req);
  try {
    if (!(await setExcludeFromStats(userUuid, excluded))) return res.status(404).json({ message: 'Not found' });
    return res.status(200).json({ data: { userUuid, excludeFromStats: excluded }, message: 'Exclusion updated' });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

// GET /api/admin/tool-usage?range=|from=&to=[&userUuid=]: weekly active user-days per tool.
// Excluded users are left out unless the request names one explicitly.
router.get('/tool-usage', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const query = parseQuery(toolUsageQuerySchema, req);
  try {
    const range = await ownerRange(uuid, query);
    const usage = await getToolUsage(range.from, range.to, query.userUuid);
    const data: AdminToolUsage = { range, userUuid: query.userUuid ?? null, ...usage };
    return res.status(200).json({ data, message: 'Tool usage retrieved' });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

export default router;
