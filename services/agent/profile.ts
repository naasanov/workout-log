// What the assistant always knows about the user, as short context lines: units, bio, target weight
// and the running workout with its card ids. Anything with history stays behind the read tool.
import { getBio } from '../nutrition/bio';
import { getTargetState } from '../bodyWeight/target';
import { getActiveWorkout, type ExerciseOut } from '../workouts/sessions';
import { getUnitSettings } from '../units';

const round1 = (n: number) => Math.round(n * 10) / 10;

function describeCard(card: ExerciseOut, unit: string): string {
  const name = [card.movement_label, card.variation_label].filter(Boolean).join(', ');
  const sets = card.sets.map((s) => {
    if (s.duration_s != null) return `${s.duration_s} s`;
    if (s.distance_m != null) return [s.weight && `${round1(s.weight)} ${unit}`, `${s.distance_m} m`].filter(Boolean).join(' for ');
    return [s.weight == null ? null : `${round1(s.weight)} ${unit}`, s.reps].filter((v) => v != null).join(' x ');
  });
  return `${name} (workout_exercise ${card.id}): ${sets.join('; ') || 'no sets yet'}`;
}

/** Each fact fails on its own, so one broken read never costs the user their reply. */
export async function buildProfileLines(userUuid: string): Promise<string[]> {
  const quiet = async <T>(work: Promise<T>): Promise<T | null> => work.catch(() => null);
  const [units, bio, target, workout] = await Promise.all([
    quiet(getUnitSettings(userUuid)), quiet(getBio(userUuid)), quiet(getTargetState(userUuid)), quiet(getActiveWorkout(userUuid)),
  ]);
  const lines: string[] = [];
  if (units) lines.push(`Units: body weight in ${units.bodyWeightUnit}, lifts in ${units.liftUnit}`);
  if (bio) {
    const facts = [
      bio.height_cm != null && `${round1(bio.height_cm)} cm tall`,
      bio.weight != null && `weighs ${round1(bio.weight)} ${bio.weight_unit}`,
      bio.age != null && `about ${bio.age} years old`,
      bio.gender,
    ].filter(Boolean);
    if (facts.length) lines.push(`Bio: ${facts.join(', ')}`);
  }
  if (target?.targetWeight != null) lines.push(`Target weight: ${target.targetWeight} ${target.unit}${target.reached ? ' (reached)' : ''}`);
  if (workout) {
    lines.push(`Workout running (workout ${workout.id}${workout.split_label ? `, ${workout.split_label}` : ''}): ${
      workout.exercises.map((e) => describeCard(e, workout.unit)).join(' | ') || 'no exercises yet'}`);
  } else {
    lines.push('No workout is running');
  }
  return lines;
}
