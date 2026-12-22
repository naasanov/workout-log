import { randomBytes } from 'crypto';
import { ResultSetHeader, RowDataPacket } from 'mysql2';
import { Router } from 'express';
import { parseISO } from 'date-fns';
import pool from '../database';
import { resolveEntryDate } from '../services/time/userToday';
import handleSqlError from '../utils/handleSqlError';
import { validateId, validateLabel, isValidISO } from '../utils/validation';
import { parseBody, parseParams, parseQuery, parseWith } from '../utils/validate';
import { z } from 'zod';
import { fromStoredLb, toStoredLb, type WeightUnit } from '../shared/pure/units';
import { WORKOUT_LABEL_MAX } from '../shared/pure/limits';
import { resolveApiUnit, weightUnitSchema } from '../services/units';
import { authenticateApiKey, hashApiKey } from '../middleware/apiKey';
import { enforceKeyScope, KEY_TEMPLATES } from '../middleware/apiKeyScope';
import { acceptRequestId, requireRequestId } from '../middleware/requestId';
import { issueTemplateKey } from '../services/apiKeys/templates';
import { logWeighIn, listWeighIns, ImplausibleWeighInError } from '../services/bodyWeight/apiLog';
import * as rangeReads from '../services/nutrition/rangeReads';
import { startShortcutFood } from '../services/apiV1/shortcutFood';
import { authenticateToken } from './auth';
import SqlError from '../utils/sqlErrors';
import * as workoutsStore from '../services/workouts';
import * as habitsStore from '../services/habits/store';
const { NO_REFERENCE_ERROR, WRONG_VALUE_ERROR } = SqlError;

const router = Router();

// ---------------------------------------------------------------------------
// API Key management — JWT auth (owner manages their own keys)
// ---------------------------------------------------------------------------

router.post('/keys', authenticateToken, async (req, res): Promise<any> => {
    const { uuid } = res.locals.user;
    const { label } = req.body;

    const rawKey = randomBytes(32).toString('hex');
    const keyHash = hashApiKey(rawKey);

    let result: ResultSetHeader;
    try {
        [result] = await pool.query<ResultSetHeader>(`
            INSERT INTO api_keys (key_hash, label, user_uuid)
            VALUES (?, ?, UUID_TO_BIN(?))
        `, [keyHash, label ?? null, uuid]);
    } catch (error) {
        return handleSqlError(error, res);
    }

    res.status(201).json({
        data: { id: result.insertId, key: rawKey, label: label ?? null },
        message: "API key created. Store the key securely — it will not be shown again."
    });
});

router.get('/keys', authenticateToken, async (req, res): Promise<any> => {
    const { uuid } = res.locals.user;

    let data: RowDataPacket[];
    try {
        [data] = await pool.query<RowDataPacket[]>(`
            SELECT id, label, scope, created_at, last_used_at
            FROM api_keys
            WHERE user_uuid = UUID_TO_BIN(?)
            ORDER BY created_at DESC
        `, [uuid]);
    } catch (error) {
        return handleSqlError(error, res);
    }

    res.status(200).json({ data, message: "Successfully retrieved API keys" });
});

// Creates (or re-issues the secret of) the key for a Shortcut template. Only the hash is stored, so a
// key that already exists keeps its id and label and gets a new secret; the old secret stops working.
router.post('/keys/template', authenticateToken, async (req, res): Promise<any> => {
    const { uuid } = res.locals.user;
    const { template } = parseBody(z.object({ template: z.enum(KEY_TEMPLATES) }), req);

    let key: Awaited<ReturnType<typeof issueTemplateKey>>;
    try {
        key = await issueTemplateKey(uuid, template);
    } catch (error) {
        return handleSqlError(error, res);
    }

    res.status(key.existed ? 200 : 201).json({
        data: key,
        message: key.existed
            ? "You already had this shortcut key, so it was re-issued with a new secret (the old one no longer works). Store it securely: it will not be shown again."
            : "API key created. Store the key securely: it will not be shown again.",
    });
});

router.delete('/keys/:id', authenticateToken, async (req, res): Promise<any> => {
    const { uuid } = res.locals.user;
    const keyId = req.params.id;
    if (!validateId(keyId, res)) return;

    let data: ResultSetHeader;
    try {
        [data] = await pool.query<ResultSetHeader>(`
            DELETE FROM api_keys
            WHERE id = ? AND user_uuid = UUID_TO_BIN(?)
        `, [keyId, uuid]);
    } catch (error) {
        return handleSqlError(error, res);
    }

    if (data.affectedRows === 0) {
        return res.status(404).json({ message: `No API key with id ${keyId} found for this user` });
    }

    res.status(200).json({ message: `Successfully revoked API key with id ${keyId}` });
});

// ---------------------------------------------------------------------------
// All routes below require API key auth
// ---------------------------------------------------------------------------

router.use(authenticateApiKey);
router.use(enforceKeyScope);
router.use(acceptRequestId);

// ---------------------------------------------------------------------------
// Workouts (sections)
// ---------------------------------------------------------------------------

router.get('/workouts', async (req, res): Promise<any> => {
    const { uuid } = res.locals.user;

    let sections: workoutsStore.SectionSummary[];
    try {
        sections = await workoutsStore.listSectionsForUser(uuid);
    } catch (error) {
        return handleSqlError(error, res);
    }

    // Drop showItems: this endpoint's wire shape has only ever been {id, label}.
    const data = sections.map(({ id, label }) => ({ id, label }));
    res.status(200).json({ data, message: "Successfully retrieved workouts" });
});

router.post('/workouts', async (req, res): Promise<any> => {
    const { uuid } = res.locals.user;
    const { name } = req.body;
    if (!validateLabel(name, res)) return;

    let id: number;
    try {
        id = await workoutsStore.createSection(uuid, name);
    } catch (error) {
        return handleSqlError(error, res);
    }

    res.status(201).json({
        data: { id },
        message: `Successfully created workout with id ${id}`
    });
});

// Scoped to the caller via store.deleteSection, which matches on user_uuid.
// A workout id owned by someone else 404s rather than deleting, so ids stay
// unenumerable across accounts.
router.delete('/workouts/:id', async (req, res): Promise<any> => {
    const { uuid } = res.locals.user;
    const workoutId = req.params.id;
    if (!validateId(workoutId, res)) return;

    let deleted: boolean;
    try {
        deleted = await workoutsStore.deleteSection(uuid, workoutId);
    } catch (error) {
        return handleSqlError(error, res, {
            [WRONG_VALUE_ERROR]: [400, "Workout id must be a positive integer"]
        });
    }

    if (!deleted) {
        return res.status(404).json({ message: `No workout with id ${workoutId}` });
    }

    res.status(200).json({ message: `Successfully deleted workout with id ${workoutId}` });
});

// ---------------------------------------------------------------------------
// Movements
// ---------------------------------------------------------------------------

router.get('/movements', async (req, res): Promise<any> => {
    const workoutId = req.query.workoutId as string;
    if (!workoutId) {
        return res.status(400).json({ message: "Query parameter workoutId is required" });
    }
    if (!validateId(workoutId, res)) return;
    const { uuid } = res.locals.user;

    // The original query joined through sections so a foreign/nonexistent
    // workoutId silently produced zero rows rather than a 404 -- reproduced
    // here by skipping the list call (not returning early) when unowned.
    let data: workoutsStore.MovementSummary[] = [];
    try {
        if (await workoutsStore.ownsSection(uuid, workoutId)) {
            data = await workoutsStore.listMovementsForSection(workoutId);
        }
    } catch (error) {
        return handleSqlError(error, res);
    }

    res.status(200).json({ data, message: `Successfully retrieved movements for workout ${workoutId}` });
});

// store.createMovement also inserts a default "Variation" child row (see
// services/workouts/movements.ts), which this endpoint has never done. Kept
// inline to avoid that side effect; see the accompanying report.
router.post('/movements', async (req, res): Promise<any> => {
    const { uuid } = res.locals.user;
    const { name, workoutId } = req.body;
    if (!validateLabel(name, res)) return;
    if (!workoutId || !validateId(String(workoutId), res)) return;

    let result: ResultSetHeader;
    try {
        // Checked via store.ownsSection before inserting: a workoutId that
        // exists but belongs to another user 404s here rather than reaching
        // the foreign-key check below, which can't tell the two cases apart.
        if (!(await workoutsStore.ownsSection(uuid, String(workoutId)))) {
            return res.status(404).json({ message: `Workout with id ${workoutId} not found` });
        }
        [result] = await pool.query<ResultSetHeader>(`
            INSERT INTO movements (section_id, label, position)
            SELECT ?, ?, COALESCE(MAX(position) + 1, 0)
            FROM movements
            WHERE section_id = ?
        `, [workoutId, name, workoutId]);
    } catch (error) {
        return handleSqlError(error, res, {
            [NO_REFERENCE_ERROR]: [404, `Workout with id ${workoutId} not found`]
        });
    }

    res.status(201).json({
        data: { id: result.insertId },
        message: `Successfully created movement with id ${result.insertId}`
    });
});

// Scoped to the caller via store.deleteMovement, which joins through the
// owning section. A movement owned by someone else 404s rather than
// deleting, so ids stay unenumerable across accounts.
router.delete('/movements/:id', async (req, res): Promise<any> => {
    const { uuid } = res.locals.user;
    const movementId = req.params.id;
    if (!validateId(movementId, res)) return;

    let deleted: boolean;
    try {
        deleted = await workoutsStore.deleteMovement(uuid, movementId);
    } catch (error) {
        return handleSqlError(error, res, {
            [WRONG_VALUE_ERROR]: [400, "Movement id must be a positive integer"]
        });
    }

    if (!deleted) {
        return res.status(404).json({ message: `No movement with id ${movementId}` });
    }

    res.status(200).json({ message: `Successfully deleted movement with id ${movementId}` });
});

// ---------------------------------------------------------------------------
// Variations
// ---------------------------------------------------------------------------

// Weights cross this API in `unit` (the `unit` body/query param, else the
// user's lift unit) and are stored in pounds.
const idSchema = z.string().regex(/^\d+$/, 'must be a positive integer')
    .refine(v => Number.isSafeInteger(Number(v)) && Number(v) >= 1, 'must be a positive integer');
const idOrNumberSchema = z.union([z.number().int().positive(), idSchema]).transform(String);
const labelSchema = z.string().max(WORKOUT_LABEL_MAX, `must not exceed ${WORKOUT_LABEL_MAX} characters`);
const weightSchema = z.number().finite().min(0, 'must be a non-negative number');
const repsSchema = z.number().int().min(0, 'must be a non-negative integer');
const isoDateSchema = z.string().refine(v => isValidISO(v), 'must be an ISO 8601 formatted date string');
const unitQuerySchema = z.object({ unit: weightUnitSchema.optional() });
const movementQuerySchema = z.object({ movementId: idSchema, unit: weightUnitSchema.optional() });
const idParamsSchema = z.object({ id: idSchema });
const historyParamsSchema = z.object({ variationId: idSchema });
const createVariationSchema = z.object({
    label: labelSchema,
    weight: weightSchema.optional(),
    reps: repsSchema.optional(),
    movementId: idOrNumberSchema,
    unit: weightUnitSchema.optional(),
});
const updateVariationSchema = z.object({
    label: labelSchema.optional(),
    weight: weightSchema.optional(),
    reps: repsSchema.optional(),
    date: isoDateSchema.optional(),
    unit: weightUnitSchema.optional(),
}).strict().refine(
    v => Object.keys(v).some(k => k !== 'unit'),
    'provide at least one of label, weight, reps, date',
);

router.get('/variations', async (req, res): Promise<any> => {
    const query = parseQuery(movementQuerySchema, req);
    const movementId = query.movementId;
    const { uuid } = res.locals.user;

    // Mirrors the movements route above: a foreign/nonexistent movementId
    // produces an empty list rather than a 404, matching the original join.
    let data: { id: number; label: string; weight: number | null; reps: number; date: Date | string }[] = [];
    let unit: WeightUnit = 'lb';
    try {
        unit = await resolveApiUnit(uuid, query.unit);
        if (await workoutsStore.ownsMovement(uuid, movementId)) {
            const rows = await workoutsStore.listVariationsForMovement(movementId);
            // Drop `notes`: this endpoint's wire shape has never included it.
            data = rows.map(({ id, label, weight, reps, date }) => ({
                id, label, weight: weight == null ? null : fromStoredLb(weight, unit), reps, date,
            }));
        }
    } catch (error) {
        return handleSqlError(error, res);
    }

    res.status(200).json({ data, unit, message: `Successfully retrieved variations for movement ${movementId}` });
});

router.post('/variations', async (req, res): Promise<any> => {
    const { uuid } = res.locals.user;
    const { label, weight, reps, movementId, unit: explicitUnit } = parseBody(createVariationSchema, req);

    let id: number;
    try {
        // Checked via store.ownsMovement before creating: a movementId that
        // exists but belongs to another user 404s here rather than reaching
        // the foreign-key check below, which can't tell the two cases apart.
        if (!(await workoutsStore.ownsMovement(uuid, movementId))) {
            return res.status(404).json({ message: `Movement with id ${movementId} not found` });
        }
        const unit = weight === undefined ? undefined : await resolveApiUnit(uuid, explicitUnit);
        const weightLb = weight === undefined || !unit ? undefined : toStoredLb(weight, unit);
        // reps defaulted to 0 here (not left undefined) because the shared
        // insert binds it positionally, and an undefined reps would send a
        // literal SQL NULL against the NOT NULL column.
        id = await workoutsStore.createVariation(movementId, label, weightLb, reps ?? 0, new Date());
    } catch (error) {
        return handleSqlError(error, res, {
            [NO_REFERENCE_ERROR]: [404, `Movement with id ${movementId} not found`]
        });
    }

    res.status(201).json({
        data: { id },
        message: `Successfully created variation with id ${id}`
    });
});

// Goes through workoutsStore.updateVariation, the same path as the app's
// PATCH /api/variations/:id, so an API edit records the same history point.
router.patch('/variations/:id', async (req, res): Promise<any> => {
    const { uuid } = res.locals.user;
    const { id: variationId } = parseParams(idParamsSchema, req);
    const { unit: explicitUnit, date, ...fields } = parseBody(updateVariationSchema, req);

    let updated: boolean;
    try {
        const changes: Record<string, unknown> = { ...fields };
        if (date !== undefined) changes.date = new Date(parseISO(date));
        if (fields.weight !== undefined) {
            changes.weight = toStoredLb(fields.weight, await resolveApiUnit(uuid, explicitUnit));
        }
        updated = await workoutsStore.updateVariation(uuid, variationId, changes);
    } catch (error) {
        return handleSqlError(error, res);
    }

    if (!updated) {
        return res.status(404).json({ message: `No variation with id ${variationId}` });
    }

    res.status(200).json({ message: `Successfully updated variation with id ${variationId}` });
});

// Scoped to the caller via store.deleteVariation, which joins through the
// owning movement and section. A variation owned by someone else 404s
// rather than deleting, so ids stay unenumerable across accounts.
router.delete('/variations/:id', async (req, res): Promise<any> => {
    const { uuid } = res.locals.user;
    const variationId = req.params.id;
    if (!validateId(variationId, res)) return;

    let deleted: boolean;
    try {
        deleted = await workoutsStore.deleteVariation(uuid, variationId);
    } catch (error) {
        return handleSqlError(error, res, {
            [WRONG_VALUE_ERROR]: [400, "Variation id must be a positive integer"]
        });
    }

    if (!deleted) {
        return res.status(404).json({ message: `No variation with id ${variationId}` });
    }

    res.status(200).json({ message: `Successfully deleted variation with id ${variationId}` });
});

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

// Scoped to the caller via store.ownsVariation, checked before reading
// history. A variation owned by someone else 404s so ids stay unenumerable.
router.get('/history/:variationId', async (req, res): Promise<any> => {
    const { uuid } = res.locals.user;
    const { variationId } = parseParams(historyParamsSchema, req);
    const query = parseQuery(unitQuerySchema, req);

    let history: workoutsStore.HistoryEntry[];
    let unit: WeightUnit = 'lb';
    try {
        if (!(await workoutsStore.ownsVariation(uuid, variationId))) {
            return res.status(404).json({ message: `No variation with id ${variationId}` });
        }
        unit = await resolveApiUnit(uuid, query.unit);
        history = await workoutsStore.getHistory(variationId);
    } catch (error) {
        return handleSqlError(error, res);
    }

    // Drop `reps`: this endpoint's wire shape has always been weight-only,
    // unlike the main API's equivalent which also returns reps.
    const data = history.map(({ weight, date }) => ({
        weight: weight == null ? null : fromStoredLb(weight, unit), date,
    }));

    res.status(200).json({
        data,
        unit,
        message: `Successfully retrieved history for variation with id ${variationId}`
    });
});

// ---------------------------------------------------------------------------
// Summary — structured overview for AI consumption
// ---------------------------------------------------------------------------

router.get('/summary', async (req, res): Promise<any> => {
    const { uuid } = res.locals.user;
    const query = parseQuery(unitQuerySchema, req);
    let unit: WeightUnit = 'lb';
    const toUnit = (w: number | null) => (w == null ? null : fromStoredLb(w, unit));

    type SummaryMovement = { id: number; label: string; workoutId: number };
    type SummaryVariation = {
        id: number; movementId: number; label: string;
        weight: number | null; reps: number; date: Date | string;
    };

    let sections: { id: number; label: string }[] = [];
    const movements: SummaryMovement[] = [];
    let variations: SummaryVariation[] = [];
    // Keyed by variationId; each entry is the 10 most recent points, newest first.
    const historyByVariation: Record<number, { weight: number | null; date: Date | string }[]> = {};

    try {
        unit = await resolveApiUnit(uuid, query.unit);
        const sectionRows = await workoutsStore.listSectionsForUser(uuid);
        sections = sectionRows.map(({ id, label }) => ({ id, label }));

        if (sections.length === 0) {
            return res.status(200).json({ data: [], unit, message: "No workouts found" });
        }

        // No bulk "movements for many sections" service call exists, so this
        // fetches per section -- same rows as the original single IN (?) query.
        for (const section of sections) {
            const sectionMovements = await workoutsStore.listMovementsForSection(String(section.id));
            for (const m of sectionMovements) {
                movements.push({ id: m.id, label: m.label, workoutId: section.id });
            }
        }

        if (movements.length === 0) {
            const data = sections.map(s => ({ ...s, movements: [] }));
            return res.status(200).json({ data, unit, message: "Summary retrieved" });
        }

        const movementIds = movements.map(m => String(m.id));
        const variationRows = await workoutsStore.listVariationsByMovementIds(movementIds);
        // Drop `notes`: this endpoint's variation shape has never included it.
        variations = variationRows.map(({ id, movement_id, label, weight, reps, date }) => ({
            id, movementId: movement_id, label, weight, reps, date
        }));

        // No bulk "history for many variations" service call exists, so this
        // fetches per variation. getHistory is oldest-first; take the most
        // recent 10 and reverse to match this endpoint's newest-first order.
        for (const v of variations) {
            const fullHistory = await workoutsStore.getHistory(String(v.id));
            historyByVariation[v.id] = fullHistory
                .slice(-10)
                .reverse()
                .map(({ weight, date }) => ({ weight: toUnit(weight), date }));
        }
    } catch (error) {
        return handleSqlError(error, res);
    }

    // Group variations by movementId
    const variationsByMovement: Record<number, any[]> = {};
    for (const v of variations) {
        if (!variationsByMovement[v.movementId]) variationsByMovement[v.movementId] = [];
        variationsByMovement[v.movementId].push({
            id: v.id,
            label: v.label,
            currentWeight: toUnit(v.weight),
            currentReps: v.reps,
            lastUpdated: v.date,
            recentHistory: historyByVariation[v.id] ?? []
        });
    }

    // Group movements by sectionId
    const movementsBySection: Record<number, any[]> = {};
    for (const m of movements) {
        if (!movementsBySection[m.workoutId]) movementsBySection[m.workoutId] = [];
        movementsBySection[m.workoutId].push({
            id: m.id,
            label: m.label,
            variations: variationsByMovement[m.id] ?? []
        });
    }

    const data = sections.map(s => ({
        id: s.id,
        label: s.label,
        movements: movementsBySection[s.id] ?? []
    }));

    res.status(200).json({ data, unit, message: "Summary retrieved successfully" });
});

// ---------------------------------------------------------------------------
// Habits (tallies)
// ---------------------------------------------------------------------------

// GET distinct habit names for the user (discover what habits exist). No
// store function covers this: it reads distinct names ever tallied in
// habit_tallies, a different (older) concept from the habits registry table
// that services/habits/store.ts's listHabits reads from. Kept inline.
router.get('/habits', async (req, res): Promise<any> => {
    const { uuid } = res.locals.user;

    let rows: RowDataPacket[];
    try {
        [rows] = await pool.query<RowDataPacket[]>(`
            SELECT DISTINCT habit_name
            FROM habit_tallies
            WHERE user_uuid = UUID_TO_BIN(?)
            ORDER BY habit_name ASC
        `, [uuid]);
    } catch (error) {
        return handleSqlError(error, res);
    }

    const data = rows.map(r => r.habit_name);
    res.status(200).json({ data, message: "Successfully retrieved habits" });
});

// GET all tally rows for a habit (sorted descending by date)
router.get('/habits/:habitName', async (req, res): Promise<any> => {
    const { uuid } = res.locals.user;
    const habitName = req.params.habitName?.trim();
    if (!habitName) {
        return res.status(400).json({ message: "habitName must be a non-empty string" });
    }

    let data: habitsStore.TallyRow[];
    try {
        data = await habitsStore.listTallies(uuid, habitName);
    } catch (error) {
        return handleSqlError(error, res);
    }

    res.status(200).json({
        data,
        message: `Successfully retrieved habit tallies for ${habitName}`
    });
});

// POST a tally — upserts: creates with count=1 or increments count and pushes range_end
router.post('/habits/:habitName/tally', async (req, res): Promise<any> => {
    const { uuid } = res.locals.user;
    const habitName = req.params.habitName?.trim();
    if (!habitName) {
        return res.status(400).json({ message: "habitName must be a non-empty string" });
    }

    // Optionally accept the device's local time so we store the correct local date/time
    const { localTime, localDate } = req.body as { localTime?: string; localDate?: string };

    // Validate localTime is HH:mm
    const timeValue = localTime && /^\d{2}:\d{2}$/.test(localTime) ? localTime : null;
    // Validate localDate is YYYY-MM-DD
    const dateValue = localDate && /^\d{4}-\d{2}-\d{2}$/.test(localDate) ? localDate : null;

    // Fallback: use current UTC time/date if client values missing (e.g. empty body)
    const now = new Date();
    const fallbackDate = now.toISOString().slice(0, 10);
    const fallbackTime = now.toTimeString().slice(0, 5);

    const todayDate = dateValue ?? fallbackDate;
    const currentTime = timeValue ?? fallbackTime;

    let result: habitsStore.TallyUpsertResult;
    try {
        result = await habitsStore.upsertTally(uuid, habitName, todayDate, currentTime);
    } catch (error) {
        return handleSqlError(error, res);
    }

    if (result.created) {
        return res.status(201).json({
            data: result.data,
            message: `Tally added for ${habitName} on ${todayDate}`
        });
    } else {
        return res.status(200).json({
            data: result.data,
            message: `Tally incremented for ${habitName} on ${todayDate}`
        });
    }
});

// ---------------------------------------------------------------------------
// Body weight
// ---------------------------------------------------------------------------

const bareDateSchema = z.string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a YYYY-MM-DD date')
    .refine(v => { const d = new Date(`${v}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v; }, 'must be a real calendar date');

const weighInBodySchema = z.object({
    weight: z.number({ error: 'must be a number' }).positive('must be greater than 0'),
    unit: weightUnitSchema.optional(),
    date: bareDateSchema.optional(),
    mode: z.enum(['replace', 'add']).default('replace'),
}).strict();

// Weigh-in in the body weight unit (or `unit`). A same-day weigh-in replaces the day's by default; an
// implausible value (the app's "Did you mean that?" cases) is a 422 instead of a prompt.
router.post('/body-weight', requireRequestId, async (req, res): Promise<any> => {
    const { uuid } = res.locals.user;
    const body = parseBody(weighInBodySchema, req);

    try {
        const unit = await resolveApiUnit(uuid, body.unit, 'bodyWeight');
        const data = await logWeighIn(uuid, { weight: body.weight, unit, date: body.date, mode: body.mode });
        return res.status(data.replaced > 0 ? 200 : 201).json({
            data,
            message: data.replaced > 0 ? 'Replaced the weigh-in for that day' : 'Successfully logged body weight',
        });
    } catch (error) {
        if (error instanceof ImplausibleWeighInError) {
            return res.status(422).json({ message: error.message, fieldErrors: error.fieldErrors });
        }
        throw error;
    }
});

const weighInsQuerySchema = z.object({
    from: bareDateSchema.optional(),
    to: bareDateSchema.optional(),
    unit: weightUnitSchema.optional(),
});

router.get('/body-weight', async (req, res): Promise<any> => {
    const { uuid } = res.locals.user;
    const query = parseQuery(weighInsQuerySchema, req);
    const unit = await resolveApiUnit(uuid, query.unit, 'bodyWeight');
    const data = await listWeighIns(uuid, unit, { from: query.from, to: query.to });
    res.status(200).json({ data, unit, message: 'Successfully retrieved body weight entries' });
});

// ---------------------------------------------------------------------------
// Nutrition reads
// ---------------------------------------------------------------------------

function daysBetween(from: string, to: string): number {
    return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

// A range schema: both ends required, from <= to, at most `maxDays` days.
const rangeSchema = (maxDays: number) => z.object({ from: bareDateSchema, to: bareDateSchema })
    .superRefine((v, ctx) => {
        if (v.from > v.to) ctx.addIssue({ code: 'custom', path: ['to'], message: 'must not be before from' });
        else if (daysBetween(v.from, v.to) > maxDays) ctx.addIssue({ code: 'custom', path: ['to'], message: `range is limited to ${maxDays} days` });
    });

const entriesQuerySchema = z.object({
    date: bareDateSchema.optional(),
    from: bareDateSchema.optional(),
    to: bareDateSchema.optional(),
}).superRefine((v, ctx) => {
    if (v.date && (v.from || v.to)) ctx.addIssue({ code: 'custom', path: ['date'], message: 'use either date or from and to' });
    else if (!v.date && !(v.from && v.to)) ctx.addIssue({ code: 'custom', path: ['date'], message: 'provide date, or both from and to' });
});

// Food entries (with ingredients) per day for one date or a range of at most 31 days.
router.get('/nutrition/entries', async (req, res): Promise<any> => {
    const { uuid } = res.locals.user;
    const q = parseQuery(entriesQuerySchema, req);
    const range = parseWith(rangeSchema(rangeReads.MAX_ENTRY_RANGE_DAYS), { from: q.date ?? q.from, to: q.date ?? q.to });
    const data = await rangeReads.listDays(uuid, range.from, range.to);
    res.status(200).json({ data, message: 'Successfully retrieved food entries' });
});

// Calories and macros per day (zeros for empty days) for a range of at most 366 days.
router.get('/nutrition/totals', async (req, res): Promise<any> => {
    const { uuid } = res.locals.user;
    const range = parseQuery(rangeSchema(rangeReads.MAX_TOTALS_RANGE_DAYS), req);
    const data = await rangeReads.dailyTotals(uuid, range.from, range.to);
    res.status(200).json({ data, message: 'Successfully retrieved daily totals' });
});

// ---------------------------------------------------------------------------
// Nutrition entry via AI agent (no-confirmation, automated)
// ---------------------------------------------------------------------------

const MAX_ENTRY_IMAGES = 6;
const imageDataUrlSchema = z.string().regex(/^data:image\/[^;]+;base64,.+$/, 'must be a base64 image data URL');
const foodEntryBodySchema = z.object({
    prompt: z.string({ error: 'is required and must be a non-empty string' }).trim().min(1, 'is required and must be a non-empty string'),
    images: z.array(imageDataUrlSchema).max(MAX_ENTRY_IMAGES, `at most ${MAX_ENTRY_IMAGES} photos`).optional(),
    date: z.unknown().optional(),
});

// Answers "sent" as soon as the background run starts; the assistant logs the entry on its own and the
// chat shows in Chat History marked as a shortcut chat. `image` (one data URL) is still accepted.
router.post('/nutrition/entry', async (req, res): Promise<any> => {
    const { uuid } = res.locals.user;
    const { prompt, images = [], date } = parseWith(foodEntryBodySchema, req.body ?? {});
    const legacy = (req.body as { image?: unknown }).image;
    if (typeof legacy === 'string' && /^data:image\/[^;]+;base64,.+$/.test(legacy)) images.unshift(legacy);

    const selectedDate = await resolveEntryDate(uuid, date);
    const { runId, conversationId } = await startShortcutFood({ userUuid: uuid, prompt, images, selectedDate });

    return res.status(202).json({
        data: { status: 'sent', runId, conversationId },
        message: 'Sent. The assistant is logging this in the background; the chat is in Chat History.',
    });
});

export default router;
