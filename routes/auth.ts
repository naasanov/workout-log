import { ResultSetHeader, RowDataPacket } from 'mysql2';
import { Router } from 'express';
import type { Request } from 'express';
import bcrypt from 'bcrypt';
import pool from '../database';
import handleSqlError from '../utils/handleSqlError';
import SqlError from '../utils/sqlErrors';
import { parseBody, parseQuery, ValidationError } from '../utils/validate';
import { authenticateSession } from '../middleware/authenticate';
import { changePasswordBodySchema, googleCompleteBodySchema, googleStartQuerySchema, loginBodySchema, signupBodySchema } from '../schemas/auth';
import { external } from '../services/external';
import { requestOrigin } from '../utils/publicBaseUrl';
import * as google from '../services/auth/google';
import { assignMissingInviteCode, findInviterUuid, formatInviteCode, regenerateInviteCode, withFreshInviteCode } from '../services/auth/inviteCodes';
import {
  SESSION_COOKIE,
  clearSessionCookie,
  endAllSessions,
  endOtherSessions,
  endSessionByToken,
  readCookie,
  sessionFromRequest,
  startSession,
} from '../services/auth/sessions';

const { DUPLICATE_ERROR } = SqlError;
const router = Router();

/** Route guard for every authenticated router. Kept under its old name for the existing routes. */
export const authenticateToken = authenticateSession;

type UserRow = RowDataPacket & {
  uuid: string;
  email: string;
  time_zone?: string | null;
  body_weight_unit?: string;
  lift_unit?: string;
  invite_code?: string;
  has_password?: number;
  has_google?: number;
};

function publicUser(row: UserRow) {
  return {
    uuid: row.uuid,
    email: row.email,
    timeZone: row.time_zone ?? null,
    bodyWeightUnit: row.body_weight_unit,
    liftUnit: row.lift_unit,
    inviteCode: row.invite_code ? formatInviteCode(row.invite_code) : null,
    hasPassword: Boolean(row.has_password),
    hasGoogle: Boolean(row.has_google),
  };
}

async function loadUser(uuid: string): Promise<UserRow | undefined> {
  const [[row]] = await pool.query<UserRow[]>(
    `SELECT BIN_TO_UUID(user_uuid) AS uuid, email, time_zone, body_weight_unit, lift_unit, invite_code,
            password IS NOT NULL AS has_password, google_sub IS NOT NULL AS has_google
     FROM users WHERE user_uuid = UUID_TO_BIN(?)`,
    [uuid],
  );
  if (row && !row.invite_code) row.invite_code = await assignMissingInviteCode(uuid);
  return row;
}

// Answers 200 either way so a signed-out visitor is not an error; only a server failure is a 5xx.
router.get('/logged-in', async (req, res): Promise<any> => {
  let session;
  try {
    session = await sessionFromRequest(req, res);
  } catch (error) {
    console.error('[auth] session lookup failed', error);
    return res.status(503).json({ message: 'Service temporarily unavailable', reason: 'server_error' });
  }
  if (!session) return res.status(200).json({ message: 'Not signed in', data: { signedIn: false } });
  try {
    const user = await loadUser(session.uuid);
    if (!user) return res.status(200).json({ message: 'Not signed in', data: { signedIn: false } });
    return res.status(200).json({ message: 'Signed in', data: { signedIn: true, user: publicUser(user) } });
  } catch (error) {
    return handleSqlError(error, res, { fallback: [503, 'Service temporarily unavailable'] });
  }
});

router.post('/login', async (req, res): Promise<any> => {
  const { email, password } = parseBody(loginBodySchema, req);

  let user: (UserRow & { password: string | null }) | undefined;
  try {
    [[user]] = await pool.query<(UserRow & { password: string | null })[]>(
      `SELECT BIN_TO_UUID(user_uuid) AS uuid, password, email, time_zone, body_weight_unit, lift_unit, invite_code,
              password IS NOT NULL AS has_password, google_sub IS NOT NULL AS has_google
       FROM users WHERE email = ?`,
      [email],
    );
    // A Google-only account has no password hash: same answer as a wrong password.
    if (!user || !user.password || !(await bcrypt.compare(password, user.password))) {
      return res.status(401).json({ message: 'Incorrect email or password' });
    }
    if (!user.invite_code) user.invite_code = await assignMissingInviteCode(user.uuid);
    await startSession(req, res, user.uuid);
  } catch (error) {
    return handleSqlError(error, res);
  }

  res.status(201).json({ message: 'Logged in successfully', data: { user: publicUser(user) } });
});

const INVALID_INVITE = "That invite code isn't valid";

router.post('/signup', async (req, res): Promise<any> => {
  const { email, password, inviteCode } = parseBody(signupBodySchema, req);

  let user: UserRow | undefined;
  try {
    const inviterUuid = await findInviterUuid(inviteCode);
    if (!inviterUuid) throw new ValidationError(INVALID_INVITE, { inviteCode: INVALID_INVITE });

    const hashedPassword = await bcrypt.hash(password, 10);
    await withFreshInviteCode((code) => pool.query<ResultSetHeader>(
      'INSERT INTO users (email, password, invite_code, invited_by) VALUES (?, ?, ?, UUID_TO_BIN(?))',
      [email, hashedPassword, code, inviterUuid],
    ));
    const [[row]] = await pool.query<UserRow[]>(
      `SELECT BIN_TO_UUID(user_uuid) AS uuid, email, time_zone, body_weight_unit, lift_unit, invite_code,
              password IS NOT NULL AS has_password, google_sub IS NOT NULL AS has_google
       FROM users WHERE email = ?`,
      [email],
    );
    user = row;
    await startSession(req, res, user.uuid);
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    // The inviter deleted their account between the lookup and the insert.
    if ((error as { code?: string })?.code === 'ER_NO_REFERENCED_ROW_2') {
      throw new ValidationError(INVALID_INVITE, { inviteCode: INVALID_INVITE });
    }
    return handleSqlError(error, res, {
      [DUPLICATE_ERROR]: [409, `User with email ${email} already exists`],
    });
  }

  res.status(201).json({ message: 'User successfully created', data: { user: publicUser(user) } });
});

// Issues a new code and kills the old one; signing up with the old code fails from then on.
router.post('/invite-code/regenerate', authenticateSession, async (req, res): Promise<any> => {
  try {
    const inviteCode = await regenerateInviteCode(res.locals.user.uuid);
    return res.status(200).json({ message: 'Invite code regenerated', data: { inviteCode } });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

// Ends only the session whose cookie this request carries. Idempotent, so a dead cookie can still sign out.
router.post('/logout', async (req, res): Promise<any> => {
  const raw = readCookie(req, SESSION_COOKIE);
  try {
    if (raw) await endSessionByToken(raw);
  } catch (error) {
    return handleSqlError(error, res);
  }
  clearSessionCookie(req, res);
  res.status(200).json({ message: 'Successfully logged out' });
});

router.post('/logout-all', authenticateSession, async (req, res): Promise<any> => {
  try {
    await endAllSessions(res.locals.user.uuid);
  } catch (error) {
    return handleSqlError(error, res);
  }
  clearSessionCookie(req, res);
  res.status(200).json({ message: 'Signed out everywhere' });
});

// Ends every other session and keeps this one.
// Password reset by email (forgot password) lands here later: it must end ALL sessions, this one included.
router.post('/change-password', authenticateSession, async (req, res): Promise<any> => {
  const { currentPassword, newPassword } = parseBody(changePasswordBodySchema, req);
  const { uuid } = res.locals.user;

  try {
    const [[row]] = await pool.query<RowDataPacket[]>(
      'SELECT password FROM users WHERE user_uuid = UUID_TO_BIN(?)',
      [uuid],
    );
    if (row && !row.password) {
      throw new ValidationError('This account signs in with Google and has no password to change', {
        currentPassword: 'This account signs in with Google and has no password to change',
      });
    }
    if (!row || !(await bcrypt.compare(currentPassword, row.password))) {
      throw new ValidationError('Current password is incorrect', { currentPassword: 'Current password is incorrect' });
    }
    if (await bcrypt.compare(newPassword, row.password)) {
      throw new ValidationError('New password must be different', { newPassword: 'New password must be different from the current one' });
    }
    await pool.query('UPDATE users SET password = ? WHERE user_uuid = UUID_TO_BIN(?)', [await bcrypt.hash(newPassword, 10), uuid]);
    await endOtherSessions(uuid, res.locals.sessionId);
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    return handleSqlError(error, res);
  }

  res.status(200).json({ message: 'Password changed' });
});

router.get('/me', authenticateSession, async (req, res): Promise<any> => {
  try {
    const user = await loadUser(res.locals.user.uuid);
    if (!user) return res.status(401).json({ message: 'Unauthorized: sign in required', reason: 'no_session' });
    return res.status(200).json({ message: 'Signed in', data: { user: publicUser(user) } });
  } catch (error) {
    return handleSqlError(error, res, { fallback: [503, 'Service temporarily unavailable'] });
  }
});

// ---- Sign in with Google ----

const REAUTH_REQUIRED = 'Sign in with Google again to confirm it is you';

function googleRedirectUri(req: Request): string {
  return `${requestOrigin(req)}/api/auth/google/callback`;
}

router.get('/google/start', async (req, res): Promise<any> => {
  const { intent, invite } = parseQuery(googleStartQuerySchema, req);
  if (!google.googleConfigured()) return res.status(503).json({ message: 'Sign in with Google is not available' });

  if (intent === 'reauth') {
    let session;
    try {
      session = await sessionFromRequest(req, res);
    } catch (error) {
      return handleSqlError(error, res, { fallback: [503, 'Service temporarily unavailable'] });
    }
    if (!session) return res.status(401).json({ message: 'Unauthorized: sign in required', reason: 'no_session' });
  }

  const oauth = google.newOauthState(intent, invite || null);
  const cookie = google.encodeOauthState(oauth);
  if (!cookie) return res.status(503).json({ message: 'Sign in with Google is not available' });
  google.setOauthCookie(req, res, cookie);
  return res.redirect(external().google.authorizationUrl({
    state: oauth.state,
    codeChallenge: google.pkceChallenge(oauth.verifier),
    redirectUri: googleRedirectUri(req),
    prompt: 'select_account',
  }));
});

router.get('/google/callback', async (req, res): Promise<any> => {
  const oauth = google.decodeOauthState(readCookie(req, google.OAUTH_COOKIE));
  google.clearOauthCookie(req, res);
  const fail = (code: google.GoogleErrorCode) =>
    res.redirect(google.failureRedirect(code, oauth?.intent === 'reauth' ? '/' : '/sign-in'));

  if (req.query.error) return fail(req.query.error === 'access_denied' ? 'denied' : 'failed');
  const { code, state } = req.query;
  if (!oauth || typeof state !== 'string' || state !== oauth.state) return fail('state');
  if (typeof code !== 'string' || !code) return fail('failed');
  if (!google.googleConfigured()) return fail('failed');

  try {
    const identity = await external().google.exchangeCode({
      code,
      codeVerifier: oauth.verifier,
      redirectUri: googleRedirectUri(req),
    });
    if (!identity) return fail('failed');
    if (!identity.emailVerified) return fail('unverified');

    if (oauth.intent === 'reauth') {
      const session = await sessionFromRequest(req, res);
      if (!session) return fail('failed');
      const [[row]] = await pool.query<RowDataPacket[]>(
        'SELECT google_sub FROM users WHERE user_uuid = UUID_TO_BIN(?)',
        [session.uuid],
      );
      if (!row?.google_sub || row.google_sub !== identity.sub) return fail('failed');
      await google.markReauthenticated(session.id);
      return res.redirect(google.frontendPath('/?google=reauthenticated'));
    }

    let uuid: string | undefined = (await google.findUserByGoogleSub(identity.sub))?.uuid;
    if (!uuid) {
      const byEmail = await google.findUserByEmail(identity.email);
      if (byEmail) {
        if (byEmail.google_sub && byEmail.google_sub !== identity.sub) return fail('failed');
        await google.linkGoogleToUser(byEmail, identity.sub);
        uuid = byEmail.uuid;
      }
    }
    if (!uuid) {
      if (oauth.invite) {
        try {
          uuid = await google.createGoogleUser(identity, oauth.invite);
        } catch (error) {
          if (!(error instanceof google.InvalidInviteError)) throw error;
          await google.storePendingSignup(req, res, identity);
          return res.redirect(google.frontendPath('/sign-up?google=pending&google_error=invite_invalid'));
        }
      } else {
        await google.storePendingSignup(req, res, identity);
        return res.redirect(google.frontendPath('/sign-up?google=pending'));
      }
    }
    await startSession(req, res, uuid);
    return res.redirect(google.frontendPath('/'));
  } catch (error) {
    console.error('[auth] google callback failed', error);
    return fail('failed');
  }
});

// Finishes a Google sign-up that arrived without a valid invite code.
router.post('/google/complete', async (req, res): Promise<any> => {
  const { inviteCode } = parseBody(googleCompleteBodySchema, req);
  let user: UserRow | undefined;
  try {
    const pending = await google.readPendingSignup(req);
    if (!pending) {
      google.clearPendingCookie(req, res);
      throw new ValidationError('Your Google sign-up expired. Start again.', {});
    }
    let uuid: string;
    try {
      uuid = await google.createGoogleUser(pending, inviteCode);
    } catch (error) {
      if (error instanceof google.InvalidInviteError) throw new ValidationError(INVALID_INVITE, { inviteCode: INVALID_INVITE });
      if ((error as { code?: string })?.code === 'ER_DUP_ENTRY') {
        return res.status(409).json({ message: 'An account with this email already exists. Sign in instead.' });
      }
      throw error;
    }
    await google.deletePendingSignup(pending.tokenHash);
    google.clearPendingCookie(req, res);
    user = await loadUser(uuid);
    await startSession(req, res, uuid);
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    return handleSqlError(error, res);
  }
  res.status(201).json({ message: 'User successfully created', data: { user: publicUser(user!) } });
});

export default router;
