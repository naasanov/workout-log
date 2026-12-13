// Real implementations: thin adapters over the existing clients, with unchanged behavior.
import { openai } from '@ai-sdk/openai';
import { searchUsdaOrOff, fetchUsdaPortions, lookupBarcodeFromOff } from '../nutrition/providers';
import { isFatSecretConfiguredLive, callApiLive } from '../nutrition/fatsecret';
import { fetchMenuDayLive, fetchRecipeLive } from '../nutrition/unc/scrape';
import { getActualCostReport } from '../nutrition/openaiCosts';
import type { Externals, GithubIssueInput, GithubIssueResult } from './types';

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

export const realExternals: Externals = {
  llm: {
    languageModel: (modelId) => openai(modelId),
    webSearchTool: () => openai.tools.webSearch(),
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
  github: {
    isConfigured: () => !!process.env.GITHUB_TOKEN,
    createIssue: createGithubIssue,
  },
};
