// Shared Playwright fixtures: signing in as the seeded or empty user, reseeding the
// database, and scripting the fake assistant. Import `test` and `expect` from here.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { test as base, expect } from '@playwright/test';
import type { BrowserContext, Page } from '@playwright/test';
import {
  EMPTY_USER, FAKE_GOOGLE_IDENTITY_FILE, FAKE_LLM_SCRIPT_FILE, REPO_ROOT, SEEDED_USER, SERVER_URL, dbEnv,
} from './env';

export { expect };

/** One answer from the fake model, consumed by one agent step (one model call). */
export interface FakeLlmStep {
  text?: string;
  toolCalls?: Array<{ toolName: string; input: unknown }>;
  /** Pause before each streamed chunk, to pace a reply. */
  delayMs?: number;
  /** End the step with a provider error. */
  error?: string;
}

/** Empties and reseeds the e2e schema. Sessions are wiped too, so sign in again afterwards. */
export function resetData(): void {
  execFileSync('node', ['scripts/e2eDb.js', '--reseed'], { cwd: REPO_ROOT, env: dbEnv(), stdio: 'pipe' });
}

/** Replaces the fake assistant's queue; pass [] to clear it (an empty queue answers with a default reply). */
export function scriptAssistant(steps: FakeLlmStep[]): void {
  fs.writeFileSync(FAKE_LLM_SCRIPT_FILE, JSON.stringify(steps));
}

/** Sets the identity the fake Google service returns for the next sign-ins; {} restores the default. */
export function scriptGoogle(identity: { sub?: string; email?: string; emailVerified?: boolean; name?: string | null }): void {
  fs.writeFileSync(FAKE_GOOGLE_IDENTITY_FILE, JSON.stringify(identity));
}

/** Logs in through the real auth endpoint so the context holds the server's refresh cookie. */
export async function signInContext(
  context: BrowserContext,
  user: { email: string; password: string } = SEEDED_USER,
): Promise<void> {
  const res = await context.request.post(`${SERVER_URL}/api/auth/login`, { data: user });
  if (!res.ok()) throw new Error(`e2e sign-in failed for ${user.email}: ${res.status()}`);
}

type Fixtures = {
  /** A page already signed in as the seeded, data-rich user. */
  seededPage: Page;
  /** A page already signed in as the brand-new user with no data. */
  emptyPage: Page;
  scriptAssistant: typeof scriptAssistant;
  resetData: typeof resetData;
};

export const test = base.extend<Fixtures>({
  seededPage: async ({ context, page }, use) => {
    await signInContext(context, SEEDED_USER);
    await use(page);
  },
  emptyPage: async ({ context, page }, use) => {
    await signInContext(context, EMPTY_USER);
    await use(page);
  },
  scriptAssistant: async ({}, use) => {
    scriptAssistant([]);
    await use(scriptAssistant);
    scriptAssistant([]);
  },
  resetData: async ({}, use) => {
    await use(resetData);
  },
});
