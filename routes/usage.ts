import { Router } from 'express';
import { z } from 'zod';
import { authenticateToken } from './auth';
import {
  getUserEmail,
  getUsageReport,
  getDailyUserCosts,
  apportionBilledCost,
  narrowBilledCostToUser,
  toBilledCostReport,
} from '../services/nutrition/usage';
import { external } from '../services/external';
import handleSqlError from '../utils/handleSqlError';
import { parseQuery } from '../utils/validate';
import { User } from '../types';
import type { UsageReport } from '../shared/nutritionUsage';

const router = Router();
router.use(authenticateToken);

const DEFAULT_RANGE_DAYS = 30;

const UUID_FORMAT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bareDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be in YYYY-MM-DD format');

const usageQuerySchema = z.object({
  from: bareDate.optional(),
  to: bareDate.optional(),
  userUuid: z.string().regex(UUID_FORMAT, 'must be a valid uuid').optional(),
});

// OWNER_EMAIL holds the owner's email or user uuid, compared case-insensitively.
function isOwner(ownerId: string, userUuid: string, userEmail: string | null): boolean {
  const target = ownerId.trim().toLowerCase();
  if (userEmail && userEmail.toLowerCase() === target) return true;
  return userUuid.toLowerCase() === target;
}

function defaultFrom(): string {
  const d = new Date(Date.now() - (DEFAULT_RANGE_DAYS - 1) * 24 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

function defaultTo(): string {
  return new Date().toISOString().slice(0, 10);
}

// GET /api/usage?from=YYYY-MM-DD&to=YYYY-MM-DD[&userUuid=]: AI usage totals, daily series and
// per-user rows. The owner (OWNER_EMAIL, unset means nobody) gets everyone, with the optional
// userUuid filter. Anyone else gets the same shape restricted to their own rows, with
// actualCost and billedCost null because both expose org-wide spend. A non-owner naming
// another user's uuid gets 404, so other users stay unenumerable.
router.get('/', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const query = parseQuery(usageQuerySchema, req);
  const from = query.from ?? defaultFrom();
  const to = query.to ?? defaultTo();

  try {
    const ownerId = process.env.OWNER_EMAIL;
    const owner = !!ownerId && isOwner(ownerId, uuid, await getUserEmail(uuid));

    if (!owner) {
      if (query.userUuid && query.userUuid.toLowerCase() !== uuid.toLowerCase()) {
        return res.status(404).json({ message: 'Not found' });
      }
      const own = await getUsageReport(from, to, uuid, true);
      const report: UsageReport = { from, to, isOwner: false, ...own, actualCost: null, billedCost: null };
      return res.status(200).json({ data: report, message: 'AI usage report retrieved' });
    }

    const userUuid = query.userUuid;
    const data = await getUsageReport(from, to, userUuid);
    // Actual cost is org/project-wide (OpenAI has no per-user billing split),
    // so it's fetched for the range regardless of the userUuid filter above.
    const actualCost = await external().openaiCosts.getActualCostReport(from, to);

    // Billed cost apportions actualCost's daily totals across users by their
    // estimated-cost share (see apportionBilledCost). Only attempted when the
    // Costs API returned data; otherwise the dashboard falls back to each row's
    // own `costUsd` estimate.
    let billedCost = null;
    if (actualCost?.status === 'ok') {
      const estimates = await getDailyUserCosts(from, to);
      const billedByDay = new Map(actualCost.daily.map((d) => [d.date, d.costUsd]));
      const apportioned = apportionBilledCost(estimates, billedByDay);
      billedCost = userUuid ? narrowBilledCostToUser(apportioned, userUuid) : toBilledCostReport(apportioned);
    }

    const report: UsageReport = { from, to, isOwner: true, ...data, actualCost, billedCost };
    return res.status(200).json({ data: report, message: 'AI usage report retrieved' });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

export default router;
