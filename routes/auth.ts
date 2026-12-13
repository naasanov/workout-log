import { ResultSetHeader, RowDataPacket } from 'mysql2';
import { NextFunction, Router, Response, Request } from 'express';
import pool from '../database';
import handleSqlError from '../utils/handleSqlError';
import bcrpyt from 'bcrypt';
import jwt from 'jsonwebtoken';
import dotenv from 'dotenv';
import { User } from "../types";
import SqlError from '../utils/sqlErrors';
const { DUPLICATE_ERROR } = SqlError;
dotenv.config();
const router = Router();

// #312: machine-readable reasons let callers tell "no session" apart from "server broke"
type AuthFailureReason = 'no_cookie' | 'unknown_token' | 'expired' | 'invalid_signature' | 'server_error';

type ValidateRefreshTokenResult =
  | { ok: true; accessToken: string }
  | { ok: false; reason: AuthFailureReason; message: string };

// #312: kept in one place so the refresh cookie's attributes never drift between call sites
const REFRESH_TOKEN_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
function refreshCookieAttributes() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: "lax" as const,
    path: "/"
  };
}

function refreshCookieOptions() {
  return { ...refreshCookieAttributes(), maxAge: REFRESH_TOKEN_MAX_AGE_MS };
}

const validateRefreshToken = async (refreshToken: string, res: Response): Promise<ValidateRefreshTokenResult> => {
  if (!refreshToken) return { ok: false, reason: 'no_cookie', message: "Refresh token required" };

  let result: RowDataPacket;
  try {
    [[result]] = await pool.query<RowDataPacket[]>(`
      SELECT token, expires_at FROM tokens
      WHERE token = ?
    `, [refreshToken])
  } catch (error) {
    handleSqlError(error);
    return { ok: false, reason: 'server_error', message: "Internal Server Error" };
  }

  if (!result) {
    return { ok: false, reason: 'unknown_token', message: "Unauthorized refresh token" };
  }

  const expiresAt = new Date(result.expires_at);
  if (expiresAt < new Date()) {
    return { ok: false, reason: 'expired', message: "Refresh token expired" };
  }

  let user: User;
  try {
    user = await new Promise<User>((resolve, reject) => {
      jwt.verify(refreshToken, process.env.REFRESH_TOKEN_SECRET!, (err, decoded) => {
        if (err) return reject(err);
        else resolve(decoded as User);
      })
    })
  } catch {
    return { ok: false, reason: 'invalid_signature', message: "Forbidden refresh token. Did not pass verfication" };
  }

  // #312: extend a healthy session's window, throttled to at most one write per user per day
  const extensionThreshold = new Date(Date.now() + 6 * 24 * 60 * 60 * 1000);
  if (expiresAt < extensionThreshold) {
    try {
      await pool.query<ResultSetHeader>(`
        UPDATE tokens SET expires_at = DATE_ADD(NOW(), INTERVAL 7 DAY)
        WHERE token = ?
      `, [refreshToken])
      res.cookie("refreshToken", refreshToken, refreshCookieOptions());
    } catch (error) {
      // an extension failure shouldn't fail an otherwise-valid refresh
      handleSqlError(error);
    }
  }

  const { uuid } = user;
  const accessToken = generateAccessToken({ uuid });
  return { ok: true, accessToken };
}

router.get('/logged-in', async (req, res): Promise<any> => {
  const refreshToken: string = req.cookies?.refreshToken;
  const result = await validateRefreshToken(refreshToken, res);

  if (result.ok) {
    return res.status(200).json({
      message: "Refresh token validated. User is logged in",
      reason: 'ok',
      data: { signedIn: true }
    });
  }

  // #312: a server_error is not the same as a signed-out user, so it must not say signedIn: false
  if (result.reason === 'server_error') {
    return res.status(503).json({ message: result.message, reason: result.reason });
  }

  res.status(200).json({ message: result.message, reason: result.reason, data: { signedIn: false } });
})

router.post('/login', async (req, res): Promise<any> => {
  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(400).json({ message: "Request body must include email and password" });
  }

  // deletes any tokens that are already associated with the user
  try {
    await pool.query<ResultSetHeader>(`
        DELETE t FROM tokens t
        LEFT JOIN users u ON u.user_uuid = t.user_uuid
        WHERE u.email = ?
    `, [email])
  } catch (error) {
    return handleSqlError(error, res);
  }

  let data: RowDataPacket;
  try {
    [[data]] = await pool.query<RowDataPacket[]>(`
            SELECT BIN_TO_UUID(user_uuid) as uuid, password, email, time_zone, body_weight_unit, lift_unit
            FROM users
            WHERE users.email = ?
        `, [email])
    if (!data || !await bcrpyt.compare(password, data.password)) {
      return res.status(401).json({ message: "Unautorized" });
    }
  }
  catch (error) {
    return handleSqlError(error, res);
  }

  const accessToken = generateAccessToken({ uuid: data.uuid });
  const refreshToken = jwt.sign({ uuid: data.uuid }, process.env.REFRESH_TOKEN_SECRET!);
  try {
    await pool.query<ResultSetHeader>(`
            INSERT INTO tokens (user_uuid, token, expires_at)
            VALUES (UUID_TO_BIN(?), ?, DATE_ADD(NOW(), INTERVAL 7 DAY))
        `, [data.uuid, refreshToken])
  } catch (error) {
    return handleSqlError(error, res);
  }

  res.cookie("refreshToken", refreshToken, refreshCookieOptions())

  res.status(201).json({
    message: "Logged in successfully",
    data: {
      accessToken,
      refreshToken,
      user: {
        uuid: data.uuid,
        email: data.email,
        timeZone: data.time_zone ?? null,
        bodyWeightUnit: data.body_weight_unit,
        liftUnit: data.lift_unit
      }
    }
  })
})

router.post('/signup', async (req, res): Promise<any> => {
  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(400).json({ message: "Request body must include email and password" });
  }

  const hashedPassword = await bcrpyt.hash(password, 10);
  let data: RowDataPacket;
  try {
    await pool.query<ResultSetHeader>(`
      INSERT INTO users (email, password)
      VALUES (?, ?)
    `, [email, hashedPassword]);
    [[data]] = await pool.query<RowDataPacket[]>(`
      SELECT BIN_TO_UUID(user_uuid) as uuid, email FROM users
      WHERE email = ?
    `, [email])
  } catch (error) {
    return handleSqlError(error, res, {
      [DUPLICATE_ERROR]: [409, `User with email ${email} already exists`]
    })
  }

  const accessToken = generateAccessToken({ uuid: data.uuid });
  const refreshToken = jwt.sign({ uuid: data.uuid }, process.env.REFRESH_TOKEN_SECRET!);
  try {
    await pool.query<ResultSetHeader>(`
            INSERT INTO tokens (user_uuid, token, expires_at)
            VALUES (UUID_TO_BIN(?), ?, DATE_ADD(NOW(), INTERVAL 7 DAY))
        `, [data.uuid, refreshToken])
  } catch (error) {
    return handleSqlError(error, res);
  }

  res.cookie("refreshToken", refreshToken, refreshCookieOptions())

  res.status(201).json({
    message: "User successfully created",
    data: {
      accessToken,
      refreshToken,
      user: {
        uuid: data.uuid,
        email: data.email
      }
    }
  })
})

router.post('/token', async (req, res): Promise<any> => {
  const refreshToken: string = req.cookies?.refreshToken;
  const result = await validateRefreshToken(refreshToken, res);

  if (result.ok) {
    return res.status(201).json({
      message: "Successfully created access token",
      data: { accessToken: result.accessToken }
    });
  }

  // #312: a server_error is a 5xx, never the 401/403 used for genuine auth failures
  if (result.reason === 'server_error') {
    return res.status(503).json({ message: result.message, reason: result.reason });
  }

  const status = result.reason === 'invalid_signature' ? 403 : 401;
  res.status(status).json({ message: result.message, reason: result.reason });
})

router.delete('/logout', async (req, res): Promise<any> => {
  const refreshToken: string = req.cookies.refreshToken;
  if (!refreshToken) {
    return res.status(401).json({ message: "Refresh token required" });
  }

  let data: ResultSetHeader;
  try {
    [data] = await pool.query<ResultSetHeader>(`
      DELETE FROM tokens
      WHERE token = ?
    `, [refreshToken])
  } catch (error) {
    return handleSqlError(error, res);
  }

  if (data.affectedRows === 0) {
    return res.status(404).json({ message: "Refresh token not found" });
  }

  // #312: clearCookie only removes a cookie whose attributes match the ones it
  // was set with, so this shares refreshCookieOptions' attributes exactly.
  res.clearCookie('refreshToken', refreshCookieAttributes())

  res.status(200).json({ message: "Successfully logged out" });
})

function generateAccessToken(user: User): string {
  return jwt.sign(user, process.env.ACCESS_TOKEN_SECRET!, { expiresIn: '15m' });
}

export function authenticateToken(req: Request, res: Response, next: NextFunction): any {
  const authHeader = req.headers['authorization'];
  const token = authHeader?.split(' ')[1];
  if (token == null) {
    return res.status(401).json({ message: "Unauthorized: access token required" });
  }
  jwt.verify(token, process.env.ACCESS_TOKEN_SECRET!, (err, user) => {
    if (err) {
      return res.status(403).json({ message: "Forbidden access token" });
    }
    res.locals.user = user as User;
    next();
  })
}

export default router;