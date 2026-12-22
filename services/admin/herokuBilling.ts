// Heroku Platform API client for the running-cost report: dyno formations and add-on plans of every
// app on the account (prod, staging and review all serve Peak, and the invoice covers the whole
// account), plus the account's invoices. HEROKU_BILLING_TOKEN is never logged.
import type { HerokuBillingService, HerokuBillingSnapshot, HerokuInvoice, HerokuPlanLine } from '../external/types';

const API = 'https://api.heroku.com';
const FETCH_TIMEOUT_MS = 10_000;

// Monthly USD per dyno; the formation endpoint reports sizes but not prices. Unknown sizes count as 0.
const DYNO_MONTHLY_USD: Record<string, number> = {
  eco: 5,
  basic: 7,
  'standard-1x': 25,
  'standard-2x': 50,
  'performance-m': 250,
  'performance-l': 500,
  'performance-l-ram': 500,
  'performance-xl': 750,
  'performance-2xl': 1500,
};

async function get<T>(path: string, token: string): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    headers: { Accept: 'application/vnd.heroku+json; version=3', Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Heroku API ${path} returned ${res.status}`);
  return res.json() as Promise<T>;
}

interface FormationItem { type: string; size: string; quantity: number }
interface AddonItem {
  plan: { id: string; name: string; price?: { cents: number; unit: string } };
  addon_service: { id: string; name: string };
}
interface PlanDetail { price?: { cents: number; unit: string } }
interface InvoiceItem { period_start: string; period_end: string; total: number }

function monthlyUsdOf(price: { cents: number; unit: string } | undefined): number {
  if (!price || !Number.isFinite(price.cents)) return 0;
  const usd = price.cents / 100;
  if (price.unit === 'hour') return usd * 24 * 30;
  return usd;
}

async function getPlans(app: string, token: string): Promise<HerokuPlanLine[]> {
  const enc = encodeURIComponent(app);
  const [formation, addons] = await Promise.all([
    get<FormationItem[]>(`/apps/${enc}/formation`, token),
    get<AddonItem[]>(`/apps/${enc}/addons`, token),
  ]);
  const dynos = formation.map((f): HerokuPlanLine => ({
    kind: 'dyno',
    name: `${app}: ${f.type} (${f.size})`,
    quantity: f.quantity,
    monthlyUsd: (DYNO_MONTHLY_USD[f.size.toLowerCase()] ?? 0) * f.quantity,
  }));
  const addonLines = await Promise.all(addons.map(async (a): Promise<HerokuPlanLine> => {
    let price = a.plan.price;
    if (!price) {
      const detail = await get<PlanDetail>(`/addon-services/${a.addon_service.id}/plans/${a.plan.id}`, token);
      price = detail.price;
    }
    return { kind: 'addon', name: `${app}: ${a.plan.name}`, quantity: 1, monthlyUsd: monthlyUsdOf(price) };
  }));
  return [...dynos, ...addonLines];
}

async function getAccountPlans(token: string): Promise<HerokuPlanLine[]> {
  const apps = await get<{ name: string }[]>('/apps', token);
  const perApp = await Promise.all(apps.map((a) => getPlans(a.name, token)));
  return perApp.flat();
}

async function getInvoices(token: string): Promise<HerokuInvoice[]> {
  const items = await get<InvoiceItem[]>('/account/invoices', token);
  return items.map((i) => ({
    periodStart: i.period_start.slice(0, 10),
    periodEnd: i.period_end.slice(0, 10),
    totalUsd: i.total / 100,
  }));
}

export const herokuBilling: HerokuBillingService = {
  isConfigured: () => !!process.env.HEROKU_BILLING_TOKEN,
  async getSnapshot(): Promise<HerokuBillingSnapshot | null> {
    const token = process.env.HEROKU_BILLING_TOKEN;
    if (!token) return null;
    try {
      const [plans, invoices] = await Promise.all([getAccountPlans(token), getInvoices(token)]);
      return { plans, invoices };
    } catch (err) {
      console.error('[heroku billing] failed to fetch billing data:', (err as Error).message);
      return null;
    }
  },
};
