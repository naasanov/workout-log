'use strict';

// The single database connection resolver, shared by database.ts, scripts/migrate.js and
// scripts/redactOldChatImages.js. JAWSDB_URL, when defined at all, is the only source and
// is handed to mysql2 as a URI, which decodes percent-escapes and defaults a missing port.
// DB_* is the local-dev fallback. The URL and password are never placed in an error message.
function getConnectionConfig(env = process.env) {
  const url = env.JAWSDB_URL;
  if (url !== undefined) {
    if (url === '') {
      throw new Error('JAWSDB_URL is set but empty; unset it to use DB_* or provide a mysql:// URI');
    }
    try {
      new URL(url);
    } catch (_) {
      throw new Error('JAWSDB_URL is not a valid URI');
    }
    return { uri: url };
  }
  return {
    host: env.DB_HOST,
    port: env.DB_PORT ? parseInt(env.DB_PORT, 10) : 3306,
    user: env.DB_USERNAME,
    password: env.DB_PASSWORD,
    database: env.DB_NAME,
  };
}

module.exports = { getConnectionConfig };
