import { useQuery } from '@tanstack/react-query';
import { parsePlan } from './plan';
import { parseSetupDoc } from './markup';

const RAW_BASE = 'https://raw.githubusercontent.com/naasanov/workout-log/overhaul/peak/docs/';
export const PLAN_GITHUB_URL =
  'https://github.com/naasanov/workout-log/blob/overhaul/peak/docs/execution-plan.md';
export const REFETCH_MS = 60_000;

async function fetchText(file: string): Promise<string> {
  const res = await fetch(RAW_BASE + file, { cache: 'no-store' });
  if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
  return res.text();
}

async function loadStatus() {
  // The setup doc only adds expandable steps, so its failure is not fatal.
  const [planText, setupText] = await Promise.all([
    fetchText('execution-plan.md'),
    fetchText('manual-setup.md').catch(() => ''),
  ]);
  const plan = parsePlan(planText);
  if (plan.phases.length === 0) throw new Error('execution-plan.md had no phases');
  return { plan, sections: parseSetupDoc(setupText) };
}

export function useStatusData() {
  return useQuery({
    queryKey: ['status-plan'],
    queryFn: loadStatus,
    refetchInterval: REFETCH_MS,
    refetchIntervalInBackground: false,
  });
}
