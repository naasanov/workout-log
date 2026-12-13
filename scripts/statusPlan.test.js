// Unit tests for the /status page parsers (client/src/features/status). Pure
// string logic, no database. Content assertions use a frozen copy of the plan in
// scripts/fixtures/status; the live docs/ files get format checks only.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parsePlan, classifyStatus, allItems, currentItem } = require('../client/src/features/status/plan.ts');
const { parseSetupDoc, findSection, tokenizeInline, parseBlocks, resolveHref } = require('../client/src/features/status/markup.ts');

const readFixture = (f) => fs.readFileSync(path.join(__dirname, 'fixtures', 'status', f), 'utf8');
const readLive = (f) => fs.readFileSync(path.join(__dirname, '..', 'docs', f), 'utf8');
const plan = parsePlan(readFixture('execution-plan.md'));
const sections = parseSetupDoc(readFixture('manual-setup.md'));

test('classifyStatus maps leading words to kinds', () => {
  assert.equal(classifyStatus('Done (2026-12-12)'), 'done');
  assert.equal(classifyStatus('Approved'), 'done');
  assert.equal(classifyStatus('In progress (x)'), 'in-progress');
  assert.equal(classifyStatus('Feedback'), 'in-progress');
  assert.equal(classifyStatus('Awaiting review'), 'review');
  assert.equal(classifyStatus('Awaiting owner: needs a token'), 'needs-owner');
  assert.equal(classifyStatus('Blocked: reason'), 'blocked');
  assert.equal(classifyStatus('Not started'), 'not-started');
  assert.equal(classifyStatus(''), 'not-started');
});

test('phases parse in order with their titles', () => {
  assert.deepEqual(plan.phases.map((p) => p.number), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(plan.phases[0].title, 'Foundation');
  assert.equal(plan.phases[3].title, 'Core tools');
});

test('tasks carry id, title, group and status', () => {
  const p0 = plan.phases[0];
  assert.deepEqual(p0.items.map((i) => i.id), ['0.1', '0.5', '0.2', '0.3', '0.4', '0.6']);
  const audit = p0.items[0];
  assert.equal(audit.title, 'Repo audit and baseline');
  assert.equal(audit.group, '0A');
  assert.equal(audit.status.kind, 'done');
  assert.ok(!audit.description.includes('Status:'));
  assert.equal(p0.items[1].status.kind, 'done');
  assert.equal(p0.items[2].status.kind, 'in-progress');
  assert.equal(p0.items[3].status.kind, 'not-started');
  // Phases with no "Parallel group" line leave group unset.
  assert.equal(plan.phases[8].items[0].group, undefined);
});

test('gates parse with numbers, titles and status', () => {
  const gates = allItems(plan).filter((i) => i.type === 'gate');
  assert.deepEqual(gates.map((g) => g.number), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(gates[0].title, 'Component library review');
  assert.match(gates[2].description, /real gym session/);
  assert.ok(gates.every((g) => g.status.kind === 'not-started'));
  assert.equal(plan.phases[1].items.at(-1).type, 'gate');
});

test('manual items strip the stop-sign marker and keep statuses', () => {
  const names = plan.manual.map((m) => m.name);
  assert.deepEqual(names, [
    'Staging environment',
    'Email provider',
    'Google sign-in setup',
    'Heroku read access',
    'OpenAI project for staging',
    'Demo account',
    'Shortcut templates',
    'Real account for Phase 9',
  ]);
  const byName = Object.fromEntries(plan.manual.map((m) => [m.name, m]));
  assert.equal(byName['Email provider'].blocking, true);
  assert.equal(byName['Google sign-in setup'].blocking, true);
  assert.equal(byName['Demo account'].blocking, false);
  assert.equal(byName['Staging environment'].status.kind, 'done');
  assert.equal(byName['Email provider'].status.kind, 'not-started');
});

test('every manual item has a matching manual-setup.md section with steps', () => {
  for (const item of plan.manual) {
    const section = findSection(sections, item.name);
    assert.ok(section, `no section for ${item.name}`);
    assert.ok(parseBlocks(section.body).some((b) => b.type === 'list'));
  }
});

test('open questions stop at the first ## subheading', () => {
  assert.equal(plan.questions.length, 6);
  assert.match(plan.questions[0], /^\*\*0\.1 audit decisions/);
  assert.ok(plan.questions.every((q) => !q.startsWith('Express')));
  assert.equal(plan.audit.title, '0.1 audit (2026-12-12)');
  assert.match(plan.audit.body, /\*\*Baseline\.\*\*/);
});

test('currentItem is the first item that is not done', () => {
  assert.equal(currentItem(plan).id, '0.2');
});

test('the live plan and manual-setup docs keep a parseable shape', () => {
  const live = parsePlan(readLive('execution-plan.md'));
  const liveSections = parseSetupDoc(readLive('manual-setup.md'));
  assert.deepEqual(live.phases.map((p) => p.number), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  for (const item of allItems(live)) {
    assert.ok(item.type === 'gate' || /^\d+\.\d+$/.test(item.id), `bad id ${item.id}`);
    assert.ok(item.status.kind, `no status on ${item.id ?? item.number}`);
  }
  assert.ok(live.manual.length > 0);
  for (const item of live.manual) assert.ok(findSection(liveSections, item.name), `no section for ${item.name}`);
  assert.ok(currentItem(live));
});

test('parsePlan never throws on garbage and handles Awaiting owner', () => {
  assert.deepEqual(parsePlan('').phases, []);
  const p = parsePlan('# Manual setup\n- **\u{1F6D1} Thing:** do it. Status: Awaiting owner (needs X)\n');
  assert.equal(p.manual[0].status.kind, 'needs-owner');
  assert.equal(p.manual[0].name, 'Thing');
  assert.equal(p.manual[0].blocking, true);
});

test('tokenizeInline renders bold, code, links and bare URLs as data', () => {
  const t = tokenizeInline('Run `x` **now** see [docs](./manual-setup.md) or https://a.b/c.');
  assert.deepEqual(t.map((x) => x.type), ['text', 'code', 'text', 'bold', 'text', 'link', 'text', 'link', 'text']);
  assert.equal(t[5].href, 'https://github.com/naasanov/workout-log/blob/overhaul/peak/docs/manual-setup.md');
  assert.equal(t[7].href, 'https://a.b/c');
  assert.equal(t[8].text, '.');
  assert.equal(JSON.stringify(t).includes('**'), false);
});

test('unsafe link schemes are not linked', () => {
  assert.equal(resolveHref('javascript:alert'), null);
  assert.deepEqual(tokenizeInline('[x](javascript:alert)'), [{ type: 'text', text: 'x' }]);
});

test('parseBlocks nests sub-bullets under numbered steps', () => {
  const g = findSection(sections, 'Google sign-in setup');
  const [list] = parseBlocks(g.body);
  assert.equal(list.ordered, true);
  assert.ok(list.items.some((i) => i.children.length > 0));
});
