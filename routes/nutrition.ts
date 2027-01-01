import { Router } from 'express';
import { authenticateToken } from './auth';
import type { Response } from 'express';
import { z } from 'zod';
import { parseBody, parseParams, parseQuery, parseWith, ValidationError } from '../utils/validate';
import handleSqlError from '../utils/handleSqlError';
import { User } from '../types';
import {
  entryInputSchema, goalsSchema, customFoodInputSchema, entryIdsSchema, logAgainSchema, copyEntriesSchema,
  clearEntriesSchema, pinEntrySchema, pinOrderSchema, dismissSuggestionSchema, logPortionSchema,
  saveAndLogSchema, suggestTargetsSchema,
} from '../shared/nutrition';
import { entryWarnings, goalWarnings } from '../shared/pure/nutritionChecks';
import * as store from '../services/nutrition/store';
import * as actions from '../services/nutrition/entryActions';
import * as pins from '../services/nutrition/pins';
import * as recipes from '../services/nutrition/recipeLog';
import { getTrends } from '../services/nutrition/trends';
import { suggestGoals } from '../services/nutrition/bio';
import { searchAllFoodsWithPortions, lookupBarcode, getPortions } from '../services/nutrition/providers';

const idParamsSchema = z.object({ id: z.coerce.number().int().min(1) });
const dayParamsSchema = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be in YYYY-MM-DD format') });
const recentCustomFoodsQuerySchema = z.object({ limit: z.coerce.number().min(0).default(5).transform((n) => Math.min(n, 20)) });
const customFoodsQuerySchema = z.object({ status: z.enum(['draft', 'saved']).optional() });
const foodSearchQuerySchema = z.object({ q: z.string().trim().min(1, 'is required') });
const barcodeParamsSchema = z.object({ code: z.string().regex(/^\d+$/, 'must contain digits only') });
const portionsQuerySchema = z.object({
  source: z.enum(['usda', 'off', 'fatsecret']),
  ref: z.string().trim().min(1, 'is required'),
});

const recentFoodsQuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(50).default(20) });
const trendsQuerySchema = z.object({
  range: z.enum(['week', 'month', '3months']).default('week'),
  count_empty: z.enum(['0', '1']).default('0'),
});

/** Service-level validation errors go on to the error middleware; anything else is a database failure. */
function fail(error: unknown, res: Response) {
  if (error instanceof ValidationError) throw error;
  return handleSqlError(error, res);
}

const router = Router();
router.use(authenticateToken);

// GET /day/:date — full day view
router.get('/day/:date', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const { date } = parseParams(dayParamsSchema, req);

  try {
    const data = await store.getDay(uuid, date);
    return res.status(200).json({ data, message: `Successfully retrieved nutrition for ${date}` });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

// POST /entries — create entry
router.post('/entries', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const body = parseBody(entryInputSchema, req);

  try {
    const { id, totals } = await store.createEntry(uuid, body);
    return res.status(201).json({ data: { ...totals, id }, warnings: entryWarnings(totals), message: 'Entry created' });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

// GET /entries/:id — single entry
router.get('/entries/:id', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const { id } = parseParams(idParamsSchema, req);

  try {
    const data = await store.getEntry(uuid, id);
    if (!data) return res.status(404).json({ message: `Entry ${id} not found` });
    return res.status(200).json({ data, message: `Successfully retrieved entry ${id}` });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

// PATCH /entries/:id — update entry
router.patch('/entries/:id', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const { id } = parseParams(idParamsSchema, req);

  const body = parseBody(entryInputSchema, req);

  try {
    const data = await store.updateEntry(uuid, id, body);
    if (!data) return res.status(404).json({ message: `Entry ${id} not found` });
    return res.status(200).json({ data, warnings: entryWarnings(data), message: `Entry ${id} updated` });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

// DELETE /entries/:id
router.delete('/entries/:id', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const { id } = parseParams(idParamsSchema, req);

  try {
    const deleted = await store.deleteEntry(uuid, id);
    if (!deleted) return res.status(404).json({ message: `Entry ${id} not found` });
    return res.status(200).json({ message: `Entry ${id} deleted` });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

// GET /custom-foods/recent — most-recently-logged custom items (must be BEFORE /:id)
router.get('/custom-foods/recent', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const { limit } = parseQuery(recentCustomFoodsQuerySchema, req);

  try {
    const data = await store.recentCustomFoods(uuid, limit);
    return res.status(200).json({ data, message: `Found ${data.length} recent custom food(s)` });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

// GET /custom-foods — list custom foods/meals (optional ?status=draft|saved)
router.get('/custom-foods', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const { status: statusParam } = parseQuery(customFoodsQuerySchema, req);

  try {
    const data = await store.listCustomFoods(uuid, statusParam);
    return res.status(200).json({ data, message: `Found ${data.length} custom food(s)` });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

// POST /custom-foods — create a custom food/meal
router.post('/custom-foods', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const body = parseBody(customFoodInputSchema, req);

  try {
    const data = await store.createCustomFood(uuid, body);
    return res.status(201).json({ data, message: 'Custom food created' });
  } catch (error) {
    return fail(error, res);
  }
});

// GET /custom-foods/:id — single custom food/meal
router.get('/custom-foods/:id', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const { id } = parseParams(idParamsSchema, req);

  try {
    const data = await store.getCustomFood(uuid, id);
    if (!data) return res.status(404).json({ message: `Custom food ${id} not found` });
    return res.status(200).json({ data, message: `Successfully retrieved custom food ${id}` });
  } catch (error) {
    return fail(error, res);
  }
});

// PATCH /custom-foods/:id — update / draft autosave
router.patch('/custom-foods/:id', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const { id } = parseParams(idParamsSchema, req);

  const body = parseBody(customFoodInputSchema, req);

  try {
    const data = await store.updateCustomFood(uuid, id, body);
    if (!data) return res.status(404).json({ message: `Custom food ${id} not found` });
    return res.status(200).json({ data, message: `Custom food ${id} updated` });
  } catch (error) {
    return fail(error, res);
  }
});

// DELETE /custom-foods/:id
router.delete('/custom-foods/:id', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const { id } = parseParams(idParamsSchema, req);

  try {
    const deleted = await store.deleteCustomFood(uuid, id);
    if (!deleted) return res.status(404).json({ message: `Custom food ${id} not found` });
    return res.status(200).json({ message: `Custom food ${id} deleted` });
  } catch (error) {
    return fail(error, res);
  }
});

// POST /custom-foods/:id/duplicate — clone a saved item into a new draft
router.post('/custom-foods/:id/duplicate', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const { id } = parseParams(idParamsSchema, req);

  try {
    const data = await store.duplicateCustomFood(uuid, id);
    if (!data) return res.status(404).json({ message: `Custom food ${id} not found` });
    return res.status(201).json({ data, message: `Custom food ${id} duplicated` });
  } catch (error) {
    return fail(error, res);
  }
});

// GET /foods/search?q=...
router.get('/foods/search', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const { q } = parseQuery(foodSearchQuerySchema, req);

  try {
    const data = await searchAllFoodsWithPortions(uuid, q);
    return res.status(200).json({ data, message: `Found ${data.length} result(s)` });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

// GET /barcode/:code
router.get('/barcode/:code', async (req, res): Promise<any> => {
  const { code } = parseParams(barcodeParamsSchema, req);

  try {
    const data = await lookupBarcode(code);
    if (!data) return res.status(404).json({ message: `Product with barcode ${code} not found` });
    return res.status(200).json({ data, message: `Found product for barcode ${code}` });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

// GET /portions?source=usda|off|fatsecret&ref=<id>
router.get('/portions', async (req, res): Promise<any> => {
  const { source, ref } = parseQuery(portionsQuerySchema, req);

  try {
    const data = await getPortions(source, ref);
    return res.status(200).json({ data, message: `Found ${data.length} portion(s)` });
  } catch (error) {
    return res.status(500).json({ message: 'Failed to fetch portions' });
  }
});

// GET /goals
router.get('/goals', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  try {
    const data = await store.getGoals(uuid);
    return res.status(200).json({ data, message: 'Successfully retrieved nutrition goals' });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

// PUT /goals — merge semantics: an absent field keeps its stored value,
// an explicit null clears it (see services/nutrition/store.ts's putGoals).
router.put('/goals', async (req, res): Promise<any> => {
  const { uuid }: User = res.locals.user;
  const body = parseBody(goalsSchema, req);

  try {
    const data = await store.putGoals(uuid, body);
    return res.status(200).json({ data, warnings: goalWarnings(data), message: 'Goals saved' });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

const notFound = (res: Response, what: string) => res.status(404).json({ message: `${what} not found` });
const uuidOf = (res: Response): string => (res.locals.user as User).uuid;

// ---- Entry actions ----

router.post('/entries/restore', async (req, res): Promise<any> => {
  const { ids } = parseBody(entryIdsSchema, req);
  try {
    const restored = await actions.restoreEntries(uuidOf(res), ids);
    if (!restored) return notFound(res, 'Entry');
    return res.status(200).json({ data: { ids: restored }, message: `Restored ${restored.length} entries` });
  } catch (error) {
    return fail(error, res);
  }
});

router.post('/entries/delete', async (req, res): Promise<any> => {
  const { ids } = parseBody(entryIdsSchema, req);
  try {
    const deleted = await actions.deleteEntries(uuidOf(res), ids);
    if (!deleted) return notFound(res, 'Entry');
    return res.status(200).json({ data: { ids: deleted }, message: `Deleted ${deleted.length} entries` });
  } catch (error) {
    return fail(error, res);
  }
});

router.post('/entries/copy', async (req, res): Promise<any> => {
  const { from_date, to_date, meal } = parseBody(copyEntriesSchema, req);
  try {
    const ids = await actions.copyEntries(uuidOf(res), from_date, to_date, meal);
    return res.status(201).json({ data: { ids }, message: `Copied ${ids.length} entries` });
  } catch (error) {
    return fail(error, res);
  }
});

router.post('/entries/clear', async (req, res): Promise<any> => {
  const { date, meal } = parseBody(clearEntriesSchema, req);
  try {
    const ids = await actions.clearEntries(uuidOf(res), date, meal);
    return res.status(200).json({ data: { ids }, message: `Cleared ${ids.length} entries` });
  } catch (error) {
    return fail(error, res);
  }
});

router.post('/entries/:id/restore', async (req, res): Promise<any> => {
  const { id } = parseParams(idParamsSchema, req);
  try {
    if (!(await store.restoreEntry(uuidOf(res), id))) return notFound(res, `Entry ${id}`);
    return res.status(200).json({ data: await store.getEntry(uuidOf(res), id), message: `Entry ${id} restored` });
  } catch (error) {
    return fail(error, res);
  }
});

router.post('/entries/:id/log-again', async (req, res): Promise<any> => {
  const { id } = parseParams(idParamsSchema, req);
  const { date, meal } = parseWith(logAgainSchema, req.body ?? {});
  try {
    const ids = await actions.logAgain(uuidOf(res), id, date, meal);
    if (!ids) return notFound(res, `Entry ${id}`);
    return res.status(201).json({ data: { ids }, message: 'Added again' });
  } catch (error) {
    return fail(error, res);
  }
});

router.post('/entries/:id/save-as-recipe', async (req, res): Promise<any> => {
  const { id } = parseParams(idParamsSchema, req);
  try {
    const data = await recipes.recipeFromEntry(uuidOf(res), id);
    if (!data) return notFound(res, `Entry ${id}`);
    return res.status(200).json({ data, message: 'Recipe prefilled' });
  } catch (error) {
    return fail(error, res);
  }
});

router.get('/recent-foods', async (req, res): Promise<any> => {
  const { limit } = parseQuery(recentFoodsQuerySchema, req);
  try {
    const data = await actions.recentFoods(uuidOf(res), limit);
    return res.status(200).json({ data, message: `Found ${data.length} recent food(s)` });
  } catch (error) {
    return fail(error, res);
  }
});

// ---- Recipes ----

router.post('/custom-foods/save-and-log', async (req, res): Promise<any> => {
  const body = parseBody(saveAndLogSchema, req);
  try {
    const data = await recipes.saveAndLog(uuidOf(res), body);
    if (!data) return notFound(res, `Custom food ${body.id}`);
    return res.status(201).json({ data, warnings: entryWarnings(data.entry), message: 'Recipe saved and logged' });
  } catch (error) {
    return fail(error, res);
  }
});

router.post('/custom-foods/:id/log', async (req, res): Promise<any> => {
  const { id } = parseParams(idParamsSchema, req);
  const body = parseBody(logPortionSchema, req);
  try {
    const data = await recipes.logPortion(uuidOf(res), id, body);
    if (!data) return notFound(res, `Custom food ${id}`);
    return res.status(201).json({ data, warnings: entryWarnings(data), message: 'Entry created' });
  } catch (error) {
    return fail(error, res);
  }
});

router.post('/custom-foods/:id/restore', async (req, res): Promise<any> => {
  const { id } = parseParams(idParamsSchema, req);
  try {
    if (!(await store.restoreCustomFood(uuidOf(res), id))) return notFound(res, `Custom food ${id}`);
    return res.status(200).json({ data: await store.getCustomFood(uuidOf(res), id), message: `Custom food ${id} restored` });
  } catch (error) {
    return fail(error, res);
  }
});

// ---- Pins ----

router.get('/pins', async (_req, res): Promise<any> => {
  try {
    const data = await pins.listPins(uuidOf(res));
    return res.status(200).json({ data, message: `Found ${data.length} pin(s)` });
  } catch (error) {
    return fail(error, res);
  }
});

router.post('/pins', async (req, res): Promise<any> => {
  const { entry_id } = parseBody(pinEntrySchema, req);
  try {
    const result = await pins.createPin(uuidOf(res), entry_id);
    if (!result) return notFound(res, `Entry ${entry_id}`);
    return res.status(result.created ? 201 : 200).json({ data: result.pin, message: result.created ? 'Pinned' : 'Already pinned' });
  } catch (error) {
    return fail(error, res);
  }
});

router.put('/pins/order', async (req, res): Promise<any> => {
  const { ids } = parseBody(pinOrderSchema, req);
  try {
    if (!(await pins.orderPins(uuidOf(res), ids))) return notFound(res, 'Pin');
    return res.status(200).json({ data: await pins.listPins(uuidOf(res)), message: 'Order saved' });
  } catch (error) {
    return fail(error, res);
  }
});

router.get('/pins/suggestions', async (_req, res): Promise<any> => {
  try {
    const data = await pins.suggestions(uuidOf(res));
    return res.status(200).json({ data, message: `Found ${data.length} suggestion(s)` });
  } catch (error) {
    return fail(error, res);
  }
});

router.post('/pins/suggestions/dismiss', async (req, res): Promise<any> => {
  const { name } = parseBody(dismissSuggestionSchema, req);
  try {
    await pins.dismissSuggestion(uuidOf(res), name);
    return res.status(200).json({ message: 'Suggestion dismissed' });
  } catch (error) {
    return fail(error, res);
  }
});

router.delete('/pins/:id', async (req, res): Promise<any> => {
  const { id } = parseParams(idParamsSchema, req);
  try {
    if (!(await pins.deletePin(uuidOf(res), id))) return notFound(res, `Pin ${id}`);
    return res.status(200).json({ message: `Pin ${id} removed` });
  } catch (error) {
    return fail(error, res);
  }
});

router.post('/pins/:id/restore', async (req, res): Promise<any> => {
  const { id } = parseParams(idParamsSchema, req);
  try {
    if (!(await pins.restorePin(uuidOf(res), id))) return notFound(res, `Pin ${id}`);
    return res.status(200).json({ data: await pins.listPins(uuidOf(res)), message: `Pin ${id} restored` });
  } catch (error) {
    return fail(error, res);
  }
});

router.post('/pins/:id/log', async (req, res): Promise<any> => {
  const { id } = parseParams(idParamsSchema, req);
  const { date, meal } = parseWith(logAgainSchema, req.body ?? {});
  try {
    const data = await pins.logPin(uuidOf(res), id, date, meal);
    if (!data) return notFound(res, `Pin ${id}`);
    return res.status(201).json({ data, message: 'Entry created' });
  } catch (error) {
    return fail(error, res);
  }
});

// ---- Trends and suggested targets ----

router.get('/trends', async (req, res): Promise<any> => {
  const { range, count_empty } = parseQuery(trendsQuerySchema, req);
  try {
    const data = await getTrends(uuidOf(res), range, count_empty === '1');
    return res.status(200).json({ data, message: 'Successfully retrieved trends' });
  } catch (error) {
    return fail(error, res);
  }
});

router.post('/goals/suggest', async (req, res): Promise<any> => {
  const body = parseBody(suggestTargetsSchema, req);
  try {
    const { preview, missing } = await suggestGoals(uuidOf(res), body);
    if (missing) return res.status(422).json({ message: 'Add your height, weight, gender and birth year to get suggested targets', missing });
    return res.status(200).json({ data: preview, message: 'Suggested targets' });
  } catch (error) {
    return fail(error, res);
  }
});

export default router;
