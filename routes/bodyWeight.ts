import { Router } from 'express';
import handleSqlError from '../utils/handleSqlError';
import { validateId, isValidISO } from '../utils/validation';
import { parseISO } from 'date-fns';
import { authenticateToken } from './auth';
import { User } from '../types';
import * as store from '../services/bodyWeight/store';
import * as target from '../services/bodyWeight/target';
import { getSummary } from '../services/bodyWeight/summary';
import { parseBody, parseQuery } from '../utils/validate';
import { weightUnitSchema, resolveApiUnit } from '../services/units';
import { toStoredLb, fromStoredLb } from '../shared/pure/units';
import { z } from 'zod';

const router = Router();
router.use(authenticateToken);

const MAX_TARGET_LB = 1500;

const targetBodySchema = z.object({
    weight: z.number({ error: 'must be a number' }).positive('must be greater than 0'),
    unit: weightUnitSchema.optional(),
}).strict().superRefine((v, ctx) => {
    if (toStoredLb(v.weight, v.unit ?? 'lb') > MAX_TARGET_LB) {
        ctx.addIssue({ code: 'custom', path: ['weight'], message: 'is too large' });
    }
});

const summaryQuerySchema = z.object({
    range: z.enum(['1W', '1M', '3M', '6M', '1Y', 'ALL']).default('ALL'),
});

// Summary card data: current weight, trend change and weekly rate over the range, target and estimate.
router.get('/summary', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { range } = parseQuery(summaryQuerySchema, req);
    try {
        return res.status(200).json({ data: await getSummary(uuid, range), message: 'Successfully retrieved body weight summary' });
    } catch (error) {
        return handleSqlError(error, res);
    }
});

// Target weight and goal-reached state. Weights are stored in pounds; `unit` defaults to the body weight setting.
router.get('/target', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    try {
        return res.status(200).json({ data: await target.getTargetState(uuid), message: 'Successfully retrieved target weight' });
    } catch (error) {
        return handleSqlError(error, res);
    }
});

router.put('/target', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const body = parseBody(targetBodySchema, req);
    try {
        const unit = await resolveApiUnit(uuid, body.unit, 'bodyWeight');
        if (toStoredLb(body.weight, unit) > MAX_TARGET_LB) {
            return res.status(400).json({ message: 'Invalid value for weight: is too large', fieldErrors: { weight: 'is too large' } });
        }
        const data = await target.setTarget(uuid, fromStoredLb(toStoredLb(body.weight, unit), 'lb'));
        return res.status(200).json({ data, message: 'Target weight saved' });
    } catch (error) {
        return handleSqlError(error, res);
    }
});

router.delete('/target', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    try {
        return res.status(200).json({ data: await target.clearTarget(uuid), message: 'Target weight removed' });
    } catch (error) {
        return handleSqlError(error, res);
    }
});

// Marks the one-time goal-reached celebration as seen; idempotent, and a no-op until the goal is reached.
router.post('/target/celebration', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    try {
        const data = await target.acknowledgeCelebration(uuid);
        if (!data) return res.status(404).json({ message: 'No target weight is set' });
        return res.status(200).json({ data, message: 'Celebration acknowledged' });
    } catch (error) {
        return handleSqlError(error, res);
    }
});

// GET all entries for the authenticated user, optionally bounded to a date range
router.get('/', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const from = req.query.from as string | undefined;
    const to = req.query.to as string | undefined;

    try {
        const data = await store.listEntries(uuid, from, to);
        return res.status(200).json({
            data,
            message: `Successfully retrieved body weight entries`
        });
    } catch (error) {
        return handleSqlError(error, res);
    }
});

// POST a new entry
router.post('/', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { weight, date } = req.body;

    if (weight == null || typeof weight !== 'number' || weight <= 0) {
        return res.status(400).json({ message: 'weight must be a positive number' });
    }

    const parsedDate = date ? new Date(parseISO(date)) : new Date();

    try {
        const id = await store.createEntry(uuid, weight, parsedDate);
        return res.status(201).json({
            data: { id },
            message: `Successfully logged body weight`
        });
    } catch (error) {
        return handleSqlError(error, res);
    }
});

// PATCH an entry (only if it belongs to the user); partial update, merging
// whichever of weight/date is supplied with the entry's stored values.
router.patch('/:id', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const id = req.params.id;
    if (!validateId(id, res)) return;

    const { weight, date } = req.body;

    if (weight !== undefined && (typeof weight !== 'number' || weight <= 0)) {
        return res.status(400).json({ message: 'weight must be a positive number' });
    }
    if (weight === undefined && date === undefined) {
        return res.status(400).json({ message: 'Request body must include weight and/or date' });
    }

    let parsedDate: Date | undefined;
    if (date !== undefined) {
        if (!isValidISO(date)) {
            return res.status(400).json({ message: 'date must be a valid ISO 8601 date string' });
        }
        parsedDate = new Date(parseISO(date));
    }

    try {
        const updated = await store.updateEntry(uuid, Number(id), { weight, date: parsedDate });
        if (!updated) {
            return res.status(404).json({ message: `No body weight entry with id ${id} found for this user` });
        }
        return res.status(200).json({ message: `Successfully updated body weight entry with id ${id}` });
    } catch (error) {
        return handleSqlError(error, res);
    }
});

// DELETE an entry (only if it belongs to the user)
router.delete('/:id', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const id = req.params.id;
    if (!validateId(id, res)) return;

    try {
        const deleted = await store.deleteEntry(uuid, Number(id));
        if (!deleted) {
            return res.status(404).json({ message: `No body weight entry with id ${id} found for this user` });
        }
        return res.status(200).json({ message: `Successfully deleted body weight entry with id ${id}` });
    } catch (error) {
        return handleSqlError(error, res);
    }
});

export default router;
