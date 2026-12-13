// React Query hooks + imperative helpers for the Nutrition feature.
// All calls go through the shared axios instance (same-origin /api base) and
// unwrap the backend's { data, message } envelope.
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import clientApi from '../../api/clientApi';
import type {
  DayResponse,
  EntryInput,
  EntryRow,
  Goals,
  FoodSearchResult,
  FoodPortion,
  CustomFoodInput,
  CustomFoodRow,
} from './types';

export const nutritionKeys = {
  day: (date: string) => ['nutrition', 'day', date] as const,
  goals: ['nutrition', 'goals'] as const,
  customFoods: (status?: 'draft' | 'saved') =>
    status ? ['nutrition', 'customFoods', status] as const : ['nutrition', 'customFoods'] as const,
};

export function useDay(date: string) {
  return useQuery({
    queryKey: nutritionKeys.day(date),
    queryFn: async (): Promise<DayResponse> => {
      const res = await clientApi.get(`/nutrition/day/${date}`);
      return res.data.data;
    },
    enabled: !!date,
  });
}

export function useGoals() {
  return useQuery({
    queryKey: nutritionKeys.goals,
    queryFn: async (): Promise<Goals> => {
      const res = await clientApi.get('/nutrition/goals');
      return res.data.data;
    },
  });
}

export function usePutGoals() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (goals: Goals): Promise<Goals> => {
      const res = await clientApi.put('/nutrition/goals', goals);
      return res.data.data;
    },
    onSuccess: (data) => qc.setQueryData(nutritionKeys.goals, data),
  });
}

export function useCreateEntry(date: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: EntryInput): Promise<{ id: number; totals: EntryRow }> => {
      const res = await clientApi.post('/nutrition/entries', input);
      return res.data.data;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: nutritionKeys.day(date) }),
  });
}

export function useUpdateEntry(date: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, input }: { id: number; input: EntryInput }): Promise<EntryRow> => {
      const res = await clientApi.patch(`/nutrition/entries/${id}`, input);
      return res.data.data;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: nutritionKeys.day(date) }),
  });
}

export function useDeleteEntry(date: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: number): Promise<void> => {
      await clientApi.delete(`/nutrition/entries/${id}`);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: nutritionKeys.day(date) }),
  });
}

// Imperative helpers (used by the editor for search-as-you-type & barcode scan).
export async function searchFoods(query: string): Promise<FoodSearchResult[]> {
  const res = await clientApi.get('/nutrition/foods/search', { params: { q: query } });
  return res.data.data;
}

/**
 * React Query hook for food search with in-memory caching.
 *
 * Cache key: ['nutrition', 'foodSearch', normalizedQuery]
 * staleTime: 5 minutes — cached results are returned immediately on refocus
 * without triggering a new network request while still fresh.
 * gcTime: 10 minutes — keeps results in memory after the component unmounts.
 *
 * Pass the already-debounced query so typing doesn't spam the network.
 * The hook is disabled when the normalised query is shorter than 2 chars.
 */
export function useFoodSearch(debouncedQuery: string) {
  const normalizedQuery = debouncedQuery.trim().toLowerCase();
  return useQuery<FoodSearchResult[]>({
    queryKey: ['nutrition', 'foodSearch', normalizedQuery],
    queryFn: () => searchFoods(debouncedQuery.trim()),
    enabled: normalizedQuery.length >= 2,
    staleTime: 5 * 60 * 1000,  // 5 minutes
    gcTime: 10 * 60 * 1000,    // 10 minutes
  });
}

export async function lookupBarcode(code: string): Promise<FoodSearchResult | null> {
  try {
    const res = await clientApi.get(`/nutrition/barcode/${code}`);
    return res.data.data;
  } catch (err: any) {
    if (err?.response?.status === 404) return null;
    throw err;
  }
}

/** Household serving sizes for a food (USDA via foodPortions; OFF returns []). */
export async function getPortions(
  source: 'usda' | 'off' | 'fatsecret',
  ref: string,
): Promise<FoodPortion[]> {
  const res = await clientApi.get('/nutrition/portions', { params: { source, ref } });
  return res.data.data;
}

// ---- Custom Foods & Meals (Phase B) ----

export function useCustomFoods(status?: 'draft' | 'saved') {
  return useQuery<CustomFoodRow[]>({
    queryKey: nutritionKeys.customFoods(status),
    queryFn: async () => {
      const res = await clientApi.get('/nutrition/custom-foods', {
        params: status ? { status } : undefined,
      });
      return res.data.data;
    },
  });
}

export async function getCustomFood(id: number): Promise<CustomFoodRow> {
  const res = await clientApi.get(`/nutrition/custom-foods/${id}`);
  return res.data.data;
}

export function useCreateCustomFood() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: CustomFoodInput): Promise<CustomFoodRow> => {
      const res = await clientApi.post('/nutrition/custom-foods', input);
      return res.data.data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['nutrition', 'customFoods'] });
    },
  });
}

export function useUpdateCustomFood() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, input }: { id: number; input: Partial<CustomFoodInput> }): Promise<CustomFoodRow> => {
      const res = await clientApi.patch(`/nutrition/custom-foods/${id}`, input);
      return res.data.data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['nutrition', 'customFoods'] });
    },
  });
}

export function useDeleteCustomFood() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: number): Promise<void> => {
      await clientApi.delete(`/nutrition/custom-foods/${id}`);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['nutrition', 'customFoods'] });
    },
  });
}

export function useDuplicateCustomFood() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: number): Promise<CustomFoodRow> => {
      const res = await clientApi.post(`/nutrition/custom-foods/${id}/duplicate`);
      return res.data.data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['nutrition', 'customFoods'] });
    },
  });
}

// ---- App feedback (#1): POST always stores the row in a feedback table,
// then creates a GitHub issue server-side when GITHUB_TOKEN is configured;
// a failed issue creation surfaces as a thrown error below (#397).
export async function submitFeedback(input: {
  category?: 'bug' | 'idea' | 'ui' | 'other';
  tool?: string;
  message: string;
  /** Agent chat id when feedback is launched from a chat. */
  chatId?: number;
  // #296: up to 3 downscaled-JPEG (or PNG/WEBP) data URLs, mirrored server-side.
  attachments?: string[];
}): Promise<void> {
  try {
    await clientApi.post('/feedback', input);
  } catch (err: unknown) {
    // #266: axios's own Error#message is the generic "Request failed with
    // status code 400" — surface the server's actual validation message
    // (e.g. "Message is too long...") when the response envelope has one.
    const serverMessage = (err as { response?: { data?: { message?: string } } })?.response?.data?.message;
    throw new Error(serverMessage || 'Failed to send feedback. Please try again.');
  }
}

/**
 * Issue numbers from the signed-in user's own feedback submissions that made
 * it to a GitHub issue. Powers the "you submitted this" badge in
 * ChangelogModal. Resolves to [] on any failure (signed out, network
 * hiccup) rather than throwing, since that modal renders unbadged instead
 * of showing an error.
 */
export async function fetchMySubmittedIssueNumbers(): Promise<number[]> {
  try {
    const res = await clientApi.get('/feedback/my-issues');
    return Array.isArray(res.data) ? res.data : [];
  } catch {
    return [];
  }
}
