import type { NextFunction, Request, Response } from 'express';
import { sessionFromRequest } from '../services/auth/sessions';

// Sets res.locals.user = { uuid } and res.locals.sessionId from the session cookie.
// Missing, unknown or expired sessions answer 401; a database failure answers 503 so a
// server hiccup is never mistaken for a sign-out.
export async function authenticateSession(req: Request, res: Response, next: NextFunction): Promise<void> {
  let session;
  try {
    session = await sessionFromRequest(req, res);
  } catch (error) {
    console.error('[auth] session lookup failed', error);
    res.status(503).json({ message: 'Service temporarily unavailable', reason: 'server_error' });
    return;
  }
  if (!session) {
    res.status(401).json({ message: 'Unauthorized: sign in required', reason: 'no_session' });
    return;
  }
  res.locals.user = { uuid: session.uuid };
  res.locals.sessionId = session.id;
  next();
}
