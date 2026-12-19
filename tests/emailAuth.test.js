// Email verification at sign-up and forgot-password reset (routes/auth.ts, services/auth/emailTokens.ts)
// against the fake email service.
//
// Run with: env -u JAWSDB_URL DB_NAME=workout_log_test_email pnpm run test:file tests/emailAuth.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../scripts/testDb');

const PASSWORD = 'Password1!';
const NEW_PASSWORD = 'Another2@pass';

test('email verification and password reset', async (t) => {
  if (!(await db.isDbReachable())) {
    t.skip('No reachable database on 127.0.0.1:3307.');
    return;
  }
  db.applyTestEnv();
  delete process.env.JAWSDB_URL;
  process.env.PEAK_FAKE_EXTERNALS = '1';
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
    fakes.resetFakeEmail();
    delete process.env.FRONTEND_URL;
  });
  t.after(async () => {
    fakes.resetFakeEmail();
    await db.stopTestServer(server);
    await db.closePool();
  });

  const post = (path, body, cookie) =>
    fetch(`${baseUrl}/api/auth${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body ?? {}),
    });
  const get = (url, cookie) => fetch(url.startsWith('http') ? url : `${baseUrl}${url}`, { redirect: 'manual', headers: cookie ? { Cookie: cookie } : {} });
  const me = (cookie) => fetch(`${baseUrl}/api/users`, { headers: cookie ? { Cookie: cookie } : {} });
  const sessionRaw = (res) => {
    const header = res.headers.getSetCookie().find((c) => c.startsWith('peak_session=') && !c.startsWith('peak_session=;'));
    return header ? header.split(';')[0].slice('peak_session='.length) : null;
  };
  const sessionCount = async () => (await pool.query('SELECT COUNT(*) AS n FROM sessions'))[0][0].n;
  const userRow = async (email) =>
    (await pool.query('SELECT BIN_TO_UUID(user_uuid) AS uuid, email_verified_at, password FROM users WHERE email = ?', [email]))[0][0];
  const tokenRows = async (kind) =>
    (await pool.query('SELECT * FROM email_tokens WHERE kind = ? ORDER BY id', [kind]))[0];
  const ageTokens = (kind, seconds) =>
    pool.query('UPDATE email_tokens SET created_at = DATE_SUB(created_at, INTERVAL ? SECOND) WHERE kind = ?', [seconds, kind]);
  const expireTokens = (kind) =>
    pool.query("UPDATE email_tokens SET expires_at = DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE kind = ?", [kind]);
  // The newest emailed link, as a URL path the test can follow.
  const lastLink = () => {
    const message = fakes.fakeSentEmails.at(-1);
    assert.ok(message, 'an email was sent');
    const url = message.text.match(/https?:\/\/\S+/)[0];
    return { message, url, token: new URL(url).searchParams.get('token') };
  };
  async function signup(email = 'new@example.com', password = PASSWORD) {
    const inviter = (await pool.query('SELECT invite_code FROM users LIMIT 1'))[0][0] ?? await db.createTestUser();
    const inviteCode = inviter.invite_code ?? inviter.inviteCode;
    return post('/signup', { email, password, inviteCode });
  }

  await t.test('signup sends a verification email and returns no session', async () => {
    const res = await signup();
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.code, 'email_unverified');
    assert.deepEqual(body.data, { verificationRequired: true, email: 'new@example.com' });
    assert.equal(sessionRaw(res), null);
    assert.equal(await sessionCount(), 1, 'only the inviter test session exists');
    assert.equal((await userRow('new@example.com')).email_verified_at, null);

    assert.equal(fakes.fakeSentEmails.length, 1);
    const { message, url } = lastLink();
    assert.equal(message.to, 'new@example.com');
    assert.match(message.subject, /Peak/);
    assert.match(message.html, /href="http/);
    assert.match(url, /\/api\/auth\/verify-email\?token=/);
    const [row] = await tokenRows('verify');
    assert.equal(row.token_hash.length, 64);
    assert.notEqual(row.token_hash, lastLink().token, 'only a hash is stored');
  });

  await t.test('an unverified account cannot sign in; the right password gets 403 and a link, a wrong one 401', async () => {
    await signup();
    fakes.resetFakeEmail();
    const wrong = await post('/login', { email: 'new@example.com', password: 'Wrong1!pass' });
    assert.equal(wrong.status, 401);
    assert.equal(fakes.fakeSentEmails.length, 0);

    await ageTokens('verify', 120);
    const res = await post('/login', { email: 'new@example.com', password: PASSWORD });
    assert.equal(res.status, 403);
    const body = await res.json();
    assert.equal(body.code, 'email_unverified');
    assert.equal(body.data.email, 'new@example.com');
    assert.equal(sessionRaw(res), null);
    assert.equal(fakes.fakeSentEmails.length, 1, 'a fresh link went out');
  });

  await t.test('login within the cooldown of the last link does not send another', async () => {
    await signup();
    fakes.resetFakeEmail();
    assert.equal((await post('/login', { email: 'new@example.com', password: PASSWORD })).status, 403);
    assert.equal(fakes.fakeSentEmails.length, 0);
  });

  await t.test('the link verifies the address, signs in, and works once', async () => {
    await signup();
    const { token } = lastLink();
    const res = await get(`/api/auth/verify-email?token=${token}`);
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/?email_verified=1');
    const raw = sessionRaw(res);
    assert.ok(raw);
    assert.equal((await me(`peak_session=${raw}`)).status, 200);
    assert.ok((await userRow('new@example.com')).email_verified_at);

    const again = await get(`/api/auth/verify-email?token=${token}`);
    assert.equal(again.headers.get('location'), '/sign-in?email_verified=1');
    assert.equal(sessionRaw(again), null, 'a second click starts no session');

    const login = await post('/login', { email: 'new@example.com', password: PASSWORD });
    assert.equal(login.status, 201);
  });

  await t.test('expired, unknown and missing tokens redirect with a flag and verify nothing', async () => {
    await signup();
    const { token } = lastLink();
    await expireTokens('verify');
    const expired = await get(`/api/auth/verify-email?token=${token}`);
    assert.equal(expired.headers.get('location'), '/sign-in?verify_error=expired');
    assert.equal(sessionRaw(expired), null);
    assert.equal((await userRow('new@example.com')).email_verified_at, null);

    const unknown = await get('/api/auth/verify-email?token=nope');
    assert.equal(unknown.headers.get('location'), '/sign-in?verify_error=invalid');
    const missing = await get('/api/auth/verify-email');
    assert.equal(missing.headers.get('location'), '/sign-in?verify_error=invalid');
  });

  await t.test('a token of the other kind does not work', async () => {
    await signup();
    const { token } = lastLink();
    const res = await post('/reset-password', { token, newPassword: NEW_PASSWORD });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, 'token_invalid');
  });

  await t.test('FRONTEND_URL prefixes the redirect', async () => {
    await signup();
    process.env.FRONTEND_URL = 'http://localhost:3000';
    const res = await get(`/api/auth/verify-email?token=${lastLink().token}`);
    assert.equal(res.headers.get('location'), 'http://localhost:3000/?email_verified=1');
  });

  await t.test('resend: same answer for unknown, verified and unverified; cooldown; newest link replaces older', async () => {
    await signup();
    const verified = await db.createTestUser({ email: 'old@example.com' });
    fakes.resetFakeEmail();

    const answers = [];
    for (const email of ['nobody@example.com', verified.email, 'new@example.com']) {
      const res = await post('/verify-email/resend', { email });
      assert.equal(res.status, 200);
      answers.push(await res.json());
    }
    assert.deepEqual(answers[0], answers[1]);
    assert.deepEqual(answers[1], answers[2]);
    assert.equal(fakes.fakeSentEmails.length, 0, 'signup just sent one, so the cooldown holds');

    const first = (await tokenRows('verify'))[0];
    await ageTokens('verify', 61);
    const res = await post('/verify-email/resend', { email: 'new@example.com' });
    assert.equal(res.status, 200);
    assert.equal(fakes.fakeSentEmails.length, 1);
    assert.equal(fakes.fakeSentEmails[0].to, 'new@example.com');
    const rows = await tokenRows('verify');
    assert.equal(rows.length, 1);
    assert.notEqual(rows[0].token_hash, first.token_hash);

    const second = await post('/verify-email/resend', { email: 'new@example.com' });
    assert.equal(second.status, 200);
    assert.equal(fakes.fakeSentEmails.length, 1, 'cooldown');

    const bad = await post('/verify-email/resend', { email: 'not-an-email' });
    assert.equal(bad.status, 400);
  });

  await t.test('an older verification link stops working once a newer one is issued', async () => {
    await signup();
    const oldToken = lastLink().token;
    await ageTokens('verify', 61);
    await post('/verify-email/resend', { email: 'new@example.com' });
    const newToken = lastLink().token;
    assert.notEqual(oldToken, newToken);
    assert.equal((await get(`/api/auth/verify-email?token=${oldToken}`)).headers.get('location'), '/sign-in?verify_error=invalid');
    assert.equal((await get(`/api/auth/verify-email?token=${newToken}`)).headers.get('location'), '/?email_verified=1');
  });

  await t.test('a Google signup and a grandfathered account are not blocked', async () => {
    const user = await db.createTestUser({ password: PASSWORD });
    assert.equal((await post('/login', { email: user.email, password: PASSWORD })).status, 201);
    assert.equal(fakes.fakeSentEmails.length, 0);
  });

  await t.test('forgot password: always 200 with one answer, one email, cooldown, newest link wins', async () => {
    const user = await db.createTestUser({ password: PASSWORD });
    const unknown = await post('/forgot-password', { email: 'nobody@example.com' });
    assert.equal(unknown.status, 200);
    assert.equal(fakes.fakeSentEmails.length, 0);

    const known = await post('/forgot-password', { email: user.email });
    assert.equal(known.status, 200);
    assert.deepEqual(await known.json(), await unknown.json());
    assert.equal(fakes.fakeSentEmails.length, 1);
    const first = lastLink();
    assert.equal(first.message.to, user.email);
    assert.match(first.url, /\/reset-password\?token=/);
    assert.match(first.message.subject, /Peak/);

    assert.equal((await post('/forgot-password', { email: user.email })).status, 200);
    assert.equal(fakes.fakeSentEmails.length, 1, 'cooldown');

    await ageTokens('reset', 61);
    assert.equal((await post('/forgot-password', { email: user.email })).status, 200);
    assert.equal(fakes.fakeSentEmails.length, 2);
    assert.equal((await tokenRows('reset')).length, 1);
    const stale = await post('/reset-password', { token: first.token, newPassword: NEW_PASSWORD });
    assert.equal(stale.status, 400);
    assert.equal((await stale.json()).code, 'token_invalid');
    assert.equal((await post('/forgot-password', { email: 'bad' })).status, 400);
  });

  await t.test('the reset link uses FRONTEND_URL when set', async () => {
    const user = await db.createTestUser();
    process.env.FRONTEND_URL = 'http://localhost:3000/';
    await post('/forgot-password', { email: user.email });
    assert.match(lastLink().url, /^http:\/\/localhost:3000\/reset-password\?token=/);
  });

  await t.test('reset sets the password, ends every session, and the token works once', async () => {
    const user = await db.createTestUser({ password: PASSWORD });
    const other = await db.createTestSession(user.uuid);
    await post('/forgot-password', { email: user.email });
    const { token } = lastLink();
    assert.equal((await me(`peak_session=${user.token}`)).status, 200);

    const weak = await post('/reset-password', { token, newPassword: 'weak' });
    assert.equal(weak.status, 400);
    assert.ok((await weak.json()).fieldErrors.newPassword);
    assert.equal((await post('/login', { email: user.email, password: PASSWORD })).status, 201, 'a weak attempt changes nothing');
    await post('/forgot-password', { email: user.email }); // cooldown: no new token, old one still valid

    const res = await post('/reset-password', { token, newPassword: NEW_PASSWORD }, `peak_session=${user.token}`);
    assert.equal(res.status, 200);
    assert.equal(sessionRaw(res), null);
    assert.equal(await sessionCount(), 0);
    assert.equal((await me(`peak_session=${user.token}`)).status, 401);
    assert.equal((await me(`peak_session=${other}`)).status, 401);

    assert.equal((await post('/login', { email: user.email, password: PASSWORD })).status, 401);
    assert.equal((await post('/login', { email: user.email, password: NEW_PASSWORD })).status, 201);

    const reuse = await post('/reset-password', { token, newPassword: 'Third3#password' });
    assert.equal(reuse.status, 400);
    assert.equal((await reuse.json()).code, 'token_invalid');
  });

  await t.test('an expired reset token is refused with its own code', async () => {
    const user = await db.createTestUser({ password: PASSWORD });
    await post('/forgot-password', { email: user.email });
    const { token } = lastLink();
    await expireTokens('reset');
    const res = await post('/reset-password', { token, newPassword: NEW_PASSWORD });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, 'token_expired');
    assert.equal((await post('/login', { email: user.email, password: PASSWORD })).status, 201);
  });

  await t.test('reset TTLs are 1 hour for reset and 24 hours for verification', async () => {
    const user = await db.createTestUser();
    await post('/forgot-password', { email: user.email });
    await signup();
    const hours = async (kind) => Number((await pool.query(
      'SELECT TIMESTAMPDIFF(MINUTE, created_at, expires_at) AS m FROM email_tokens WHERE kind = ?', [kind]))[0][0].m);
    assert.equal(await hours('reset'), 60);
    assert.equal(await hours('verify'), 24 * 60);
  });

  await t.test('resetting an unverified account verifies it and drops the verification link', async () => {
    await signup();
    const verifyToken = lastLink().token;
    fakes.resetFakeEmail();
    await post('/forgot-password', { email: 'new@example.com' });
    const res = await post('/reset-password', { token: lastLink().token, newPassword: NEW_PASSWORD });
    assert.equal(res.status, 200);
    assert.ok((await userRow('new@example.com')).email_verified_at);
    assert.equal((await tokenRows('verify')).length, 0);
    assert.equal((await get(`/api/auth/verify-email?token=${verifyToken}`)).headers.get('location'), '/sign-in?verify_error=invalid');
    assert.equal((await post('/login', { email: 'new@example.com', password: NEW_PASSWORD })).status, 201);
  });

  await t.test('a Google-only account can set a password through a reset', async () => {
    const [res0] = await pool.query(
      "INSERT INTO users (email, password, google_sub, email_verified_at, invite_code) VALUES ('g@example.com', NULL, 'sub-g', NOW(), 'GGGGGGGG')");
    assert.ok(res0.insertId !== undefined);
    assert.equal((await post('/login', { email: 'g@example.com', password: PASSWORD })).status, 401);
    await post('/forgot-password', { email: 'g@example.com' });
    assert.equal(fakes.fakeSentEmails.length, 1);
    assert.equal((await post('/reset-password', { token: lastLink().token, newPassword: NEW_PASSWORD })).status, 200);
    const row = await userRow('g@example.com');
    assert.ok(row.password);
    assert.equal((await post('/login', { email: 'g@example.com', password: NEW_PASSWORD })).status, 201);
  });

  await t.test('a missing RESEND_API_KEY logs an error but the request still succeeds', async () => {
    const originalFake = fakes.fakeExternals.email.isConfigured;
    fakes.fakeExternals.email.isConfigured = () => false;
    const user = await db.createTestUser();
    const errors = [];
    const originalError = console.error;
    console.error = (...args) => errors.push(args.join(' '));
    try {
      const res = await post('/forgot-password', { email: user.email });
      assert.equal(res.status, 200);
      const up = await signup('quiet@example.com');
      assert.equal(up.status, 201);
    } finally {
      console.error = originalError;
      fakes.fakeExternals.email.isConfigured = originalFake;
    }
    assert.equal(fakes.fakeSentEmails.length, 0);
    assert.ok(errors.some((e) => e.includes('RESEND_API_KEY')));
  });

  await t.test('the real email adapter posts to Resend with the configured sender', async () => {
    const real = db.requireTs('services/external/real.ts').realExternals.email;
    const originalFetch = global.fetch;
    const calls = [];
    global.fetch = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200 }; };
    process.env.RESEND_API_KEY = 'rk_test';
    delete process.env.EMAIL_FROM;
    try {
      assert.equal(real.isConfigured(), true);
      assert.deepEqual(await real.send({ to: 'a@b.co', subject: 's', text: 't', html: '<p>h</p>' }), { ok: true });
      const body = JSON.parse(calls[0].init.body);
      assert.equal(calls[0].url, 'https://api.resend.com/emails');
      assert.equal(calls[0].init.headers.Authorization, 'Bearer rk_test');
      assert.equal(body.from, 'Peak <no-reply@peakhq.me>');
      assert.deepEqual(body.to, ['a@b.co']);
      global.fetch = async () => ({ ok: false, status: 422 });
      assert.deepEqual(await real.send({ to: 'a@b.co', subject: 's', text: 't', html: 'h' }), { ok: false, status: 422 });
      global.fetch = async () => { throw new Error('down'); };
      assert.deepEqual(await real.send({ to: 'a@b.co', subject: 's', text: 't', html: 'h' }), { ok: false });
      delete process.env.RESEND_API_KEY;
      assert.equal(real.isConfigured(), false);
    } finally {
      global.fetch = originalFetch;
      delete process.env.RESEND_API_KEY;
    }
  });

  await t.test('deleting the account removes its email tokens', async () => {
    await signup();
    assert.equal((await tokenRows('verify')).length, 1);
    await pool.query("DELETE FROM users WHERE email = 'new@example.com'");
    assert.equal((await tokenRows('verify')).length, 0);
  });
});
