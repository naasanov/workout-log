// Running cost: Heroku spend per local day (plan prices prorated, replaced by invoice totals once
// an invoice covers the day) and the database's size against its plan limit.
import type { RowDataPacket } from 'mysql2';
import pool from '../../database';
import { external } from '../external';
import type { HerokuInvoice } from '../external';
import type { AdminDatabaseSize, AdminRunningCost } from '../../shared/adminUsage';
import { daysBetween, daysInMonth, eachDay } from './localDays';

// Heroku reports an invoice's period_end as the first instant after the period, so it is exclusive here.
function invoiceCovering(day: string, invoices: HerokuInvoice[]): HerokuInvoice | undefined {
  return invoices.find((i) => i.periodStart <= day && day < i.periodEnd);
}

export async function getRunningCost(from: string, to: string): Promise<AdminRunningCost> {
  const service = external().herokuBilling;
  if (!service.isConfigured()) {
    return { status: 'off', totalUsd: 0, daily: [], plans: [], monthlyEstimateUsd: 0 };
  }
  const snapshot = await service.getSnapshot();
  if (!snapshot) return { status: 'unavailable', totalUsd: 0, daily: [], plans: [], monthlyEstimateUsd: 0 };

  const monthlyEstimateUsd = snapshot.plans.reduce((sum, p) => sum + p.monthlyUsd, 0);
  const daily = eachDay(from, to).map((day) => {
    const invoice = invoiceCovering(day, snapshot.invoices);
    if (invoice) {
      return { day, costUsd: invoice.totalUsd / daysBetween(invoice.periodStart, invoice.periodEnd), estimated: false };
    }
    return { day, costUsd: monthlyEstimateUsd / daysInMonth(day), estimated: true };
  });
  return {
    status: 'ok',
    totalUsd: daily.reduce((sum, d) => sum + d.costUsd, 0),
    daily,
    plans: snapshot.plans,
    monthlyEstimateUsd,
  };
}

/** Size of the current MySQL schema in MB against DB_SIZE_LIMIT_MB (null limit when unset or invalid). */
export async function getDatabaseSize(): Promise<AdminDatabaseSize> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT COALESCE(SUM(data_length + index_length), 0) AS bytes
     FROM information_schema.tables WHERE table_schema = DATABASE()`,
  );
  const sizeMb = Number(rows[0]?.bytes ?? 0) / (1024 * 1024);
  const limit = Number(process.env.DB_SIZE_LIMIT_MB);
  const limitMb = process.env.DB_SIZE_LIMIT_MB && Number.isFinite(limit) && limit > 0 ? limit : null;
  return { sizeMb, limitMb, usedFraction: limitMb ? sizeMb / limitMb : null };
}
