// The external-service registry picks fakes under PEAK_FAKE_EXTERNALS=1 and the fakes behave
// deterministically. Pure: needs no database or network.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../scripts/testDb');

// The registry refuses fakes when a hosted database URL is present.
delete process.env.JAWSDB_URL;

const registry = db.requireTs('services/external/index.ts');
const real = db.requireTs('services/external/real.ts');
const fakes = db.requireTs('services/external/fakes/index.ts');

function withFlag(value, fn) {
  const prev = process.env.PEAK_FAKE_EXTERNALS;
  if (value === undefined) delete process.env.PEAK_FAKE_EXTERNALS;
  else process.env.PEAK_FAKE_EXTERNALS = value;
  const restore = () => {
    if (prev === undefined) delete process.env.PEAK_FAKE_EXTERNALS;
    else process.env.PEAK_FAKE_EXTERNALS = prev;
  };
  return Promise.resolve().then(fn).finally(restore);
}

test('registry returns real clients unless PEAK_FAKE_EXTERNALS=1', async () => {
  await withFlag(undefined, () => assert.equal(registry.external(), real.realExternals));
  await withFlag('0', () => assert.equal(registry.external(), real.realExternals));
  await withFlag('1', () => assert.equal(registry.external(), fakes.fakeExternals));
});

test('the flag is read on every call', async () => {
  await withFlag('1', () => assert.equal(registry.useFakeExternals(), true));
  await withFlag(undefined, () => assert.equal(registry.useFakeExternals(), false));
});

test('fakes refuse to load with a hosted database URL set', async () => {
  process.env.JAWSDB_URL = 'mysql://u:p@example.invalid/db';
  try {
    await withFlag('1', () => assert.throws(() => registry.external(), /not allowed with JAWSDB_URL/));
  } finally {
    delete process.env.JAWSDB_URL;
  }
});

test('every service has both a real and a fake implementation', () => {
  assert.deepEqual(Object.keys(fakes.fakeExternals).sort(), Object.keys(real.realExternals).sort());
  for (const key of Object.keys(real.realExternals)) {
    assert.deepEqual(
      Object.keys(fakes.fakeExternals[key]).sort(),
      Object.keys(real.realExternals[key]).sort(),
      `${key} fake and real expose the same methods`,
    );
  }
});

test('fake food data answers searches, portions and barcodes deterministically', async () => {
  const { food } = fakes.fakeExternals;
  const results = await food.searchUsdaOrOff('chicken breast');
  assert.equal(results[0].name, 'Chicken breast, roasted');
  assert.equal(results[0].portions, undefined);
  assert.deepEqual(await food.searchUsdaOrOff('zzz'), []);
  assert.equal((await food.usdaPortions('900001'))[0].label, 'breast');
  assert.equal((await food.lookupBarcode(fakes.FAKE_BARCODE)).name, 'Fake Protein Bar');
  assert.equal(await food.lookupBarcode('123'), null);
});

test('fake GitHub records issues with increasing numbers', async () => {
  fakes.resetFakeGithub();
  const a = await fakes.fakeExternals.github.createIssue({ repo: 'o/r', title: 'a', body: 'b', labels: [] });
  const b = await fakes.fakeExternals.github.createIssue({ repo: 'o/r', title: 'c', body: 'd', labels: [] });
  assert.equal(a.ok && b.ok, true);
  assert.equal(b.number, a.number + 1);
  assert.equal(fakes.fakeGithubIssues.length, 2);
});

test('fake language model plays the script through the real tool loop', async () => {
  const { streamText, tool, stepCountIs } = require('ai');
  const { z } = require('zod');
  fakes.setFakeLlmScript([
    { toolCalls: [{ toolName: 'echo', input: { value: 'hi' } }] },
    { text: 'Done: hi' },
  ]);
  let executed = null;
  const result = streamText({
    model: fakes.fakeExternals.llm.languageModel('fake-model'),
    prompt: 'go',
    stopWhen: [stepCountIs(5)],
    tools: {
      echo: tool({
        description: 'echo',
        inputSchema: z.object({ value: z.string() }),
        execute: async ({ value }) => {
          executed = value;
          return { value };
        },
      }),
    },
  });
  assert.equal(await result.text, 'Done: hi');
  assert.equal(executed, 'hi');
  assert.equal(fakes.fakeLlmCalls.length, 2);
});

test('an empty script yields the default reply, streamed or generated', async () => {
  const { streamText, generateText } = require('ai');
  const model = fakes.fakeExternals.llm.languageModel('m');
  fakes.resetFakeLlm();
  assert.equal(await streamText({ model, prompt: 'x' }).text, fakes.DEFAULT_FAKE_REPLY);
  fakes.setFakeLlmScript([{ text: 'generated' }]);
  assert.equal((await generateText({ model, prompt: 'x' })).text, 'generated');
});

test('script file queue is consumed in order when PEAK_FAKE_LLM_SCRIPT is set', async () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const { streamText } = require('ai');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fake-llm-')), 'script.json');
  fs.writeFileSync(file, JSON.stringify([{ text: 'first' }, { text: 'second' }]));
  process.env.PEAK_FAKE_LLM_SCRIPT = file;
  try {
    const model = fakes.fakeExternals.llm.languageModel('m');
    assert.equal(await streamText({ model, prompt: 'a' }).text, 'first');
    assert.equal(await streamText({ model, prompt: 'b' }).text, 'second');
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), []);
  } finally {
    delete process.env.PEAK_FAKE_LLM_SCRIPT;
  }
});

test('fake Google redirects back to the callback and enforces PKCE', async () => {
  const { createHash } = require('crypto');
  const { google } = fakes.fakeExternals;
  fakes.resetFakeGoogle();
  const verifier = 'v'.repeat(48);
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const url = new URL(google.authorizationUrl({ state: 's1', codeChallenge: challenge, redirectUri: 'http://app.test/api/auth/google/callback' }));
  assert.equal(`${url.origin}${url.pathname}`, 'http://app.test/api/auth/google/callback');
  assert.equal(url.searchParams.get('state'), 's1');
  const code = url.searchParams.get('code');
  assert.equal(await google.exchangeCode({ code, codeVerifier: 'wrong', redirectUri: 'x' }), null);
  const again = new URL(google.authorizationUrl({ state: 's2', codeChallenge: challenge, redirectUri: 'http://app.test/cb' }));
  fakes.setFakeGoogleIdentity({ email: 'x@example.com', emailVerified: false });
  const identity = await google.exchangeCode({ code: again.searchParams.get('code'), codeVerifier: verifier, redirectUri: 'x' });
  assert.equal(identity.email, 'x@example.com');
  assert.equal(identity.emailVerified, false);
  fakes.resetFakeGoogle();
});

test('real Google ID token claims are checked for issuer, audience and expiry', () => {
  const { readGoogleIdToken } = real;
  const token = (claims) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
  const good = { iss: 'https://accounts.google.com', aud: 'cid', exp: 2000, sub: '1', email: 'a@b.co', email_verified: true, name: 'A' };
  assert.deepEqual(readGoogleIdToken(token(good), 'cid', 1000), { sub: '1', email: 'a@b.co', emailVerified: true, name: 'A' });
  assert.ok(readGoogleIdToken(token({ ...good, iss: 'accounts.google.com' }), 'cid', 1000));
  assert.equal(readGoogleIdToken(token({ ...good, iss: 'https://evil.example' }), 'cid', 1000), null);
  assert.equal(readGoogleIdToken(token(good), 'other', 1000), null);
  assert.equal(readGoogleIdToken(token(good), 'cid', 3000), null);
  assert.equal(readGoogleIdToken('garbage', 'cid', 1000), null);
  assert.equal(readGoogleIdToken(token({ ...good, email_verified: false }), 'cid', 1000).emailVerified, false);
});
