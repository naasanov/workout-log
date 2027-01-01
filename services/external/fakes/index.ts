// Deterministic fakes for every external service, selected by PEAK_FAKE_EXTERNALS=1.
import { tool } from 'ai';
import { z } from 'zod';
import { createHash } from 'crypto';
import fs from 'fs';
import type { EmailMessage, Externals, GithubIssueInput, GithubCommentInput, GoogleIdentity, HerokuBillingSnapshot } from '../types';
import type { UncMenuDay } from '../../nutrition/unc/scrape';
import { fakeLanguageModel } from './llm';
import {
  FAKE_FOODS, FAKE_BARCODE, FAKE_BARCODE_PRODUCT, FAKE_FATSECRET_SEARCH, FAKE_FATSECRET_DETAIL,
  FAKE_UNC_MENU_SLUG, FAKE_UNC_MENU_ITEMS, FAKE_UNC_RECIPES,
} from './fixtures';

export { setFakeLlmScript, resetFakeLlm, fakeLlmCalls, DEFAULT_FAKE_REPLY } from './llm';
export type { FakeLlmStep } from './llm';
export * from './fixtures';

/** Issues "created" through the fake GitHub service, in order. */
export const fakeGithubIssues: Array<GithubIssueInput & { number: number }> = [];

/** Issue comments "posted" through the fake GitHub service, in order. */
export const fakeGithubComments: GithubCommentInput[] = [];

export function resetFakeGithub(): void {
  fakeGithubIssues.length = 0;
  fakeGithubComments.length = 0;
}

export const DEFAULT_FAKE_HEROKU_SNAPSHOT: HerokuBillingSnapshot = {
  plans: [
    { kind: 'dyno', name: 'web (standard-1x)', quantity: 1, monthlyUsd: 25 },
    { kind: 'addon', name: 'jawsdb:kitefin', quantity: 1, monthlyUsd: 10 },
  ],
  invoices: [],
};

let fakeHerokuSnapshot: HerokuBillingSnapshot | null = DEFAULT_FAKE_HEROKU_SNAPSHOT;

/** Scripts what the fake Heroku billing service returns; null makes it report unavailable. */
export function setFakeHerokuSnapshot(snapshot: Partial<HerokuBillingSnapshot> | null): void {
  fakeHerokuSnapshot = snapshot ? { ...DEFAULT_FAKE_HEROKU_SNAPSHOT, ...snapshot } : null;
}

export function resetFakeHeroku(): void {
  fakeHerokuSnapshot = DEFAULT_FAKE_HEROKU_SNAPSHOT;
}

/** Messages "sent" through the fake email service, in order. */
export const fakeSentEmails: EmailMessage[] = [];

export function resetFakeEmail(): void {
  fakeSentEmails.length = 0;
}

export const DEFAULT_FAKE_GOOGLE_IDENTITY: GoogleIdentity = {
  sub: 'fake-google-sub',
  email: 'google-user@example.com',
  emailVerified: true,
  name: 'Fake Google User',
};

let fakeGoogleIdentity: GoogleIdentity | null = null;
// code -> PKCE challenge, so the fake rejects a verifier that does not match the start request.
const fakeGoogleCodes = new Map<string, string>();
let fakeGoogleCodeCounter = 0;

/** Scripts the identity the next code exchanges return; null restores the default. */
export function setFakeGoogleIdentity(identity: Partial<GoogleIdentity> | null): void {
  fakeGoogleIdentity = identity ? { ...DEFAULT_FAKE_GOOGLE_IDENTITY, ...identity } : null;
}

/** The ID token the fake native verifier accepts without scripting; it yields the current fake identity. */
export const FAKE_NATIVE_ID_TOKEN = 'fake-native-id-token';

// idToken -> claims the fake verifier returns; `aud` is checked against the allowed audiences like the real one.
const fakeNativeTokens = new Map<string, { identity: GoogleIdentity; aud: string | null }>();

/** Scripts what an ID token verifies to. aud null means "the first allowed audience". */
export function setFakeGoogleNativeToken(idToken: string, identity: Partial<GoogleIdentity> = {}, aud: string | null = null): void {
  fakeNativeTokens.set(idToken, { identity: { ...DEFAULT_FAKE_GOOGLE_IDENTITY, ...identity }, aud });
}

export function resetFakeGoogle(): void {
  fakeNativeTokens.clear();
  fakeGoogleIdentity = null;
  fakeGoogleCodes.clear();
}

// In e2e the test process writes the identity as JSON to the file named by PEAK_FAKE_GOOGLE_IDENTITY.
function currentFakeGoogleIdentity(): GoogleIdentity {
  const file = process.env.PEAK_FAKE_GOOGLE_IDENTITY;
  if (!fakeGoogleIdentity && file) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && typeof parsed === 'object') return { ...DEFAULT_FAKE_GOOGLE_IDENTITY, ...parsed };
    } catch {
      // no file or empty: fall through to the default
    }
  }
  return fakeGoogleIdentity ?? DEFAULT_FAKE_GOOGLE_IDENTITY;
}

function matchFoods(query: string) {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  return FAKE_FOODS.filter((f) => tokens.some((t) => f.name.toLowerCase().includes(t)));
}

/** Transcripts the fake title model was given, in order. */
export const fakeTitleCalls: Array<{ model: string; transcript: string }> = [];
let fakeTitle: string | Error | null = null;

/** Scripts the next titles; an Error makes the call fail, null restores the default (the first message). */
export function setFakeTitle(title: string | Error | null): void {
  fakeTitle = title;
}

export function resetFakeTitles(): void {
  fakeTitle = null;
  fakeTitleCalls.length = 0;
}

export const fakeExternals: Externals = {
  titles: {
    generate: async (input) => {
      fakeTitleCalls.push(input);
      if (fakeTitle instanceof Error) throw fakeTitle;
      const first = input.transcript.split('\n')[0].replace(/^User: /, '');
      return { title: fakeTitle ?? first.slice(0, 80), inputTokens: 50, outputTokens: 5 };
    },
  },
  llm: {
    languageModel: fakeLanguageModel,
    webSearchTool: () =>
      tool({
        description: 'Search the web (fake).',
        inputSchema: z.object({ query: z.string() }),
        execute: async ({ query }) => ({ query, results: [] }),
      }),
  },
  food: {
    // Results carry no portions, matching live search; usdaPortions supplies them.
    searchUsdaOrOff: async (query) => matchFoods(query).map(({ portions: _p, ...rest }) => rest),
    usdaPortions: async (ref) => FAKE_FOODS.find((f) => f.source_ref === ref)?.portions ?? [],
    lookupBarcode: async (code) => (code === FAKE_BARCODE ? FAKE_BARCODE_PRODUCT : null),
  },
  fatsecret: {
    isConfigured: () => true,
    call: async (params) => {
      if (params.method === 'foods.search') {
        const q = (params.search_expression ?? '').toLowerCase();
        return q.includes('shake') || q.includes('protein') ? FAKE_FATSECRET_SEARCH : { foods: {} };
      }
      if (params.method === 'food.get.v2') {
        return params.food_id === '700001' ? FAKE_FATSECRET_DETAIL : null;
      }
      return null;
    },
  },
  unc: {
    fetchMenuDay: async (slug, date): Promise<UncMenuDay> =>
      slug === FAKE_UNC_MENU_SLUG
        ? { status: 'ok', location_slug: slug, location_name: 'Chase Dining Hall', date, items: FAKE_UNC_MENU_ITEMS }
        : { status: 'no_menu', location_slug: slug, date },
    fetchRecipe: async (n) => FAKE_UNC_RECIPES[n] ?? null,
  },
  openaiCosts: {
    getActualCostReport: async (from, to) => ({
      status: 'ok',
      totalUsd: 1.23,
      daily: [{ date: to >= from ? from : to, costUsd: 1.23 }],
    }),
  },
  herokuBilling: {
    isConfigured: () => fakeHerokuSnapshot !== null,
    getSnapshot: async () => fakeHerokuSnapshot,
  },
  github: {
    isConfigured: () => true,
    createIssue: async (input) => {
      const number = 1000 + fakeGithubIssues.length + 1;
      fakeGithubIssues.push({ ...input, number });
      return { ok: true, number };
    },
    createIssueComment: async (input) => {
      fakeGithubComments.push({ ...input });
      return { ok: true, url: `https://github.com/${input.repo}/issues/${input.issue}#issuecomment-${fakeGithubComments.length}` };
    },
  },
  google: {
    isConfigured: () => process.env.PEAK_FAKE_GOOGLE_UNCONFIGURED !== '1',
    // Points straight back at the app's callback so a browser follows it without leaving the app.
    authorizationUrl: ({ state, codeChallenge, redirectUri }) => {
      const code = `fake-code-${++fakeGoogleCodeCounter}`;
      fakeGoogleCodes.set(code, codeChallenge);
      return `${redirectUri}?${new URLSearchParams({ code, state }).toString()}`;
    },
    exchangeCode: async ({ code, codeVerifier }) => {
      const challenge = fakeGoogleCodes.get(code);
      fakeGoogleCodes.delete(code);
      // Codes minted outside authorizationUrl (tests calling the callback directly) skip the PKCE check.
      if (challenge !== undefined && createHash('sha256').update(codeVerifier).digest('base64url') !== challenge) return null;
      if (challenge === undefined && !code.startsWith('fake-code')) return null;
      return currentFakeGoogleIdentity();
    },
    verifyIdToken: async ({ idToken, audiences }) => {
      const scripted = fakeNativeTokens.get(idToken);
      if (!scripted && idToken !== FAKE_NATIVE_ID_TOKEN) return null;
      const aud = scripted ? scripted.aud ?? audiences[0] : audiences[0];
      if (!aud || !audiences.includes(aud)) return null;
      return scripted ? scripted.identity : currentFakeGoogleIdentity();
    },
  },
  email: {
    isConfigured: () => true,
    send: async (message) => {
      fakeSentEmails.push(message);
      return { ok: true };
    },
  },
};
