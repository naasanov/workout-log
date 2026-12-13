// shared/pure is imported by the client at runtime, so it must stay free of zod,
// node builtins and anything outside itself. Also covers its conversion and 1RM math.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { builtinModules } = require('node:module');

const PURE_DIR = path.join(__dirname, '..', 'shared', 'pure');

function importSpecifiers(source) {
  const specs = [];
  const re = /(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|require\(\s*['"]([^'"]+)['"]\s*\)/g;
  let m;
  while ((m = re.exec(source))) specs.push(m[1] ?? m[2] ?? m[3] ?? m[4]);
  return specs;
}

test('shared/pure files import only siblings', () => {
  const files = fs.readdirSync(PURE_DIR).filter(f => f.endsWith('.ts'));
  assert.ok(files.length > 0);
  for (const file of files) {
    for (const spec of importSpecifiers(fs.readFileSync(path.join(PURE_DIR, file), 'utf8'))) {
      assert.ok(spec !== 'zod' && !spec.startsWith('zod/'), `${file} imports zod`);
      const bare = spec.replace(/^node:/, '').split('/')[0];
      assert.ok(!spec.startsWith('node:') && !builtinModules.includes(bare), `${file} imports node builtin ${spec}`);
      assert.ok(spec.startsWith('./'), `${file} imports ${spec}; only './' siblings are allowed`);
      const resolved = path.resolve(PURE_DIR, spec);
      assert.ok(resolved.startsWith(PURE_DIR + path.sep), `${file} imports outside shared/pure: ${spec}`);
    }
  }
});

const { lbToKg, kgToLb, toDisplayWeight, toStoredLb, fromStoredLb, KG_PER_LB } = require('../shared/pure/units.ts');
const { estimate1RM } = require('../shared/pure/oneRepMax.ts');
const { scaleMacros, round2 } = require('../shared/pure/macros.ts');

test('lb/kg conversion', () => {
  assert.equal(KG_PER_LB, 0.45359237);
  assert.ok(Math.abs(lbToKg(100) - 45.359237) < 1e-9);
  assert.ok(Math.abs(kgToLb(lbToKg(187.5)) - 187.5) < 1e-9);
  assert.equal(lbToKg(0), 0);
});

test('toDisplayWeight rounds to one decimal in the requested unit', () => {
  assert.equal(toDisplayWeight(225, 'lb'), 225);
  assert.equal(toDisplayWeight(225.04, 'lb'), 225);
  assert.equal(toDisplayWeight(225, 'kg'), 102.1);
  assert.equal(toDisplayWeight(135, 'kg'), 61.2);
});

test('toStoredLb and fromStoredLb round trip kg exactly to display precision', () => {
  assert.equal(toStoredLb(135, 'lb'), 135);
  assert.ok(Math.abs(toStoredLb(100, 'kg') - 220.46226218487757) < 1e-9);
  assert.equal(fromStoredLb(225, 'lb'), 225);
  assert.equal(fromStoredLb(225.04, 'lb'), 225.04);
  assert.equal(fromStoredLb(220.46226218487757, 'kg'), 100);
  for (const kg of [0, 20, 57.5, 100, 182.4, 317.125]) {
    assert.equal(fromStoredLb(toStoredLb(kg, 'kg'), 'kg'), kg);
  }
});

test('estimate1RM uses Epley and falls back to the weight without reps', () => {
  assert.equal(estimate1RM(null, 5), null);
  assert.equal(estimate1RM(200, null), 200);
  assert.equal(estimate1RM(200, 0), 200);
  assert.equal(estimate1RM(200, 1), 207);
  assert.equal(estimate1RM(150, 10), 200);
});

test('scaleMacros scales every field and keeps absent micros null', () => {
  assert.deepEqual(
    scaleMacros({ calories: 100, protein_g: 10, carbs_g: 20, fat_g: 5, fiber_g: 2 }, 1.5),
    { calories: 150, protein_g: 15, carbs_g: 30, fat_g: 7.5, fiber_g: 3, sugar_g: null, sodium_mg: null },
  );
  assert.equal(round2(1.234), 1.23);
});
