import { Router } from 'express';
import { authenticateToken } from './auth';
import { User } from '../types';
import { parseBody, parseParams } from '../utils/validate';
import * as points from '../services/workouts/points';
import { historyParamsSchema, patchPointBodySchema } from '../schemas/workoutSessions';

const router = Router();
router.use(authenticateToken);

// A history point is owned through its variation (manual point) or its workout (set); another user's
// point answers 404 like a missing one. A point from a workout is that workout's set.

router.patch('/:historyId', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { historyId } = parseParams(historyParamsSchema, req);
    const body = parseBody(patchPointBodySchema, req);
    res.status(200).json({ data: await points.updatePoint(uuid, historyId, body), message: `Successfully updated history point with id ${historyId}` });
});

router.delete('/:historyId', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { historyId } = parseParams(historyParamsSchema, req);
    res.status(200).json({ data: await points.deletePoint(uuid, historyId), message: `Successfully deleted history point with id ${historyId}` });
});

router.post('/:historyId/restore', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { historyId } = parseParams(historyParamsSchema, req);
    res.status(200).json({ data: await points.restorePoint(uuid, historyId), message: `Successfully restored history point with id ${historyId}` });
});

export default router;
