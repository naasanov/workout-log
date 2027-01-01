// propose_changes: one tool for every write, taking the operations POST /api/plans/apply runs.
// It previews them in a rolled-back transaction, so the model hears about a bad id or value at once.
import { randomUUID } from 'crypto';
import { jsonSchema, tool } from 'ai';
import type { ToolSet } from 'ai';
import { z } from 'zod';
import { ENTITIES } from '../../plans';
import { previewPlan } from '../../plans/apply';
import { PlanError } from '../../plans/errors';
import { MAX_PLAN_OPERATIONS, planIdSchema, refNameSchema, idRefSchema, type PlanPreview } from '../../../shared/plans';
import { proposeIngredientArgsSchema, type ProposeIngredientArgs } from '../../../shared/nutrition';
import { entryWarnings, goalWarnings } from '../../../shared/pure/nutritionChecks';
import { ValidationError } from '../../../utils/validate';
import type { OpRule } from '../../plans/types';
import type { ToolContext } from './registry';
import { resolveProposeIngredient } from './nutrition';

const NOTE_MAX = 400;

/** Entities whose ingredients may carry a `base` record for the server to scale. */
const WITH_INGREDIENTS = new Set(['food_entry', 'custom_food']);

function describeOp(op: string, { need = [], may = [], creates }: OpRule): string {
  const fields = [...need.map((f) => f.replace('|', ' or ')), ...may.map((f) => `${f}?`), ...(creates ? ['ref?'] : [])];
  return `${op}(${fields.join(', ')})`;
}

/** One branch per entity: its ops in the description, its fields once and optional. */
function operationBranches() {
  return [...ENTITIES.values()].map((def) => {
    const ops = Object.entries(def.ops);
    const fields: Record<string, z.ZodType> = { ...def.fields };
    if (WITH_INGREDIENTS.has(def.entity)) fields.ingredients = z.array(proposeIngredientArgsSchema).min(1);
    if (ops.some(([, rule]) => rule.need?.includes('id'))) fields.id = idRefSchema;
    if (ops.some(([, rule]) => rule.creates)) fields.ref = refNameSchema;
    return z.object({
      entity: z.literal(def.entity),
      op: z.enum(ops.map(([op]) => op) as [string, ...string[]]),
      ...Object.fromEntries(Object.entries(fields).map(([name, schema]) => [name, schema.optional()])),
    }).describe(ops.map(([op, rule]) => describeOp(op, rule)).join('; '));
  });
}

const branches = operationBranches();
const inputSchema = z.object({
  operations: z.array(z.discriminatedUnion('entity', branches as unknown as [typeof branches[number], ...typeof branches]))
    .min(1).max(MAX_PLAN_OPERATIONS),
  note: z.string().max(NOTE_MAX).optional().describe('One short line on a non-obvious assumption. Usually omitted.'),
  replaces: planIdSchema.optional().describe('plan_id of the open proposal this one revises.'),
});
type ProposeChangesInput = z.output<typeof inputSchema>;

/** Drops null object fields at every depth, since a model may send null for a field it means to omit. */
function withoutNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutNulls);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== null).map(([k, v]) => [k, withoutNulls(v)]));
}

export const proposeChangesSchema = jsonSchema<ProposeChangesInput>(
  () => z.toJSONSchema(inputSchema, { io: 'input', target: 'draft-7', reused: 'ref' }) as never,
  {
    validate: (value) => {
      const parsed = inputSchema.safeParse(withoutNulls(value));
      return parsed.success ? { success: true, value: parsed.data } : { success: false, error: parsed.error };
    },
  },
);

export interface ProposedChanges extends PlanPreview {
  plan_id: string;
  note: string | null;
  replaces: string | null;
  /** Implausible but allowed values, by operation. */
  warnings: { index: number; field: string; message: string }[];
}

type Operation = Record<string, unknown> & { entity: string; op: string };

/** Scales ingredients from their base record, and logs to the viewed day unless a day was named. */
function resolveOperation(op: Operation, selectedDate: string): Operation {
  const next = { ...op };
  if (Array.isArray(op.ingredients)) {
    next.ingredients = (op.ingredients as ProposeIngredientArgs[]).map(resolveProposeIngredient);
  }
  if (op.entity === 'food_entry' && (op.op === 'create' || op.op === 'log_custom')) next.date = op.date ?? selectedDate;
  return next;
}

function findWarnings(operations: Operation[], preview: PlanPreview): ProposedChanges['warnings'] {
  return operations.flatMap((op, index) => {
    const found = op.entity === 'nutrition_goals' ? goalWarnings(op as Parameters<typeof goalWarnings>[0])
      : op.entity === 'food_entry' ? entryWarnings({ ...sumMacros(op.ingredients), calories: preview.results[index].calories })
      : [];
    return found.map((warning) => ({ index, ...warning }));
  });
}

function sumMacros(ingredients: unknown) {
  const rows = (Array.isArray(ingredients) ? ingredients : []) as Record<string, number>[];
  const sum = (field: string) => rows.reduce((total, row) => total + (row[field] ?? 0), 0);
  return { protein_g: sum('protein_g'), carbs_g: sum('carbs_g'), fat_g: sum('fat_g') };
}

export async function proposeChanges(
  { userUuid, selectedDate }: Pick<ToolContext, 'userUuid' | 'selectedDate'>,
  input: ProposeChangesInput,
): Promise<ProposedChanges | { error: string; fields: Record<string, string> }> {
  const operations = (input.operations as Operation[]).map((op) => resolveOperation(op, selectedDate));
  try {
    const preview = await previewPlan(userUuid, operations);
    return JSON.parse(JSON.stringify({
      plan_id: randomUUID(),
      note: input.note ?? null,
      replaces: input.replaces ?? null,
      ...preview,
      warnings: findWarnings(operations, preview),
    }));
  } catch (error) {
    if (error instanceof PlanError) return { error: error.message, fields: { [error.path]: error.detail } };
    if (error instanceof ValidationError) return { error: error.message, fields: error.fieldErrors };
    throw error;
  }
}

/** What the model reads back: enough to talk about the card, without repeating its own operations. */
function modelView(output: Awaited<ReturnType<typeof proposeChanges>>) {
  if ('error' in output) return { ...output, status: 'not shown to the user; fix it and call again' };
  const { plan_id, results, impacts, warnings } = output;
  const foods = results.flatMap(({ name, calories }) => (calories == null ? [] : [{ name, calories: Math.round(calories) }]));
  return {
    plan_id,
    status: 'shown to the user, not applied until they confirm',
    changes: results.length,
    ...(foods.length ? { foods } : {}),
    ...(impacts.length ? { deletes: impacts } : {}),
    ...(warnings.length ? { warnings } : {}),
  };
}

export function changeTools(ctx: Pick<ToolContext, 'userUuid' | 'selectedDate'>): ToolSet {
  return {
    propose_changes: tool({
      title: 'Propose changes',
      description:
        'Propose creating, changing or deleting anything of the user\'s. Takes a list of operations shown as ONE card that the user confirms once and that applies all or nothing; nothing is written until then. Each entity lists its ops with their fields, where "?" marks an optional one. An operation that creates something may carry a `ref`, and a later operation may use "ref:<name>" wherever an id goes. `custom_food` with kind "meal" is a recipe. Weights are in the user\'s own unit unless `unit` is given; duration_s is seconds and distance_m is meters. An empty note clears it, and `clear` unsets goals or bio fields. An error result was not shown to the user: fix the named field and call again.',
      inputSchema: proposeChangesSchema,
      execute: (input) => proposeChanges(ctx, input),
      toModelOutput: ({ output }) => ({ type: 'json', value: modelView(output as Awaited<ReturnType<typeof proposeChanges>>) as never }),
    }),
  };
}
