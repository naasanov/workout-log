// Deterministic fakes for every external service, selected by PEAK_FAKE_EXTERNALS=1.
import { tool } from 'ai';
import { z } from 'zod';
import type { Externals, GithubIssueInput } from '../types';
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

export function resetFakeGithub(): void {
  fakeGithubIssues.length = 0;
}

function matchFoods(query: string) {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  return FAKE_FOODS.filter((f) => tokens.some((t) => f.name.toLowerCase().includes(t)));
}

export const fakeExternals: Externals = {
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
  github: {
    isConfigured: () => true,
    createIssue: async (input) => {
      const number = 1000 + fakeGithubIssues.length + 1;
      fakeGithubIssues.push({ ...input, number });
      return { ok: true, number };
    },
  },
};
