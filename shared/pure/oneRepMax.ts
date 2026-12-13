// Epley estimate. With no rep data (null/0 reps, as on older history rows) the
// estimate is the weight itself rather than an extrapolation.
export function estimate1RM(weight: number | null, reps: number | null): number | null {
  if (weight == null) return null;
  if (!reps) return Math.round(weight);
  return Math.round(weight * (1 + reps / 30));
}
