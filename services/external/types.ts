// One interface per external service. Real implementations wrap the existing
// clients; fakes return deterministic data (see index.ts for selection).
import type { LanguageModel, ToolSet } from 'ai';
import type { FoodSearchResult, FoodPortion } from '../../shared/nutrition';
import type { ActualCostReport } from '../../shared/nutritionUsage';
import type { UncMenuDay, UncRecipe } from '../nutrition/unc/scrape';

/** OpenAI via the Vercel AI SDK: the chat model and the provider-hosted web search tool. */
export interface LlmService {
  languageModel(modelId: string): LanguageModel;
  webSearchTool(): ToolSet[string];
}

/** USDA FoodData Central and Open Food Facts lookups (network leaves only; caching stays in providers.ts). */
export interface FoodDataService {
  /** USDA text search with Open Food Facts fallback. */
  searchUsdaOrOff(query: string): Promise<FoodSearchResult[]>;
  /** Household portions for a USDA fdcId; [] on any failure. */
  usdaPortions(fdcId: string): Promise<FoodPortion[]>;
  /** Open Food Facts barcode lookup; null when not found. */
  lookupBarcode(code: string): Promise<FoodSearchResult | null>;
}

/** FatSecret Platform API: one authenticated server.api call returning raw JSON, null on any failure. */
export interface FatSecretService {
  isConfigured(): boolean;
  call(params: Record<string, string>): Promise<any | null>;
}

/** UNC dining site scrape. */
export interface UncDiningService {
  fetchMenuDay(slug: string, date: string): Promise<UncMenuDay>;
  fetchRecipe(recipeNumber: number): Promise<UncRecipe | null>;
}

/** OpenAI Organization Costs API. Null means the feature is off. */
export interface OpenAiCostsService {
  getActualCostReport(from: string, to: string): Promise<ActualCostReport | null>;
}

/** One recurring charge on an account app: a dyno formation entry or an add-on plan. */
export interface HerokuPlanLine {
  kind: 'dyno' | 'addon';
  /** App, then dyno type and size (app: web (standard-1x)) or add-on plan name (app: jawsdb:kitefin). */
  name: string;
  quantity: number;
  /** Monthly price in USD for the whole line (unit price times quantity). */
  monthlyUsd: number;
}

export interface HerokuInvoice {
  /** First and last day the invoice covers, YYYY-MM-DD. */
  periodStart: string;
  periodEnd: string;
  totalUsd: number;
}

export interface HerokuBillingSnapshot {
  plans: HerokuPlanLine[];
  invoices: HerokuInvoice[];
}

/** Heroku Platform API billing data for every app on the account. Null means the feature is off or the call failed. */
export interface HerokuBillingService {
  isConfigured(): boolean;
  getSnapshot(): Promise<HerokuBillingSnapshot | null>;
}

export interface GithubIssueInput {
  repo: string;
  title: string;
  body: string;
  labels: string[];
}

export type GithubIssueResult = { ok: true; number: number } | { ok: false; status?: number };

export interface GithubCommentInput {
  repo: string;
  issue: number;
  body: string;
}

export type GithubCommentResult = { ok: true; url: string | null } | { ok: false; status?: number };

/** GitHub issue creation and comments for feedback submissions. */
export interface GithubService {
  isConfigured(): boolean;
  createIssue(input: GithubIssueInput): Promise<GithubIssueResult>;
  createIssueComment(input: GithubCommentInput): Promise<GithubCommentResult>;
}

export interface GoogleIdentity {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
}

/** Google OAuth 2.0 authorization code flow with PKCE (S256). */
export interface GoogleAuthService {
  isConfigured(): boolean;
  authorizationUrl(input: { state: string; codeChallenge: string; redirectUri: string; prompt?: string }): string;
  /** The verified ID token claims, or null when Google rejects the code or the token fails its checks. */
  exchangeCode(input: { code: string; codeVerifier: string; redirectUri: string }): Promise<GoogleIdentity | null>;
  /** Verifies an ID token minted on a phone (Google tokeninfo): issuer, expiry and `aud` in `audiences`. Null on any failure. */
  verifyIdToken(input: { idToken: string; audiences: string[] }): Promise<GoogleIdentity | null>;
}

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Transactional email (Resend). `send` resolves ok:false rather than throwing on a delivery failure. */
export interface EmailService {
  isConfigured(): boolean;
  send(message: EmailMessage): Promise<{ ok: true } | { ok: false; status?: number }>;
}

export interface TitleResult {
  title: string;
  inputTokens: number;
  outputTokens: number;
}

/** A short chat title from a small model. Separate from LlmService so fakes never touch the chat script. */
export interface TitleService {
  generate(input: { model: string; transcript: string }): Promise<TitleResult>;
}

export interface Externals {
  llm: LlmService;
  titles: TitleService;
  food: FoodDataService;
  fatsecret: FatSecretService;
  unc: UncDiningService;
  openaiCosts: OpenAiCostsService;
  herokuBilling: HerokuBillingService;
  github: GithubService;
  google: GoogleAuthService;
  email: EmailService;
}
