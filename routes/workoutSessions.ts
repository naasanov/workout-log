import { Router } from 'express';
import { authenticateToken } from './auth';
import { User } from '../types';
import { parseBody, parseParams, parseQuery } from '../utils/validate';
import * as sessions from '../services/workouts/sessions';
import * as sets from '../services/workouts/sets';
import { getWorkoutSummary } from '../services/workouts/summary';
import { searchExercises } from '../services/workouts/exerciseSearch';
import { NotFoundError } from '../services/workouts/errors';
import {
    addExerciseBodySchema, createSetBodySchema, exerciseOrderBodySchema, exerciseParamsSchema, exerciseSearchQuerySchema,
    finishWorkoutBodySchema, listWorkoutsQuerySchema, pastWorkoutBodySchema, patchWorkoutBodySchema, startWorkoutBodySchema,
    workoutParamsSchema,
} from '../schemas/workoutSessions';

const router = Router();
router.use(authenticateToken);

// Workouts, their exercise cards and sets belong to one user; another user's id answers 404 like a
// missing one. Fixed paths come before /:workoutId so they are not read as ids.

router.get('/', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { before, limit } = parseQuery(listWorkoutsQuerySchema, req);
    const data = await sessions.listWorkouts(uuid, { before, limit });
    res.status(200).json({ data, message: 'Successfully retrieved workouts' });
});

router.get('/active', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    res.status(200).json({ data: await sessions.getActiveWorkout(uuid), message: 'Successfully retrieved the active workout' });
});

router.get('/summary', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    res.status(200).json({ data: await getWorkoutSummary(uuid), message: 'Successfully retrieved the workout summary' });
});

router.get('/exercise-search', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { q, split_id } = parseQuery(exerciseSearchQuerySchema, req);
    res.status(200).json({ data: await searchExercises(uuid, q, split_id), message: 'Successfully searched exercises' });
});

// 409 with the running workout's id when one is already running
router.post('/start', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const body = parseBody(startWorkoutBodySchema, req);
    try {
        const data = await sessions.startWorkout(uuid, body);
        res.status(201).json({ data, message: 'Successfully started workout' });
    } catch (error) {
        if (error instanceof sessions.RunningWorkoutError) {
            return res.status(409).json({ message: error.message, workout_id: error.workoutId });
        }
        throw error;
    }
});

router.post('/past', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const body = parseBody(pastWorkoutBodySchema, req);
    res.status(201).json({ data: await sessions.logPastWorkout(uuid, body), message: 'Successfully logged past workout' });
});

router.get('/:workoutId', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { workoutId } = parseParams(workoutParamsSchema, req);
    const data = await sessions.getWorkout(uuid, workoutId);
    if (!data) throw new NotFoundError(`Workout with id ${workoutId} not found`);
    res.status(200).json({ data, message: `Successfully retrieved workout with id ${workoutId}` });
});

router.post('/:workoutId/finish', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { workoutId } = parseParams(workoutParamsSchema, req);
    const { ended_at } = parseBody(finishWorkoutBodySchema, req);
    const data = await sessions.finishWorkout(uuid, workoutId, ended_at);
    res.status(200).json({ data, message: `Successfully finished workout with id ${workoutId}` });
});

router.patch('/:workoutId', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { workoutId } = parseParams(workoutParamsSchema, req);
    const patch = parseBody(patchWorkoutBodySchema, req);
    const data = await sessions.updateWorkout(uuid, workoutId, patch);
    res.status(200).json({ data, message: `Successfully updated workout with id ${workoutId}` });
});

// Soft delete; the response says how many sets and PRs went with it
router.delete('/:workoutId', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { workoutId } = parseParams(workoutParamsSchema, req);
    const data = await sessions.deleteWorkout(uuid, workoutId);
    res.status(200).json({ data, message: `Successfully deleted workout with id ${workoutId}` });
});

router.post('/:workoutId/restore', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { workoutId } = parseParams(workoutParamsSchema, req);
    const data = await sessions.restoreWorkout(uuid, workoutId);
    res.status(200).json({ data, message: `Successfully restored workout with id ${workoutId}` });
});

// Exercise cards

router.post('/:workoutId/exercises', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { workoutId } = parseParams(workoutParamsSchema, req);
    const { variation_id } = parseBody(addExerciseBodySchema, req);
    const data = await sessions.addExercise(uuid, workoutId, variation_id);
    res.status(201).json({ data, message: 'Successfully added exercise to workout' });
});

// PUT the full order of the workout's exercise cards
router.put('/:workoutId/exercises/order', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { workoutId } = parseParams(workoutParamsSchema, req);
    const { workout_exercise_ids } = parseBody(exerciseOrderBodySchema, req);
    await sessions.reorderExercises(uuid, workoutId, workout_exercise_ids);
    res.status(200).json({ data: { workout_exercise_ids }, message: 'Successfully reordered exercises' });
});

router.delete('/:workoutId/exercises/:exerciseId', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { workoutId, exerciseId } = parseParams(exerciseParamsSchema, req);
    const data = await sessions.removeExercise(uuid, workoutId, exerciseId);
    res.status(200).json({ data, message: `Successfully removed exercise with id ${exerciseId}` });
});

router.post('/:workoutId/exercises/:exerciseId/restore', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { workoutId, exerciseId } = parseParams(exerciseParamsSchema, req);
    const data = await sessions.restoreExercise(uuid, workoutId, exerciseId);
    res.status(200).json({ data, message: `Successfully restored exercise with id ${exerciseId}` });
});

// Sets. Weights follow the user's lift unit.
router.post('/:workoutId/exercises/:exerciseId/sets', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { workoutId, exerciseId } = parseParams(exerciseParamsSchema, req);
    const body = parseBody(createSetBodySchema, req);
    const data = await sets.addSet(uuid, workoutId, exerciseId, body);
    res.status(201).json({ data, message: 'Successfully logged set' });
});

export default router;
