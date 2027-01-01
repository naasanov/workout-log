// Shared contract for the Nutrition feature: zod request schemas + TypeScript
// row/response types. The server validates requests with these; the client
// imports the types only (see client/src/features/nutrition/types.ts), so no
// zod runtime code reaches the client bundle.
import { z } from 'zod';

/** A non-negative number whose errors name the field. */
const amount = (label: string) =>
  z.number({ error: `${label} must be a number` }).nonnegative(`${label} can't be negative`);

export const MEALS = ['breakfast', 'lunch', 'dinner', 'snack'] as const;
export const ENTRY_SOURCES = ['manual', 'text', 'photo', 'barcode', 'mixed', 'custom'] as const;
export const INGREDIENT_SOURCES = ['usda', 'off', 'manual', 'custom', 'unc', 'fatsecret'] as const;

// Per-100g nutrient profile returned by food search / barcode lookup. Also reused
// (despite the name) as the plain nutrient-bundle shape for `per_serving` below,
// since a serving's nutrients are the same six fields, just not normalized to 100g.
export const per100gSchema = z.object({
  calories: z.number().nonnegative(),
  protein_g: z.number().nonnegative(),
  carbs_g: z.number().nonnegative(),
  fat_g: z.number().nonnegative(),
  fiber_g: z.number().nonnegative().nullable().optional(),
  sugar_g: z.number().nonnegative().nullable().optional(),
  sodium_mg: z.number().nonnegative().nullable().optional(),
});

// Shared cross-field check for the exactly-one-basis invariant (weight OR serving,
// never both, never neither). Used by ingredientInputSchema and every schema that
// extends it (proposeIngredientSchema, proposeCustomFoodIngredientSchema, the
// ingredients array in customFoodRowSchema) so the invariant can't be bypassed by
// going through one of those instead of the base schema.
function checkIngredientBasis(
  val: { grams?: number | null; serving_qty?: number | null; serving_label?: string | null },
  ctx: z.RefinementCtx,
): void {
  const hasGrams = val.grams != null;
  const hasServingQty = val.serving_qty != null;
  const hasServingLabel = val.serving_label != null;
  const hasServing = hasServingQty || hasServingLabel;

  if (hasGrams && hasServing) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Ingredient row must not set both grams (weight basis) and serving_qty/serving_label (serving basis) — exactly one basis is required.',
      path: ['grams'],
    });
  } else if (!hasGrams && !hasServing) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Ingredient row must set either grams (weight basis) or serving_qty + serving_label (serving basis).',
      path: ['grams'],
    });
  } else if (hasServing && (!hasServingQty || !hasServingLabel)) {
    // Serving basis chosen but incomplete — UNC (and any future serving source)
    // has no gram equivalent, so a half-filled serving basis is unusable: name
    // which specific field is missing rather than a generic "invalid" error.
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: hasServingQty
        ? 'Serving basis requires serving_label (in addition to serving_qty) to be set.'
        : 'Serving basis requires serving_qty (in addition to serving_label) to be set.',
      path: hasServingQty ? ['serving_label'] : ['serving_qty'],
    });
  }
}

// Fields shared by ingredientInputSchema and proposeIngredientArgsSchema, which differ
// only in whether calories/protein_g/carbs_g/fat_g are required.
const ingredientCoreFields = {
  name: z.string().min(1, 'Ingredient name is required').max(255, 'Ingredient name is too long'),
  grams: z.number({ error: 'Grams must be a number' }).positive('Grams must be more than zero').nullable().optional(),
  source: z.enum(INGREDIENT_SOURCES),
  source_ref: z.string().max(64).nullable().optional(),
  // Optional micros — carried so meal snapshots and entry totals can sum them.
  fiber_g: amount('Fiber').nullable().optional(),
  sugar_g: amount('Sugar').nullable().optional(),
  sodium_mg: amount('Sodium').nullable().optional(),
  // Serving basis: an alternative to `grams` for foods with no gram weight
  // (e.g. UNC's "1/2 cup", "1 each"). See checkIngredientBasis above for the
  // exactly-one-basis invariant this row must satisfy.
  serving_qty: z.number({ error: 'Servings must be a number' }).positive('Servings must be more than zero').nullable().optional(),
  serving_label: z.string().max(64, 'Serving name is too long').nullable().optional(),
};

// One ingredient row as sent by the client. Macros are the contribution at
// `grams` (client computes per100g * grams/100, or types them for manual rows) —
// OR, for a serving-basis row (UNC dining, #? — see migrations/018_unc_dining.sql),
// the contribution of `serving_qty` servings of `serving_label` as published by
// the source, with `grams` left null since no gram weight exists to derive from.
export const ingredientInputSchema = z
  .object({
    ...ingredientCoreFields,
    calories: amount('Calories'),
    protein_g: amount('Protein'),
    carbs_g: amount('Carbs'),
    fat_g: amount('Fat'),
  })
  .superRefine(checkIngredientBasis);

// Create/replace an entry (POST /entries, PATCH /entries/:id share this shape).
export const entryInputSchema = z.object({
  localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  meal: z.enum(MEALS),
  name: z.string().min(1, 'Name is required').max(255, 'Name is too long'),
  source: z.enum(ENTRY_SOURCES),
  barcode: z.string().max(32).nullable().optional(),
  // Provenance: set when this entry was logged from a custom food/meal so that
  // recentCustomFoods (which INNER JOINs on this column) can populate.
  from_custom_food_id: z.number().int().positive().nullable().optional(),
  ingredients: z.array(ingredientInputSchema).min(1),
});

// PUT /goals — every field optional/nullable (clear a goal by sending null).
export const goalsSchema = z.object({
  calories: amount('Calories').nullable().optional(),
  protein_g: amount('Protein').nullable().optional(),
  carbs_g: amount('Carbs').nullable().optional(),
  fat_g: amount('Fat').nullable().optional(),
  fiber_g: amount('Fiber').nullable().optional(),
  sugar_g: amount('Sugar').nullable().optional(),
  sodium_mg: amount('Sodium').nullable().optional(),
});

export const foodSearchResultSchema = z
  .object({
    name: z.string(),
    source: z.enum(['usda', 'off', 'custom', 'unc', 'fatsecret']),
    source_ref: z.string(),
    // Weight basis: per-100g nutrients, for USDA/OFF/custom results. Nullable
    // because UNC results carry `per_serving` instead — see the refine below.
    per100g: per100gSchema.nullable(),
    // Serving basis (UNC dining): nutrients for ONE serving as published by the
    // source, with no gram equivalent. Reuses per100gSchema's nutrient shape.
    per_serving: per100gSchema.nullable().optional(),
    // Display label for the serving per_serving is measured in (e.g. "1/2 cup").
    // Only meaningful alongside per_serving.
    serving_label: z.string().nullable().optional(),
    serving_grams: z.number().positive().nullable().optional(),
    // Open Food Facts' human-readable serving text (e.g. "3 slices (63 g)"),
    // when the source publishes one. Null/absent when OFF has no serving_size,
    // and always absent for non-OFF sources.
    serving_description: z.string().nullable().optional(),
    // Household serving sizes, attached inline for the top result(s) so the agent
    // can propose real servings without a separate get_portions call (#8). May be
    // omitted/empty when not (yet) fetched; the foodPortionSchema is defined below.
    portions: z
      .array(z.object({ label: z.string(), grams: z.number().positive() }))
      .nullable()
      .optional(),
    // Disambiguates custom food vs custom meal for badge display / meal-expansion
    // gating in the client. Optional/nullable because only source: 'custom' results
    // have a kind — USDA and Open Food Facts results (providers.ts) never set it.
    kind: z.enum(['food', 'meal']).nullable().optional(),
    // Search ranking group: the user's own, plain generic foods, then branded items.
    tier: z.enum(['own', 'generic', 'branded']).optional(),
  })
  .superRefine((val, ctx) => {
    const hasPer100g = val.per100g != null;
    const hasPerServing = val.per_serving != null;
    if (hasPer100g && hasPerServing) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Food search result must not set both per100g and per_serving. Exactly one basis is required.',
        path: ['per100g'],
      });
    } else if (!hasPer100g && !hasPerServing) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Food search result must set exactly one of per100g (weight basis) or per_serving (serving basis).',
        path: ['per100g'],
      });
    }
  });

export type Meal = (typeof MEALS)[number];
export type EntrySource = (typeof ENTRY_SOURCES)[number];
export type IngredientSource = (typeof INGREDIENT_SOURCES)[number];
export type Per100g = z.infer<typeof per100gSchema>;
export type IngredientInput = z.infer<typeof ingredientInputSchema>;
export type EntryInput = z.infer<typeof entryInputSchema>;
export type Goals = z.infer<typeof goalsSchema>;

// A household serving size for a food, e.g. { label: "medium", grams: 118 }.
// `grams` is the weight of ONE of this unit (so effective grams = quantity * grams).
export const foodPortionSchema = z.object({
  label: z.string(),
  grams: z.number().positive(),
});
export type FoodPortion = z.infer<typeof foodPortionSchema>;

// A proposed ingredient (what `propose_entry` emits per row): an ingredientInput
// PLUS optional serving metadata so the editor can pre-select a real household
// serving ("1 medium") instead of raw grams:
//   - quantity + unit: the chosen serving (e.g. 1 "medium"); `grams` stays the
//     RESOLVED effective grams (quantity * the unit's grams) used for macro math.
//   - portions: the available serving options for this food, so the editor's unit
//     dropdown is populated without an extra fetch. unit === 'g' means raw grams.
// On confirm the editor resolves rows back to plain ingredientInput (grams-based).
export const proposeIngredientSchema = ingredientInputSchema.extend({
  quantity: z.number().positive().nullable().optional(),
  unit: z.string().max(64).nullable().optional(),
  portions: z.array(foodPortionSchema).nullable().optional(),
});
export type ProposeIngredient = z.infer<typeof proposeIngredientSchema>;

// What the agent's `propose_entry` tool emits — a full entry MINUS localDate
// (the client supplies the selected day on confirm), with serving-aware ingredients.
// Rendered as the EntryEditor in proposal mode; on confirm the client adds
// localDate -> EntryInput -> POST /entries.
//
// `notes` is OPTIONAL and should be populated ONLY when the AI needs to explain
// a confusing or non-obvious choice (e.g. why odd decimal grams were used, or
// why a particular database entry was selected over others). It must NOT be an
// always-on summary of the proposal.
export const proposeEntryArgsSchema = entryInputSchema
  .omit({ localDate: true, ingredients: true })
  .extend({
    ingredients: z.array(proposeIngredientSchema).min(1),
    notes: z.string().max(400).nullable().optional(),
    // Which day to log this under. Optional: omitting it keeps today's
    // behavior (the client falls back to the viewed/selected day).
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  });
export type ProposeEntryArgs = z.infer<typeof proposeEntryArgsSchema>;
export type FoodSearchResult = z.infer<typeof foodSearchResultSchema>;

// ---- Server-side macro resolution for propose_entry (#325) ----
// A nutrition basis as a search, barcode or UNC tool returned it: exactly one of per100g
// or per_serving. The tool handler scales it by grams or serving_qty.
export const nutritionBaseSchema = z
  .object({
    per100g: per100gSchema.nullable().optional(),
    per_serving: per100gSchema.nullable().optional(),
  })
  .superRefine((val, ctx) => {
    const hasPer100g = val.per100g != null;
    const hasPerServing = val.per_serving != null;
    if (hasPer100g && hasPerServing) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'base must not set both per100g and per_serving. Exactly one basis is required.',
        path: ['per100g'],
      });
    } else if (!hasPer100g && !hasPerServing) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'base must set exactly one of per100g (weight basis) or per_serving (serving basis).',
        path: ['per100g'],
      });
    }
  });
export type NutritionBase = z.infer<typeof nutritionBaseSchema>;

// An ingredient resolves its macros from exactly one of: direct calories/protein_g/
// carbs_g/fat_g, or a `base` plus its quantity (grams for per100g, serving_qty for
// per_serving).
function checkMacroResolvable(
  val: {
    calories?: number | null;
    protein_g?: number | null;
    carbs_g?: number | null;
    fat_g?: number | null;
    base?: { per100g?: Per100g | null; per_serving?: Per100g | null } | null;
    grams?: number | null;
    serving_qty?: number | null;
  },
  ctx: z.RefinementCtx,
): void {
  const hasDirectMacros =
    val.calories != null && val.protein_g != null && val.carbs_g != null && val.fat_g != null;
  const hasBase = val.base != null;

  if (hasDirectMacros && hasBase) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Ingredient must not set both a base nutrition record and direct macros. Provide exactly one.',
      path: ['base'],
    });
  } else if (!hasDirectMacros && !hasBase) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        'Ingredient must set either calories/protein_g/carbs_g/fat_g directly, or a base nutrition record (per100g or per_serving) for the server to scale.',
      path: ['base'],
    });
  } else if (hasBase) {
    const base = val.base!;
    if (base.per100g != null && val.grams == null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'A per100g base scales by grams: set grams to the weight eaten.',
        path: ['grams'],
      });
    }
    if (base.per_serving != null && val.serving_qty == null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'A per_serving base scales by serving_qty: set serving_qty to how many servings were eaten.',
        path: ['serving_qty'],
      });
    }
  }
}

// One propose_entry ingredient as the model sends it: resolved macros, or `base` plus
// quantity for the tool handler to scale. Carries proposeIngredientSchema's editor fields.
export const proposeIngredientArgsSchema = z
  .object({
    ...ingredientCoreFields,
    calories: z.number().nonnegative().nullable().optional(),
    protein_g: z.number().nonnegative().nullable().optional(),
    carbs_g: z.number().nonnegative().nullable().optional(),
    fat_g: z.number().nonnegative().nullable().optional(),
    base: nutritionBaseSchema.nullable().optional(),
    quantity: z.number().positive().nullable().optional(),
    unit: z.string().max(64).nullable().optional(),
    portions: z.array(foodPortionSchema).nullable().optional(),
  })
  .superRefine((val, ctx) => {
    checkIngredientBasis(val, ctx);
    checkMacroResolvable(val, ctx);
  });
export type ProposeIngredientArgs = z.infer<typeof proposeIngredientArgsSchema>;

// propose_entry's tool inputSchema. resolveProposeIngredient() in
// services/agent/tools/nutrition.ts turns it into ProposeEntryArgs before echoing.
export const proposeEntryToolArgsSchema = entryInputSchema
  .omit({ localDate: true, ingredients: true })
  .extend({
    ingredients: z.array(proposeIngredientArgsSchema).min(1),
    notes: z.string().max(400).nullable().optional(),
    // Which day to log this under. Optional: omitting it keeps today's
    // behavior (the client falls back to the viewed/selected day).
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  });
export type ProposeEntryToolArgs = z.infer<typeof proposeEntryToolArgsSchema>;

// ---- Custom Foods & Meals schemas ----

// What the agent's `propose_custom_food` tool emits — a full builder payload for
// creating a custom food or meal. Echoed back as output so the client can render
// an inline proposal card. The user reviews/edits and confirms; the client POSTs
// to /nutrition/custom-foods on confirm (agent does NOT write to DB).
//
// Serving definitions carry def_type + def_value; grams resolution happens on save.
// The agent may include any field the human builder can set (full parity).
export const proposeCustomFoodIngredientSchema = ingredientInputSchema.extend({
  // Optional serving metadata so the builder can pre-select a real household serving
  quantity: z.number().positive().nullable().optional(),
  unit: z.string().max(64).nullable().optional(),
  portions: z.array(foodPortionSchema).nullable().optional(),
});
export type ProposeCustomFoodIngredient = z.infer<typeof proposeCustomFoodIngredientSchema>;

export const proposeCustomFoodServingSchema = z.object({
  label: z.string().min(1).max(64),
  def_type: z.enum(['grams', 'fraction']),
  def_value: z.number().positive(),
});
export type ProposeCustomFoodServing = z.infer<typeof proposeCustomFoodServingSchema>;

export const proposeCustomFoodArgsSchema = z.object({
  kind: z.enum(['food', 'meal']),
  name: z.string().min(1).max(255),
  notes: z.string().max(1000).nullable().optional(),
  ingredients: z.array(proposeCustomFoodIngredientSchema),
  servings: z.array(proposeCustomFoodServingSchema),
  // Field names the assistant was unsure about, flagged on the proposal card.
  needs_check: z.array(z.string().max(64)).max(30).nullable().optional(),
});
export type ProposeCustomFoodArgs = z.infer<typeof proposeCustomFoodArgsSchema>;

/** One custom serving definition stored alongside a custom food/meal. */
export const customServingSchema = z.object({
  label: z.string().min(1).max(64),
  def_type: z.enum(['grams', 'fraction']),
  def_value: z.number().positive(),
  grams: z.number().positive(),
});
export type CustomServing = z.infer<typeof customServingSchema>;

/** A custom portion as sent; the server computes its weight. */
export const servingInputSchema = z.object({
  label: z.string().min(1, 'Portion name is required').max(64, 'Portion name is too long'),
  def_type: z.enum(['grams', 'fraction', 'portion']),
  def_value: z.number({ error: 'Portion size must be a number' }).positive('Portion size must be more than zero'),
  // Only read when def_type is 'portion': the earlier custom portion def_value multiplies.
  base_label: z.string().max(64).nullable().optional(),
  grams: z.number().nonnegative().optional(),
});

/** Input payload for creating or updating a custom food/meal. */
export const customFoodInputSchema = z.object({
  kind: z.enum(['food', 'meal']),
  name: z.string().min(1, 'Name is required').max(255, 'Name is too long'),
  notes: z.string().max(1000, 'Notes are too long').nullable().optional(),
  status: z.enum(['draft', 'saved']),
  ingredients: z.array(ingredientInputSchema),
  servings: z.array(servingInputSchema),
  // Weight of the whole batch, used when an ingredient has no grams. Absent keeps the stored value.
  batch_grams: z.number({ error: 'Batch weight must be a number' }).positive('Batch weight must be more than zero').nullable().optional(),
  needs_check: z.array(z.string().max(64)).max(30).nullable().optional(),
});
export type CustomFoodInput = z.infer<typeof customFoodInputSchema>;

/** One selectable portion, with the values of ONE of it (null when the batch weight is unknown). */
export interface RecipePortion {
  key: string;
  label: string;
  builtin: boolean;
  def_type: 'grams' | 'fraction' | 'portion';
  def_value: number;
  base_label: string | null;
  grams: number | null;
  calories: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  fiber_g: number | null;
  sugar_g: number | null;
  sodium_mg: number | null;
}

/** The label values of one serving of a custom food, and what a serving is. */
export interface PerServing {
  grams: number | null;
  label: string | null;
  calories: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  fiber_g: number | null;
  sugar_g: number | null;
  sodium_mg: number | null;
}

/** The persisted custom food/meal row returned to the client. */
export const customFoodRowSchema = z.object({
  id: z.number().int().positive(),
  kind: z.enum(['food', 'meal']),
  status: z.enum(['draft', 'saved']),
  name: z.string(),
  notes: z.string().nullable(),
  // Null when the batch can't produce a meaningful total weight — i.e. it
  // contains at least one serving-basis ingredient (no gram equivalent), so
  // summing grams across rows would understate the true batch weight rather
  // than represent it. See services/nutrition/store.ts sumIngredientsFull.
  total_grams: z.number().nonnegative().nullable(),
  calories: z.number().nonnegative(),
  protein_g: z.number().nonnegative(),
  carbs_g: z.number().nonnegative(),
  fat_g: z.number().nonnegative(),
  fiber_g: z.number().nullable(),
  sugar_g: z.number().nullable(),
  sodium_mg: z.number().nullable(),
  // Null alongside a null total_grams, for the same reason — a per-100g rate
  // is meaningless without a known total batch weight.
  per100g: per100gSchema.nullable(),
  ingredients: z.array(ingredientInputSchema.extend({ id: z.number() })),
  servings: z.array(customServingSchema.extend({ id: z.number(), sort_order: z.number() })),
  created_at: z.string(),
  updated_at: z.string(),
  batch_grams: z.number().nullable().optional(),
  needs_check: z.array(z.string()).nullable().optional(),
  per_serving: z.custom<PerServing>().nullable().optional(),
  portions: z.array(z.custom<RecipePortion>()).optional(),
  used_in_entries: z.number().optional(),
});
export type CustomFoodRow = z.infer<typeof customFoodRowSchema>;

// ---- DB row / response shapes returned to the client ----
export interface IngredientRow extends IngredientInput {
  id: number;
}
export interface EntryRow {
  id: number;
  date: string; // YYYY-MM-DD (normalize mysql2 DATE with String(x).slice(0,10))
  logged_at: string;
  meal: Meal;
  name: string;
  source: EntrySource;
  calories: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  fiber_g: number | null;
  sugar_g: number | null;
  sodium_mg: number | null;
  barcode: string | null;
  ingredients: IngredientRow[];
}
export interface DayTotals {
  calories: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  fiber_g: number;
  sugar_g: number;
  sodium_mg: number;
}
export interface DayResponse {
  date: string;
  totals: DayTotals;
  entries: EntryRow[];
}

// ---- Day actions, pins, recipe logging ----

/** A real calendar date as YYYY-MM-DD. */
export const localDateSchema = z
  .string({ error: 'Date is required' })
  .refine((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d), 'Date must be a real date in YYYY-MM-DD format');

const idList = z
  .array(z.number().int().positive(), { error: 'ids must be a list of ids' })
  .min(1, 'ids must not be empty')
  .max(200, 'ids can hold at most 200 entries');

export const entryIdsSchema = z.object({ ids: idList });
export const logAgainSchema = z.object({ date: localDateSchema.optional(), meal: z.enum(MEALS).optional() });
export const copyEntriesSchema = z.object({ from_date: localDateSchema, meal: z.enum(MEALS).optional(), to_date: localDateSchema });
export const clearEntriesSchema = z.object({ date: localDateSchema, meal: z.enum(MEALS).optional() });
export const pinEntrySchema = z.object({ entry_id: z.number().int().positive() });
export const pinOrderSchema = z.object({ ids: z.array(z.number().int().positive()).max(500) });
export const dismissSuggestionSchema = z.object({ name: z.string().trim().min(1, 'Name is required').max(255) });

const portionLogFields = {
  portion_key: z.string().min(1, 'Choose a portion').max(80),
  quantity: z.number({ error: 'Amount must be a number' }).positive('Amount must be more than zero'),
  date: localDateSchema.optional(),
  meal: z.enum(MEALS),
  name: z.string().trim().min(1).max(255).optional(),
};
export const logPortionSchema = z.object(portionLogFields);
export type LogPortionInput = z.infer<typeof logPortionSchema>;
export const saveAndLogSchema = z.object({
  ...portionLogFields,
  // An existing draft or recipe to save over; omitted creates a new one.
  id: z.number().int().positive().optional(),
  recipe: customFoodInputSchema,
});

export const suggestTargetsSchema = z.object({
  aim: z.enum(['lose', 'maintain', 'gain']),
  pace: z.number().positive('Pace must be more than zero').max(3, 'Pace can be at most 3 lb a week').optional(),
  activity: z.enum(['light', 'moderate', 'active']),
});
export type SuggestTargetsInput = z.infer<typeof suggestTargetsSchema>;
