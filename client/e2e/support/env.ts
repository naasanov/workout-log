// Ports, URLs and paths shared by the Playwright config, global setup and fixtures.
// Ports sit away from the dev defaults (3000, 3001, 4000, 5055) and can be overridden.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const CLIENT_DIR = path.resolve(here, '..', '..');
export const REPO_ROOT = path.resolve(CLIENT_DIR, '..');

export const SERVER_PORT = Number(process.env.E2E_SERVER_PORT ?? 4317);
export const CLIENT_PORT = Number(process.env.E2E_CLIENT_PORT ?? 3317);

// localhost (not 127.0.0.1) on both: the session cookie is shared across ports of one host.
export const SERVER_URL = `http://localhost:${SERVER_PORT}`;
export const CLIENT_URL = `http://localhost:${CLIENT_PORT}`;

export const E2E_DB_NAME = process.env.E2E_DB_NAME ?? 'workout_log_e2e_test';

/** JSON queue read by the server's fake assistant; written by tests through the fixtures. */
export const FAKE_LLM_SCRIPT_FILE = path.join(CLIENT_DIR, 'test-results', 'fake-llm-script.json');

/** JSON identity read by the server's fake Google service; written by tests through the fixtures. */
export const FAKE_GOOGLE_IDENTITY_FILE = path.join(CLIENT_DIR, 'test-results', 'fake-google-identity.json');

// Mirrors seeds/e2e.js, which is CommonJS and not importable from this ESM project.
export const SEEDED_USER = { email: 'e2e-seeded@example.com', password: 'e2e-password-1', inviteCode: 'SEEDED22' };
export const EMPTY_USER = { email: 'e2e-empty@example.com', password: 'e2e-password-1' };

/** Process env for anything that touches the e2e database: DB_* defaults plus the legacy refresh secret. */
export function dbEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  // A leaked production URL would take precedence over DB_* in database.ts.
  delete env.JAWSDB_URL;
  env.DB_HOST ??= '127.0.0.1';
  env.DB_PORT ??= '3307';
  env.DB_USERNAME ??= 'root';
  env.DB_PASSWORD ??= 'root';
  env.DB_NAME = E2E_DB_NAME;
  env.REFRESH_TOKEN_SECRET ??= 'e2e-refresh-token-secret';
  return env;
}
