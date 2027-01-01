// Recipe portions: each is grams, a fraction of the batch, or a multiple of an earlier custom portion.

export interface PortionInput {
  label: string;
  def_type: 'grams' | 'fraction' | 'portion';
  def_value: number;
  base_label?: string | null;
}

export interface ResolvedPortion {
  label: string;
  /** The definition with any chain of portions followed down to grams or a batch fraction. */
  def_type: 'grams' | 'fraction';
  def_value: number;
  /** Weight of one; 0 for a fraction of a batch with no weight. */
  grams: number;
  base_label: string | null;
  base_qty: number | null;
}

export const BUILTIN_PORTION_LABELS = { gram: 'Gram', batch: 'Whole batch' } as const;

const key = (label: string) => label.trim().toLowerCase();

/** Resolves portions in order; `errors` is keyed by dotted field path and empty when all are valid. */
export function resolvePortions(portions: PortionInput[], batchWeight: number | null) {
  const errors: Record<string, string> = {};
  const resolved: ResolvedPortion[] = [];
  const earlier = new Map<string, ResolvedPortion>();
  const all = new Set(portions.map((p) => key(p.label)));

  portions.forEach((p, i) => {
    const own = key(p.label);
    if (own === key(BUILTIN_PORTION_LABELS.gram) || own === key(BUILTIN_PORTION_LABELS.batch)) {
      errors[`servings.${i}.label`] = `"${p.label}" is already a built-in portion`;
      return;
    }
    if (earlier.has(own)) {
      errors[`servings.${i}.label`] = `There is already a portion called "${p.label}"`;
      return;
    }
    let defType: ResolvedPortion['def_type'];
    let defValue = p.def_value;
    let base: ResolvedPortion | undefined;
    if (p.def_type === 'portion') {
      const wanted = key(p.base_label ?? '');
      base = earlier.get(wanted);
      if (!base) {
        errors[`servings.${i}.base_label`] = !wanted
          ? `Choose the portion "${p.label}" is measured in`
          : wanted === own
            ? `"${p.label}" can't be measured in itself`
            : all.has(wanted)
              ? `"${p.label}" can only build on a portion listed above it`
              : `"${p.label}" builds on "${p.base_label}", which isn't one of the portions`;
        return;
      }
      defType = base.def_type;
      defValue = base.def_value * p.def_value;
    } else {
      defType = p.def_type;
    }
    const portion: ResolvedPortion = {
      label: p.label,
      def_type: defType,
      def_value: defValue,
      grams: defType === 'grams' ? defValue : batchWeight != null ? defValue * batchWeight : 0,
      base_label: base ? base.label : null,
      base_qty: base ? p.def_value : null,
    };
    earlier.set(own, portion);
    resolved.push(portion);
  });

  return { resolved, errors };
}
