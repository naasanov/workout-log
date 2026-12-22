// Owner usage report: AI cost over a range of the owner's local days, per user, per day and per
// feature. Billed cost replaces the estimate per UTC day through apportionBilledCost, then each
// usage bucket's share lands on the local day of its timestamp.
import type { RowDataPacket } from 'mysql2';
import pool from '../../database';
import { external } from '../external';
import { apportionBilledCost, type DailyUserEstimate } from '../nutrition/usage';
import type { AdminAiCost, AdminDailyCost, AdminUserCost } from '../../shared/adminUsage';
import { addDays, eachDay, localDayOf, localDayStartMs, utcStringToMs } from './localDays';

const DRIFT_THRESHOLD = 0.1;
const UNTAGGED = 'untagged';

interface Bucket {
  utcDay: string;
  localDay: string;
  userUuid: string | null;
  email: string | null;
  excluded: boolean;
  feature: string;
  requests: number;
  tokens: number;
  estimateUsd: number;
}

async function loadBuckets(zone: string, utcFrom: string, utcTo: string): Promise<Bucket[]> {
  // Whole UTC days, so each day's bill is apportioned over all of that day's usage.
  const windowStart = `${utcFrom} 00:00:00`;
  const windowEnd = `${addDays(utcTo, 1)} 00:00:00`;
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT DATE_FORMAT(a.created_at, '%Y-%m-%d %H:%i') AS minute,
            BIN_TO_UUID(a.user_uuid) AS userUuid,
            u.email AS email,
            COALESCE(u.exclude_from_stats, 0) AS excluded,
            a.feature AS feature,
            COUNT(*) AS requests,
            COALESCE(SUM(a.total_tokens), 0) AS tokens,
            COALESCE(SUM(a.cost_usd), 0) AS costUsd
     FROM ai_usage a
     LEFT JOIN users u ON u.user_uuid = a.user_uuid
     WHERE a.created_at >= ? AND a.created_at < ?
     GROUP BY DATE_FORMAT(a.created_at, '%Y-%m-%d %H:%i'), a.user_uuid, u.email, u.exclude_from_stats, a.feature`,
    [windowStart, windowEnd],
  );
  return rows.map((r) => {
    const minute = String(r.minute);
    return {
      utcDay: minute.slice(0, 10),
      localDay: localDayOf(utcStringToMs(minute), zone),
      userUuid: (r.userUuid as string | null) ?? null,
      email: (r.email as string | null) ?? null,
      excluded: !!r.excluded,
      feature: (r.feature as string | null) ?? UNTAGGED,
      requests: Number(r.requests),
      tokens: Number(r.tokens),
      estimateUsd: Number(r.costUsd),
    };
  });
}

function drifted(estimate: number, billed: number): boolean {
  if (billed <= 0) return estimate > 0;
  return Math.abs(estimate - billed) / billed > DRIFT_THRESHOLD;
}

/** AI cost for local days [from, to] in `zone`, billed where OpenAI has billed and estimated elsewhere. */
export async function getAiCostReport(from: string, to: string, zone: string): Promise<AdminAiCost> {
  const startMs = localDayStartMs(from, zone);
  const endMs = localDayStartMs(addDays(to, 1), zone);
  const utcFrom = new Date(startMs).toISOString().slice(0, 10);
  const utcTo = new Date(endMs - 1).toISOString().slice(0, 10);

  const buckets = await loadBuckets(zone, utcFrom, utcTo);

  const actual = await external().openaiCosts.getActualCostReport(utcFrom, utcTo);
  const billedAvailable = actual?.status === 'ok';
  const billedByDay = new Map<string, number>(billedAvailable ? actual!.daily.map((d) => [d.date, d.costUsd]) : []);

  // Each bucket stands in as its own "user" so apportionBilledCost splits a UTC day's bill
  // across buckets in proportion to their estimates.
  const estimates: DailyUserEstimate[] = buckets.map((b, i) => ({ day: b.utcDay, userUuid: String(i), costUsd: b.estimateUsd }));
  const apportioned = apportionBilledCost(estimates, billedByDay);
  const shareByBucket = new Map<number, number>(apportioned.perUserDaily.map((p) => [Number(p.userUuid), p.billedUsd]));
  const utcDayEstimated = new Map(apportioned.daily.map((d) => [d.day, d.estimated]));

  interface DayAcc {
    cost: number;
    estimated: boolean;
    billedEstimate: number;
    billedActual: number;
    byUser: Map<string, number>;
    unattributed: number;
    excluded: number;
  }
  const days = new Map<string, DayAcc>(eachDay(from, to).map((d) => [d, {
    cost: 0, estimated: false, billedEstimate: 0, billedActual: 0, byUser: new Map(), unattributed: 0, excluded: 0,
  }]));

  const users = new Map<string, AdminUserCost>();
  const excludedUsers = new Map<string, AdminUserCost>();
  const features = new Map<string, { costUsd: number; requests: number }>();
  const unattributed = { costUsd: 0, requests: 0 };
  const excluded = { costUsd: 0, requests: 0 };
  let totalUsd = 0;
  let requests = 0;
  let tokens = 0;

  buckets.forEach((b, i) => {
    const day = days.get(b.localDay);
    if (!day) return;
    const cost = shareByBucket.get(i) ?? 0;
    const estimated = utcDayEstimated.get(b.utcDay) ?? true;
    day.cost += cost;
    if (estimated) day.estimated = true;
    else {
      day.billedActual += cost;
      day.billedEstimate += b.estimateUsd;
    }
    totalUsd += cost;
    requests += b.requests;
    tokens += b.tokens;

    const feature = features.get(b.feature) ?? { costUsd: 0, requests: 0 };
    feature.costUsd += cost;
    feature.requests += b.requests;
    features.set(b.feature, feature);

    if (!b.userUuid) {
      day.unattributed += cost;
      unattributed.costUsd += cost;
      unattributed.requests += b.requests;
      return;
    }
    const target = b.excluded ? excludedUsers : users;
    const row = target.get(b.userUuid) ?? { userUuid: b.userUuid, email: b.email, costUsd: 0, requests: 0, tokens: 0 };
    row.costUsd += cost;
    row.requests += b.requests;
    row.tokens += b.tokens;
    target.set(b.userUuid, row);
    if (b.excluded) {
      day.excluded += cost;
      excluded.costUsd += cost;
      excluded.requests += b.requests;
    } else {
      day.byUser.set(b.userUuid, (day.byUser.get(b.userUuid) ?? 0) + cost);
    }
  });

  // A billed UTC day with no estimated usage has nobody to attribute it to; it lands as Unattributed on the same-named local day.
  const estimateByUtcDay = new Map<string, number>();
  for (const b of buckets) estimateByUtcDay.set(b.utcDay, (estimateByUtcDay.get(b.utcDay) ?? 0) + b.estimateUsd);
  for (const d of apportioned.daily) {
    if (d.estimated || (estimateByUtcDay.get(d.day) ?? 0) > 0) continue;
    const day = days.get(d.day);
    if (!day) continue;
    day.cost += d.billedUsd;
    day.unattributed += d.billedUsd;
    totalUsd += d.billedUsd;
    unattributed.costUsd += d.billedUsd;
  }

  const daily: AdminDailyCost[] = [...days.entries()].map(([day, acc]) => ({
    day,
    costUsd: acc.cost,
    estimated: acc.estimated,
    drift: drifted(acc.billedEstimate, acc.billedActual),
    byUser: [...acc.byUser.entries()].map(([userUuid, costUsd]) => ({ userUuid, costUsd })),
    unattributedCostUsd: acc.unattributed,
    excludedCostUsd: acc.excluded,
  }));

  const rankedUsers = [...users.values()].sort((a, b) => b.costUsd - a.costUsd);
  const billedEstimateTotal = [...days.values()].reduce((s, d) => s + d.billedEstimate, 0);
  const billedActualTotal = [...days.values()].reduce((s, d) => s + d.billedActual, 0);

  return {
    totalUsd,
    requests,
    tokens,
    activeUsers: rankedUsers.length,
    daily,
    byUser: rankedUsers,
    byFeature: [...features.entries()]
      .map(([feature, v]) => ({ feature, ...v }))
      .sort((a, b) => b.costUsd - a.costUsd),
    unattributed,
    excluded: { ...excluded, users: [...excludedUsers.values()].sort((a, b) => b.costUsd - a.costUsd) },
    drift: daily.some((d) => d.drift) || drifted(billedEstimateTotal, billedActualTotal),
    billedAvailable,
    estimatedDayCount: daily.filter((d) => d.estimated).length,
  };
}
