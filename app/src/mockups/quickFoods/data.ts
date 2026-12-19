import type { QuickFood } from '@/components/domain/QuickFoodRow';

export type Meal = 'Breakfast' | 'Lunch' | 'Dinner' | 'Snacks';
export const MEALS: Meal[] = ['Breakfast', 'Lunch', 'Dinner', 'Snacks'];

export type FoodResult = {
  id: string;
  name: string;
  serving: string;
  servingGrams: number;
  kcal: number;
  protein: number;
  carbs: number;
  fat: number;
  source: 'My foods' | 'USDA' | 'FatSecret' | 'Open Food Facts';
};

export type TrayItem = { id: string; name: string; amount: string; kcal: number };

export const LONG_NAME =
  'Chipotle burrito bowl with chicken, white rice, black beans, fajita veggies, fresh tomato salsa, cheese and guacamole, no sour cream, extra romaine, hot sauce on the side';

export const PINS: QuickFood[] = [
  { id: 'p1', name: '16 oz iced coffee with oat milk', serving: '16 oz', kcal: 110, meal: 'Breakfast' },
  { id: 'p2', name: 'Protein shake', serving: '1 scoop + milk', kcal: 240, meal: 'Snacks' },
  { id: 'p3', name: LONG_NAME, serving: '1 bowl', kcal: 760, meal: 'Lunch' },
  { id: 'p4', name: 'Greek yogurt with berries', serving: '1 bowl', kcal: 180, meal: 'Breakfast' },
];

export const SUGGESTION: { food: QuickFood; reason: string } = {
  food: { id: 's1', name: 'Turkey sandwich', serving: '1 sandwich', kcal: 420, meal: 'Lunch' },
  reason: 'Logged 4 times in the last 2 weeks',
};

export const RECENT: FoodResult[] = [
  { id: 'r1', name: 'Banana', serving: '1 medium', servingGrams: 118, kcal: 105, protein: 1, carbs: 27, fat: 0, source: 'USDA' },
  { id: 'r2', name: 'Scrambled eggs', serving: '2 large', servingGrams: 100, kcal: 182, protein: 12, carbs: 2, fat: 14, source: 'My foods' },
  { id: 'r3', name: 'Oatmeal, cooked', serving: '1 cup', servingGrams: 234, kcal: 154, protein: 6, carbs: 27, fat: 3, source: 'USDA' },
  { id: 'r4', name: 'Almonds', serving: '1 oz', servingGrams: 28, kcal: 164, protein: 6, carbs: 6, fat: 14, source: 'USDA' },
];

/** Already in ranking order: own foods, then generic, then branded. */
export const SEARCH_RESULTS: FoodResult[] = [
  { id: 'c1', name: 'Chicken burrito bowl (my recipe)', serving: '1 bowl', servingGrams: 420, kcal: 640, protein: 48, carbs: 62, fat: 20, source: 'My foods' },
  { id: 'c2', name: 'Chicken breast, roasted', serving: '4 oz', servingGrams: 113, kcal: 187, protein: 35, carbs: 0, fat: 4, source: 'USDA' },
  { id: 'c3', name: 'Chicken breast, raw', serving: '4 oz', servingGrams: 113, kcal: 120, protein: 23, carbs: 0, fat: 3, source: 'USDA' },
  { id: 'c4', name: 'Chick-fil-A Grilled Chicken Nuggets, 12 count', serving: '12 pieces', servingGrams: 168, kcal: 200, protein: 38, carbs: 2, fat: 4, source: 'FatSecret' },
  { id: 'c5', name: 'Tyson Grilled and Ready Chicken Breast Strips, Southwest Seasoned, Fully Cooked', serving: '3 oz', servingGrams: 84, kcal: 110, protein: 20, carbs: 2, fat: 2, source: 'FatSecret' },
  { id: 'c6', name: 'Chicken noodle soup', serving: '1 cup', servingGrams: 248, kcal: 60, protein: 3, carbs: 8, fat: 2, source: 'Open Food Facts' },
];

export const MY_FOODS: FoodResult[] = [
  { id: 'm1', name: 'Overnight oats (recipe)', serving: '1 bowl', servingGrams: 320, kcal: 410, protein: 22, carbs: 52, fat: 12, source: 'My foods' },
  { id: 'm2', name: 'Protein bar', serving: '1 bar', servingGrams: 60, kcal: 210, protein: 20, carbs: 22, fat: 7, source: 'My foods' },
  { id: 'm3', name: 'Chicken burrito bowl (my recipe)', serving: '1 bowl', servingGrams: 420, kcal: 640, protein: 48, carbs: 62, fat: 20, source: 'My foods' },
];

export const TRAY: TrayItem[] = [
  { id: 't1', name: 'Scrambled eggs', amount: '2 large', kcal: 182 },
  { id: 't2', name: 'Whole wheat toast', amount: '2 slices', kcal: 160 },
  { id: 't3', name: 'Avocado', amount: '1/2 fruit', kcal: 120 },
];

export const DAY = {
  goal: 2200,
  eaten: 1549,
  meals: [
    { name: 'Breakfast', kcal: 520, entries: [{ name: 'Overnight oats', kcal: 410 }, { name: '16 oz iced coffee with oat milk', kcal: 110 }] },
    { name: 'Lunch', kcal: 1029, entries: [{ name: LONG_NAME, kcal: 760 }, { name: 'Banana', kcal: 105 }, { name: 'Almonds', kcal: 164 }] },
    { name: 'Dinner', kcal: 0, entries: [] },
    { name: 'Snacks', kcal: 0, entries: [] },
  ],
};
