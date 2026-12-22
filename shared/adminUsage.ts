// Response shapes of the owner-only /api/admin endpoints, read by the admin dashboard.

export interface AdminRange {
  /** Local calendar days in the owner's time zone, inclusive. */
  from: string;
  to: string;
  timeZone: string;
}

export interface AdminDailyCost {
  day: string;
  costUsd: number;
  /** True when any of the day's cost is an estimate because OpenAI has not billed its UTC day yet. */
  estimated: boolean;
  /** True when estimate and billed cost differ by more than 10% over the day's billed usage. */
  drift: boolean;
  byUser: { userUuid: string; costUsd: number }[];
  unattributedCostUsd: number;
  excludedCostUsd: number;
}

export interface AdminUserCost {
  userUuid: string;
  email: string | null;
  costUsd: number;
  requests: number;
  tokens: number;
}

export interface AdminFeatureCost {
  /** ai_usage.feature, or 'untagged' for rows recorded before tagging. */
  feature: string;
  costUsd: number;
  requests: number;
}

export interface AdminAiCost {
  totalUsd: number;
  requests: number;
  tokens: number;
  /** Non-excluded users with at least one request in range. */
  activeUsers: number;
  daily: AdminDailyCost[];
  byUser: AdminUserCost[];
  byFeature: AdminFeatureCost[];
  /** Spend with no real user (null user_uuid: deleted accounts, eval and owner-test traffic). */
  unattributed: { costUsd: number; requests: number };
  /** Spend of users flagged exclude_from_stats, left out of byUser and cost per active user. */
  excluded: { costUsd: number; requests: number; users: AdminUserCost[] };
  /** True when any day's estimate and billed cost differ by more than 10%. */
  drift: boolean;
  /** False when OpenAI billed cost is unavailable, so every figure is an estimate. */
  billedAvailable: boolean;
  estimatedDayCount: number;
}

export interface AdminRunningCost {
  /** 'off' without Heroku credentials, 'unavailable' when the API call failed. */
  status: 'ok' | 'off' | 'unavailable';
  totalUsd: number;
  daily: { day: string; costUsd: number; estimated: boolean }[];
  plans: { kind: 'dyno' | 'addon'; name: string; quantity: number; monthlyUsd: number }[];
  monthlyEstimateUsd: number;
}

export interface AdminDatabaseSize {
  sizeMb: number;
  /** DB_SIZE_LIMIT_MB; null when unset. */
  limitMb: number | null;
  usedFraction: number | null;
}

export interface AdminUsageReport {
  range: AdminRange;
  headline: {
    /** AI plus Heroku cost for the range. */
    totalCostUsd: number;
    /** (total minus excluded and unattributed AI spend) over active users; null with no active users. */
    costPerActiveUserUsd: number | null;
    aiCostUsd: number;
    herokuCostUsd: number;
  };
  ai: AdminAiCost;
  runningCost: AdminRunningCost;
  database: AdminDatabaseSize;
}

export interface AdminUserRow {
  userUuid: string;
  email: string;
  invitedBy: { userUuid: string; email: string } | null;
  signedUpAt: string | null;
  lastActiveAt: string | null;
  /** Estimated AI cost since the start of the owner's local month. */
  monthCostUsd: number;
  flags: Record<string, boolean>;
  excludeFromStats: boolean;
}

export interface AdminToolWeek {
  /** Monday of the week (local days). */
  weekStart: string;
  /** User-days with at least one log in that tool; a user-day counts once. */
  workouts: number;
  food: number;
  weighIns: number;
}

export interface AdminToolUsage {
  range: AdminRange;
  userUuid: string | null;
  weeks: AdminToolWeek[];
  totals: { workouts: number; food: number; weighIns: number };
}
