// Real implementations: thin adapters over the existing clients, with unchanged behavior.
import { openai } from '@ai-sdk/openai';
import { generateText } from 'ai';
import { searchUsdaOrOff, fetchUsdaPortions, lookupBarcodeFromOff } from '../nutrition/providers';
import { isFatSecretConfiguredLive, callApiLive } from '../nutrition/fatsecret';
import { fetchMenuDayLive, fetchRecipeLive } from '../nutrition/unc/scrape';
import { getActualCostReport } from '../nutrition/openaiCosts';
import { herokuBilling } from '../admin/herokuBilling';
import type { Externals, GithubIssueInput, GithubIssueResult, GithubCommentInput, GithubCommentResult, GoogleAuthService, EmailService } from './types';

async function createGithubIssue(input: GithubIssueInput): Promise<GithubIssueResult> {
  const res = await fetch(`https://api.github.com/repos/${input.repo}/issues`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: JSON.stringify({ title: input.title, body: input.body, labels: input.labels }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return { ok: false, status: res.status };
  const data = (await res.json()) as { number?: number };
  if (typeof data.number !== 'number') return { ok: false };
  return { ok: true, number: data.number };
}

async function createGithubIssueComment(input: GithubCommentInput): Promise<GithubCommentResult> {
  const res = await fetch(`https://api.github.com/repos/${input.repo}/issues/${input.issue}/comments`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: JSON.stringify({ body: input.body }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return { ok: false, status: res.status };
  const data = (await res.json().catch(() => ({}))) as { html_url?: unknown };
  return { ok: true, url: typeof data.html_url === 'string' ? data.html_url : null };
}

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';

function googleClientId(): string | undefined {
  return process.env.GOOGLE_CLIENT_ID || undefined;
}

function googleClientSecret(): string | undefined {
  return process.env.GOOGLE_CLIENT_SECRET || undefined;
}

// The ID token arrives straight from Google's token endpoint over TLS with the client secret,
// so its claims are checked (issuer, audience, expiry) without verifying the JWT signature.
export function readGoogleIdToken(idToken: unknown, clientId: string, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (typeof idToken !== 'string') return null;
  const part = idToken.split('.')[1];
  if (!part) return null;
  let claims: Record<string, unknown>;
  try {
    claims = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (claims.iss !== 'accounts.google.com' && claims.iss !== 'https://accounts.google.com') return null;
  const aud = claims.aud;
  if (!(aud === clientId || (Array.isArray(aud) && aud.includes(clientId)))) return null;
  if (typeof claims.exp !== 'number' || claims.exp <= nowSeconds) return null;
  if (typeof claims.sub !== 'string' || !claims.sub || typeof claims.email !== 'string' || !claims.email) return null;
  const verified = claims.email_verified === true || claims.email_verified === 'true';
  return {
    sub: claims.sub,
    email: claims.email,
    emailVerified: verified,
    name: typeof claims.name === 'string' ? claims.name : null,
  };
}

const GOOGLE_TOKENINFO_URL = 'https://oauth2.googleapis.com/tokeninfo';

// Google's tokeninfo has already verified the signature; this checks the claims it returns.
export function readTokeninfoClaims(claims: unknown, audiences: string[], nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!claims || typeof claims !== 'object') return null;
  const c = claims as Record<string, unknown>;
  if (c.iss !== 'accounts.google.com' && c.iss !== 'https://accounts.google.com') return null;
  if (typeof c.aud !== 'string' || !audiences.includes(c.aud)) return null;
  const exp = Number(c.exp);
  if (!Number.isFinite(exp) || exp <= nowSeconds) return null;
  if (typeof c.sub !== 'string' || !c.sub || typeof c.email !== 'string' || !c.email) return null;
  return {
    sub: c.sub,
    email: c.email,
    emailVerified: c.email_verified === true || c.email_verified === 'true',
    name: typeof c.name === 'string' ? c.name : null,
  };
}

const realGoogle: GoogleAuthService = {
  isConfigured: () => !!googleClientId() && !!googleClientSecret(),
  authorizationUrl({ state, codeChallenge, redirectUri, prompt }) {
    const params = new URLSearchParams({
      client_id: googleClientId() ?? '',
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });
    if (prompt) params.set('prompt', prompt);
    return `${GOOGLE_AUTH_URL}?${params.toString()}`;
  },
  async exchangeCode({ code, codeVerifier, redirectUri }) {
    const clientId = googleClientId();
    const clientSecret = googleClientSecret();
    if (!clientId || !clientSecret) return null;
    try {
      const res = await fetch(GOOGLE_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
          code_verifier: codeVerifier,
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { id_token?: unknown };
      return readGoogleIdToken(data.id_token, clientId);
    } catch {
      return null;
    }
  },
  async verifyIdToken({ idToken, audiences }) {
    if (!audiences.length) return null;
    try {
      const res = await fetch(`${GOOGLE_TOKENINFO_URL}?${new URLSearchParams({ id_token: idToken }).toString()}`, {
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return null;
      return readTokeninfoClaims(await res.json(), audiences);
    } catch {
      return null;
    }
  },
};

export const DEFAULT_EMAIL_FROM = 'Peak <no-reply@peakhq.me>';

const realEmail: EmailService = {
  isConfigured: () => !!process.env.RESEND_API_KEY,
  async send({ to, subject, text, html }) {
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: process.env.EMAIL_FROM || DEFAULT_EMAIL_FROM, to: [to], subject, text, html }),
        signal: AbortSignal.timeout(8000),
      });
      return res.ok ? { ok: true } : { ok: false, status: res.status };
    } catch {
      return { ok: false };
    }
  },
};

export const realExternals: Externals = {
  llm: {
    languageModel: (modelId) => openai(modelId),
    webSearchTool: () => openai.tools.webSearch(),
  },
  titles: {
    async generate({ model, transcript }) {
      const { text, usage } = await generateText({
        model: openai(model),
        system: 'Write a title of at most six words for this chat, such as "Logged lunch and dinner". Reply with the title only, no quotes.',
        prompt: transcript,
        providerOptions: { openai: { reasoningEffort: 'none' } },
        abortSignal: AbortSignal.timeout(15_000),
      });
      return { title: text, inputTokens: usage.inputTokens ?? 0, outputTokens: usage.outputTokens ?? 0 };
    },
  },
  food: {
    searchUsdaOrOff,
    usdaPortions: fetchUsdaPortions,
    lookupBarcode: lookupBarcodeFromOff,
  },
  fatsecret: {
    isConfigured: isFatSecretConfiguredLive,
    call: callApiLive,
  },
  unc: {
    fetchMenuDay: fetchMenuDayLive,
    fetchRecipe: fetchRecipeLive,
  },
  openaiCosts: { getActualCostReport },
  herokuBilling,
  github: {
    isConfigured: () => !!process.env.GITHUB_TOKEN,
    createIssue: createGithubIssue,
    createIssueComment: createGithubIssueComment,
  },
  google: realGoogle,
  email: realEmail,
};
