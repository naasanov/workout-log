// React Query hooks for the AI usage dashboard. Mirrors
// nutrition/api.ts: shared axios instance, { data, message } envelope unwrapped.
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import clientApi from '../../api/clientApi';
import type { UsageReport } from './types';

export const adminUsageKeys = {
  // userUuid folds to 'all' when absent, so a call that omits it (like useIsOwner
  // below) shares its cache entry with the dashboard's unfiltered default view.
  report: (from: string, to: string, userUuid?: string) =>
    ['admin-usage', from, to, userUuid ?? 'all'] as const,
};

/**
 * Fetch the usage report for [from, to] (both YYYY-MM-DD), optionally narrowed to one
 * user. A non-owner gets a report limited to their own usage (routes/usage.ts), with
 * `isOwner: false`.
 */
export function useAdminUsageReport(from: string, to: string, enabled: boolean, userUuid?: string) {
  return useQuery({
    queryKey: adminUsageKeys.report(from, to, userUuid),
    queryFn: async (): Promise<UsageReport> => {
      const params: Record<string, string> = { from, to };
      if (userUuid) params.userUuid = userUuid;
      const res = await clientApi.get('/usage', { params });
      return res.data.data;
    },
    enabled,
    retry: false,
    // Keeps the previous range/filter's data on screen while a new one loads,
    // so switching the range chips or the user filter doesn't blank the dashboard.
    placeholderData: keepPreviousData,
  });
}

/**
 * Whether the signed-in user is the owner, read from the report's `isOwner` flag. Shares
 * the dashboard's default-range query key, so opening the dashboard costs no second
 * request. Undefined while in flight.
 */
export function useIsOwner(from: string, to: string, loggedIn: boolean): boolean | undefined {
  const query = useAdminUsageReport(from, to, loggedIn);
  if (!loggedIn) return false;
  if (query.isSuccess) return query.data.isOwner;
  if (query.isError) return false;
  return undefined;
}
