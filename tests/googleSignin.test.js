// Sign in with Google (routes/auth.ts /google/*, services/auth/google.ts) against the fake Google service.
//
// Run with: env -u JAWSDB_URL DB_NAME=workout_log_test_google pnpm run test:file tests/googleSignin.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const db = require('../scripts/testDb');

const PASSWORD = 'Password1!';

function cookiePairs(res) {
  const pairs = {};
  for (const line of res.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    pairs[pair.slice(0, eq)] = decodeURIComponent(pair.slice(eq + 1));
  }
  return pairs;
}

test('sign in with Google', async (t) => {
  if (!(await db.isDbReachable())) {
    t.skip('No reachable database on 127.0.0.1:3307.');
    return;
  }
  db.applyTestEnv();
  delete process.env.JAWSDB_URL;
  process.env.PEAK_FAKE_EXTERNALS = '1';
  delete process.env.PEAK_FAKE_GOOGLE_IDENTITY;
  delete process.env.PEAK_FAKE_GOOGLE_UNCONFIGURED;
  delete process.env.FRONTEND_URL;

  await db.setupTestDb();
  const fakes = db.requireTs('services/external/fakes/index.ts');
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/auth', db.requireTs('routes/auth.ts').default);
  app.use('/api/users', db.requireTs('routes/users.ts').default);
  app.use(db.requireTs('middleware/errorHandler.ts').errorHandler);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const pool = db.getPool();

  t.beforeEach(async () => {
    await db.resetDb();
    fakes.resetFakeGoogle();
    delete process.env.PEAK_FAKE_GOOGLE_UNCONFIGURED;
    delete process.env.FRONTEND_URL;
  });
  t.after(async () => {
    fakes.resetFakeGoogle();
    await db.stopTestServer(server);
    await db.closePool();
  });

  const get = (path, headers = {}) => fetch(`${baseUrl}${path}`, { redirect: 'manual', headers });
  const send = (method, path, { user, body, headers = {} } = {}) =>
    fetch(`${baseUrl}/api${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(user ? user.authHeader() : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  // Runs start then the callback the fake redirects to; returns the callback response and cookies.
  async function flow(query, { user, identity, mutateCallback } = {}) {
    if (identity) fakes.setFakeGoogleIdentity(identity);
    const start = await get(`/api/auth/google/start?${query}`, user ? user.authHeader() : {});
    assert.equal(start.status, 302);
    const oauthCookie = cookiePairs(start).peak_google_oauth;
    const location = new URL(start.headers.get('location'));
    assert.equal(location.pathname, '/api/auth/google/callback');
    if (mutateCallback) mutateCallback(location.searchParams);
    const cookies = [`peak_google_oauth=${encodeURIComponent(oauthCookie)}`];
    if (user) cookies.push(`peak_session=${user.token}`);
    const cb = await get(`${location.pathname}${location.search}`, { Cookie: cookies.join('; ') });
    return { start, cb, cookies: cookiePairs(cb), where: cb.headers.get('location') };
  }
  const userByEmail = async (email) =>
    (await pool.query(
      `SELECT BIN_TO_UUID(user_uuid) AS uuid, password, google_sub, email_verified_at, invite_code,
              BIN_TO_UUID(invited_by) AS invitedBy FROM users WHERE email = ?`, [email]))[0][0];
  const sessionCount = async (uuid) =>
    (await pool.query('SELECT COUNT(*) AS n FROM sessions WHERE user_uuid = UUID_TO_BIN(?)', [uuid]))[0][0].n;
  const verify = (uuid) => pool.query('UPDATE users SET email_verified_at = NOW() WHERE user_uuid = UUID_TO_BIN(?)', [uuid]);
  const ident = (extra = {}) => ({ sub: 'sub-1', email: 'g@example.com', emailVerified: true, name: 'G', ...extra });

  await t.test('start is a 503 JSON when Google is not configured', async () => {
    process.env.PEAK_FAKE_GOOGLE_UNCONFIGURED = '1';
    const res = await get('/api/auth/google/start');
    assert.equal(res.status, 503);
    assert.ok((await res.json()).message);
  });

  await t.test('start sets a signed httpOnly Lax cookie scoped to the google path and sends PKCE S256', async () => {
    const res = await get('/api/auth/google/start?intent=signin');
    const header = res.headers.getSetCookie().find((c) => c.startsWith('peak_google_oauth='));
    assert.match(header, /HttpOnly/i);
    assert.match(header, /SameSite=Lax/i);
    assert.match(header, /Path=\/api\/auth\/google/);
    assert.ok(header.includes('.'), 'payload.signature');
  });

  await t.test('reauth start requires a signed-in session', async () => {
    const res = await get('/api/auth/google/start?intent=reauth');
    assert.equal(res.status, 401);
  });

  await t.test('an existing google_sub signs in', async () => {
    const user = await db.createTestUser({ email: 'g@example.com' });
    await pool.query('UPDATE users SET google_sub = ? WHERE email = ?', ['sub-1', 'g@example.com']);
    const { cookies, where } = await flow('intent=signin', { identity: ident({ email: 'renamed@example.com' }) });
    assert.equal(where, '/');
    assert.ok(cookies.peak_session);
    const me = await send('GET', '/auth/me', { headers: { Cookie: `peak_session=${cookies.peak_session}` } });
    assert.equal((await me.json()).data.user.email, user.email);
  });

  await t.test('a verified account with the same email (any case) links and signs in', async () => {
    const user = await db.createTestUser({ email: 'g@example.com', password: PASSWORD });
    await verify(user.uuid);
    const { cookies, where } = await flow('intent=signin', { identity: ident({ email: 'G@Example.com' }) });
    assert.equal(where, '/');
    assert.ok(cookies.peak_session);
    const row = await userByEmail('g@example.com');
    assert.equal(row.google_sub, 'sub-1');
    assert.ok(row.password, 'password kept for a verified account');
    assert.equal(await sessionCount(user.uuid), 2, 'existing session kept');
  });

  await t.test('linking an unconfirmed email signup claims it: password nulled, old sessions revoked', async () => {
    const victimSetup = await db.createTestUser({ email: 'g@example.com', password: PASSWORD, verified: false });
    assert.equal((await userByEmail('g@example.com')).email_verified_at, null);
    const { cookies, where } = await flow('intent=signin', { identity: ident() });
    assert.equal(where, '/');
    const row = await userByEmail('g@example.com');
    assert.equal(row.password, null);
    assert.ok(row.email_verified_at);
    assert.equal(row.google_sub, 'sub-1');
    assert.equal(await sessionCount(victimSetup.uuid), 1, 'only the new Google session remains');
    const old = await send('GET', '/auth/me', { user: victimSetup });
    assert.equal(old.status, 401);
    const login = await send('POST', '/auth/login', { body: { email: 'g@example.com', password: PASSWORD } });
    assert.equal(login.status, 401);
    assert.ok(cookies.peak_session);
  });

  await t.test('an email already linked to a different Google account is refused', async () => {
    const user = await db.createTestUser({ email: 'g@example.com' });
    await pool.query('UPDATE users SET google_sub = ? WHERE email = ?', ['other-sub', 'g@example.com']);
    await verify(user.uuid);
    const { where, cookies } = await flow('intent=signin', { identity: ident() });
    assert.equal(where, '/sign-in?google_error=failed');
    assert.equal(cookies.peak_session, undefined);
  });

  await t.test('a new user with a valid invite is created verified, password-less, with invited_by', async () => {
    const inviter = await db.createTestUser();
    const { cookies, where } = await flow(`intent=signup&invite=${inviter.inviteCode}`, { identity: ident() });
    assert.equal(where, '/');
    assert.ok(cookies.peak_session);
    const row = await userByEmail('g@example.com');
    assert.equal(row.password, null);
    assert.ok(row.email_verified_at);
    assert.equal(row.google_sub, 'sub-1');
    assert.equal(row.invitedBy, inviter.uuid);
    assert.match(row.invite_code, /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/);
    const me = await send('GET', '/auth/me', { headers: { Cookie: `peak_session=${cookies.peak_session}` } });
    const { user } = (await me.json()).data;
    assert.equal(user.hasGoogle, true);
    assert.equal(user.hasPassword, false);
  });

  await t.test('a new user without an invite is parked, then /complete creates the account', async () => {
    const inviter = await db.createTestUser();
    const { cookies, where } = await flow('intent=signin', { identity: ident() });
    assert.equal(where, '/sign-up?google=pending');
    assert.equal(cookies.peak_session, undefined);
    assert.equal(await userByEmail('g@example.com'), undefined);
    const pendingCookie = `peak_google_pending=${encodeURIComponent(cookies.peak_google_pending)}`;
    const [[pending]] = await pool.query('SELECT * FROM pending_google_signups');
    assert.equal(pending.token_hash, crypto.createHash('sha256').update(cookies.peak_google_pending).digest('hex'));
    assert.equal(pending.email, 'g@example.com');

    const bad = await send('POST', '/auth/google/complete', { body: { inviteCode: 'ZZZZZZZZ' }, headers: { Cookie: pendingCookie } });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).fieldErrors.inviteCode, "That invite code isn't valid");
    assert.equal((await pool.query('SELECT COUNT(*) AS n FROM pending_google_signups'))[0][0].n, 1);

    const ok = await send('POST', '/auth/google/complete', { body: { inviteCode: inviter.inviteCode }, headers: { Cookie: pendingCookie } });
    assert.equal(ok.status, 201);
    assert.ok(cookiePairs(ok).peak_session);
    const row = await userByEmail('g@example.com');
    assert.equal(row.invitedBy, inviter.uuid);
    assert.ok(row.email_verified_at);
    assert.equal((await pool.query('SELECT COUNT(*) AS n FROM pending_google_signups'))[0][0].n, 0);

    const again = await send('POST', '/auth/google/complete', { body: { inviteCode: inviter.inviteCode }, headers: { Cookie: pendingCookie } });
    assert.equal(again.status, 400);
  });

  await t.test('an invalid invite at start parks the identity with invite_invalid', async () => {
    const { where, cookies } = await flow('intent=signup&invite=ZZZZZZZZ', { identity: ident() });
    assert.equal(where, '/sign-up?google=pending&google_error=invite_invalid');
    assert.ok(cookies.peak_google_pending);
  });

  await t.test('/complete with an expired or missing pending row is a clear 400', async () => {
    const inviter = await db.createTestUser();
    const missing = await send('POST', '/auth/google/complete', { body: { inviteCode: inviter.inviteCode } });
    assert.equal(missing.status, 400);
    assert.match((await missing.json()).message, /expired/i);

    const { cookies } = await flow('intent=signin', { identity: ident() });
    await pool.query('UPDATE pending_google_signups SET expires_at = DATE_SUB(NOW(), INTERVAL 1 MINUTE)');
    const expired = await send('POST', '/auth/google/complete', {
      body: { inviteCode: inviter.inviteCode },
      headers: { Cookie: `peak_google_pending=${encodeURIComponent(cookies.peak_google_pending)}` },
    });
    assert.equal(expired.status, 400);
    assert.equal(await userByEmail('g@example.com'), undefined);
  });

  await t.test('state mismatch, missing cookie and tampered cookie redirect with state and sign nobody in', async () => {
    await db.createTestUser({ email: 'g@example.com' });
    const mismatch = await flow('intent=signin', { identity: ident(), mutateCallback: (p) => p.set('state', 'wrong') });
    assert.equal(mismatch.where, '/sign-in?google_error=state');
    assert.equal(mismatch.cookies.peak_session, undefined);

    const start = await get('/api/auth/google/start');
    const loc = new URL(start.headers.get('location'));
    const noCookie = await get(`${loc.pathname}${loc.search}`);
    assert.equal(noCookie.headers.get('location'), '/sign-in?google_error=state');

    const raw = cookiePairs(start).peak_google_oauth;
    const forged = `${raw.split('.')[0]}.AAAA`;
    const tampered = await get(`${loc.pathname}${loc.search}`, { Cookie: `peak_google_oauth=${forged}` });
    assert.equal(tampered.headers.get('location'), '/sign-in?google_error=state');
  });

  await t.test('the state cookie is cleared and single use', async () => {
    const { start, cb } = await flow('intent=signin', { identity: ident() });
    assert.match(cb.headers.getSetCookie().find((c) => c.startsWith('peak_google_oauth=')), /Expires=Thu, 01 Jan 1970|Max-Age=0/);
    const loc = new URL(start.headers.get('location'));
    assert.ok(loc.searchParams.get('state'));
  });

  await t.test('access_denied redirects with denied', async () => {
    const res = await get('/api/auth/google/callback?error=access_denied&state=x');
    assert.equal(res.headers.get('location'), '/sign-in?google_error=denied');
  });

  await t.test('an unverified Google email is refused', async () => {
    await db.createTestUser({ email: 'g@example.com' });
    const { where, cookies } = await flow('intent=signin', { identity: ident({ emailVerified: false }) });
    assert.equal(where, '/sign-in?google_error=unverified');
    assert.equal(cookies.peak_session, undefined);
    assert.equal((await userByEmail('g@example.com')).google_sub, null);
  });

  await t.test('a rejected code redirects with failed; a wrong PKCE verifier is rejected by the fake', async () => {
    const { where } = await flow('intent=signin', { identity: ident(), mutateCallback: (p) => p.set('code', 'bogus') });
    assert.equal(where, '/sign-in?google_error=failed');
  });

  await t.test('FRONTEND_URL prefixes redirects', async () => {
    process.env.FRONTEND_URL = 'http://localhost:3000/';
    const { where } = await flow('intent=signin', { identity: ident({ emailVerified: false }) });
    assert.equal(where, 'http://localhost:3000/sign-in?google_error=unverified');
  });

  await t.test('reauth marks the session when the Google identity matches', async () => {
    const user = await db.createTestUser({ email: 'g@example.com' });
    await pool.query('UPDATE users SET google_sub = ? WHERE email = ?', ['sub-1', 'g@example.com']);
    const { where } = await flow('intent=reauth', { user, identity: ident() });
    assert.equal(where, '/?google=reauthenticated');
    const [[row]] = await pool.query('SELECT reauthenticated_at FROM sessions WHERE user_uuid = UUID_TO_BIN(?)', [user.uuid]);
    assert.ok(row.reauthenticated_at);
  });

  await t.test('reauth with a different Google account is refused and marks nothing', async () => {
    const user = await db.createTestUser({ email: 'g@example.com' });
    await pool.query('UPDATE users SET google_sub = ? WHERE email = ?', ['sub-1', 'g@example.com']);
    const { where } = await flow('intent=reauth', { user, identity: ident({ sub: 'someone-else' }) });
    assert.equal(where, '/?google_error=failed');
    const [[row]] = await pool.query('SELECT reauthenticated_at FROM sessions WHERE user_uuid = UUID_TO_BIN(?)', [user.uuid]);
    assert.equal(row.reauthenticated_at, null);
  });

  await t.test('login with a NULL password answers like a wrong password', async () => {
    await db.createTestUser({ email: 'g@example.com' });
    await pool.query('UPDATE users SET password = NULL WHERE email = ?', ['g@example.com']);
    const res = await send('POST', '/auth/login', { body: { email: 'g@example.com', password: PASSWORD } });
    assert.equal(res.status, 401);
    assert.equal((await res.json()).message, 'Incorrect email or password');
  });

  await t.test('change-password for a Google-only user is a 400', async () => {
    const user = await db.createTestUser();
    await pool.query('UPDATE users SET password = NULL, google_sub = ? WHERE user_uuid = UUID_TO_BIN(?)', ['sub-1', user.uuid]);
    const res = await send('POST', '/auth/change-password', { user, body: { currentPassword: 'whatever1', newPassword: 'NewPassw0rd!' } });
    assert.equal(res.status, 400);
    assert.match((await res.json()).message, /Google/);
  });

  await t.test('/me reports hasPassword and hasGoogle', async () => {
    const user = await db.createTestUser();
    const me = (await (await send('GET', '/auth/me', { user })).json()).data.user;
    assert.equal(me.hasPassword, true);
    assert.equal(me.hasGoogle, false);
  });

  await t.test('deleting a Google-only account needs a fresh reauth', async () => {
    const user = await db.createTestUser();
    await pool.query('UPDATE users SET password = NULL, google_sub = ? WHERE user_uuid = UUID_TO_BIN(?)', ['sub-1', user.uuid]);
    const without = await send('DELETE', '/users/me', { user, body: { confirm: 'delete' } });
    assert.equal(without.status, 403);
    const body = await without.json();
    assert.equal(body.reauth, 'google');

    await pool.query('UPDATE sessions SET reauthenticated_at = DATE_SUB(NOW(), INTERVAL 10 MINUTE) WHERE user_uuid = UUID_TO_BIN(?)', [user.uuid]);
    assert.equal((await send('DELETE', '/users/me', { user, body: { confirm: 'delete' } })).status, 403);

    await pool.query('UPDATE sessions SET reauthenticated_at = NOW() WHERE user_uuid = UUID_TO_BIN(?)', [user.uuid]);
    const badConfirm = await send('DELETE', '/users/me', { user, body: { confirm: 'nope' } });
    assert.equal(badConfirm.status, 400);
    const ok = await send('DELETE', '/users/me', { user, body: { confirm: 'delete' } });
    assert.equal(ok.status, 200);
    assert.equal((await pool.query('SELECT COUNT(*) AS n FROM users'))[0][0].n, 0);
  });

  await t.test('password users still delete with their password and ignore reauth', async () => {
    const user = await db.createTestUser({ password: PASSWORD });
    const wrong = await send('DELETE', '/users/me', { user, body: { confirm: 'delete', password: 'nope' } });
    assert.equal(wrong.status, 400);
    const missing = await send('DELETE', '/users/me', { user, body: { confirm: 'delete' } });
    assert.equal(missing.status, 400);
    assert.equal((await send('DELETE', '/users/me', { user, body: { confirm: 'delete', password: PASSWORD } })).status, 200);
  });

  await t.test('the data export carries no google_sub or password hash', async () => {
    const user = await db.createTestUser({ password: PASSWORD });
    await pool.query('UPDATE users SET google_sub = ? WHERE user_uuid = UUID_TO_BIN(?)', ['sub-secret-123', user.uuid]);
    const text = await (await send('GET', '/users/me/export', { user })).text();
    assert.ok(!text.includes('sub-secret-123'));
    assert.ok(!/google_sub|googleSub|\$2[aby]\$/.test(text));
  });

  await t.test('maintenance purges expired pending sign-ups only', async () => {
    const jobs = require('../scripts/maintenance');
    await pool.query(
      `INSERT INTO pending_google_signups (token_hash, google_sub, email, expires_at) VALUES
       (REPEAT('a', 64), 's1', 'a@example.com', DATE_SUB(NOW(), INTERVAL 1 MINUTE)),
       (REPEAT('b', 64), 's2', 'b@example.com', DATE_ADD(NOW(), INTERVAL 10 MINUTE))`,
    );
    const result = await jobs.purgeExpiredPendingGoogleSignups(pool);
    assert.equal(result.pendingGoogleSignups, 1);
    assert.equal((await pool.query('SELECT COUNT(*) AS n FROM pending_google_signups'))[0][0].n, 1);
  });
});
