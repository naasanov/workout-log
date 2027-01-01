// buildIssueTitle (routes/feedback.ts) builds the GitHub issue title for a
// feedback submission: `[category][tool] excerpt`. The repo is public, so the
// title names nobody. Pure function, no database or network access needed.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const db = require('../scripts/testDb');

let buildIssueTitle;

test.before(() => {
  ({ buildIssueTitle } = db.requireTs(path.join(__dirname, '../routes/feedback.ts')));
});

test('buildIssueTitle tags only the category and tool', () => {
  const title = buildIssueTitle(
    { category: 'bug', tool: 'nutrition', message: 'Totals wrap to two lines on mobile' },
  );
  assert.equal(title, '[bug][nutrition] Totals wrap to two lines on mobile');
});

test('buildIssueTitle falls back to "other" for missing category/tool', () => {
  const title = buildIssueTitle(
    { category: undefined, tool: undefined, message: 'Hello' },
  );
  assert.equal(title, '[other][other] Hello');
});

test('buildIssueTitle truncates a long message with "..." at 60 characters', () => {
  const longMessage = 'x'.repeat(80);
  const title = buildIssueTitle(
    { category: 'ui', tool: 'body-weight', message: longMessage },
  );
  const expectedExcerpt = 'x'.repeat(60);
  assert.equal(title, `[ui][body-weight] ${expectedExcerpt}...`);
  assert.ok(!title.endsWith('x...'.repeat(2)));
});

test('buildIssueTitle does not truncate a message at exactly 60 characters', () => {
  const message = 'y'.repeat(60);
  const title = buildIssueTitle(
    { category: 'other', tool: 'other', message },
  );
  assert.equal(title, `[other][other] ${message}`);
  assert.ok(!title.endsWith('...'));
});

test('buildIssueTitle replaces newlines in the excerpt with spaces', () => {
  const title = buildIssueTitle(
    { category: 'bug', tool: 'chat-history', message: 'Line one\nLine two\nLine three' },
  );
  assert.equal(title, '[bug][chat-history] Line one Line two Line three');
});
