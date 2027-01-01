import { Router, type Response } from 'express';
import { authenticateToken } from './auth';
import { User } from '../types';
import { parseBody, parseParams } from '../utils/validate';
import { applyPlan, undoPlan } from '../services/plans/apply';
import { deleteImpact } from '../services/plans/impact';
import { PlanError } from '../services/plans/errors';
import { applyPlanBodySchema, deleteImpactBodySchema, planParamsSchema } from '../shared/plans';

const router = Router();
router.use(authenticateToken);

// A failed operation is named by index and path; nothing was written.
function sendPlanError(res: Response, error: unknown): void {
    if (!(error instanceof PlanError)) throw error;
    const { status, index, path, detail, message } = error;
    res.status(status).json({ message, fieldErrors: { [path]: detail }, operation: { index, path, message: detail } });
}

router.post('/apply', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const body = parseBody(applyPlanBodySchema, req);
    try {
        res.status(200).json({ data: await applyPlan(uuid, body), message: 'Successfully applied the plan' });
    } catch (error) {
        sendPlanError(res, error);
    }
});

router.post('/delete-impact', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { entity, id } = parseBody(deleteImpactBodySchema, req);
    res.status(200).json({ data: await deleteImpact(uuid, entity, id), message: 'Successfully counted what a delete removes' });
});

router.post('/:planId/undo', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { planId } = parseParams(planParamsSchema, req);
    res.status(200).json({ data: await undoPlan(uuid, planId), message: 'Successfully undid the plan' });
});

export default router;
