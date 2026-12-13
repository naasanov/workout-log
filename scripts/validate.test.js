// Pure unit tests for utils/validate.ts and middleware/errorHandler.ts. No database needed.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { z } = require('zod');
const { requireTs } = require('./testDb');

const { parseBody, parseQuery, parseParams, ValidationError, validate } = requireTs('utils/validate.ts');
const { errorHandler, defaultEmptyBody } = requireTs('middleware/errorHandler.ts');

const schema = z.object({
  name: z.string().min(1),
  nested: z.object({ count: z.number().int() }),
});

function catchError(fn) {
  try { fn(); } catch (e) { return e; }
  assert.fail('expected a throw');
}

test('parseBody returns parsed data on success', () => {
  const out = parseBody(schema, { body: { name: 'a', nested: { count: 2 } } });
  assert.deepEqual(out, { name: 'a', nested: { count: 2 } });
});

test('failure throws ValidationError keyed by dotted path with a message naming the first field', () => {
  const err = catchError(() => parseBody(schema, { body: { name: 'a', nested: { count: 'x' } } }));
  assert.ok(err instanceof ValidationError);
  assert.deepEqual(Object.keys(err.fieldErrors), ['nested.count']);
  assert.equal(typeof err.fieldErrors['nested.count'], 'string');
  assert.match(err.message, /nested\.count/);
});

test('parseQuery and parseParams read req.query and req.params', () => {
  assert.deepEqual(parseQuery(z.object({ q: z.string() }), { query: { q: 'x' } }), { q: 'x' });
  const err = catchError(() => parseParams(z.object({ id: z.coerce.number().int() }), { params: { id: 'abc' } }));
  assert.ok('id' in err.fieldErrors);
});

function fakeRes() {
  return {
    headersSent: false,
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('errorHandler answers ValidationError with 400 and the exact shape', () => {
  const err = catchError(() => parseBody(schema, { body: {} }));
  const res = fakeRes();
  errorHandler(err, { method: 'POST', originalUrl: '/x' }, res, () => {});
  assert.equal(res.code, 400);
  assert.deepEqual(Object.keys(res.body).sort(), ['fieldErrors', 'message']);
  assert.ok('name' in res.body.fieldErrors && 'nested' in res.body.fieldErrors);
});

test('errorHandler answers unknown errors with a JSON 500', (t) => {
  t.mock.method(console, 'error', () => {});
  const res = fakeRes();
  errorHandler(new Error('boom'), { method: 'GET', originalUrl: '/x' }, res, () => {});
  assert.equal(res.code, 500);
  assert.deepEqual(res.body, { message: 'Internal server error' });
});

test('errorHandler keeps 4xx statuses from Express itself', () => {
  const res = fakeRes();
  const err = Object.assign(new SyntaxError('Unexpected token'), { status: 400 });
  errorHandler(err, { method: 'POST', originalUrl: '/x' }, res, () => {});
  assert.equal(res.code, 400);
  assert.equal(res.body.message, 'Unexpected token');
});

test('validate middleware passes parsed body on success and the error to next on failure', () => {
  const mw = validate({ body: schema });
  const req = { body: { name: 'a', nested: { count: 1 } } };
  const res = { locals: {} };
  let nextArg = 'unset';
  mw(req, res, (a) => { nextArg = a; });
  assert.equal(nextArg, undefined);
  assert.deepEqual(res.locals.validated.body, req.body);

  mw({ body: {} }, { locals: {} }, (a) => { nextArg = a; });
  assert.ok(nextArg instanceof ValidationError);
});

test('defaultEmptyBody fills an undefined body', () => {
  const req = {};
  defaultEmptyBody(req, {}, () => {});
  assert.deepEqual(req.body, {});
});
