import { Router } from "express";
import { ResultSetHeader, RowDataPacket } from "mysql2";
import pool from '../database';
import handleSqlError from '../utils/handleSqlError';
import { authenticateToken } from "./auth";
import { User } from "../types";
import { tabPreferencesSchema } from "../schemas/tabPreferences";
import { getTabPreferences, putTabPreferences } from "../services/tabPreferences";
import { agentInstructionsSchema } from "../shared/agentInstructions";
import { z } from "zod";
import bcrypt from "bcrypt";
import { parseBody, ValidationError } from "../utils/validate";
import { assignMissingInviteCode, formatInviteCode } from "../services/auth/inviteCodes";
import { clearSessionCookie } from "../services/auth/sessions";
import { hasFreshReauth } from "../services/auth/google";
import { buildExport, deleteAccount } from "../services/auth/accountData";
import { isValidTimeZone } from "../services/time/userToday";
import { getUnitSettings, updateUnitSettings, weightUnitSchema } from "../services/units";
import { getAgentInstructions, setAgentInstructions } from "../services/users/agentInstructions";
import { bioSchema, getBio, putBio } from "../services/nutrition/bio";

const router = Router();
router.use(authenticateToken);

// #110: customizable tabs — ordered list of enabled top-level tabs (element[0] is
// the user's homepage). Missing row → [] → client shows the new-account empty state.
router.get('/tab-preferences', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    try {
        const data = await getTabPreferences(uuid);
        return res.status(200).json({ data, message: "Successfully retrieved tab preferences" });
    } catch (error) {
        return handleSqlError(error, res);
    }
});

router.put('/tab-preferences', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const parsed = tabPreferencesSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ message: parsed.error.issues[0]?.message ?? 'Invalid request body' });
    }
    try {
        const data = await putTabPreferences(uuid, parsed.data.enabledTabs);
        return res.status(200).json({ data, message: "Tab preferences saved" });
    } catch (error) {
        return handleSqlError(error, res);
    }
});

// #382: per-user free-text instructions folded into the agent's system
// prompt (see services/agent/prompt/userInstructions.ts).
router.get('/agent-instructions', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    let instructions: string | null;
    try {
        instructions = await getAgentInstructions(uuid);
    } catch (error) {
        return handleSqlError(error, res);
    }
    return res.status(200).json({
        data: { instructions },
        message: "Successfully retrieved agent instructions",
    });
});

router.put('/agent-instructions', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const parsed = agentInstructionsSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ message: parsed.error.issues[0]?.message ?? 'Invalid request body' });
    }
    // A blank or whitespace-only value is stored as NULL, meaning no instructions are set.
    let instructions: string | null;
    try {
        instructions = await setAgentInstructions(uuid, parsed.data.instructions);
    } catch (error) {
        return handleSqlError(error, res);
    }
    return res.status(200).json({
        data: { instructions },
        message: "Agent instructions saved",
    });
});

const timeZoneSchema = z.object({
    timeZone: z.string().refine(isValidTimeZone, 'must be a valid IANA time zone such as America/New_York'),
});

// Reference example of the validation convention (utils/validate.ts): the
// handler throws on bad input and the central error middleware answers 400.
router.put('/time-zone', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { timeZone } = parseBody(timeZoneSchema, req);
    try {
        await pool.query<ResultSetHeader>(
            'UPDATE users SET time_zone = ? WHERE user_uuid = UUID_TO_BIN(?);',
            [timeZone, uuid],
        );
    } catch (error) {
        return handleSqlError(error, res);
    }
    return res.status(200).json({ data: { timeZone }, message: "Time zone saved" });
});

const unitsSchema = z.object({
    bodyWeightUnit: weightUnitSchema.optional(),
    liftUnit: weightUnitSchema.optional(),
}).strict().refine(v => v.bodyWeightUnit !== undefined || v.liftUnit !== undefined, 'provide bodyWeightUnit, liftUnit or both');

// Display units only: stored weights stay in pounds and app routes exchange
// pounds, so changing a unit never rewrites data.
router.put('/units', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const changes = parseBody(unitsSchema, req);
    try {
        const data = await updateUnitSettings(uuid, changes);
        return res.status(200).json({ data, message: "Units saved" });
    } catch (error) {
        return handleSqlError(error, res);
    }
});

router.get('/bio', async (_req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    try {
        const data = await getBio(uuid);
        return res.status(200).json({ data, message: "Successfully retrieved bio" });
    } catch (error) {
        return handleSqlError(error, res);
    }
});

// Merge semantics. Weight is read only here: changing it logs a weigh-in through /api/body-weight.
router.put('/bio', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const changes = parseBody(bioSchema, req);
    try {
        const data = await putBio(uuid, changes);
        return res.status(200).json({ data, message: "Bio saved" });
    } catch (error) {
        return handleSqlError(error, res);
    }
});

// First-run setup: shown until the user finishes or skips through it once, on any device.
router.get('/setup', async (_req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    try {
        const [[row]] = await pool.query<RowDataPacket[]>(
            'SELECT setup_done_at IS NOT NULL AS done FROM users WHERE user_uuid = UUID_TO_BIN(?);',
            [uuid],
        );
        return res.status(200).json({ data: { done: Boolean(row?.done) }, message: "Successfully retrieved setup state" });
    } catch (error) {
        return handleSqlError(error, res);
    }
});

router.post('/setup/done', async (_req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    try {
        await pool.query<ResultSetHeader>(
            'UPDATE users SET setup_done_at = COALESCE(setup_done_at, NOW()) WHERE user_uuid = UUID_TO_BIN(?);',
            [uuid],
        );
        return res.status(200).json({ data: { done: true }, message: "Setup marked as done" });
    } catch (error) {
        return handleSqlError(error, res);
    }
});

const whatsNewSchema = z.object({
    last_seen: z.iso.date('must be a YYYY-MM-DD date'),
});

async function readWhatsNewSeen(uuid: string): Promise<string | null> {
    const [[row]] = await pool.query<RowDataPacket[]>(
        "SELECT DATE_FORMAT(whats_new_seen_at, '%Y-%m-%d') AS lastSeen FROM users WHERE user_uuid = UUID_TO_BIN(?);",
        [uuid],
    );
    return row?.lastSeen ?? null;
}

// The date of the newest What's New entry the user has seen, shared by all their devices.
router.get('/whats-new', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    try {
        const data = { last_seen: await readWhatsNewSeen(uuid) };
        return res.status(200).json({ data, message: "Successfully retrieved What's New state" });
    } catch (error) {
        return handleSqlError(error, res);
    }
});

router.put('/whats-new', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { last_seen } = parseBody(whatsNewSchema, req);
    try {
        await pool.query<ResultSetHeader>(
            `UPDATE users SET whats_new_seen_at = GREATEST(COALESCE(whats_new_seen_at, ?), ?)
             WHERE user_uuid = UUID_TO_BIN(?);`,
            [last_seen, last_seen, uuid],
        );
        const data = { last_seen: await readWhatsNewSeen(uuid) };
        return res.status(200).json({ data, message: "What's New marked as seen" });
    } catch (error) {
        return handleSqlError(error, res);
    }
});

const deleteAccountSchema = z.object({
    confirm: z.string().trim().toLowerCase().refine(v => v === 'delete', 'Type "delete" to confirm'),
    password: z.string().optional(),
});

// Immediate, irreversible erase of everything the user owns.
router.delete('/me', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const { password } = parseBody(deleteAccountSchema, req);
    try {
        const [[row]] = await pool.query<RowDataPacket[]>(
            'SELECT password FROM users WHERE user_uuid = UUID_TO_BIN(?);',
            [uuid],
        );
        if (row && !row.password) {
            // Google-only account: a Google re-confirm on this session within the last few minutes stands in for the password.
            if (!(await hasFreshReauth(res.locals.sessionId))) {
                return res.status(403).json({ message: 'Confirm with Google to delete your account', reauth: 'google' });
            }
        } else if (!password || !row || !(await bcrypt.compare(password, row.password))) {
            const message = password ? 'Password is incorrect' : 'Password is required';
            throw new ValidationError(message, { password: message });
        }
        await deleteAccount(uuid);
    } catch (error) {
        if (error instanceof ValidationError) throw error;
        return handleSqlError(error, res);
    }
    clearSessionCookie(req, res);
    return res.status(200).json({ message: "Account deleted" });
});

// Everything the user owns as one JSON download.
router.get('/me/export', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    let data;
    try {
        data = await buildExport(uuid);
    } catch (error) {
        return handleSqlError(error, res);
    }
    res.setHeader('Content-Disposition', `attachment; filename="peak-export-${data.exportedAt.slice(0, 10)}.json"`);
    return res.status(200).json(data);
});

// Read
router.get('/', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;

    let data: RowDataPacket;
    try {
        [[data]] = await pool.query<RowDataPacket[]>(`
            SELECT BIN_TO_UUID(user_uuid) AS uuid, email, time_zone AS timeZone,
                   body_weight_unit AS bodyWeightUnit, lift_unit AS liftUnit, invite_code AS inviteCode
            FROM users
            WHERE user_uuid = UUID_TO_BIN(?);
        `, [uuid])
    } catch (error) {
        return handleSqlError(error, res)
    }
    if (data && !data.inviteCode) data.inviteCode = await assignMissingInviteCode(uuid);
    if (data?.inviteCode) data.inviteCode = formatInviteCode(data.inviteCode);

    if (!data) {
        return res.status(404).json({ message: `No user found with uuid ${uuid}` });
    }

    res.status(200).json({
        data,
        message: `Successfully retrieved user with uuid ${uuid}`
    })
})

export default router;
