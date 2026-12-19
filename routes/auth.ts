import { ResultSetHeader, RowDataPacket } from 'mysql2';
import { Router } from 'express';
import type { Request, Response } from 'express';
import bcrypt from 'bcrypt';
import pool from '../database';
import handleSqlError from '../utils/handleSqlError';
import SqlError from '../utils/sqlErrors';
import { parseBody, parseQuery, ValidationError } from '../utils/validate';
import { authenticateSession } from '../middleware/authenticate';
import { changePasswordBodySchema, emailOnlyBodySchema, googleCompleteBodySchema, googleNativeBodySchema, googleStartQuerySchema, loginBodySchema, resetPasswordBodySchema, signupBodySchema } from '../schemas/auth';
import { external } from '../services/external';
import { requestOrigin } from '../utils/publicBaseUrl';
import { consumeEmailToken, issueEmailToken, sendEmailInBackground } from '../services/auth/emailTokens';
import { passwordResetEmail, verificationEmail } from '../services/auth/emailCopy';
import * as google from '../services/auth/google';
import { assignMissingInviteCode, findInviterUuid, formatInviteCode, regenerateInviteCode, withFreshInviteCode } from '../services/auth/inviteCodes';
import {
  SESSION_COOKIE,
  clearSessionCookie,
  endAllSessions,
  endOtherSessions,
  endSessionByToken,
  readBearer,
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

  let user: (UserRow & { password: string | null; verified?: number }) | undefined;
  let token: string | null = null;
  try {
    [[user]] = await pool.query<(UserRow & { password: string | null; verified?: number })[]>(
      `SELECT BIN_TO_UUID(user_uuid) AS uuid, password, email, time_zone, body_weight_unit, lift_unit, invite_code,
              email_verified_at IS NOT NULL AS verified,
              password IS NOT NULL AS has_password, google_sub IS NOT NULL AS has_google
       FROM users WHERE email = ?`,
      [email],
    );
    // A Google-only account has no password hash: same answer as a wrong password.
    if (!user || !user.password || !(await bcrypt.compare(password, user.password))) {
      return res.status(401).json({ message: 'Incorrect email or password' });
    }
    // Only reached with the right password, so naming the account here leaks nothing.
    if (!user.verified) {
      await sendVerificationEmail(req, user.uuid, user.email);
      return unverifiedResponse(res, user.email);
    }
    if (!user.invite_code) user.invite_code = await assignMissingInviteCode(user.uuid);
    token = await startSession(req, res, user.uuid);
  } catch (error) {
    return handleSqlError(error, res);
  }

  res.status(201).json({ message: 'Logged in successfully', data: { user: publicUser(user), ...(token ? { token } : {}) } });
});

function unverifiedResponse(res: Response, email: string) {
  return res.status(403).json({
    message: 'Confirm your email address to sign in. We sent you a link.',
    code: 'email_unverified',
    data: { email },
  });
}

/** Emails a fresh verification link unless one went out in the last minute. */
async function sendVerificationEmail(req: Request, uuid: string, email: string): Promise<void> {
  const token = await issueEmailToken(uuid, 'verify');
  if (!token) return;
  const url = `${requestOrigin(req)}/api/auth/verify-email?token=${encodeURIComponent(token)}`;
  sendEmailInBackground({ to: email, ...verificationEmail(url) });
}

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
    await sendVerificationEmail(req, user.uuid, user.email);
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

  // No session until the emailed link is clicked.
  res.status(201).json({
    message: 'Check your email to confirm your address',
    code: 'email_unverified',
    data: { verificationRequired: true, email: user!.email },
  });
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

// Ends only the session this request carries (bearer token first, else cookie). Idempotent, so a dead token can still sign out.
router.post('/logout', async (req, res): Promise<any> => {
  const raw = readBearer(req) ?? readCookie(req, SESSION_COOKIE);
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

// ---- Email verification and password reset ----

const RESEND_MESSAGE = 'If that account needs confirming, we sent a new link.';
const FORGOT_MESSAGE = 'If an account uses that email, we sent a reset link.';

// Always 200 so it cannot be used to find out which emails have accounts; a minute's cooldown per account.
router.post('/verify-email/resend', async (req, res): Promise<any> => {
  const { email } = parseBody(emailOnlyBodySchema, req);
  try {
    const [[row]] = await pool.query<RowDataPacket[]>(
      'SELECT BIN_TO_UUID(user_uuid) AS uuid, email FROM users WHERE email = ? AND email_verified_at IS NULL AND password IS NOT NULL',
      [email],
    );
    if (row) await sendVerificationEmail(req, row.uuid, row.email);
  } catch (error) {
    console.error('[auth] verification resend failed', error);
  }
  return res.status(200).json({ message: RESEND_MESSAGE });
});

// The emailed link. Success verifies the address and signs this browser in; every outcome redirects into the client.
router.get('/verify-email', async (req, res): Promise<any> => {
  const token = typeof req.query.token === 'string' ? req.query.token : '';
  try {
    const result = token ? await consumeEmailToken(token, 'verify') : { status: 'invalid' as const };
    if (result.status === 'ok') {
      await pool.query(
        'UPDATE users SET email_verified_at = COALESCE(email_verified_at, NOW()) WHERE user_uuid = UUID_TO_BIN(?)',
        [result.uuid],
      );
      await startSession(req, res, result.uuid);
      return res.redirect(google.frontendPath('/?email_verified=1'));
    }
    // A repeat click (or a mail scanner that opened the link first) on an already confirmed address.
    if (result.status === 'used') return res.redirect(google.frontendPath('/sign-in?email_verified=1'));
    return res.redirect(google.frontendPath(`/sign-in?verify_error=${result.status}`));
  } catch (error) {
    console.error('[auth] email verification failed', error);
    return res.redirect(google.frontendPath('/sign-in?verify_error=invalid'));
  }
});

// Always 200. Accounts without a password (Google-only) get a link too: following it sets a password.
router.post('/forgot-password', async (req, res): Promise<any> => {
  const { email } = parseBody(emailOnlyBodySchema, req);
  try {
    const [[row]] = await pool.query<RowDataPacket[]>(
      'SELECT BIN_TO_UUID(user_uuid) AS uuid, email FROM users WHERE email = ?',
      [email],
    );
    if (row) {
      const token = await issueEmailToken(row.uuid, 'reset');
      if (token) {
        const base = process.env.FRONTEND_URL ? process.env.FRONTEND_URL.replace(/\/+$/, '') : requestOrigin(req);
        sendEmailInBackground({ to: row.email, ...passwordResetEmail(`${base}/reset-password?token=${encodeURIComponent(token)}`) });
      }
    }
  } catch (error) {
    console.error('[auth] forgot password failed', error);
  }
  return res.status(200).json({ message: FORGOT_MESSAGE });
});

// Sets the password, confirms the address, and ends every session of the account (this device included).
router.post('/reset-password', async (req, res): Promise<any> => {
  const { token, newPassword } = parseBody(resetPasswordBodySchema, req);
  try {
    const result = await consumeEmailToken(token, 'reset');
    if (result.status !== 'ok') {
      const expired = result.status === 'expired';
      return res.status(400).json({
        message: expired ? 'This reset link has expired. Request a new one.' : 'This reset link is invalid or was already used. Request a new one.',
        code: expired ? 'token_expired' : 'token_invalid',
      });
    }
    await pool.query(
      'UPDATE users SET password = ?, email_verified_at = COALESCE(email_verified_at, NOW()) WHERE user_uuid = UUID_TO_BIN(?)',
      [await bcrypt.hash(newPassword, 10), result.uuid],
    );
    await pool.query("DELETE FROM email_tokens WHERE user_uuid = UUID_TO_BIN(?) AND kind = 'verify'", [result.uuid]);
    await endAllSessions(result.uuid);
  } catch (error) {
    return handleSqlError(error, res);
  }
  clearSessionCookie(req, res);
  return res.status(200).json({ message: 'Password updated. Sign in with your new password.' });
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

    const session = oauth.intent === 'reauth' ? await sessionFromRequest(req, res) : null;
    const outcome = await google.completeIdentity(identity, { intent: oauth.intent, invite: oauth.invite, session });
    if (outcome.kind === 'failed') return fail('failed');
    if (outcome.kind === 'reauthenticated') return res.redirect(google.frontendPath('/?google=reauthenticated'));
    if (outcome.kind === 'invite_required') {
      await google.storePendingSignup(req, res, identity);
      return res.redirect(google.frontendPath('/sign-up?google=pending'));
    }
    if (outcome.kind === 'invite_invalid') {
      await google.storePendingSignup(req, res, identity);
      return res.redirect(google.frontendPath('/sign-up?google=pending&google_error=invite_invalid'));
    }
    await startSession(req, res, outcome.uuid);
    return res.redirect(google.frontendPath('/'));
  } catch (error) {
    console.error('[auth] google callback failed', error);
    return fail('failed');
  }
});

// Native Google sign-in: the phone sends the ID token from the Google SDK. Stateless, so an
// invite_required answer is retried with the same idToken plus `invite`.
router.post('/google/native', async (req, res): Promise<any> => {
  const { idToken, intent, invite } = parseBody(googleNativeBodySchema, req);
  const audiences = google.nativeAudiences();
  if (!audiences.length) return res.status(503).json({ message: 'Sign in with Google is not available' });

  try {
    const identity = await external().google.verifyIdToken({ idToken, audiences });
    if (!identity) return res.status(401).json({ message: 'Google sign-in failed. Try again.', code: 'failed' });
    if (!identity.emailVerified) {
      return res.status(403).json({ message: 'Your Google email address is not verified', code: 'unverified' });
    }

    const session = intent === 'reauth' ? await sessionFromRequest(req, res) : null;
    if (intent === 'reauth' && !session) {
      return res.status(401).json({ message: 'Unauthorized: sign in required', reason: 'no_session' });
    }
    const outcome = await google.completeIdentity(identity, { intent, invite: invite || null, session });
    switch (outcome.kind) {
      case 'failed':
        return res.status(403).json({ message: 'Google sign-in failed. Try again.', code: 'failed' });
      case 'reauthenticated':
        return res.status(200).json({ message: 'Confirmed with Google' });
      case 'invite_required':
        return res.status(403).json({ message: 'An invite code is required to sign up', code: 'invite_required' });
      case 'invite_invalid':
        return res.status(400).json({ message: INVALID_INVITE, code: 'invite_invalid', fieldErrors: { invite: INVALID_INVITE } });
    }
    const user = await loadUser(outcome.uuid);
    const token = await startSession(req, res, outcome.uuid);
    return res.status(outcome.created ? 201 : 200).json({
      message: outcome.created ? 'User successfully created' : 'Logged in successfully',
      data: { user: publicUser(user!), ...(token ? { token } : {}) },
    });
  } catch (error) {
    return handleSqlError(error, res);
  }
});

// Finishes a Google sign-up that arrived without a valid invite code.
router.post('/google/complete', async (req, res): Promise<any> => {
  const { inviteCode } = parseBody(googleCompleteBodySchema, req);
  let user: UserRow | undefined;
  let token: string | null = null;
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
    token = await startSession(req, res, uuid);
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    return handleSqlError(error, res);
  }
  res.status(201).json({ message: 'User successfully created', data: { user: publicUser(user!), ...(token ? { token } : {}) } });
});

export default router;
