import { Router } from 'express';
import { authenticateToken } from './auth';
import { z } from 'zod';
import { parseBody, parseParams, parseQuery } from '../utils/validate';
import handleSqlError from '../utils/handleSqlError';
import { User } from '../types';
import { entryInputSchema, goalsSchema, customFoodInputSchema } from '../shared/nutrition';
import * as store from '../services/nutrition/store';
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
    return res.status(201).json({ data: { ...totals, id }, message: 'Entry created' });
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
    return res.status(200).json({ data, message: `Entry ${id} updated` });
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
    return handleSqlError(error, res);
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
    return handleSqlError(error, res);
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
    return handleSqlError(error, res);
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
    return handleSqlError(error, res);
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
    return handleSqlError(error, res);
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
    return res.status(200).json({ data, message: 'Goals saved' });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

export default router;
