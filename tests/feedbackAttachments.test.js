// Covers feedback screenshot storage: attachments are saved in feedback_attachments
// and no public URL serves them. Runs real HTTP requests through the feedback
// router against a real MySQL schema (see scripts/testDb.js), without mocks.
//
// Requires a reachable database. If none is reachable, every test here is
// skipped (not failed) so `pnpm test` still passes without Docker running.
//
// Run with: DB_NAME=workout_log_test_feedbackimg node --test tests/feedbackAttachments.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../scripts/testDb');

// A valid 1x1 transparent PNG, well under the 5MB attachment cap.
const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

async function startFeedbackServer() {
  const express = require('express');
  const feedback = db.requireTs('routes/feedback.ts').default;

  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use('/api/feedback', feedback);

  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

async function submitFeedback(baseUrl, user, body) {
  const res = await fetch(`${baseUrl}/api/feedback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...user.authHeader() },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

test('feedback attachment storage', async (t) => {
  const available = await db.isDbReachable();
  if (!available) {
    t.skip('No reachable database on 127.0.0.1:3307. Start it with: docker compose up -d, then pnpm run db:setup (see scripts/testDb.js).');
    return;
  }

  await db.setupTestDb();
  // No GITHUB_TOKEN: createGithubIssue returns immediately, so issue
  // creation is a no-op and never makes a real network call in tests.
  delete process.env.GITHUB_TOKEN;
  const { server, baseUrl } = await startFeedbackServer();

  t.beforeEach(async () => {
    await db.resetDb();
  });

  t.after(async () => {
    await db.stopTestServer(server);
    await db.closePool();
  });

  await t.test('POST / with an attachment stores it under a public token', async () => {
    const user = await db.createTestUser();
    const { status } = await submitFeedback(baseUrl, user, {
      message: 'Something looks off here.',
      attachments: [PNG_DATA_URL],
    });
    assert.equal(status, 200);

    const pool = db.getPool();
    const [rows] = await pool.query(
      `SELECT fa.public_token, fa.mime_type
       FROM feedback_attachments fa
       JOIN feedback f ON f.id = fa.feedback_id
       WHERE f.user_uuid = UUID_TO_BIN(?)`,
      [user.uuid],
    );
    assert.equal(rows.length, 1);
    assert.match(rows[0].public_token, /^[0-9a-f]{32}$/);
    assert.equal(rows[0].mime_type, 'image/png');
  });

  await t.test('a stored token URL does not return the image', async () => {
    const user = await db.createTestUser();
    await submitFeedback(baseUrl, user, {
      message: 'Screenshot attached.',
      attachments: [PNG_DATA_URL],
    });

    const pool = db.getPool();
    const [[row]] = await pool.query(
      `SELECT fa.public_token
       FROM feedback_attachments fa
       JOIN feedback f ON f.id = fa.feedback_id
       WHERE f.user_uuid = UUID_TO_BIN(?)`,
      [user.uuid],
    );

    const url = `${baseUrl}/api/feedback/attachments/${row.public_token}`;
    const anonymous = await fetch(url);
    assert.equal(anonymous.status, 401);
    assert.doesNotMatch(anonymous.headers.get('content-type') ?? '', /^image\//);

    const signedIn = await fetch(url, { headers: user.authHeader() });
    assert.equal(signedIn.status, 404);
  });

  await t.test('other /api/feedback routes still require auth', async () => {
    const postRes = await fetch(`${baseUrl}/api/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'no auth header' }),
    });
    assert.equal(postRes.status, 401);
    const postBody = await postRes.json();
    assert.equal(postBody.message, 'Unauthorized: access token required');

    const myIssuesRes = await fetch(`${baseUrl}/api/feedback/my-issues`);
    assert.equal(myIssuesRes.status, 401);
  });
});
