// Nutrition AI usage tracking -- records token usage + cost per /chat request.
// All DB writes are best-effort: a failed insert must never break the chat stream.
import { RowDataPacket } from 'mysql2';
import { parseISO } from 'date-fns';
import pool from '../../database';
import { DELETED_USER_UUID } from '../../shared/pure/deletedUser';
import type {
  UsagePeriodStats,
  DailyUsageStats,
  UserUsageBreakdown,
  FeatureUsageBreakdown,
  BilledCostReport,
} from '../../shared/nutritionUsage';

// USD per 1M tokens (per 1K calls for web search). Table rates mirror OpenAI's
// published per-model prices, where cached input costs a tenth of uncached input.
// The web search default is OpenAI's published tool price; override any via env.
const WEB_SEARCH_PER_1K_CALLS = Number(process.env.WEB_SEARCH_PER_1K_CALLS ?? 10.0);

interface ModelRates {
  inputPer1M: number;
  cachedInputPer1M: number;
  outputPer1M: number;
}

// USD per 1M tokens for each model the agent can be configured to use (see
// AGENT_MODEL in services/agent/index.ts). Keep in sync with OpenAI's pricing page.
const MODEL_RATES: Record<string, ModelRates> = {
  'gpt-5.5': { inputPer1M: 5.0, cachedInputPer1M: 0.5, outputPer1M: 30.0 },
  'gpt-5.6-sol': { inputPer1M: 4.0, cachedInputPer1M: 0.4, outputPer1M: 20.0 },
  'gpt-5.6-terra': { inputPer1M: 2.0, cachedInputPer1M: 0.2, outputPer1M: 12.0 },
  'gpt-5.6-luna': { inputPer1M: 0.2, cachedInputPer1M: 0.02, outputPer1M: 1.2 },
  'gpt-5.4': { inputPer1M: 2.5, cachedInputPer1M: 0.25, outputPer1M: 15.0 },
  'gpt-5.4-mini': { inputPer1M: 0.75, cachedInputPer1M: 0.075, outputPer1M: 4.5 },
  'gpt-5.4-nano': { inputPer1M: 0.2, cachedInputPer1M: 0.02, outputPer1M: 1.25 },
};

const modelsWarnedAsUnknown = new Set<string>();

/**
 * Rates for a given model: the table entry, overridden per-field by any of
 * the optional AGENT_*_PER_1M env vars, read at call time (not module load)
 * so tests can set them per-case. An unknown model with no overrides falls
 * back to the table's most expensive entry (an overestimate, not a silent
 * $0) and warns once per model name so the gap gets noticed.
 */
function ratesFor(model: string): ModelRates {
  const known = MODEL_RATES[model];
  if (!known && !modelsWarnedAsUnknown.has(model)) {
    modelsWarnedAsUnknown.add(model);
    console.warn(`[ai_usage] unknown model "${model}", falling back to the most expensive known rate`);
  }
  const base = known ?? Object.values(MODEL_RATES).reduce((max, rates) =>
    rates.outputPer1M > max.outputPer1M ? rates : max,
  );

  const inputOverride = process.env.AGENT_INPUT_PER_1M;
  const cachedOverride = process.env.AGENT_CACHED_INPUT_PER_1M;
  const outputOverride = process.env.AGENT_OUTPUT_PER_1M;

  return {
    inputPer1M: inputOverride !== undefined && inputOverride !== '' ? Number(inputOverride) : base.inputPer1M,
    cachedInputPer1M: cachedOverride !== undefined && cachedOverride !== '' ? Number(cachedOverride) : base.cachedInputPer1M,
    outputPer1M: outputOverride !== undefined && outputOverride !== '' ? Number(outputOverride) : base.outputPer1M,
  };
}

export interface UsageData {
  inputTokens: number;
  /** Subset of inputTokens read from the prompt cache; billed at the model's cached input rate. */
  cachedInputTokens: number;
  outputTokens: number;
  /** Reasoning tokens are billed as output tokens (already included in outputTokens). */
  reasoningTokens: number;
  totalTokens: number;
  /** Number of model steps (LLM round-trips) in the turn. */
  steps: number;
  /** Number of tool calls made across every step of the turn. */
  toolCalls: number;
  /** Number of those tool calls that were web_search. */
  webSearchCalls: number;
}

// The fields read off streamText's onFinish result, kept structural so a unit test can build one.
export interface FinishResultLike {
  usage: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
    outputTokenDetails?: { reasoningTokens?: number };
    inputTokenDetails?: { cacheReadTokens?: number };
  };
  steps: unknown[];
  toolCalls: { toolName: string }[];
}

// In AI SDK v7, onFinish usage and toolCalls cover every step of the turn. Reasoning
// tokens are at usage.outputTokenDetails and cached input at usage.inputTokenDetails.
export function usageDataFromFinishResult({ usage, steps, toolCalls }: FinishResultLike): UsageData {
  const inputTokens = usage.inputTokens ?? 0;
  const outputTokens = usage.outputTokens ?? 0;
  const reasoningTokens = usage.outputTokenDetails?.reasoningTokens ?? 0;
  const cachedInputTokens = usage.inputTokenDetails?.cacheReadTokens ?? 0;
  const totalTokens = usage.totalTokens ?? (inputTokens + outputTokens);
  const webSearchCalls = toolCalls.filter((call) => call.toolName === 'web_search').length;

  return {
    inputTokens,
    cachedInputTokens,
    outputTokens,
    reasoningTokens,
    totalTokens,
    steps: steps.length,
    toolCalls: toolCalls.length,
    webSearchCalls,
  };
}

/** Exported for unit testing the pricing math directly (see tests/usageFromFinish.test.js). */
export function computeCost(model: string, data: UsageData): number {
  const rates = ratesFor(model);
  const cachedInputTokens = Math.max(0, Math.min(data.cachedInputTokens, data.inputTokens));
  const uncachedInputTokens = data.inputTokens - cachedInputTokens;
  const inputCost = (uncachedInputTokens / 1_000_000) * rates.inputPer1M;
  const cachedCost = (cachedInputTokens / 1_000_000) * rates.cachedInputPer1M;
  const outputCost = (data.outputTokens / 1_000_000) * rates.outputPer1M;
  const webSearchCost = (data.webSearchCalls / 1000) * WEB_SEARCH_PER_1K_CALLS;
  return inputCost + cachedCost + outputCost + webSearchCost;
}

export const CHAT_SCREENS = ['nutrition', 'workouts', 'body_weight', 'home'] as const;

/** The ai_usage.feature tag for an assistant chat opened from `screen`; unknown or missing screens are chat:other. */
export function chatFeature(screen?: string | null): string {
  const normalized = (screen ?? '').toLowerCase().replace(/[\s-]+/g, '_');
  const aliased = normalized === 'weight' || normalized === 'bodyweight' ? 'body_weight' : normalized;
  return (CHAT_SCREENS as readonly string[]).includes(aliased) ? `chat:${aliased}` : 'chat:other';
}

/** The ai_usage.feature tag for an assistant run, from its kind (chat runs are split by screen). */
export function featureForRun(kind: 'chat' | 'quick_add' | 'shortcut', screen?: string | null): string {
  if (kind === 'quick_add') return 'quick_add';
  if (kind === 'shortcut') return 'shortcut_food';
  return chatFeature(screen);
}

/** Insert one ai_usage row. Never throws -- failures are logged and silenced. */
export async function recordUsage(
  userUuid: string,
  model: string,
  data: UsageData,
  feature: string | null = null,
): Promise<void> {
  try {
    const costUsd = computeCost(model, data);
    await pool.query(
      `INSERT INTO ai_usage
         (user_uuid, model, input_tokens, cached_input_tokens, output_tokens, reasoning_tokens,
          total_tokens, steps, tool_calls, web_search_calls, cost_usd, feature)
       VALUES (UUID_TO_BIN(?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        userUuid,
        model,
        data.inputTokens,
        data.cachedInputTokens,
        data.outputTokens,
        data.reasoningTokens,
        data.totalTokens,
        data.steps,
        data.toolCalls,
        data.webSearchCalls,
        costUsd,
        feature,
      ],
    );
  } catch (err) {
    // Best-effort: log but never propagate so the chat stream is unaffected.
    console.error('[ai_usage] failed to record usage:', err);
  }
}

/** Look up a user's email by UUID (to compare against OWNER_EMAIL). */
export async function getUserEmail(userUuid: string): Promise<string | null> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT email FROM users WHERE user_uuid = UUID_TO_BIN(?)`,
    [userUuid],
  );
  return rows.length > 0 ? (rows[0].email as string) : null;
}

// Usage report aggregates (routes/usage.ts). ai_usage.created_at is DATETIME, so a
// bare YYYY-MM-DD upper bound resolves to the next day's start compared with `<`, as
// resolveTo in services/bodyWeight/store.ts does.
const BARE_DATE = /^\d{4}-\d{2}-\d{2}$/;

function resolveRange(from: string, to: string): { fromValue: Date; toValue: Date; toOperator: '<' | '<=' } {
  const fromValue = parseISO(from);
  if (BARE_DATE.test(to)) {
    const startOfDay = parseISO(to);
    return { fromValue, toValue: new Date(startOfDay.getTime() + 24 * 60 * 60 * 1000), toOperator: '<' };
  }
  return { fromValue, toValue: parseISO(to), toOperator: '<=' };
}

// The full usage report body (with `from`/`to`/`actualCost`) is the shared
// UsageReport type; this narrower shape is just this function's own return value,
// assembled into that full report by routes/usage.ts.
export interface UsageAggregate {
  totals: UsagePeriodStats;
  daily: DailyUsageStats[];
  byUser: UserUsageBreakdown[];
  /** Estimated usage by ai_usage.feature over the same rows as `totals`; untagged rows are feature null. */
  byFeature: FeatureUsageBreakdown[];
}

const USAGE_STATS_SELECT = `
       COUNT(*) AS turns,
       COALESCE(SUM(steps), 0) AS modelCalls,
       COALESCE(SUM(steps), 0) AS steps,
       COALESCE(SUM(tool_calls), 0) AS toolCalls,
       COALESCE(SUM(web_search_calls), 0) AS webSearchCalls,
       COALESCE(SUM(GREATEST(input_tokens - COALESCE(cached_input_tokens, 0), 0)), 0) AS uncachedInputTokens,
       COALESCE(SUM(cached_input_tokens), 0) AS cachedInputTokens,
       COALESCE(SUM(output_tokens), 0) AS outputTokens,
       COALESCE(SUM(reasoning_tokens), 0) AS reasoningTokens,
       COALESCE(SUM(cost_usd), 0) AS costUsd`;

function toStats(row: RowDataPacket): UsagePeriodStats {
  return {
    turns: Number(row.turns),
    modelCalls: Number(row.modelCalls),
    steps: Number(row.steps),
    toolCalls: Number(row.toolCalls),
    webSearchCalls: Number(row.webSearchCalls),
    uncachedInputTokens: Number(row.uncachedInputTokens),
    cachedInputTokens: Number(row.cachedInputTokens),
    outputTokens: Number(row.outputTokens),
    reasoningTokens: Number(row.reasoningTokens),
    costUsd: Number(row.costUsd),
  };
}

/**
 * Aggregate AI usage: totals, a per-day series, and a per-user breakdown over
 * [from, to] (both YYYY-MM-DD), aggregated in SQL. `to` is inclusive of the whole
 * calendar day per resolveRange above. When `userUuid` is given, totals and daily
 * are narrowed to that user; byUser still covers everyone in range so the owner's
 * filter list stays complete, unless `onlyThisUser` also narrows byUser to that user.
 */
export async function getUsageReport(
  from: string,
  to: string,
  userUuid?: string,
  onlyThisUser = false,
): Promise<UsageAggregate> {
  const narrowByUser = onlyThisUser && userUuid;
  const { fromValue, toValue, toOperator } = resolveRange(from, to);
  // The deleted-user bucket stands for rows with a NULL user_uuid.
  const filterDeleted = userUuid === DELETED_USER_UUID;
  const userFilter = !userUuid ? '' : filterDeleted ? 'AND user_uuid IS NULL' : 'AND user_uuid = UUID_TO_BIN(?)';
  const rangeParams = userUuid && !filterDeleted ? [fromValue, toValue, userUuid] : [fromValue, toValue];

  const [totalsRows] = await pool.query<RowDataPacket[]>(
    `SELECT${USAGE_STATS_SELECT}
     FROM ai_usage
     WHERE ai_usage.created_at >= ? AND ai_usage.created_at ${toOperator} ? ${userFilter}`,
    rangeParams,
  );

  // DATE_FORMAT (not DATE()) so `day` comes back as a plain 'YYYY-MM-DD'
  // string regardless of how the mysql2 driver would otherwise box a DATE
  // value as a JS Date.
  const [dailyRows] = await pool.query<RowDataPacket[]>(
    `SELECT DATE_FORMAT(ai_usage.created_at, '%Y-%m-%d') AS day,${USAGE_STATS_SELECT}
     FROM ai_usage
     WHERE ai_usage.created_at >= ? AND ai_usage.created_at ${toOperator} ? ${userFilter}
     GROUP BY DATE_FORMAT(ai_usage.created_at, '%Y-%m-%d')
     ORDER BY day ASC`,
    rangeParams,
  );

  // LEFT JOIN so a user with no matching `users` row (or a null email) still
  // surfaces as its own breakdown row; rows of deleted accounts group under DELETED_USER_UUID.
  const [byUserRows] = await pool.query<RowDataPacket[]>(
    `SELECT
       COALESCE(BIN_TO_UUID(ai_usage.user_uuid), '${DELETED_USER_UUID}') AS userUuid,
       users.email AS email,${USAGE_STATS_SELECT}
     FROM ai_usage
     LEFT JOIN users ON users.user_uuid = ai_usage.user_uuid
     WHERE ai_usage.created_at >= ? AND ai_usage.created_at ${toOperator} ? ${narrowByUser ? 'AND ai_usage.user_uuid = UUID_TO_BIN(?)' : ''}
     GROUP BY ai_usage.user_uuid, users.email
     ORDER BY costUsd DESC`,
    narrowByUser ? [fromValue, toValue, userUuid] : [fromValue, toValue],
  );

  const [byFeatureRows] = await pool.query<RowDataPacket[]>(
    `SELECT ai_usage.feature AS feature,${USAGE_STATS_SELECT}
     FROM ai_usage
     WHERE ai_usage.created_at >= ? AND ai_usage.created_at ${toOperator} ? ${userFilter}
     GROUP BY ai_usage.feature
     ORDER BY costUsd DESC`,
    rangeParams,
  );

  return {
    totals: toStats(totalsRows[0]),
    byFeature: byFeatureRows.map((row) => ({ feature: (row.feature as string | null) ?? null, ...toStats(row) })),
    daily: dailyRows.map((row) => ({ day: String(row.day), ...toStats(row) })),
    byUser: byUserRows.map((row) => ({
      userUuid: String(row.userUuid),
      email: (row.email as string | null) ?? null,
      ...toStats(row),
    })),
  };
}

export interface DailyUserEstimate {
  /** YYYY-MM-DD; the same UTC day grouping DATE_FORMAT(created_at, ...) produces above. */
  day: string;
  userUuid: string;
  costUsd: number;
}

/**
 * Estimated cost summed by (day, user) across the full [from, to] range, always
 * unfiltered by user -- apportioning a day's billed total needs every user's
 * share of that day, not just one. Used by apportionBilledCost below.
 */
export async function getDailyUserCosts(from: string, to: string): Promise<DailyUserEstimate[]> {
  const { fromValue, toValue, toOperator } = resolveRange(from, to);
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT
       DATE_FORMAT(ai_usage.created_at, '%Y-%m-%d') AS day,
       COALESCE(BIN_TO_UUID(user_uuid), '${DELETED_USER_UUID}') AS userUuid,
       COALESCE(SUM(cost_usd), 0) AS costUsd
     FROM ai_usage
     WHERE ai_usage.created_at >= ? AND ai_usage.created_at ${toOperator} ?
     GROUP BY DATE_FORMAT(ai_usage.created_at, '%Y-%m-%d'), user_uuid`,
    [fromValue, toValue],
  );
  return rows.map((row) => ({
    day: String(row.day),
    userUuid: String(row.userUuid),
    costUsd: Number(row.costUsd),
  }));
}

interface DayBilledFigure {
  day: string;
  billedUsd: number;
  estimated: boolean;
}

interface UserBilledFigure {
  userUuid: string;
  billedUsd: number;
}

/** Per-(day, user) apportioned amount, the basis for narrowing a report to one user. */
interface PerUserDailyFigure {
  day: string;
  userUuid: string;
  billedUsd: number;
}

export interface ApportionedBilledCost {
  totalUsd: number;
  unattributedUsd: number;
  estimatedDayCount: number;
  daily: DayBilledFigure[];
  byUser: UserBilledFigure[];
  perUserDaily: PerUserDailyFigure[];
}

/**
 * Splits each day's billed total across users in proportion to their share of
 * that day's summed estimated cost (`estimates`). A day absent from `billedByDay`
 * (the Costs API hasn't reported it yet, typically only today) falls back to its
 * estimated total and is flagged `estimated: true`. A day present in `billedByDay`
 * with zero estimated usage keeps its billed amount as unattributed rather than
 * being dropped or assigned to anyone. Both inputs must key days by the same UTC
 * day string. Pure and DB/network-free so it's unit-testable on its own.
 */
export function apportionBilledCost(
  estimates: DailyUserEstimate[],
  billedByDay: Map<string, number>,
): ApportionedBilledCost {
  const dayTotals = new Map<string, number>();
  const dayUserEstimates = new Map<string, Map<string, number>>();
  for (const { day, userUuid, costUsd } of estimates) {
    dayTotals.set(day, (dayTotals.get(day) ?? 0) + costUsd);
    if (!dayUserEstimates.has(day)) dayUserEstimates.set(day, new Map());
    const userMap = dayUserEstimates.get(day)!;
    userMap.set(userUuid, (userMap.get(userUuid) ?? 0) + costUsd);
  }

  const allDays = Array.from(new Set([...dayTotals.keys(), ...billedByDay.keys()])).sort();

  const daily: DayBilledFigure[] = [];
  const perUserDaily: PerUserDailyFigure[] = [];
  const userTotals = new Map<string, number>();
  let totalUsd = 0;
  let unattributedUsd = 0;
  let estimatedDayCount = 0;

  for (const day of allDays) {
    const estimateTotal = dayTotals.get(day) ?? 0;
    const billed = billedByDay.get(day);
    const hasBilled = billed !== undefined;
    const billedUsd = hasBilled ? billed! : estimateTotal;
    if (!hasBilled) estimatedDayCount += 1;

    const userEstimates = dayUserEstimates.get(day);
    if (userEstimates && estimateTotal > 0) {
      for (const [userUuid, userEstimate] of userEstimates) {
        const share = (userEstimate / estimateTotal) * billedUsd;
        perUserDaily.push({ day, userUuid, billedUsd: share });
        userTotals.set(userUuid, (userTotals.get(userUuid) ?? 0) + share);
      }
    } else {
      // Billed cost with nobody to attribute it to (no estimated usage that
      // day): keep it in the range total, but not in any user's total.
      unattributedUsd += billedUsd;
    }

    daily.push({ day, billedUsd, estimated: !hasBilled });
    totalUsd += billedUsd;
  }

  return {
    totalUsd,
    unattributedUsd,
    estimatedDayCount,
    daily,
    byUser: Array.from(userTotals.entries()).map(([userUuid, billedUsd]) => ({ userUuid, billedUsd })),
    perUserDaily,
  };
}

/** Narrows a full (unfiltered) apportionment to one user's share, mirroring how
 *  getUsageReport narrows `totals`/`daily` when a `userUuid` filter is given.
 *  `unattributedUsd`/`byUser` stay range-wide since neither belongs to one user. */
export function narrowBilledCostToUser(full: ApportionedBilledCost, userUuid: string): BilledCostReport {
  const userDailyByDay = new Map(
    full.perUserDaily.filter((p) => p.userUuid === userUuid).map((p) => [p.day, p.billedUsd]),
  );
  const daily = full.daily.map((d) => ({
    day: d.day,
    billedCostUsd: userDailyByDay.get(d.day) ?? 0,
    estimated: d.estimated,
  }));
  return {
    totalUsd: daily.reduce((sum, d) => sum + d.billedCostUsd, 0),
    unattributedUsd: full.unattributedUsd,
    estimatedDayCount: full.estimatedDayCount,
    daily,
    byUser: full.byUser.map((u) => ({ userUuid: u.userUuid, billedCostUsd: u.billedUsd })),
  };
}

/** Converts a full (unfiltered) apportionment into the report shape as-is. */
export function toBilledCostReport(full: ApportionedBilledCost): BilledCostReport {
  return {
    totalUsd: full.totalUsd,
    unattributedUsd: full.unattributedUsd,
    estimatedDayCount: full.estimatedDayCount,
    daily: full.daily.map((d) => ({ day: d.day, billedCostUsd: d.billedUsd, estimated: d.estimated })),
    byUser: full.byUser.map((u) => ({ userUuid: u.userUuid, billedCostUsd: u.billedUsd })),
  };
}
