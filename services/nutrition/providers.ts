// External nutrition data providers: USDA FoodData Central + Open Food Facts.
// Uses native fetch (Node 23). No external HTTP dep.
//
// CONTRACT (signatures fixed in design; S1 fills in the bodies):
//   - searchFoods: query USDA FDC foods/search (api key from process.env.USDA_FDC_API_KEY,
//     POST with dataType Foundation, SR Legacy, Survey (FNDDS), Branded, pageSize=25), map the best matches to
//     FoodSearchResult via a lightweight token-overlap scorer (normalize, Dice/Jaccard,
//     bonus for Foundation/SR Legacy, penalty for very long descriptions); fall back to an
//     OFF text search if FDC returns nothing. Extract per-100g macros by nutrient number
//     (Energy 1008, Protein 1003, Carbs 1005, Fat 1004, Fiber 1079, Sugars 2000, Sodium 1093).
//     In-memory cache keyed by fdcId. Never throw on a single bad match — return [].
//   - lookupBarcode: GET https://world.openfoodfacts.org/api/v2/product/<code>.json
//     (send a descriptive User-Agent). Return null when status:0 (not found).
import { FoodSearchResult, FoodPortion } from '../../shared/nutrition';
import { searchCustomFoods } from './store';
import { normalizeFoodName } from './foodName';
import { searchFatSecret, getFatSecretFood, getFatSecretPortions, applyDetail } from './fatsecret';
import { external } from '../external';

const USER_AGENT = 'WorkoutLogApp/1.0 (nutrition tracker; contact: admin@example.com)';

// Matches scripts that are never usable as an English food name (Cyrillic, Arabic,
// Devanagari, CJK, Hangul, Thai). Used to drop OFF results with no English name at all.
const NON_LATIN_SCRIPT = /[Ѐ-ӿ؀-ۿऀ-ॿ぀-ヿ一-鿿가-힯฀-๿]/;

// In-memory cache: source_ref → FoodSearchResult
const cache = new Map<string, FoodSearchResult>();

// In-memory cache for portions: "source:ref" → FoodPortion[]
const portionsCache = new Map<string, FoodPortion[]>();

let warnedMissingUsdaKey = false;

/** Resolve the USDA FDC api key, warning once (module lifetime) if it falls back
 *  to the shared DEMO_KEY, which USDA rate-limits to 30 requests/hour/IP (#282). */
function getUsdaApiKey(): string {
  const key = process.env.USDA_FDC_API_KEY;
  if (key) return key;
  if (!warnedMissingUsdaKey) {
    warnedMissingUsdaKey = true;
    console.warn(
      '[nutrition/providers] USDA_FDC_API_KEY is unset; falling back to DEMO_KEY ' +
        '(rate-limited to 30 requests/hour/IP by USDA).',
    );
  }
  return 'DEMO_KEY';
}

/** Trim Open Food Facts' human-readable serving string (e.g. "3 slices (63 g)");
 *  null when missing or empty, so a count-of-units serving is never silently
 *  collapsed to a bare "serving" with no idea what one unit actually is. */
function describeServing(raw: unknown): string | null {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  return trimmed.length > 0 ? trimmed : null;
}

/** Normalize a string to a set of lowercase tokens. */
export function tokenize(str: string): Set<string> {
  const tokens = str
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 1);
  return new Set(tokens);
}

/** Normalize a name for dedupe comparison: same normalization as tokenize() but
 *  joined back into one string, so "APPLE", "Apple", and "apple" compare equal. */
function normalizeForDedupe(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Dice coefficient between two token sets. */
export function diceScore(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const t of a) {
    if (b.has(t)) intersection++;
  }
  return (2 * intersection) / (a.size + b.size);
}

/** Score a food name against the query tokens. Higher is better. */
function scoreResult(name: string, queryTokens: Set<string>, dataType?: string): number {
  const nameTokens = tokenize(name);
  let score = diceScore(queryTokens, nameTokens);
  // bonus for preferred data types; Branded ranks below Foundation/SR Legacy/FNDDS
  // so a generic query like "apple" still prefers the plain fruit over a branded product (#282)
  if (dataType === 'Foundation' || dataType === 'SR Legacy') score += 0.1;
  else if (dataType === 'Branded') score -= 0.1;
  // penalty for very long descriptions (likely composite or branded)
  if (name.length > 80) score -= 0.1;
  return score;
}

type NutrientMap = Record<number, number | null>;

/** Extract macros by USDA nutrientId (Energy 1008, Protein 1003, Carbs 1005, Fat 1004,
 *  Fiber 1079, Sugars 2000, Sodium 1093). NB: these are nutrient IDs — NOT nutrientNumber,
 *  which uses the legacy codes "208"/"203"/"205"/"204" and would never match. */
function extractNutrients(nutrients: Array<{ nutrientId?: number; value?: number }>): NutrientMap {
  const map: NutrientMap = { 1008: null, 1003: null, 1005: null, 1004: null, 1079: null, 2000: null, 1093: null };
  for (const n of nutrients) {
    const id = n.nutrientId;
    if (id !== undefined && id in map && n.value !== undefined && n.value !== null) {
      map[id] = n.value;
    }
  }
  return map;
}

/** Map USDA food item to FoodSearchResult. Returns null if essential macros missing. */
function mapUsdaFood(food: any, queryTokens: Set<string>): FoodSearchResult | null {
  try {
    const originalName: string = food.description ?? '';
    const nutrients: Array<{ nutrientId?: number; value?: number }> = food.foodNutrients ?? [];
    const nm = extractNutrients(nutrients);

    // Require energy; treat a MISSING macro as 0 (USDA omits legitimately-zero
    // nutrients, e.g. carbs on raw chicken — don't drop the whole food for that).
    const calories = nm[1008];
    if (calories === null) return null;
    const protein = nm[1003] ?? 0;
    const carbs = nm[1005] ?? 0;
    const fat = nm[1004] ?? 0;

    const sourceRef = String(food.fdcId);

    // Branded USDA entries often share a generic description (every store's apple
    // is literally "APPLE"), so suffix the brand to keep otherwise-identical rows
    // distinct. Skip when the brand is already in the description (avoids stutter
    // like "MOTTS APPLE (Mott's)"). Prefer brandOwner, fall back to brandName.
    let name = normalizeFoodName(originalName);
    if (food.dataType === 'Branded') {
      const brand = [food.brandOwner, food.brandName]
        .map((b: unknown) => (typeof b === 'string' ? b.trim() : ''))
        .find((b: string) => b.length > 0);
      if (brand && !originalName.toLowerCase().includes(brand.toLowerCase())) {
        name = `${name} (${normalizeFoodName(brand)})`;
      }
    }

    const result: FoodSearchResult = {
      name,
      source: 'usda',
      source_ref: sourceRef,
      per100g: {
        calories,
        protein_g: protein,
        carbs_g: carbs,
        fat_g: fat,
        fiber_g: nm[1079] ?? null,
        sugar_g: nm[2000] ?? null,
        // USDA sodium in mg/100g already
        sodium_mg: nm[1093] !== null ? nm[1093]! : null,
      },
      serving_grams: food.servingSize ?? null,
      tier: food.dataType === 'Branded' ? 'branded' : 'generic',
    };

    // cache by source_ref
    cache.set(sourceRef, result);
    return result;
  } catch {
    return null;
  }
}

/** OFF text search fallback. Requests English-locale/US-country results and prefers
 *  the English product name, since OFF is French-origin and a bare query otherwise
 *  surfaces French-language products (#284). */
async function searchOFF(query: string): Promise<FoodSearchResult[]> {
  try {
    const url =
      `https://world.openfoodfacts.org/cgi/search.pl?search_terms=${encodeURIComponent(query)}` +
      `&search_simple=1&action=process&json=1&page_size=5&lc=en&cc=us` +
      `&fields=product_name,product_name_en,nutriments,serving_quantity,serving_size,countries_tags`;
    const resp = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(8000),
    });
    if (!resp.ok) {
      console.warn(`[nutrition/providers] OFF search returned ${resp.status} for query "${query}"`);
      return [];
    }
    const data: any = await resp.json();
    const products: any[] = data.products ?? [];
    // Pair each mapped result with whether it's explicitly US/English-tagged, so those
    // can be sorted ahead of the rest while keeping OFF's own relevance order otherwise.
    const candidates: Array<{ result: FoodSearchResult; isUsTagged: boolean }> = [];

    for (const p of products) {
      try {
        const nameEn: string = (p.product_name_en ?? '').trim();
        const nameRaw: string = (p.product_name ?? '').trim();
        const rawName = nameEn || nameRaw;
        if (!rawName) continue;
        const name = normalizeFoodName(rawName);
        // No English name available: skip if the raw name isn't even Latin-script text.
        if (!nameEn && NON_LATIN_SCRIPT.test(nameRaw)) continue;

        const n = p.nutriments ?? {};
        const calories = n['energy-kcal_100g'] ?? n['energy_100g'];
        if (calories === undefined || calories === null) continue;
        const sourceRef = p.id ?? p._id ?? `off-${encodeURIComponent(rawName)}`;
        const result: FoodSearchResult = {
          name,
          source: 'off',
          source_ref: String(sourceRef),
          per100g: {
            calories: Number(calories),
            protein_g: Number(n['proteins_100g'] ?? 0),
            carbs_g: Number(n['carbohydrates_100g'] ?? 0),
            fat_g: Number(n['fat_100g'] ?? 0),
            fiber_g: n['fiber_100g'] != null ? Number(n['fiber_100g']) : null,
            sugar_g: n['sugars_100g'] != null ? Number(n['sugars_100g']) : null,
            // OFF sodium is in g/100g; convert to mg
            sodium_mg: n['sodium_100g'] != null ? Number(n['sodium_100g']) * 1000 : null,
          },
          serving_grams: p.serving_quantity ? Number(p.serving_quantity) : null,
          serving_description: describeServing(p.serving_size),
          tier: 'branded',
        };
        cache.set(String(sourceRef), result);
        const countriesTags: string[] = Array.isArray(p.countries_tags) ? p.countries_tags : [];
        candidates.push({ result, isUsTagged: countriesTags.includes('en:united-states') });
      } catch {
        // skip bad product
      }
    }
    candidates.sort((a, b) => Number(b.isUsTagged) - Number(a.isUsTagged));
    return candidates.map((c) => c.result);
  } catch (err) {
    console.warn(`[nutrition/providers] OFF search failed for query "${query}":`, err);
    return [];
  }
}

/** Result of one USDA FDC search attempt. rateLimited is set on a 429 so the caller
 *  can skip straight to the OFF fallback instead of burning quota on a retry (#282). */
type UsdaSearchOutcome = { results: FoodSearchResult[]; rateLimited: boolean };

// FDC rejects Survey (FNDDS) inside a GET query string with HTTP 400, so searches POST a
// JSON criteria body, which accepts all four data types in one request.
const USDA_DATATYPES = ['Foundation', 'SR Legacy', 'Branded', 'Survey (FNDDS)'];

/** Build the FDC foods/search POST request (url + init) for a query. */
export function buildUsdaSearchRequest(query: string, apiKey: string): { url: string; init: RequestInit } {
  return {
    url: `https://api.nal.usda.gov/fdc/v1/foods/search?api_key=${encodeURIComponent(apiKey)}`,
    init: {
      method: 'POST',
      headers: { 'User-Agent': USER_AGENT, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, dataType: USDA_DATATYPES, pageSize: 25 }),
    },
  };
}

/** Result of one USDA FDC fetch. `rateLimited` is set on a 429; `foods` is empty on
 *  any failure, so a failed request degrades to the OFF fallback rather than throwing. */
type UsdaFetchOutcome = { foods: any[]; rateLimited: boolean };

/** One USDA FDC search request → its raw `foods` array. */
async function fetchUsdaFoods(query: string, apiKey: string): Promise<UsdaFetchOutcome> {
  try {
    const { url, init } = buildUsdaSearchRequest(query, apiKey);
    const resp = await fetch(url, { ...init, signal: AbortSignal.timeout(8000) });
    if (!resp.ok) {
      if (resp.status === 429) {
        console.warn(
          `[nutrition/providers] USDA FDC search rate-limited (429) for query "${query}"; ` +
            `falling back instead of retrying.`,
        );
        return { foods: [], rateLimited: true };
      }
      console.warn(`[nutrition/providers] USDA FDC search returned ${resp.status} for query "${query}"`);
      return { foods: [], rateLimited: false };
    }
    const data: any = await resp.json();
    return { foods: data.foods ?? [], rateLimited: false };
  } catch (err) {
    console.warn(`[nutrition/providers] USDA FDC search failed for query "${query}":`, err);
    return { foods: [], rateLimited: false };
  }
}

/** One USDA FDC search attempt → mapped + ranked results (empty on any failure).
 *  Includes Branded so restaurant/branded-only items (e.g. hibachi sauce) aren't
 *  dropped just because they're absent from the curated Foundation/SR Legacy/FNDDS sets. */
async function searchUsdaOnce(
  query: string,
  apiKey: string,
  queryTokens: Set<string>,
): Promise<UsdaSearchOutcome> {
  try {
    const { foods, rateLimited } = await fetchUsdaFoods(query, apiKey);
    if (foods.length === 0) {
      return { results: [], rateLimited };
    }
    const mapped: Array<{ result: FoodSearchResult; score: number }> = [];
    for (const food of foods) {
      const result = mapUsdaFood(food, queryTokens);
      if (!result) continue;
      // Score against the raw USDA description, not the brand-suffixed display
      // name, so brand tokens don't skew the Dice coefficient.
      mapped.push({ result, score: scoreResult(food.description ?? '', queryTokens, food.dataType) });
    }
    mapped.sort((a, b) => b.score - a.score);

    // Collapse results whose display name normalizes the same (e.g. several
    // unbranded/duplicate USDA entries all named "APPLE"), keeping the highest
    // scoring one per name. Runs before slice(5) so 5 distinct foods survive
    // instead of the slice being padded with duplicates of the same food.
    const seenNames = new Set<string>();
    const deduped: Array<{ result: FoodSearchResult; score: number }> = [];
    for (const m of mapped) {
      const key = normalizeForDedupe(m.result.name);
      if (seenNames.has(key)) continue;
      seenNames.add(key);
      deduped.push(m);
    }

    return { results: deduped.slice(0, 5).map((m) => m.result), rateLimited: false };
  } catch (err) {
    console.warn(`[nutrition/providers] USDA FDC search failed for query "${query}":`, err);
    return { results: [], rateLimited: false };
  }
}

/** USDA text search with OFF fallback → ranked candidate foods with per-100g macros. */
export async function searchUsdaOrOff(query: string): Promise<FoodSearchResult[]> {
  const apiKey = getUsdaApiKey();
  const queryTokens = tokenize(query);

  // USDA FDC search is still occasionally flaky per-request, so retry once on a
  // genuinely empty response before falling back to Open Food Facts (which is weak
  // for generic whole foods).
  // A 429 skips the retry entirely, since retrying would just burn the remaining quota.
  let outcome = await searchUsdaOnce(query, apiKey, queryTokens);
  if (outcome.results.length === 0 && !outcome.rateLimited) {
    await new Promise((r) => setTimeout(r, 250));
    outcome = await searchUsdaOnce(query, apiKey, queryTokens);
  }
  let results = outcome.results;
  if (results.length === 0) {
    results = await searchOFF(query);
  }
  return results;
}

// Per-source result counts when both sources respond; kept small so agent tool results stay compact.
const USDA_MERGE_LIMIT = 4;
const FATSECRET_MERGE_LIMIT = 3;

/** Groups the two sources, leading with whichever top result matches the query better. */
export function mergeSourceResults(
  external: FoodSearchResult[],
  fatsecret: FoodSearchResult[],
  query: string,
): FoodSearchResult[] {
  if (fatsecret.length === 0) return external;
  const usdaPart = external.slice(0, USDA_MERGE_LIMIT);
  const fsPart = fatsecret.slice(0, FATSECRET_MERGE_LIMIT);
  if (usdaPart.length === 0) return fsPart;
  const q = tokenize(query);
  const fsLeads = diceScore(tokenize(fsPart[0].name), q) > diceScore(tokenize(usdaPart[0].name), q);
  return fsLeads ? [...fsPart, ...usdaPart] : [...usdaPart, ...fsPart];
}

/** USDA (OFF fallback) and FatSecret searched in parallel, merged with each result labeled by source. */
export async function searchFoods(query: string): Promise<FoodSearchResult[]> {
  const [usdaOrOff, fatsecret] = await Promise.all([external().food.searchUsdaOrOff(query), searchFatSecret(query, FATSECRET_MERGE_LIMIT)]);
  return mergeSourceResults(usdaOrOff, fatsecret, query);
}

/** Fetch household serving portions for a food from USDA FDC, OFF, or FatSecret.
 *  Returns [] on any error; never throws. Results are cached in-memory. */
export async function getPortions(source: 'usda' | 'off' | 'fatsecret', ref: string): Promise<FoodPortion[]> {
  // FatSecret portions live in the 24h-bounded cache inside fatsecret.ts, not the unbounded map below.
  if (source === 'fatsecret') return getFatSecretPortions(ref);
  const cacheKey = `${source}:${ref}`;
  const cached = portionsCache.get(cacheKey);
  if (cached) return cached;

  if (source === 'off') {
    portionsCache.set(cacheKey, []);
    return [];
  }

  const portions = await external().food.usdaPortions(ref);
  portionsCache.set(cacheKey, portions);
  return portions;
}

/** Live USDA FDC food detail request mapped to household portions; [] on any failure. */
export async function fetchUsdaPortions(ref: string): Promise<FoodPortion[]> {
  try {
    const apiKey = getUsdaApiKey();
    const url = `https://api.nal.usda.gov/fdc/v1/food/${encodeURIComponent(ref)}?api_key=${encodeURIComponent(apiKey)}`;
    const resp = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(8000),
    });
    if (!resp.ok) {
      if (resp.status === 429) {
        console.warn(`[nutrition/providers] USDA FDC portions rate-limited (429) for fdcId ${ref}`);
      } else {
        console.warn(`[nutrition/providers] USDA FDC portions request returned ${resp.status} for fdcId ${ref}`);
      }
      return [];
    }

    const data: any = await resp.json();
    const rawPortions: any[] = data.foodPortions ?? [];

    const seen = new Set<string>();
    const portions: FoodPortion[] = [];

    for (const p of rawPortions) {
      try {
        const gramWeight: number = p.gramWeight;
        if (gramWeight == null || gramWeight <= 0) continue;

        const amount: number = p.amount || 1;

        // Determine label: prefer modifier (only if it's human-readable text, not a
        // numeric FNDDS code), then measureUnit.name (if not "undetermined"),
        // then fall back to portionDescription.
        let label = '';
        let gramsForOne: number;

        const modifier: string = (p.modifier ?? '').trim();
        // USDA Survey/FNDDS foods store numeric food-code IDs in modifier — skip those
        const modifierIsNumericCode = /^\d+$/.test(modifier);
        const measureUnitName: string = (p.measureUnit?.name ?? '').trim().toLowerCase();
        const portionDescription: string = (p.portionDescription ?? '').trim();

        if (modifier && !modifierIsNumericCode) {
          label = modifier;
          gramsForOne = gramWeight / amount;
        } else if (measureUnitName && measureUnitName !== 'undetermined') {
          label = p.measureUnit.name.trim();
          gramsForOne = gramWeight / amount;
        } else if (portionDescription) {
          label = portionDescription;
          // Don't divide by amount in the fallback — use gramWeight as-is
          gramsForOne = gramWeight;
        } else {
          continue; // no usable label
        }

        label = label.trim();
        if (!label) continue;
        // Skip non-informative USDA portion labels.
        if (/^(quantity not specified|not specified|undetermined)$/i.test(label)) continue;
        if (seen.has(label)) continue;
        seen.add(label);

        portions.push({ label, grams: gramsForOne });
      } catch {
        // skip malformed portion entry
      }
    }

    // Sort by grams ascending, cap to 8
    portions.sort((a, b) => a.grams - b.grams);
    const result = portions.slice(0, 8);

    return result;
  } catch (err) {
    console.warn(`[nutrition/providers] USDA FDC portions request failed for fdcId ${ref}:`, err);
    return [];
  }
}

/**
 * Like searchFoods but also fetches portions for the top result (USDA only; OFF → []).
 * Attaches portions inline so the agent can propose real servings without a separate call.
 * Only top 1 result gets portions to keep latency sane.
 */
export async function searchFoodsWithPortions(query: string): Promise<FoodSearchResult[]> {
  const results = await searchFoods(query);
  if (results.length === 0) return results;

  await attachExternalPortions(results);
  return results;
}

/** Attaches portions to the first USDA/OFF result and upgrades the first FatSecret result with
 *  its food.get detail (one call). Mutates the array in place. */
async function attachExternalPortions(results: FoodSearchResult[]): Promise<void> {
  const firstExternal = results.find((r) => r.source === 'usda' || r.source === 'off');
  const firstFs = results.findIndex((r) => r.source === 'fatsecret');
  await Promise.all([
    (async () => {
      if (firstExternal && (firstExternal.source === 'usda' || firstExternal.source === 'off')) {
        firstExternal.portions = await getPortions(firstExternal.source, firstExternal.source_ref);
      }
    })(),
    (async () => {
      if (firstFs < 0) return;
      const detail = await getFatSecretFood(results[firstFs].source_ref);
      if (detail) results[firstFs] = applyDetail(results[firstFs], detail);
    })(),
  ]);
}

/**
 * Batch-fetch portions for multiple {source, ref} items in parallel.
 * Returns an array of { source, ref, portions } objects.
 */
export async function getPortionsBatch(
  items: Array<{ source: 'usda' | 'off' | 'fatsecret'; ref: string }>,
): Promise<Array<{ source: string; ref: string; portions: FoodPortion[] }>> {
  const results = await Promise.all(
    items.map(async ({ source, ref }) => ({
      source,
      ref,
      portions: await getPortions(source, ref),
    })),
  );
  return results;
}

const TIER_ORDER = { own: 0, generic: 1, branded: 2 } as const;
const CALORIE_TOLERANCE = 0.05;

const tierRank = (food: FoodSearchResult) => TIER_ORDER[food.tier ?? 'branded'];

/** The same food from two sources: equal normalized names and calories per 100 g within 5%. */
function nearIdentical(a: FoodSearchResult, b: FoodSearchResult): boolean {
  if (a.source === b.source || a.per100g == null || b.per100g == null) return false;
  if (normalizeForDedupe(a.name) !== normalizeForDedupe(b.name)) return false;
  const [x, y] = [a.per100g.calories, b.per100g.calories];
  return Math.abs(x - y) <= Math.max(x, y) * CALORIE_TOLERANCE;
}

/** Own foods, then generic, then branded, each group keeping its order; cross-source repeats dropped. */
export function rankByTier(results: FoodSearchResult[]): FoodSearchResult[] {
  const kept: FoodSearchResult[] = [];
  for (const food of [...results].sort((a, b) => tierRank(a) - tierRank(b))) {
    if (!kept.some((better) => nearIdentical(better, food))) kept.push(food);
  }
  return kept;
}

/**
 * Source-agnostic food search: custom items first, then USDA/OFF.
 * Duplicate suppression: skip external results whose name exactly matches a custom
 * result name (case-insensitive). Non-trivial fuzzy suppression is left for Phase B/C.
 */
export async function searchAllFoods(userUuid: string, query: string): Promise<FoodSearchResult[]> {
  const [custom, external] = await Promise.all([
    searchCustomFoods(userUuid, query),
    searchFoods(query),
  ]);

  // Suppress external hits that exactly match a custom food name (case-insensitive).
  const customNames = new Set(custom.map((c) => c.name.toLowerCase()));
  const filtered = external.filter((e) => !customNames.has(e.name.toLowerCase()));

  return rankByTier([...custom, ...filtered]);
}

/**
 * Like searchAllFoods but also fetches portions for the top non-custom result (USDA only).
 * Custom items already carry their portions; external top result still gets getPortions.
 */
export async function searchAllFoodsWithPortions(userUuid: string, query: string): Promise<FoodSearchResult[]> {
  const results = await searchAllFoods(userUuid, query);
  if (results.length === 0) return results;

  await attachExternalPortions(results);
  return results;
}

/** Open Food Facts barcode lookup → product as a FoodSearchResult, or null if not found. */
export async function lookupBarcode(code: string): Promise<FoodSearchResult | null> {
  return external().food.lookupBarcode(code);
}

/** Live Open Food Facts barcode request, memoized per code. */
export async function lookupBarcodeFromOff(code: string): Promise<FoodSearchResult | null> {
  // Check cache first
  const cached = cache.get(`off-barcode-${code}`);
  if (cached) return cached;

  try {
    const url = `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(code)}.json?fields=product_name,nutriments,serving_quantity,serving_size`;
    const resp = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(8000),
    });
    if (!resp.ok) return null;
    const data: any = await resp.json();
    if (data.status === 0 || !data.product) return null;

    const p = data.product;
    const name: string = p.product_name ?? '';
    const n = p.nutriments ?? {};
    const caloriesRaw = n['energy-kcal_100g'] ?? n['energy_100g'];
    if (caloriesRaw === undefined || caloriesRaw === null) return null;

    const result: FoodSearchResult = {
      name: normalizeFoodName(name) || `Product ${code}`,
      source: 'off',
      source_ref: code,
      per100g: {
        calories: Number(caloriesRaw),
        protein_g: Number(n['proteins_100g'] ?? 0),
        carbs_g: Number(n['carbohydrates_100g'] ?? 0),
        fat_g: Number(n['fat_100g'] ?? 0),
        fiber_g: n['fiber_100g'] != null ? Number(n['fiber_100g']) : null,
        sugar_g: n['sugars_100g'] != null ? Number(n['sugars_100g']) : null,
        // OFF sodium is g/100g → mg
        sodium_mg: n['sodium_100g'] != null ? Number(n['sodium_100g']) * 1000 : null,
      },
      serving_grams: p.serving_quantity ? Number(p.serving_quantity) : null,
      serving_description: describeServing(p.serving_size),
      tier: 'branded',
    };

    cache.set(`off-barcode-${code}`, result);
    return result;
  } catch {
    return null;
  }
}
