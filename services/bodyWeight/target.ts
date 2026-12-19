// Target weight and the goal-reached state. Everything is stored in pounds on the users row;
// the unit only shapes input and the display fields of the response.
import { RowDataPacket } from 'mysql2';
import pool from '../../database';
import { fromStoredLb, toDisplayWeight, type WeightUnit } from '../../shared/pure/units';
import type { BodyWeightTargetState, GoalDirection } from '../../shared/bodyWeight';
import { getUnitSettings } from '../units';

type TargetRow = {
  target: number | null;
  start: number | null;
  setAt: Date | null;
  celebratedAt: Date | null;
};

async function getRow(uuid: string): Promise<TargetRow> {
  const [[row]] = await pool.query<RowDataPacket[]>(
    `SELECT target_weight AS target, target_start_weight AS start,
            target_set_at AS setAt, target_celebrated_at AS celebratedAt
     FROM users WHERE user_uuid = UUID_TO_BIN(?)`,
    [uuid],
  );
  return (row as TargetRow | undefined) ?? { target: null, start: null, setAt: null, celebratedAt: null };
}

/** Weight of the most recent weigh-in (by date, then id), or null. */
export async function latestWeightLb(uuid: string): Promise<number | null> {
  const [[row]] = await pool.query<RowDataPacket[]>(
    `SELECT weight FROM body_weight WHERE user_uuid = UUID_TO_BIN(?)
     ORDER BY date DESC, id DESC LIMIT 1`,
    [uuid],
  );
  return row ? Number(row.weight) : null;
}

async function firstWeightLb(uuid: string): Promise<number | null> {
  const [[row]] = await pool.query<RowDataPacket[]>(
    `SELECT weight FROM body_weight WHERE user_uuid = UUID_TO_BIN(?)
     ORDER BY date ASC, id ASC LIMIT 1`,
    [uuid],
  );
  return row ? Number(row.weight) : null;
}

export function directionOf(start: number, target: number): GoalDirection {
  return target < start ? 'lose' : target > start ? 'gain' : 'maintain';
}

/** Reached when the latest weight meets or passes the target in the goal's direction. */
export function isReached(direction: GoalDirection, latest: number, target: number): boolean {
  if (direction === 'lose') return latest <= target;
  if (direction === 'gain') return latest >= target;
  return latest === target;
}

function display(lb: number | null, unit: WeightUnit): number | null {
  return lb === null ? null : toDisplayWeight(lb, unit);
}

export function buildState(
  row: TargetRow,
  latest: number | null,
  baseline: number | null,
  unit: WeightUnit,
): BodyWeightTargetState {
  const { target } = row;
  // With no starting weight, the first weigh-in logged afterwards sets the direction.
  const start = row.start ?? baseline;
  const direction = target !== null && start !== null ? directionOf(start, target) : null;
  const reached = target !== null && latest !== null && direction !== null && isReached(direction, latest, target);
  const remainingLb = target !== null && latest !== null
    ? (reached ? 0 : fromStoredLb(Math.abs(target - latest), 'lb'))
    : null;
  return {
    unit,
    targetWeightLb: target,
    targetWeight: display(target, unit),
    startWeightLb: row.start,
    direction,
    latestWeightLb: latest,
    latestWeight: display(latest, unit),
    reached,
    celebrationPending: reached && row.celebratedAt === null,
    remainingLb,
    remaining: display(remainingLb, unit),
    setAt: row.setAt ? row.setAt.toISOString() : null,
  };
}

export async function getTargetState(uuid: string): Promise<BodyWeightTargetState> {
  const [row, latest, { bodyWeightUnit }] = await Promise.all([
    getRow(uuid), latestWeightLb(uuid), getUnitSettings(uuid),
  ]);
  const baseline = row.target !== null && row.start === null ? await firstWeightLb(uuid) : null;
  return buildState(row, latest, baseline, bodyWeightUnit);
}

/** Sets or replaces the target (pounds), capturing the latest weigh-in and clearing the celebration. */
export async function setTarget(uuid: string, targetLb: number): Promise<BodyWeightTargetState> {
  const start = await latestWeightLb(uuid);
  await pool.query(
    `UPDATE users SET target_weight = ?, target_start_weight = ?, target_set_at = NOW(),
            target_celebrated_at = NULL
     WHERE user_uuid = UUID_TO_BIN(?)`,
    [targetLb, start, uuid],
  );
  return getTargetState(uuid);
}

export async function clearTarget(uuid: string): Promise<BodyWeightTargetState> {
  await pool.query(
    `UPDATE users SET target_weight = NULL, target_start_weight = NULL, target_set_at = NULL,
            target_celebrated_at = NULL
     WHERE user_uuid = UUID_TO_BIN(?)`,
    [uuid],
  );
  return getTargetState(uuid);
}

/** Marks the celebration as seen. Only takes effect while the goal is reached; repeat calls change nothing. */
export async function acknowledgeCelebration(uuid: string): Promise<BodyWeightTargetState | null> {
  const state = await getTargetState(uuid);
  if (state.targetWeightLb === null) return null;
  if (state.celebrationPending) {
    await pool.query(
      `UPDATE users SET target_celebrated_at = NOW()
       WHERE user_uuid = UUID_TO_BIN(?) AND target_celebrated_at IS NULL`,
      [uuid],
    );
    return getTargetState(uuid);
  }
  return state;
}
