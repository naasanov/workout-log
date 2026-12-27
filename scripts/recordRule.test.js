// Pure unit tests for the record rule in shared/pure/recordRule.ts (no database).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
require('ts-node').register({ transpileOnly: true });
const { compareRecord, bestPoint, markPRs } = require('../shared/pure/recordRule');

const wr = (weight, reps) => ({ weight, reps });

test('weight_reps: more weight wins whatever the reps, then more reps at equal weight', () => {
  assert.ok(compareRecord('weight_reps', wr(120, 1), wr(115, 12)) > 0);
  assert.ok(compareRecord('weight_reps', wr(115, 12), wr(115, 10)) > 0);
  assert.ok(compareRecord('weight_reps', wr(115, 10), wr(115, 12)) < 0);
  assert.ok(compareRecord('weight_reps', wr(110, 20), wr(115, 1)) < 0);
  assert.equal(compareRecord('weight_reps', wr(115, 10), wr(115, 10)), 0);
  assert.equal(compareRecord('weight_reps', wr(100.5, 8.5), wr(100.5, 8.5)), 0);
  assert.ok(compareRecord('weight_reps', wr(100, 8.5), wr(100, 8)) > 0);
});

test('bodyweight_reps: added load wins, null counts as 0, assisted is negative', () => {
  assert.ok(compareRecord('bodyweight_reps', wr(25, 5), wr(null, 20)) > 0);
  assert.ok(compareRecord('bodyweight_reps', wr(null, 20), wr(25, 5)) < 0);
  assert.ok(compareRecord('bodyweight_reps', wr(-30, 5), wr(-40, 12)) > 0);
  assert.ok(compareRecord('bodyweight_reps', wr(null, 8), wr(-10, 30)) > 0);
  assert.equal(compareRecord('bodyweight_reps', wr(null, 8), wr(0, 8)), 0);
  assert.ok(compareRecord('bodyweight_reps', wr(0, 9), wr(null, 8)) > 0);
});

test('time: longer wins', () => {
  assert.ok(compareRecord('time', { duration_s: 90 }, { duration_s: 60 }) > 0);
  assert.ok(compareRecord('time', { duration_s: 60 }, { duration_s: 90 }) < 0);
  assert.equal(compareRecord('time', { duration_s: 60 }, { duration_s: 60, weight: 5 }), 0);
});

test('distance: more carried weight wins (empty is 0), then further', () => {
  assert.ok(compareRecord('distance', { weight: 50, distance_m: 10 }, { weight: null, distance_m: 500 }) > 0);
  assert.ok(compareRecord('distance', { weight: null, distance_m: 40 }, { weight: 0, distance_m: 30 }) > 0);
  assert.equal(compareRecord('distance', { weight: 20, distance_m: 30 }, { weight: 20, distance_m: 30 }), 0);
  assert.ok(compareRecord('distance', { weight: 20, distance_m: 30 }, { weight: 20, distance_m: 31 }) < 0);
});

test('bestPoint returns null for none and the earliest of equal points', () => {
  assert.equal(bestPoint('weight_reps', []), null);
  const points = [{ id: 1, ...wr(100, 5) }, { id: 2, ...wr(110, 3) }, { id: 3, ...wr(110, 3) }, { id: 4, ...wr(90, 10) }];
  assert.equal(bestPoint('weight_reps', points).id, 2);
});

test('markPRs: first point is the baseline, a PR strictly beats every earlier point, ties are not PRs', () => {
  assert.deepEqual(markPRs('weight_reps', []), []);
  assert.deepEqual(markPRs('weight_reps', [wr(100, 5)]), [false]);
  assert.deepEqual(
    markPRs('weight_reps', [wr(100, 5), wr(100, 5), wr(95, 12), wr(100, 6), wr(105, 1), wr(105, 1), wr(100, 20)]),
    [false, false, false, true, true, false, false],
  );
  assert.deepEqual(markPRs('time', [{ duration_s: 30 }, { duration_s: 45 }, { duration_s: 45 }, { duration_s: 40 }]), [false, true, false, false]);
  assert.deepEqual(markPRs('bodyweight_reps', [wr(-40, 5), wr(-30, 5), wr(-35, 12)]), [false, true, false]);
});
