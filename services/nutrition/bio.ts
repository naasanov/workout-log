// The user's optional body facts, and the calorie and macro targets suggested from them.
import { RowDataPacket } from 'mysql2';
import pool from '../../database';
import { fromStoredLb } from '../../shared/pure/units';
import { Gender, suggestTargets } from '../../shared/pure/nutritionTargets';
import type { SuggestTargetsInput } from '../../shared/nutrition';
import { latestEntry } from '../bodyWeight/store';
import { getUnitSettings } from '../units';
import { userToday } from '../time/userToday';

export interface BioChanges {
  height_cm?: number | null;
  gender?: Gender | null;
  birth_year?: number | null;
}

const FIELDS = ['height_cm', 'gender', 'birth_year'] as const;

async function readBio(userUuid: string) {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT ${FIELDS.join(', ')} FROM users WHERE user_uuid = UUID_TO_BIN(?)`,
    [userUuid],
  );
  const year = Number((await userToday(userUuid)).date.slice(0, 4));
  const birthYear = (rows[0]?.birth_year as number | null) ?? null;
  return {
    height_cm: (rows[0]?.height_cm as number | null) ?? null,
    gender: (rows[0]?.gender as Gender | null) ?? null,
    birth_year: birthYear,
    age: birthYear == null ? null : year - birthYear,
  };
}

/** The stored facts, the age in the user's current year and the latest weigh-in in their unit. */
export async function getBio(userUuid: string) {
  const bio = await readBio(userUuid);
  const { bodyWeightUnit: unit } = await getUnitSettings(userUuid);
  const latest = await latestEntry(userUuid);
  return {
    ...bio,
    weight: latest ? fromStoredLb(Number(latest.weight), unit) : null,
    weight_unit: unit,
    weighed_at: latest?.date ?? null,
  };
}

/** Merge semantics: an absent field is kept, an explicit null clears it. */
export async function putBio(userUuid: string, changes: BioChanges) {
  const given = FIELDS.filter((f) => changes[f] !== undefined);
  if (given.length > 0) {
    await pool.query(
      `UPDATE users SET ${given.map((f) => `${f} = ?`).join(', ')} WHERE user_uuid = UUID_TO_BIN(?)`,
      [...given.map((f) => changes[f]), userUuid],
    );
  }
  return getBio(userUuid);
}

/** A preview that saves nothing; `missing` lists the facts still needed. */
export async function suggestGoals(userUuid: string, input: SuggestTargetsInput) {
  const bio = await readBio(userUuid);
  const latest = await latestEntry(userUuid);
  const missing: string[] = FIELDS.filter((f) => bio[f] == null);
  if (!latest) missing.push('weight');
  if (missing.length > 0) return { missing };
  return {
    preview: suggestTargets({
      ...input,
      weightLb: Number(latest!.weight),
      heightCm: bio.height_cm!,
      age: bio.age!,
      gender: bio.gender!,
    }),
  };
}
