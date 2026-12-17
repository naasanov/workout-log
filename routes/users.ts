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
    let data: RowDataPacket;
    try {
        [[data]] = await pool.query<RowDataPacket[]>(`
            SELECT agent_instructions
            FROM users
            WHERE user_uuid = UUID_TO_BIN(?);
        `, [uuid]);
    } catch (error) {
        return handleSqlError(error, res);
    }
    return res.status(200).json({
        data: { instructions: data?.agent_instructions ?? null },
        message: "Successfully retrieved agent instructions",
    });
});

router.put('/agent-instructions', async (req, res): Promise<any> => {
    const { uuid }: User = res.locals.user;
    const parsed = agentInstructionsSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ message: parsed.error.issues[0]?.message ?? 'Invalid request body' });
    }
    // A trimmed-empty value (blank or whitespace-only) is stored as NULL,
    // meaning no instructions are set, rather than an empty string.
    const instructions = parsed.data.instructions.length > 0 ? parsed.data.instructions : null;
    try {
        await pool.query<ResultSetHeader>(`
            UPDATE users
            SET agent_instructions = ?
            WHERE user_uuid = UUID_TO_BIN(?);
        `, [instructions, uuid]);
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
