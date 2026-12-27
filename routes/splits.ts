import { Router } from 'express';
import { authenticateToken } from './auth';
import { User } from '../types';
import { parseBody, parseParams } from '../utils/validate';
import * as splits from '../services/workouts/splits';
import { NotFoundError } from '../services/workouts/errors';
import {
    createSplitBodySchema, presetBodySchema, renameSplitBodySchema, splitOrderBodySchema, splitParamsSchema,
} from '../schemas/workoutSessions';

const router = Router();
router.use(authenticateToken);

// Splits belong to one user; another user's split answers 404 like a missing one.

router.get('/', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    res.status(200).json({ data: await splits.listSplits(uuid), message: 'Successfully retrieved splits' });
});

router.post('/', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { label } = parseBody(createSplitBodySchema, req);
    res.status(201).json({ data: await splits.createSplit(uuid, label), message: 'Successfully created split' });
});

// Adds every day of a preset at the end of the list
router.post('/presets', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { preset } = parseBody(presetBodySchema, req);
    res.status(201).json({ data: await splits.addPresetSplits(uuid, preset), message: `Successfully added the ${preset} splits` });
});

// PUT the full order of the user's splits
router.put('/order', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { split_ids } = parseBody(splitOrderBodySchema, req);
    if (!await splits.reorderSplits(uuid, split_ids)) throw new NotFoundError('One or more splits not found');
    res.status(200).json({ data: { split_ids }, message: 'Successfully reordered splits' });
});

router.patch('/:splitId', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { splitId } = parseParams(splitParamsSchema, req);
    const { label } = parseBody(renameSplitBodySchema, req);
    const data = await splits.renameSplit(uuid, splitId, label);
    if (!data) throw new NotFoundError(`Split with id ${splitId} not found`);
    res.status(200).json({ data, message: `Successfully renamed split with id ${splitId}` });
});

// Soft delete; past workouts keep their split label
router.delete('/:splitId', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { splitId } = parseParams(splitParamsSchema, req);
    if (!await splits.deleteSplit(uuid, splitId)) throw new NotFoundError(`Split with id ${splitId} not found`);
    res.status(200).json({ data: { id: splitId }, message: `Successfully deleted split with id ${splitId}` });
});

router.post('/:splitId/restore', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { splitId } = parseParams(splitParamsSchema, req);
    const data = await splits.restoreSplit(uuid, splitId);
    if (!data) throw new NotFoundError(`No deleted split with id ${splitId}`);
    res.status(200).json({ data, message: `Successfully restored split with id ${splitId}` });
});

export default router;
