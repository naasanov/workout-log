'use strict';

// The one connection resolver for database.ts, migrate.js and redactOldChatImages.js.
// JAWSDB_URL, when defined at all, is the only source and goes to mysql2 as a URI; DB_* is the dev fallback.
// The URL and password never appear in an error message.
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

// Server-level connection (no database selected) for creating and dropping schemas.
function getAdminConfig(env = process.env) {
  return {
    host: env.DB_HOST,
    port: env.DB_PORT ? parseInt(env.DB_PORT, 10) : 3306,
    user: env.DB_USERNAME,
    password: env.DB_PASSWORD,
  };
}

module.exports = { getConnectionConfig, getAdminConfig };
