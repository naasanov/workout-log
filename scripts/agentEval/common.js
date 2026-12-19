// Shared helpers for the assistant speed evaluation scripts (see README.md).
'use strict';

const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.join(__dirname, '..', '..');
const DEFAULT_OUT_DIR = '/tmp/peak-eval';

function parseDbUrl(raw) {
  const u = new URL(raw);
  return {
    host: u.hostname,
    port: u.port ? parseInt(u.port, 10) : 3306,
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: decodeURIComponent(u.pathname.replace(/^\//, '')),
  };
}

/** True when the URL names the same server and schema as JAWSDB_URL (production). */
function isProductionDb(raw, env = process.env) {
  const prod = env.JAWSDB_URL;
  if (!prod) return false;
  if (raw === prod) return true;
  try {
    const a = parseDbUrl(raw);
    const b = parseDbUrl(prod);
    return a.host === b.host && a.port === b.port && a.database === b.database;
  } catch {
    return false;
  }
}

function requireDbUrl(name, env = process.env) {
  const raw = env[name];
  if (!raw) throw new Error(`${name} is not set`);
  if (isProductionDb(raw, env)) {
    throw new Error(`${name} points at JAWSDB_URL (production); refusing to run`);
  }
  return raw;
}

/** Output must never land inside the repo: eval sets hold real user chats. */
function resolveOutDir(dir) {
  const resolved = path.resolve(dir || DEFAULT_OUT_DIR);
  const rel = path.relative(REPO_ROOT, resolved);
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
    throw new Error(`Refusing to write evaluation data inside the repo (${resolved}); use a directory outside it`);
  }
  fs.mkdirSync(resolved, { recursive: true });
  return resolved;
}

function parseArgs(argv, spec) {
  const out = {};
  for (const [key, def] of Object.entries(spec)) out[key] = def.default;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) throw new Error(`Unexpected argument ${arg}`);
    const key = arg.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const def = spec[key];
    if (!def) throw new Error(`Unknown option ${arg}`);
    if (def.type === 'boolean') out[key] = true;
    else {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      out[key] = def.type === 'number' ? Number(value) : value;
      if (def.type === 'number' && !Number.isFinite(out[key])) throw new Error(`${arg} needs a number`);
    }
  }
  return out;
}

function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function stamp(now = new Date()) {
  return now.toISOString().replace(/[:.]/g, '-');
}

module.exports = {
  REPO_ROOT, DEFAULT_OUT_DIR, parseDbUrl, isProductionDb, requireDbUrl, resolveOutDir, parseArgs, percentile, stamp,
};
