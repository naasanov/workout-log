// Plan entities of nutrition: food entries, custom foods and recipes, goals and the bio.
import { RowDataPacket } from 'mysql2';
import { z } from 'zod';
import pool from '../../database';
import * as store from '../nutrition/store';
import { clearEntries, copyEntries } from '../nutrition/entryActions';
import { logPortion } from '../nutrition/recipeLog';
import { bioSchema, putBio } from '../nutrition/bio';
import { userToday } from '../time/userToday';
import { idRefSchema as id } from '../../shared/plans';
import {
    customFoodInputSchema, entryInputSchema, goalsSchema, localDateSchema,
    type CustomFoodInput, type EntryRow,
} from '../../shared/nutrition';
import { ValidationError } from '../../utils/validate';
import { MissingRow } from './errors';
import type { Area, EntityDef } from './types';

const entryFields = entryInputSchema.shape;
const foodFields = customFoodInputSchema.shape;
const kcal = (calories: number) => `${Math.round(calories).toLocaleString('en-US')} kcal`;
const logged = (entry: EntryRow) => ({
    id: entry.id, name: entry.name, calories: entry.calories, summary: `Logged ${entry.name}, ${kcal(entry.calories)}`,
});

async function ownedEntry(uuid: string, entryId: number): Promise<EntryRow> {
    const entry = await store.getEntry(uuid, entryId);
    if (!entry) throw new MissingRow('id', `Food entry with id ${entryId}`);
    return entry;
}

const foodEntry: EntityDef = {
    entity: 'food_entry',
    fields: {
        date: localDateSchema,
        to_date: localDateSchema,
        meal: entryFields.meal,
        name: entryFields.name,
        source: entryFields.source,
        ingredients: entryFields.ingredients,
        custom_food_id: id,
        portion: z.string().trim().min(1, 'must not be empty').max(64),
        quantity: z.number({ error: 'must be a number' }).positive('must be more than zero'),
    },
    ops: {
        create: { need: ['name', 'meal', 'ingredients'], may: ['date', 'source'], creates: true },
        log_custom: { need: ['custom_food_id', 'quantity', 'portion', 'meal'], may: ['date', 'name'], creates: true },
        update: { need: ['id'], may: ['date', 'meal', 'name', 'ingredients'], some: true },
        delete: { need: ['id'] },
        copy: { need: ['date', 'to_date'], may: ['meal'] },
        clear: { need: ['date'], may: ['meal'] },
    },
    refs: { id: ['food_entry'], custom_food_id: ['custom_food'] },
    async apply(op, { uuid }) {
        if (op.op === 'copy') {
            try {
                const ids = await copyEntries(uuid, op.date, op.to_date, op.meal);
                return { summary: `Copied ${ids.length} food ${ids.length === 1 ? 'entry' : 'entries'} to ${op.to_date}` };
            } catch (error) {
                if (!(error instanceof ValidationError)) throw error;
                throw new ValidationError(error.message, { date: error.message });
            }
        }
        if (op.op === 'clear') {
            const ids = await clearEntries(uuid, op.date, op.meal);
            return { summary: `Cleared ${ids.length} food ${ids.length === 1 ? 'entry' : 'entries'}` };
        }
        if (op.op === 'delete') {
            const entry = await ownedEntry(uuid, op.id);
            await store.deleteEntry(uuid, op.id);
            return { id: op.id, name: entry.name, summary: `Deleted ${entry.name}` };
        }
        if (op.op === 'update') {
            const entry = await ownedEntry(uuid, op.id);
            const [[row]] = await pool.query<RowDataPacket[]>('SELECT from_custom_food_id FROM food_entries WHERE id = ?', [op.id]);
            const updated = (await store.updateEntry(uuid, op.id, {
                localDate: op.date ?? entry.date,
                meal: op.meal ?? entry.meal,
                name: op.name ?? entry.name,
                source: entry.source,
                barcode: entry.barcode,
                from_custom_food_id: row.from_custom_food_id as number | null,
                ingredients: op.ingredients ?? entry.ingredients,
            }))!;
            return { id: op.id, name: updated.name, calories: updated.calories, summary: `Updated ${updated.name}, ${kcal(updated.calories)}` };
        }
        const date: string = op.date ?? (await userToday(uuid)).date;
        if (op.op === 'create') {
            const { totals } = await store.createEntry(uuid, {
                localDate: date, meal: op.meal, name: op.name, source: op.source ?? 'text', ingredients: op.ingredients,
            });
            return logged(totals);
        }
        const food = await store.getCustomFood(uuid, op.custom_food_id);
        if (!food) throw new MissingRow('custom_food_id', `Custom food with id ${op.custom_food_id}`);
        const portion = food.portions!.find(p => p.label.toLowerCase() === op.portion.toLowerCase());
        if (!portion) {
            const message = `must be one of: ${food.portions!.map(p => p.label).join(', ')}`;
            throw new ValidationError(`Invalid value for portion: ${message}`, { portion: message });
        }
        const entry = await logPortion(uuid, food.id, {
            portion_key: portion.key, quantity: op.quantity, date, meal: op.meal, name: op.name,
        });
        return logged(entry!);
    },
};

const noun = (kind: string) => (kind === 'meal' ? 'recipe' : 'custom food');

const customFood: EntityDef = {
    entity: 'custom_food',
    fields: {
        kind: foodFields.kind,
        name: foodFields.name,
        notes: z.string().max(1000, 'Notes are too long'),
        ingredients: foodFields.ingredients.min(1, 'must not be empty'),
        servings: foodFields.servings,
        batch_grams: z.number({ error: 'must be a number' }).positive('must be more than zero'),
        needs_check: z.array(z.string().max(64)).max(30),
    },
    ops: {
        create: { need: ['kind', 'name', 'ingredients'], may: ['notes', 'servings', 'batch_grams', 'needs_check'], creates: true },
        update: { need: ['id'], may: ['name', 'notes', 'ingredients', 'servings', 'batch_grams', 'needs_check'], some: true },
        delete: { need: ['id'] },
    },
    refs: { id: ['custom_food'] },
    async apply(op, { uuid }) {
        if (op.op === 'create') {
            const created = await store.createCustomFood(uuid, {
                kind: op.kind, status: 'saved', name: op.name, notes: op.notes || null, ingredients: op.ingredients,
                servings: op.servings ?? [], batch_grams: op.batch_grams, needs_check: op.needs_check,
            });
            return { id: created.id, name: created.name, summary: `Added ${noun(created.kind)} ${created.name}` };
        }
        const current = await store.getCustomFood(uuid, op.id);
        if (!current) throw new MissingRow('id', `Custom food with id ${op.id}`);
        if (op.op === 'delete') {
            await store.deleteCustomFood(uuid, op.id);
            return { id: op.id, name: current.name, summary: `Deleted ${noun(current.kind)} ${current.name}` };
        }
        const servings: CustomFoodInput['servings'] = current.portions!.filter(p => !p.builtin)
            .map(({ label, def_type, def_value, base_label }) => ({ label, def_type, def_value, base_label }));
        const updated = (await store.updateCustomFood(uuid, op.id, {
            kind: current.kind,
            status: current.status,
            name: op.name ?? current.name,
            notes: op.notes === undefined ? current.notes : op.notes || null,
            ingredients: op.ingredients ?? current.ingredients,
            servings: op.servings ?? servings,
            batch_grams: op.batch_grams,
            needs_check: op.needs_check ?? current.needs_check,
        }))!;
        return { id: op.id, name: updated.name, summary: `Updated ${noun(updated.kind)} ${updated.name}` };
    },
};

/** Optional settings where `clear` names the ones to unset, since a null field means "not sent". */
function clearable<K extends string>(schema: z.ZodObject<any>, keys: readonly K[]) {
    return {
        fields: {
            ...Object.fromEntries(keys.map(k => [k, (schema.shape[k] as z.ZodOptional<z.ZodNullable<z.ZodType>>).unwrap().unwrap()])),
            clear: z.array(z.enum(keys as unknown as [K, ...K[]])).min(1),
        } as Record<string, z.ZodType>,
        ops: { update: { may: [...keys, 'clear'], some: true } },
        changes: (op: Record<string, any>) => Object.fromEntries(
            keys.filter(k => op[k] !== undefined || op.clear?.includes(k)).map(k => [k, op.clear?.includes(k) ? null : op[k]]),
        ),
    };
}

const goalFields = clearable(goalsSchema, ['calories', 'protein_g', 'carbs_g', 'fat_g', 'fiber_g', 'sugar_g', 'sodium_mg'] as const);
const goals: EntityDef = {
    entity: 'nutrition_goals',
    fields: goalFields.fields,
    ops: goalFields.ops,
    refs: {},
    async apply(op, { uuid }) {
        const saved = await store.putGoals(uuid, goalFields.changes(op));
        const only = Object.keys(goalFields.changes(op));
        const calories = only.length === 1 && only[0] === 'calories' && saved.calories != null;
        return { summary: calories ? `Set the calorie goal to ${kcal(saved.calories!)}` : 'Updated nutrition goals' };
    },
};

const bioFields = clearable(bioSchema, ['height_cm', 'gender', 'birth_year'] as const);
const bio: EntityDef = {
    entity: 'bio',
    fields: bioFields.fields,
    ops: bioFields.ops,
    refs: {},
    async apply(op, { uuid }) {
        await putBio(uuid, bioFields.changes(op));
        return { summary: 'Updated your bio' };
    },
};

const NUTRIENTS = ['calories', 'protein_g', 'carbs_g', 'fat_g', 'fiber_g', 'sugar_g', 'sodium_mg'];
const owned = (table: string) => [`SELECT t.* FROM ${table} t WHERE t.user_uuid = UUID_TO_BIN(?)`];
const ownedChild = (table: string, parent: string, column: string) =>
    [`SELECT c.* FROM ${table} c JOIN ${parent} p ON p.id = c.${column} WHERE p.user_uuid = UUID_TO_BIN(?)`];

export const nutrition: Area = {
    group: 'nutrition',
    entities: [foodEntry, customFood, goals, bio],
    tables: [
        {
            table: 'custom_foods', pk: 'id', order: 100, softDelete: true, ownerColumn: 'user_uuid',
            selects: owned('custom_foods'), floats: [...NUTRIENTS, 'total_grams', 'batch_grams'],
            autoUpdated: 'updated_at',
        },
        {
            table: 'custom_food_ingredients', pk: 'id', order: 101, softDelete: false, ownedBy: 'custom_food_id',
            selects: ownedChild('custom_food_ingredients', 'custom_foods', 'custom_food_id'),
            floats: [...NUTRIENTS, 'grams', 'serving_qty'], parents: [{ column: 'custom_food_id', table: 'custom_foods' }],
        },
        {
            table: 'custom_food_servings', pk: 'id', order: 102, softDelete: false, ownedBy: 'custom_food_id',
            selects: ownedChild('custom_food_servings', 'custom_foods', 'custom_food_id'),
            floats: ['def_value', 'grams', 'base_qty'], parents: [{ column: 'custom_food_id', table: 'custom_foods' }],
        },
        {
            table: 'food_entries', pk: 'id', order: 110, softDelete: true, ownerColumn: 'user_uuid',
            selects: owned('food_entries'), floats: NUTRIENTS,
        },
        {
            table: 'food_entry_ingredients', pk: 'id', order: 111, softDelete: false, ownedBy: 'entry_id',
            selects: ownedChild('food_entry_ingredients', 'food_entries', 'entry_id'),
            floats: [...NUTRIENTS, 'grams', 'serving_qty'], parents: [{ column: 'entry_id', table: 'food_entries' }],
        },
        {
            // Read from users, so a user without goals still has a row to compare; Undo leaves them all null.
            table: 'nutrition_goals', pk: 'id', order: 120, softDelete: false, singleton: true,
            selects: [`SELECT 0 AS id, ${NUTRIENTS.map(c => `g.${c} + 0E0 AS ${c}`).join(', ')}
                FROM users u LEFT JOIN nutrition_goals g ON g.user_uuid = u.user_uuid WHERE u.user_uuid = UUID_TO_BIN(?)`],
        },
    ],
};
