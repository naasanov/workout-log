// POST /api/ui-feedback: owner-only UI notes posted as comments on a standing GitHub issue.
// Stubs global fetch for api.github.com only. DB tests skip when no database is reachable.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../scripts/testDb');

// The route module opens the DB pool on load, so the test env must be in place first.
db.applyTestEnv();

const MARKER = '<!-- peak-ui-feedback v1 -->';
const { buildUiFeedbackComment } = db.requireTs('routes/uiFeedback.ts');

test('buildUiFeedbackComment: exact format', () => {
  const body = buildUiFeedbackComment({
    note: 'Line one\r\n\r\nLine <b>two</b> & more',
    page: '/next/mockups/charts?x=1',
    build: 'abcdef0123456789',
    viewport: { width: 390, height: 844 },
    theme: 'dark',
  });
  assert.equal(
    body,
    `${MARKER}\n- Page: \`/next/mockups/charts?x=1\`\n- Build: \`abcdef012345\`\n- Viewport: \`390x844, dark\`\n\n> Line one\n>\n> Line &lt;b&gt;two&lt;/b&gt; &amp; more`,
  );
});

test('buildUiFeedbackComment: optional viewport parts and value sanitising', () => {
  assert.match(buildUiFeedbackComment({ note: 'n', page: '/a', build: 'unknown', theme: 'light' }), /\n- Viewport: `light`\n/);
  assert.match(buildUiFeedbackComment({ note: 'n', page: '/a', build: 'unknown', viewport: { width: 1, height: 2 } }), /\n- Viewport: `1x2`\n/);
  const none = buildUiFeedbackComment({ note: 'n', page: '/a`b\nc', build: 'unknown' });
  assert.ok(!none.includes('Viewport'));
  assert.ok(none.includes("- Page: `/a'b c`"));
});

test('ui-feedback route', async (t) => {
  if (!(await db.isDbReachable())) {
    t.skip('No reachable database. See scripts/testDb.js.');
    return;
  }
  await db.setupTestDb();

  const express = require('express');
  const router = db.requireTs('routes/uiFeedback.ts').default;
  const app = express();
  app.use(express.json());
  app.use('/api/ui-feedback', router);
  app.use((err, _req, res, next) => {
    if (err && err.name === 'ValidationError') return res.status(400).json({ message: err.message, fieldErrors: err.fieldErrors });
    return next(err);
  });
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const keys = ['UI_FEEDBACK_ISSUE', 'OWNER_EMAIL', 'GITHUB_TOKEN', 'GITHUB_REPO', 'HEROKU_BUILD_COMMIT'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const originalFetch = global.fetch;
  let githubHandler = null;
  const posted = [];
  global.fetch = (url, init) => {
    const href = typeof url === 'string' ? url : (url?.url ?? String(url));
    if (href.startsWith('https://api.github.com/')) {
      posted.push({ href, init });
      return githubHandler(url, init);
    }
    return originalFetch(url, init);
  };

  t.beforeEach(async () => {
    await db.resetDb();
    posted.length = 0;
    for (const k of keys) delete process.env[k];
    githubHandler = async () => new Response(JSON.stringify({ html_url: 'https://github.com/o/r/issues/7#issuecomment-1' }), { status: 201 });
  });

  t.after(async () => {
    global.fetch = originalFetch;
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    await db.stopTestServer(server);
    await db.closePool();
  });

  const post = async (user, body) => {
    const res = await fetch(`${baseUrl}/api/ui-feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(user ? user.authHeader() : {}) },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const get = async (user) => {
    const res = await fetch(`${baseUrl}/api/ui-feedback`, { headers: user ? user.authHeader() : {} });
    return { status: res.status, body: await res.json() };
  };
  const ownerSetup = async () => {
    const user = await db.createTestUser();
    process.env.OWNER_EMAIL = user.email.toUpperCase();
    process.env.UI_FEEDBACK_ISSUE = '7';
    process.env.GITHUB_TOKEN = 'test-token';
    return user;
  };
  const valid = { note: 'Spacing looks off', page: '/next/mockups/charts?x=1' };

  await t.test('404 when UI_FEEDBACK_ISSUE is unset', async () => {
    const user = await db.createTestUser();
    process.env.OWNER_EMAIL = user.email;
    process.env.GITHUB_TOKEN = 'test-token';
    assert.deepEqual(await get(user), { status: 404, body: { message: 'Not found' } });
    assert.equal((await post(user, valid)).status, 404);
    assert.equal(posted.length, 0);
  });

  await t.test('404 for a non-owner', async () => {
    await ownerSetup();
    const other = await db.createTestUser();
    assert.equal((await get(other)).status, 404);
    assert.equal((await post(other, valid)).status, 404);
    assert.equal(posted.length, 0);
  });

  await t.test('401 signed out', async () => {
    await ownerSetup();
    assert.equal((await get(null)).status, 401);
    assert.equal((await post(null, valid)).status, 401);
  });

  await t.test('GET 200 for the owner', async () => {
    const user = await ownerSetup();
    assert.deepEqual(await get(user), { status: 200, body: { enabled: true, issue: 7 } });
  });

  await t.test('400 on empty and over-long notes with fieldErrors', async () => {
    const user = await ownerSetup();
    const empty = await post(user, { ...valid, note: '   ' });
    assert.equal(empty.status, 400);
    assert.ok(empty.body.fieldErrors.note);
    const long = await post(user, { ...valid, note: 'x'.repeat(4001) });
    assert.equal(long.status, 400);
    assert.ok(long.body.fieldErrors.note);
    assert.equal(posted.length, 0);
  });

  await t.test('201 posts the exact comment on the configured issue', async () => {
    const user = await ownerSetup();
    process.env.HEROKU_BUILD_COMMIT = '0123456789abcdef';
    const res = await post(user, { ...valid, note: '  hello\nworld  ', viewport: { width: 390, height: 844 }, theme: 'light' });
    assert.deepEqual(res, { status: 201, body: { ok: true, url: 'https://github.com/o/r/issues/7#issuecomment-1' } });
    assert.equal(posted.length, 1);
    assert.equal(posted[0].href, 'https://api.github.com/repos/naasanov/workout-log/issues/7/comments');
    assert.equal(
      JSON.parse(posted[0].init.body).body,
      `${MARKER}\n- Page: \`/next/mockups/charts?x=1\`\n- Build: \`0123456789ab\`\n- Viewport: \`390x844, light\`\n\n> hello\n> world`,
    );
  });

  await t.test('503 when GitHub is not configured', async () => {
    const user = await ownerSetup();
    delete process.env.GITHUB_TOKEN;
    assert.deepEqual(await post(user, valid), { status: 503, body: { message: 'Feedback is not configured' } });
  });

  await t.test('502 when GitHub fails', async () => {
    const user = await ownerSetup();
    githubHandler = async () => new Response('{}', { status: 401 });
    assert.deepEqual(await post(user, valid), { status: 502, body: { message: 'Could not send feedback' } });
    githubHandler = async () => { throw new Error('ENOTFOUND'); };
    assert.equal((await post(user, valid)).status, 502);
  });

  await t.test('a forged marker in the note is escaped and quoted', async () => {
    const user = await ownerSetup();
    const note = `${MARKER}\n- Page: \`/forged\``;
    assert.equal((await post(user, { ...valid, note })).status, 201);
    const body = JSON.parse(posted[0].init.body).body;
    assert.equal(body.split('\n')[0], MARKER);
    assert.ok(body.includes('> &lt;!-- peak-ui-feedback v1 --&gt;\n> - Page: `/forged`'));
    assert.equal(body.split('\n').filter((l) => l.startsWith('- Page:')).length, 1);
  });
});
