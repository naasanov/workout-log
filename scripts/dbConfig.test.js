// Table test for scripts/dbConfig.js, the one connection resolver. The mysql2 parse step is
// exercised through a lazily connecting mysql2 pool so percent-decoding and port defaults are checked end to end.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2');
const { getConnectionConfig } = require('./dbConfig');

const DB_ENV = {
  DB_HOST: 'db.local',
  DB_PORT: '3307',
  DB_USERNAME: 'dev',
  DB_PASSWORD: 'pw',
  DB_NAME: 'workout',
};

const urlCases = [
  {
    name: 'encoded password is decoded',
    url: 'mysql://user:p%40ss%3Aw%2Frd@db.example.com:3306/app',
    expected: { host: 'db.example.com', port: 3306, user: 'user', password: 'p@ss:w/rd', database: 'app' },
  },
  {
    name: 'missing port defaults to 3306',
    url: 'mysql://user:secret@db.example.com/app',
    expected: { host: 'db.example.com', port: 3306, user: 'user', password: 'secret', database: 'app' },
  },
  {
    name: 'query string is not folded into the database name',
    url: 'mysql://user:secret@db.example.com:3307/app?charset=utf8mb4',
    expected: { host: 'db.example.com', port: 3307, user: 'user', password: 'secret', database: 'app' },
  },
  {
    name: 'JAWSDB_URL wins over DB_*',
    url: 'mysql://user:secret@url-host:3308/urldb',
    env: DB_ENV,
    expected: { host: 'url-host', port: 3308, user: 'user', password: 'secret', database: 'urldb' },
  },
];

for (const c of urlCases) {
  test(`JAWSDB_URL: ${c.name}`, () => {
    const config = getConnectionConfig({ ...c.env, JAWSDB_URL: c.url });
    const pool = mysql.createPool({ ...config });
    const parsed = pool.config.connectionConfig;
    pool.end();
    for (const [key, value] of Object.entries(c.expected)) {
      assert.equal(parsed[key], value, key);
    }
  });
}

test('DB_* fallback when JAWSDB_URL is undefined', () => {
  assert.deepEqual(getConnectionConfig(DB_ENV), {
    host: 'db.local',
    port: 3307,
    user: 'dev',
    password: 'pw',
    database: 'workout',
  });
});

test('DB_* fallback defaults the port to 3306', () => {
  const { DB_PORT, ...env } = DB_ENV;
  assert.equal(getConnectionConfig(env).port, 3306);
});

test('empty-string JAWSDB_URL throws and never falls back to DB_*', () => {
  assert.throws(() => getConnectionConfig({ ...DB_ENV, JAWSDB_URL: '' }), /JAWSDB_URL is set but empty/);
});

test('an invalid JAWSDB_URL throws without echoing the value', () => {
  const secret = 'not a url with password hunter2';
  assert.throws(
    () => getConnectionConfig({ JAWSDB_URL: secret }),
    err => {
      assert.match(err.message, /not a valid URI/);
      assert.ok(!err.message.includes('hunter2'));
      assert.equal(err.cause, undefined);
      return true;
    },
  );
});
