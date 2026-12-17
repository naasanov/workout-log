// Prepares the e2e schema (create, migrate, seed), then boots the real server with fake
// externals and the Vite dev client. The returned function stops both processes.
import { execFileSync, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  CLIENT_DIR, CLIENT_PORT, CLIENT_URL, FAKE_GOOGLE_IDENTITY_FILE, FAKE_LLM_SCRIPT_FILE, REPO_ROOT, SERVER_PORT, SERVER_URL, dbEnv,
} from './support/env';

async function waitFor(url: string, label: string, procs: ChildProcess[], timeoutMs = 120_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const p of procs) {
      if (p.exitCode !== null) throw new Error(`${label}: a dev process exited early with code ${p.exitCode}`);
    }
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${label} did not respond at ${url} within ${timeoutMs}ms`);
}

export default async function globalSetup(): Promise<() => Promise<void>> {
  const env = dbEnv();
  execFileSync('node', ['scripts/e2eDb.js'], { cwd: REPO_ROOT, env, stdio: 'inherit' });

  fs.mkdirSync(path.dirname(FAKE_LLM_SCRIPT_FILE), { recursive: true });
  fs.writeFileSync(FAKE_LLM_SCRIPT_FILE, '[]');
  fs.writeFileSync(FAKE_GOOGLE_IDENTITY_FILE, '{}');

  const logDir = path.dirname(FAKE_LLM_SCRIPT_FILE);
  const logs = [fs.openSync(path.join(logDir, 'server.log'), 'w'), fs.openSync(path.join(logDir, 'client.log'), 'w')];

  const server = spawn('node', ['-r', 'ts-node/register/transpile-only', 'index.ts'], {
    cwd: REPO_ROOT,
    env: {
      ...env,
      PORT: String(SERVER_PORT),
      FRONTEND_URL: CLIENT_URL,
      PEAK_FAKE_EXTERNALS: '1',
      PEAK_FAKE_LLM_SCRIPT: FAKE_LLM_SCRIPT_FILE,
      PEAK_FAKE_GOOGLE_IDENTITY: FAKE_GOOGLE_IDENTITY_FILE,
    },
    stdio: ['ignore', logs[0], logs[0]],
  });

  const client = spawn(
    path.join(CLIENT_DIR, 'node_modules', '.bin', 'vite'),
    ['--port', String(CLIENT_PORT), '--strictPort', '--host', 'localhost'],
    {
      cwd: CLIENT_DIR,
      env: { ...process.env, VITE_API_URL: `${SERVER_URL}/api` },
      stdio: ['ignore', logs[1], logs[1]],
    },
  );

  const stop = async () => {
    for (const p of [server, client]) if (p.exitCode === null) p.kill('SIGTERM');
    for (const fd of logs) fs.closeSync(fd);
  };

  try {
    await Promise.all([
      waitFor(`${SERVER_URL}/api`, 'server', [server]),
      waitFor(CLIENT_URL, 'client', [client]),
    ]);
  } catch (err) {
    await stop();
    throw new Error(`${(err as Error).message} (logs in ${logDir})`);
  }
  return stop;
}
