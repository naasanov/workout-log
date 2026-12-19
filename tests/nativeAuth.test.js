// Native app auth (task 2.7): bearer sessions, the X-Peak-Client opt-in and native Google sign-in.
//
// Run with: env -u JAWSDB_URL DB_NAME=workout_log_test_auth27 pnpm run test:file tests/nativeAuth.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const db = require('../scripts/testDb');

const sha = (raw) => crypto.createHash('sha256').update(raw).digest('hex');
const WEB_CLIENT_ID = 'web-client.apps.googleusercontent.com';
const IOS_CLIENT_ID = 'ios-client.apps.googleusercontent.com';
const NATIVE = { 'X-Peak-Client': 'native' };

test('native app auth', async (t) => {
  if (!(await db.isDbReachable())) {
    t.skip('No reachable database on 127.0.0.1:3307.');
    return;
  }
  db.applyTestEnv();
  delete process.env.JAWSDB_URL;
  process.env.PEAK_FAKE_EXTERNALS = '1';
  process.env.GOOGLE_CLIENT_ID = WEB_CLIENT_ID;
  process.env.PEAK_GOOGLE_NATIVE_CLIENT_IDS = ` ${IOS_CLIENT_ID} , android-client.apps.googleusercontent.com`;
  delete process.env.PEAK_FAKE_GOOGLE_IDENTITY;

  await db.setupTestDb();
  const fakes = db.requireTs('services/external/fakes/index.ts');
  const { readTokeninfoClaims } = db.requireTs('services/external/real.ts');
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/auth', db.requireTs('routes/auth.ts').default);
  app.use('/api/users', db.requireTs('routes/users.ts').default);
  app.use('/api/v1', db.requireTs('routes/apiV1.ts').default);
  app.use(db.requireTs('middleware/errorHandler.ts').errorHandler);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const pool = db.getPool();

  t.beforeEach(async () => {
    await db.resetDb();
    fakes.resetFakeGoogle();
  });
  t.after(async () => {
    fakes.resetFakeGoogle();
    await db.stopTestServer(server);
    await db.closePool();
  });

  const send = (method, path, { body, headers = {} } = {}) =>
    fetch(`${baseUrl}/api${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const bearer = (raw) => ({ Authorization: `Bearer ${raw}` });
  const sessionCount = async (uuid) =>
    (await pool.query('SELECT COUNT(*) AS n FROM sessions WHERE user_uuid = UUID_TO_BIN(?)', [uuid]))[0][0].n;
  const setCookies = (res) => res.headers.getSetCookie();

  await t.test('bearer authenticates a normal route and a bad bearer is 401', async () => {
    const user = await db.createTestUser();
    const ok = await send('GET', '/auth/me', { headers: bearer(user.token) });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).data.user.uuid, user.uuid);
    assert.deepEqual(setCookies(ok), []);
    assert.equal((await send('GET', '/auth/me', { headers: bearer('nope') })).status, 401);
    assert.equal((await send('GET', '/auth/me', { headers: { Authorization: `Basic ${user.token}` } })).status, 401);
  });

  await t.test('the bearer header wins over the cookie and a bad bearer does not fall back to it', async () => {
    const a = await db.createTestUser();
    const b = await db.createTestUser();
    const res = await send('GET', '/auth/me', { headers: { ...bearer(b.token), ...a.authHeader() } });
    assert.equal((await res.json()).data.user.uuid, b.uuid);
    const bad = await send('GET', '/auth/me', { headers: { ...bearer('nope'), ...a.authHeader() } });
    assert.equal(bad.status, 401);
    assert.deepEqual(setCookies(bad), []);
  });

  await t.test('revoked and expired bearer sessions are 401', async () => {
    const user = await db.createTestUser();
    await pool.query('UPDATE sessions SET expires_at = DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE token_hash = ?', [sha(user.token)]);
    assert.equal((await send('GET', '/auth/me', { headers: bearer(user.token) })).status, 401);

    const other = await db.createTestUser();
    await pool.query('DELETE FROM sessions WHERE token_hash = ?', [sha(other.token)]);
    assert.equal((await send('GET', '/auth/me', { headers: bearer(other.token) })).status, 401);
  });

  await t.test('rotation delivers the new token in a header, sets no cookie, and the old token keeps working in grace', async () => {
    const user = await db.createTestUser();
    await pool.query('UPDATE sessions SET created_at = DATE_SUB(NOW(), INTERVAL 25 HOUR) WHERE token_hash = ?', [sha(user.token)]);
    const res = await send('GET', '/auth/me', { headers: bearer(user.token) });
    assert.equal(res.status, 200);
    const next = res.headers.get('x-peak-session-token');
    assert.ok(next && next !== user.token);
    assert.deepEqual(setCookies(res), []);

    assert.equal((await send('GET', '/auth/me', { headers: bearer(next) })).status, 200);
    assert.equal((await send('GET', '/auth/me', { headers: bearer(user.token) })).status, 200, 'old token inside grace');
    await pool.query('UPDATE sessions SET rotated_at = DATE_SUB(NOW(), INTERVAL 6 MINUTE) WHERE token_hash = ?', [sha(next)]);
    assert.equal((await send('GET', '/auth/me', { headers: bearer(user.token) })).status, 401, 'old token after grace');
    const current = await send('GET', '/auth/me', { headers: bearer(next) });
    assert.equal(current.status, 200);
    assert.equal(current.headers.get('x-peak-session-token'), null);
  });

  await t.test('the cookie path is unchanged: rotation sets the cookie and no header', async () => {
    const user = await db.createTestUser();
    await pool.query('UPDATE sessions SET created_at = DATE_SUB(NOW(), INTERVAL 25 HOUR) WHERE token_hash = ?', [sha(user.token)]);
    const res = await send('GET', '/auth/me', { headers: user.authHeader() });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-peak-session-token'), null);
    assert.ok(setCookies(res).some((c) => c.startsWith('peak_session=')));
  });

  await t.test('API keys still work on /api/v1 and session tokens are not accepted there', async () => {
    const user = await db.createTestUser();
    const rawKey = 'pk_test_native_auth_key';
    await pool.query(
      'INSERT INTO api_keys (user_uuid, key_hash) VALUES (UUID_TO_BIN(?), ?)',
      [user.uuid, sha(rawKey)],
    );
    const withKey = await send('GET', '/v1/movements', { headers: { 'X-API-Key': rawKey } });
    assert.notEqual(withKey.status, 401);
    const withSession = await send('GET', '/v1/movements', { headers: bearer(user.token) });
    assert.equal(withSession.status, 401);
    const withCookie = await send('GET', '/v1/movements', { headers: user.authHeader() });
    assert.equal(withCookie.status, 401);
    const keyAsBearer = await send('GET', '/auth/me', { headers: bearer(rawKey) });
    assert.equal(keyAsBearer.status, 401);
  });

  await t.test('login with the native opt-in returns the token and no cookie; web gets no token', async () => {
    const user = await db.createTestUser({ password: 'Password1!' });
    const web = await send('POST', '/auth/login', { body: { email: user.email, password: 'Password1!' } });
    assert.equal(web.status, 201);
    assert.equal((await web.json()).data.token, undefined);
    assert.ok(setCookies(web).some((c) => c.startsWith('peak_session=')));

    const native = await send('POST', '/auth/login', { body: { email: user.email, password: 'Password1!' }, headers: NATIVE });
    assert.equal(native.status, 201);
    const body = await native.json();
    assert.deepEqual(setCookies(native), []);
    assert.ok(body.data.token);
    const me = await send('GET', '/auth/me', { headers: bearer(body.data.token) });
    assert.equal(me.status, 200);
    const [[row]] = await pool.query('SELECT COUNT(*) AS n FROM sessions WHERE token_hash = ?', [sha(body.data.token)]);
    assert.equal(row.n, 1, 'only the hash is stored');
  });

  await t.test('logout with a bearer ends that session; logout-all ends every session', async () => {
    const user = await db.createTestUser({ password: 'Password1!' });
    const login = await (await send('POST', '/auth/login', { body: { email: user.email, password: 'Password1!' }, headers: NATIVE })).json();
    const token = login.data.token;
    assert.equal(await sessionCount(user.uuid), 2);
    assert.equal((await send('POST', '/auth/logout', { headers: bearer(token) })).status, 200);
    assert.equal(await sessionCount(user.uuid), 1);
    assert.equal((await send('GET', '/auth/me', { headers: bearer(token) })).status, 401);

    const again = await (await send('POST', '/auth/login', { body: { email: user.email, password: 'Password1!' }, headers: NATIVE })).json();
    assert.equal((await send('POST', '/auth/logout-all', { headers: bearer(again.data.token) })).status, 200);
    assert.equal(await sessionCount(user.uuid), 0);
  });

  await t.test('password change keeps the current bearer session and ends the others', async () => {
    const user = await db.createTestUser({ password: 'Password1!' });
    const login = await (await send('POST', '/auth/login', { body: { email: user.email, password: 'Password1!' }, headers: NATIVE })).json();
    const res = await send('POST', '/auth/change-password', {
      headers: bearer(login.data.token),
      body: { currentPassword: 'Password1!', newPassword: 'Another2Pass!' },
    });
    assert.equal(res.status, 200);
    assert.equal(await sessionCount(user.uuid), 1);
    assert.equal((await send('GET', '/auth/me', { headers: bearer(login.data.token) })).status, 200);
    assert.equal((await send('GET', '/auth/me', { headers: user.authHeader() })).status, 401);
  });

  await t.test('signup never returns a token (email confirmation first)', async () => {
    const inviter = await db.createTestUser();
    const res = await send('POST', '/auth/signup', {
      headers: NATIVE,
      body: { email: 'new-native@example.com', password: 'Password1!', inviteCode: inviter.inviteCode },
    });
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.data.token, undefined);
    assert.deepEqual(setCookies(res), []);
  });

  // ---- Native Google ----

  const google = (body, headers = NATIVE) => send('POST', '/auth/google/native', { body, headers });
  const TOKEN = fakes.FAKE_NATIVE_ID_TOKEN;
  const ident = (extra = {}) => ({ sub: 'sub-1', email: 'g@example.com', emailVerified: true, name: 'G', ...extra });

  await t.test('google native: an already linked user signs in and gets a token, no cookie', async () => {
    const user = await db.createTestUser({ email: 'g@example.com' });
    await pool.query('UPDATE users SET google_sub = ? WHERE email = ?', ['sub-1', 'g@example.com']);
    fakes.setFakeGoogleIdentity(ident());
    const res = await google({ idToken: TOKEN, intent: 'signin' });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.data.user.uuid, user.uuid);
    assert.deepEqual(setCookies(res), []);
    assert.equal((await send('GET', '/auth/me', { headers: bearer(body.data.token) })).status, 200);
  });

  await t.test('google native: web request (no opt-in) gets a cookie and no token in the body', async () => {
    await db.createTestUser({ email: 'g@example.com' });
    fakes.setFakeGoogleIdentity(ident());
    const res = await google({ idToken: TOKEN }, {});
    assert.equal(res.status, 200);
    assert.equal((await res.json()).data.token, undefined);
    assert.ok(setCookies(res).some((c) => c.startsWith('peak_session=')));
  });

  await t.test('google native: links by verified email and claims an unconfirmed email signup', async () => {
    const user = await db.createTestUser({ email: 'g@example.com' });
    fakes.setFakeGoogleIdentity(ident());
    const res = await google({ idToken: TOKEN });
    assert.equal(res.status, 200);
    const [[row]] = await pool.query('SELECT google_sub FROM users WHERE user_uuid = UUID_TO_BIN(?)', [user.uuid]);
    assert.equal(row.google_sub, 'sub-1');

    const pending = await db.createTestUser({ email: 'p@example.com', verified: false });
    fakes.setFakeGoogleIdentity(ident({ sub: 'sub-2', email: 'p@example.com' }));
    assert.equal((await google({ idToken: TOKEN })).status, 200);
    const [[claimed]] = await pool.query(
      'SELECT password, email_verified_at, google_sub FROM users WHERE user_uuid = UUID_TO_BIN(?)', [pending.uuid]);
    assert.equal(claimed.password, null);
    assert.ok(claimed.email_verified_at);
    assert.equal(claimed.google_sub, 'sub-2');
    assert.equal(await sessionCount(pending.uuid), 1, 'old sessions revoked, only the new one');
  });

  await t.test('google native: an email linked to a different Google account is refused', async () => {
    await db.createTestUser({ email: 'g@example.com' });
    await pool.query('UPDATE users SET google_sub = ? WHERE email = ?', ['other', 'g@example.com']);
    fakes.setFakeGoogleIdentity(ident());
    const res = await google({ idToken: TOKEN });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, 'failed');
  });

  await t.test('google native: a new user needs an invite, then the same token with an invite creates them', async () => {
    fakes.setFakeGoogleIdentity(ident({ email: 'new@example.com', sub: 'new-sub' }));
    const none = await google({ idToken: TOKEN, intent: 'signup' });
    assert.equal(none.status, 403);
    assert.equal((await none.json()).code, 'invite_required');
    assert.equal((await pool.query('SELECT COUNT(*) AS n FROM users'))[0][0].n, 0);

    const bad = await google({ idToken: TOKEN, intent: 'signup', invite: 'ZZZZZZZZ' });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).code, 'invite_invalid');

    const inviter = await db.createTestUser();
    const ok = await google({ idToken: TOKEN, intent: 'signup', invite: inviter.inviteCode });
    assert.equal(ok.status, 201);
    const body = await ok.json();
    assert.equal(body.data.user.email, 'new@example.com');
    assert.ok(body.data.token);
    assert.deepEqual(setCookies(ok), []);
    const [[row]] = await pool.query('SELECT password, email_verified_at, google_sub FROM users WHERE email = ?', ['new@example.com']);
    assert.equal(row.password, null);
    assert.ok(row.email_verified_at);
    assert.equal(row.google_sub, 'new-sub');
  });

  await t.test('google native: unverified email, wrong audience and unknown tokens are rejected', async () => {
    fakes.setFakeGoogleNativeToken('unverified', ident({ emailVerified: false }));
    const unverified = await google({ idToken: 'unverified' });
    assert.equal(unverified.status, 403);
    assert.equal((await unverified.json()).code, 'unverified');

    fakes.setFakeGoogleNativeToken('wrong-aud', ident(), 'someone-elses-client');
    assert.equal((await google({ idToken: 'wrong-aud' })).status, 401);
    assert.equal((await google({ idToken: 'garbage' })).status, 401);

    fakes.setFakeGoogleNativeToken('ios', ident({ email: 'ios@example.com' }), IOS_CLIENT_ID);
    const inviter = await db.createTestUser();
    assert.equal((await google({ idToken: 'ios', invite: inviter.inviteCode })).status, 201);
    fakes.setFakeGoogleNativeToken('web', ident({ email: 'web@example.com', sub: 'w' }), WEB_CLIENT_ID);
    assert.equal((await google({ idToken: 'web', invite: inviter.inviteCode })).status, 201);
  });

  await t.test('google native: 503 when no client ids are configured; body is validated', async () => {
    const saved = [process.env.GOOGLE_CLIENT_ID, process.env.PEAK_GOOGLE_NATIVE_CLIENT_IDS];
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.PEAK_GOOGLE_NATIVE_CLIENT_IDS;
    try {
      assert.equal((await google({ idToken: TOKEN })).status, 503);
    } finally {
      [process.env.GOOGLE_CLIENT_ID, process.env.PEAK_GOOGLE_NATIVE_CLIENT_IDS] = saved;
    }
    const res = await google({});
    assert.equal(res.status, 400);
    assert.ok((await res.json()).fieldErrors.idToken);
  });

  await t.test('google native reauth: needs a session, must match the linked account, then allows deleting a Google-only account', async () => {
    const user = await db.createTestUser({ email: 'g@example.com' });
    await pool.query('UPDATE users SET google_sub = ?, password = NULL WHERE email = ?', ['sub-1', 'g@example.com']);
    fakes.setFakeGoogleIdentity(ident());

    assert.equal((await google({ idToken: TOKEN, intent: 'reauth' })).status, 401, 'no session');

    const del = () => send('DELETE', '/users/me', { headers: bearer(user.token), body: { confirm: 'delete' } });
    const blocked = await del();
    assert.equal(blocked.status, 403);
    assert.equal((await blocked.json()).reauth, 'google');

    fakes.setFakeGoogleIdentity(ident({ sub: 'someone-else' }));
    const mismatch = await google({ idToken: TOKEN, intent: 'reauth' }, { ...bearer(user.token), ...NATIVE });
    assert.equal(mismatch.status, 403);
    assert.equal((await del()).status, 403);

    fakes.setFakeGoogleIdentity(ident());
    const ok = await google({ idToken: TOKEN, intent: 'reauth' }, { ...bearer(user.token), ...NATIVE });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).data, undefined);
    assert.equal((await del()).status, 200);
  });

  await t.test('tokeninfo claim checks: issuer, audience, expiry and email_verified strings', () => {
    const now = 1_000_000;
    const claims = { iss: 'https://accounts.google.com', aud: IOS_CLIENT_ID, exp: String(now + 60), sub: 's', email: 'a@b.co', email_verified: 'true' };
    assert.deepEqual(readTokeninfoClaims(claims, [IOS_CLIENT_ID], now), { sub: 's', email: 'a@b.co', emailVerified: true, name: null });
    assert.equal(readTokeninfoClaims({ ...claims, iss: 'evil.com' }, [IOS_CLIENT_ID], now), null);
    assert.equal(readTokeninfoClaims({ ...claims, aud: 'other' }, [IOS_CLIENT_ID], now), null);
    assert.equal(readTokeninfoClaims({ ...claims, exp: String(now - 1) }, [IOS_CLIENT_ID], now), null);
    assert.equal(readTokeninfoClaims({ ...claims, email_verified: 'false' }, [IOS_CLIENT_ID], now).emailVerified, false);
  });
});
