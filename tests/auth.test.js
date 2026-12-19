// Revocable database sessions (routes/auth.ts, services/auth/sessions.ts): hashed tokens,
// several devices at once, logout / logout-all / change-password, sliding expiry, rotation.
//
// Run with: DB_NAME=workout_log_test_auth node --test tests/auth.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const jwt = require('jsonwebtoken');
const db = require('../scripts/testDb');

const PASSWORD = 'Password1!';
const sha = (raw) => createHash('sha256').update(raw).digest('hex');

function sessionCookie(res) {
  const header = res.headers.getSetCookie().find((c) => c.startsWith('peak_session='));
  if (!header) return null;
  return { raw: header.split(';')[0].slice('peak_session='.length), header };
}

test('auth sessions', async (t) => {
  if (!(await db.isDbReachable())) {
    t.skip('No reachable database on 127.0.0.1:3307.');
    return;
  }

  await db.setupTestDb();
  const auth = db.requireTs('routes/auth.ts').default;
  const users = db.requireTs('routes/users.ts').default;
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/auth', auth);
  app.use('/api/users', users);
  app.use(db.requireTs('middleware/errorHandler.ts').errorHandler);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const pool = db.getPool();

  t.beforeEach(async () => {
    await db.resetDb();
  });
  t.after(async () => {
    await db.stopTestServer(server);
    await db.closePool();
  });

  const post = (path, { cookie, body } = {}) =>
    fetch(`${baseUrl}/api/auth${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body ?? {}),
    });
  const me = (cookie) => fetch(`${baseUrl}/api/users`, { headers: cookie ? { Cookie: cookie } : {} });
  const cookieOf = (raw) => `peak_session=${raw}`;

  async function signedUpUser() {
    const user = await db.createTestUser({ password: PASSWORD });
    return user;
  }
  async function login(user) {
    const res = await post('/login', { body: { email: user.email, password: user.password } });
    assert.equal(res.status, 201);
    return { res, ...sessionCookie(res) };
  }
  const sessionRow = async (raw) => (await pool.query('SELECT * FROM sessions WHERE token_hash = ?', [sha(raw)]))[0][0];

  await t.test('login stores only the hash, sets an httpOnly Lax cookie and never returns the token in the body', async () => {
    const user = await signedUpUser();
    const { res, raw, header } = await login(user);
    const bodyText = JSON.stringify(await res.json());
    assert.ok(!bodyText.includes(raw));
    assert.match(header, /HttpOnly/i);
    assert.match(header, /SameSite=Lax/i);
    assert.doesNotMatch(header, /;\s*Secure/i, 'localhost is not Secure');
    const [rows] = await pool.query('SELECT * FROM sessions WHERE token_hash = ?', [sha(raw)]);
    assert.equal(rows.length, 1);
    const all = JSON.stringify((await pool.query('SELECT * FROM sessions'))[0]);
    assert.ok(!all.includes(raw));
    assert.equal(rows[0].token_hash.length, 64);
    assert.equal((await me(cookieOf(raw))).status, 200);
  });

  await t.test('the cookie is Secure on a non-localhost host', async () => {
    const user = await signedUpUser();
    const payload = JSON.stringify({ email: user.email, password: user.password });
    const setCookie = await new Promise((resolve, reject) => {
      const req = require('node:http').request(
        `${baseUrl}/api/auth/login`,
        { method: 'POST', headers: { 'Content-Type': 'application/json', Host: 'peakhq.test' } },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.headers['set-cookie']));
        },
      );
      req.on('error', reject);
      req.end(payload);
    });
    const res = { headers: { getSetCookie: () => setCookie } };
    assert.match(sessionCookie(res).header, /;\s*Secure/i);
  });

  await t.test('wrong password is 401 and creates no session; bad body is 400 with fieldErrors', async () => {
    const user = await signedUpUser();
    const before = (await pool.query('SELECT COUNT(*) AS n FROM sessions'))[0][0].n;
    const res = await post('/login', { body: { email: user.email, password: 'nope' } });
    assert.equal(res.status, 401);
    assert.equal((await pool.query('SELECT COUNT(*) AS n FROM sessions'))[0][0].n, before);
    const bad = await post('/login', { body: { email: user.email } });
    assert.equal(bad.status, 400);
    assert.ok((await bad.json()).fieldErrors.password);
  });

  await t.test('a failed login attempt does not sign anyone out', async () => {
    const user = await signedUpUser();
    const a = await login(user);
    await post('/login', { body: { email: user.email, password: 'wrong' } });
    assert.equal((await me(cookieOf(a.raw))).status, 200);
  });

  await t.test('signup validates the password rules and creates the account without a session until the email is verified', async () => {
    const inviter = await db.createTestUser();
    const inviteCode = inviter.inviteCode;
    const weak = await post('/signup', { body: { email: 'new@example.com', password: 'weak', inviteCode } });
    assert.equal(weak.status, 400);
    assert.ok((await weak.json()).fieldErrors.password);
    const ok = await post('/signup', { body: { email: 'new@example.com', password: PASSWORD, inviteCode } });
    assert.equal(ok.status, 201);
    assert.equal(sessionCookie(ok), null);
    assert.equal((await ok.json()).code, 'email_unverified');
    const dup = await post('/signup', { body: { email: 'new@example.com', password: PASSWORD, inviteCode } });
    assert.equal(dup.status, 409);
  });

  await t.test('two devices stay signed in together and logout ends only one', async () => {
    const user = await signedUpUser();
    const phone = await login(user);
    const laptop = await login(user);
    assert.notEqual(phone.raw, laptop.raw);
    assert.equal((await me(cookieOf(phone.raw))).status, 200);
    assert.equal((await me(cookieOf(laptop.raw))).status, 200);

    const out = await post('/logout', { cookie: cookieOf(phone.raw) });
    assert.equal(out.status, 200);
    assert.match(out.headers.getSetCookie().join('\n'), /peak_session=;/);
    assert.equal((await me(cookieOf(phone.raw))).status, 401);
    assert.equal((await me(cookieOf(laptop.raw))).status, 200);
  });

  await t.test('logout-all ends every session of the user and none of another user', async () => {
    const user = await signedUpUser();
    const other = await signedUpUser();
    const a = await login(user);
    const b = await login(user);
    const o = await login(other);
    const res = await post('/logout-all', { cookie: cookieOf(a.raw) });
    assert.equal(res.status, 200);
    assert.equal((await me(cookieOf(a.raw))).status, 401);
    assert.equal((await me(cookieOf(b.raw))).status, 401);
    assert.equal((await me(cookieOf(o.raw))).status, 200);
    assert.equal((await post('/logout-all')).status, 401);
  });

  await t.test('change-password ends other sessions, keeps this one, and the new password works', async () => {
    const user = await signedUpUser();
    const here = await login(user);
    const elsewhere = await login(user);
    const res = await post('/change-password', {
      cookie: cookieOf(here.raw),
      body: { currentPassword: PASSWORD, newPassword: 'Another-pass2' },
    });
    assert.equal(res.status, 200);
    assert.equal((await me(cookieOf(here.raw))).status, 200);
    assert.equal((await me(cookieOf(elsewhere.raw))).status, 401);
    assert.equal((await post('/login', { body: { email: user.email, password: PASSWORD } })).status, 401);
    assert.equal((await post('/login', { body: { email: user.email, password: 'Another-pass2' } })).status, 201);
  });

  await t.test('change-password with a wrong current password is 400 with fieldErrors and ends nothing', async () => {
    const user = await signedUpUser();
    const here = await login(user);
    const elsewhere = await login(user);
    const res = await post('/change-password', {
      cookie: cookieOf(here.raw),
      body: { currentPassword: 'Wrong-pass1!', newPassword: 'Another-pass2' },
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.ok(body.message && body.fieldErrors.currentPassword);
    assert.equal((await me(cookieOf(elsewhere.raw))).status, 200);

    const weak = await post('/change-password', { cookie: cookieOf(here.raw), body: { currentPassword: PASSWORD, newPassword: 'short' } });
    assert.equal(weak.status, 400);
    assert.ok((await weak.json()).fieldErrors.newPassword);
  });

  await t.test('missing, garbage and idle-expired sessions are 401', async () => {
    const user = await signedUpUser();
    const { raw } = await login(user);
    assert.equal((await me()).status, 401);
    assert.equal((await me(cookieOf('garbage'))).status, 401);
    await pool.query('UPDATE sessions SET expires_at = DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE token_hash = ?', [sha(raw)]);
    assert.equal((await me(cookieOf(raw))).status, 401);
  });

  await t.test('using a session slides expires_at, at most once per hour', async () => {
    const user = await signedUpUser();
    const { raw } = await login(user);
    const before = await sessionRow(raw);

    // Used a minute ago: no write.
    await pool.query('UPDATE sessions SET last_used_at = DATE_SUB(NOW(), INTERVAL 1 MINUTE), expires_at = DATE_ADD(NOW(), INTERVAL 10 DAY) WHERE id = ?', [before.id]);
    const early = await sessionRow(raw);
    const res1 = await me(cookieOf(raw));
    assert.equal(res1.status, 200);
    assert.equal(sessionCookie(res1), null);
    const unchanged = await sessionRow(raw);
    assert.equal(unchanged.expires_at.getTime(), early.expires_at.getTime());
    assert.equal(unchanged.last_used_at.getTime(), early.last_used_at.getTime());

    // Used two hours ago: expiry pushed out to the full idle window and the cookie re-sent.
    await pool.query('UPDATE sessions SET last_used_at = DATE_SUB(NOW(), INTERVAL 2 HOUR) WHERE id = ?', [before.id]);
    const res2 = await me(cookieOf(raw));
    assert.equal(res2.status, 200);
    assert.equal(sessionCookie(res2).raw, raw);
    const [[days]] = await pool.query('SELECT TIMESTAMPDIFF(DAY, NOW(), expires_at) AS d FROM sessions WHERE id = ?', [before.id]);
    assert.ok(days.d >= 89, `expires in ${days.d} days`);
  });

  await t.test('the token rotates after 24 hours and the old one works for 5 minutes only', async () => {
    const user = await signedUpUser();
    const { raw } = await login(user);

    // Fresh token: no rotation.
    assert.equal(sessionCookie(await me(cookieOf(raw))), null);

    await pool.query('UPDATE sessions SET created_at = DATE_SUB(NOW(), INTERVAL 25 HOUR) WHERE token_hash = ?', [sha(raw)]);
    const rotated = await me(cookieOf(raw));
    assert.equal(rotated.status, 200);
    const next = sessionCookie(rotated).raw;
    assert.notEqual(next, raw);

    const row = await sessionRow(next);
    assert.equal(row.previous_token_hash, sha(raw));
    assert.ok(row.rotated_at);
    assert.equal(await sessionRow(raw), undefined, 'the old hash is no longer the primary token');

    // Parallel request still carrying the old token, and the new token, both work and neither rotates again.
    const old = await me(cookieOf(raw));
    assert.equal(old.status, 200);
    assert.equal(sessionCookie(old), null);
    assert.equal((await me(cookieOf(next))).status, 200);
    assert.equal(sessionCookie(await me(cookieOf(next))), null);

    await pool.query('UPDATE sessions SET rotated_at = DATE_SUB(NOW(), INTERVAL 6 MINUTE) WHERE token_hash = ?', [sha(next)]);
    assert.equal((await me(cookieOf(raw))).status, 401);
    assert.equal((await me(cookieOf(next))).status, 200);
  });

  await t.test('logging out with the pre-rotation token during the grace window ends the session', async () => {
    const user = await signedUpUser();
    const { raw } = await login(user);
    await pool.query('UPDATE sessions SET created_at = DATE_SUB(NOW(), INTERVAL 25 HOUR) WHERE token_hash = ?', [sha(raw)]);
    const next = sessionCookie(await me(cookieOf(raw))).raw;
    await post('/logout', { cookie: cookieOf(raw) });
    assert.equal((await me(cookieOf(next))).status, 401);
  });

  await t.test('a database error answers 503, not 401', async () => {
    const user = await signedUpUser();
    const { raw } = await login(user);
    await pool.query('RENAME TABLE sessions TO sessions_hidden');
    const originalError = console.error;
    console.error = () => {};
    try {
      const res = await me(cookieOf(raw));
      assert.equal(res.status, 503);
      assert.equal((await res.json()).reason, 'server_error');
      const check = await fetch(`${baseUrl}/api/auth/logged-in`, { headers: { Cookie: cookieOf(raw) } });
      assert.equal(check.status, 503);
    } finally {
      console.error = originalError;
      await pool.query('RENAME TABLE sessions_hidden TO sessions');
    }
    assert.equal((await me(cookieOf(raw))).status, 200);
  });

  await t.test('logged-in answers 200 either way and returns the user when signed in', async () => {
    const user = await signedUpUser();
    const out = await fetch(`${baseUrl}/api/auth/logged-in`);
    assert.equal(out.status, 200);
    assert.equal((await out.json()).data.signedIn, false);
    const { raw } = await login(user);
    const inn = await fetch(`${baseUrl}/api/auth/logged-in`, { headers: { Cookie: cookieOf(raw) } });
    const body = await inn.json();
    assert.equal(body.data.signedIn, true);
    assert.equal(body.data.user.email, user.email);
  });

  await t.test('a live pre-sessions refresh cookie is exchanged for a session once', async () => {
    const user = await signedUpUser();
    const legacy = jwt.sign({ uuid: user.uuid }, process.env.REFRESH_TOKEN_SECRET);
    await pool.query(
      'INSERT INTO tokens (user_uuid, token, expires_at) VALUES (UUID_TO_BIN(?), ?, DATE_ADD(NOW(), INTERVAL 3 DAY))',
      [user.uuid, legacy],
    );
    const res = await me(`refreshToken=${legacy}`);
    assert.equal(res.status, 200);
    const minted = sessionCookie(res);
    assert.ok(minted);
    assert.match(res.headers.getSetCookie().join('\n'), /refreshToken=;/);
    assert.equal((await me(cookieOf(minted.raw))).status, 200);

    // Expired, forged and unknown refresh cookies are not exchanged.
    await pool.query('UPDATE tokens SET expires_at = DATE_SUB(NOW(), INTERVAL 1 DAY)');
    assert.equal((await me(`refreshToken=${legacy}`)).status, 401);
    const forged = jwt.sign({ uuid: user.uuid }, 'wrong-secret');
    assert.equal((await me(`refreshToken=${forged}`)).status, 401);
  });

  await t.test('a user agent label is stored for a future device list', async () => {
    const user = await signedUpUser();
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1',
      },
      body: JSON.stringify({ email: user.email, password: user.password }),
    });
    assert.equal((await sessionRow(sessionCookie(res).raw)).user_agent, 'iPhone, Safari');
  });
});
