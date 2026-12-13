// Prepares the end-to-end database: creates the schema if missing, runs scripts/migrate.js,
// then empties and reseeds it (seeds/e2e.js). Used by the Playwright global setup and
// runnable by hand: `node scripts/e2eDb.js` (or `--reseed` for just the seed step). The schema name must contain "_test".
'use strict';

const testDb = require('./testDb');

const E2E_DB_NAME = 'workout_log_e2e_test';

async function prepareE2eDb() {
  if (process.env.DB_NAME === undefined) process.env.DB_NAME = E2E_DB_NAME;
  await testDb.setupTestDb();
  await reseedE2eDb();
}

/** Empties and reseeds the already-migrated e2e schema. */
async function reseedE2eDb({ today } = {}) {
  const mysql = require('mysql2/promise');
  const { seedE2e } = require('../seeds/e2e');
  testDb.applyTestEnv();
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: parseInt(process.env.DB_PORT, 10),
    user: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
  });
  try {
    await seedE2e(conn, { today });
  } finally {
    await conn.end();
  }
}

if (require.main === module) {
  // --reseed skips schema creation and migration; used between spec files.
  (process.argv.includes('--reseed') ? reseedE2eDb() : prepareE2eDb())
    .then(() => console.log(`e2e database ready: ${process.env.DB_NAME}`))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}

module.exports = { prepareE2eDb, reseedE2eDb, E2E_DB_NAME };
