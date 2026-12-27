import { Router } from 'express';
import { authenticateToken } from './auth';
import { User } from '../types';
import { parseBody, parseParams } from '../utils/validate';
import * as sets from '../services/workouts/sets';
import { patchSetBodySchema, setParamsSchema } from '../schemas/workoutSessions';

const router = Router();
router.use(authenticateToken);

// A set is owned through its workout; another user's set answers 404 like a missing one.

router.patch('/:setId', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { setId } = parseParams(setParamsSchema, req);
    const body = parseBody(patchSetBodySchema, req);
    res.status(200).json({ data: await sets.updateSet(uuid, setId, body), message: `Successfully updated set with id ${setId}` });
});

router.delete('/:setId', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { setId } = parseParams(setParamsSchema, req);
    res.status(200).json({ data: await sets.deleteSet(uuid, setId), message: `Successfully deleted set with id ${setId}` });
});

router.post('/:setId/restore', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { setId } = parseParams(setParamsSchema, req);
    res.status(200).json({ data: await sets.restoreSet(uuid, setId), message: `Successfully restored set with id ${setId}` });
});

export default router;
