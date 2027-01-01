// Logging a portion of a recipe or custom food as one entry, and turning an entry into a recipe.
import withTransaction from '../../utils/withTransaction';
import { ValidationError } from '../../utils/validate';
import { userToday } from '../time/userToday';
import type { CustomFoodInput, EntryRow, LogPortionInput } from '../../shared/nutrition';
import * as store from './store';

/**
 * Creates one entry for `quantity` of a portion, named after the recipe unless `name` is given.
 * Null when the custom food isn't the user's or is deleted.
 */
export async function logPortion(userUuid: string, id: number, input: LogPortionInput): Promise<EntryRow | null> {
  return withTransaction(async () => {
    const food = await store.getCustomFood(userUuid, id);
    if (!food) return null;
    const portion = food.portions!.find((p) => p.key === input.portion_key);
    if (!portion) {
      throw new ValidationError('That portion no longer exists', { portion_key: 'That portion no longer exists' });
    }
    if (portion.calories == null) {
      const message = `This recipe has no batch weight, so "${portion.label}" can't be logged`;
      throw new ValidationError(message, { portion_key: message });
    }
    const times = (value: number | null) => (value == null ? null : value * input.quantity);
    const date = input.date ?? (await userToday(userUuid)).date;
    const created = await store.createEntry(userUuid, {
      localDate: date,
      meal: input.meal,
      name: input.name ?? food.name,
      source: 'custom',
      from_custom_food_id: id,
      ingredients: [{
        name: food.name,
        source: 'custom',
        source_ref: String(id),
        ...(portion.key === 'gram'
          ? { grams: input.quantity }
          : { grams: null, serving_qty: input.quantity, serving_label: portion.label }),
        calories: times(portion.calories)!,
        protein_g: times(portion.protein_g)!,
        carbs_g: times(portion.carbs_g)!,
        fat_g: times(portion.fat_g)!,
        fiber_g: times(portion.fiber_g),
        sugar_g: times(portion.sugar_g),
        sodium_mg: times(portion.sodium_mg),
      }],
    });
    return created.totals;
  });
}

/** Saves the recipe (over `id` when given) and logs a portion of it; nothing is kept if either fails. */
export async function saveAndLog(userUuid: string, input: LogPortionInput & { id?: number; recipe: CustomFoodInput }) {
  return withTransaction(async () => {
    const recipe: CustomFoodInput = { ...input.recipe, status: 'saved' };
    const food = input.id != null
      ? await store.updateCustomFood(userUuid, input.id, recipe)
      : await store.createCustomFood(userUuid, recipe);
    if (!food) return null;
    const entry = (await logPortion(userUuid, food.id, input))!;
    return { custom_food: (await store.getCustomFood(userUuid, food.id))!, entry };
  });
}

/** A prefilled recipe for the builder; saves nothing. Null when the entry isn't the user's. */
export async function recipeFromEntry(userUuid: string, entryId: number): Promise<CustomFoodInput | null> {
  const entry = await store.getEntry(userUuid, entryId);
  if (!entry) return null;
  return {
    kind: 'meal',
    status: 'draft',
    name: entry.name,
    notes: null,
    ingredients: entry.ingredients.map(({ id: _id, ...ingredient }) => ingredient),
    servings: [],
  };
}
