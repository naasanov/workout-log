import { ResultSetHeader, RowDataPacket } from 'mysql2';
import { Router } from 'express';
import bcrypt from 'bcrypt';
import pool from '../database';
import handleSqlError from '../utils/handleSqlError';
import SqlError from '../utils/sqlErrors';
import { parseBody, ValidationError } from '../utils/validate';
import { authenticateSession } from '../middleware/authenticate';
import { changePasswordBodySchema, loginBodySchema, signupBodySchema } from '../schemas/auth';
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
};

function publicUser(row: UserRow) {
  return {
    uuid: row.uuid,
    email: row.email,
    timeZone: row.time_zone ?? null,
    bodyWeightUnit: row.body_weight_unit,
    liftUnit: row.lift_unit,
  };
}

async function loadUser(uuid: string): Promise<UserRow | undefined> {
  const [[row]] = await pool.query<UserRow[]>(
    `SELECT BIN_TO_UUID(user_uuid) AS uuid, email, time_zone, body_weight_unit, lift_unit
     FROM users WHERE user_uuid = UUID_TO_BIN(?)`,
    [uuid],
  );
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

  let user: (UserRow & { password: string }) | undefined;
  try {
    [[user]] = await pool.query<(UserRow & { password: string })[]>(
      `SELECT BIN_TO_UUID(user_uuid) AS uuid, password, email, time_zone, body_weight_unit, lift_unit
       FROM users WHERE email = ?`,
      [email],
    );
    if (!user || !(await bcrypt.compare(password, user.password))) {
      return res.status(401).json({ message: 'Incorrect email or password' });
    }
    await startSession(req, res, user.uuid);
  } catch (error) {
    return handleSqlError(error, res);
  }

  res.status(201).json({ message: 'Logged in successfully', data: { user: publicUser(user) } });
});

router.post('/signup', async (req, res): Promise<any> => {
  const { email, password } = parseBody(signupBodySchema, req);

  const hashedPassword = await bcrypt.hash(password, 10);
  let user: UserRow | undefined;
  try {
    await pool.query<ResultSetHeader>('INSERT INTO users (email, password) VALUES (?, ?)', [email, hashedPassword]);
    const [[row]] = await pool.query<UserRow[]>(
      'SELECT BIN_TO_UUID(user_uuid) AS uuid, email FROM users WHERE email = ?',
      [email],
    );
    user = row;
    await startSession(req, res, user.uuid);
  } catch (error) {
    return handleSqlError(error, res, {
      [DUPLICATE_ERROR]: [409, `User with email ${email} already exists`],
    });
  }

  res.status(201).json({ message: 'User successfully created', data: { user: { uuid: user.uuid, email: user.email } } });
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

export default router;
