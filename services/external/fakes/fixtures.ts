// Deterministic fixture data returned by the non-LLM fakes.
import type { FoodSearchResult, FoodPortion } from '../../../shared/nutrition';
import type { UncMenuItem, UncPerServing, UncRecipe } from '../../nutrition/unc/scrape';

export const FAKE_FOODS: Array<FoodSearchResult & { portions: FoodPortion[] }> = [
  {
    name: 'Chicken breast, roasted',
    source: 'usda',
    source_ref: '900001',
    per100g: { calories: 165, protein_g: 31, carbs_g: 0, fat_g: 3.6, fiber_g: 0, sugar_g: 0, sodium_mg: 74 },
    portions: [{ label: 'breast', grams: 172 }, { label: 'cup, chopped', grams: 140 }],
  },
  {
    name: 'Oats, rolled',
    source: 'usda',
    source_ref: '900002',
    per100g: { calories: 379, protein_g: 13.2, carbs_g: 67.7, fat_g: 6.5, fiber_g: 10.1, sugar_g: 1, sodium_mg: 6 },
    portions: [{ label: 'cup', grams: 81 }],
  },
  {
    name: 'Greek yogurt, plain',
    source: 'usda',
    source_ref: '900003',
    per100g: { calories: 59, protein_g: 10.2, carbs_g: 3.6, fat_g: 0.4, fiber_g: 0, sugar_g: 3.2, sodium_mg: 36 },
    portions: [{ label: 'container (170 g)', grams: 170 }, { label: 'cup', grams: 245 }],
  },
  {
    name: 'Banana, raw',
    source: 'usda',
    source_ref: '900004',
    per100g: { calories: 89, protein_g: 1.1, carbs_g: 22.8, fat_g: 0.3, fiber_g: 2.6, sugar_g: 12.2, sodium_mg: 1 },
    portions: [{ label: 'medium', grams: 118 }],
  },
];

export const FAKE_BARCODE = '0000000000017';

export const FAKE_BARCODE_PRODUCT: FoodSearchResult = {
  name: 'Fake Protein Bar',
  source: 'off',
  source_ref: FAKE_BARCODE,
  per100g: { calories: 380, protein_g: 33, carbs_g: 35, fat_g: 12, fiber_g: 8, sugar_g: 4, sodium_mg: 300 },
  serving_grams: 60,
  serving_description: '1 bar (60 g)',
};

export const FAKE_FATSECRET_SEARCH = {
  foods: {
    food: [
      {
        food_id: '700001',
        food_name: 'Protein Shake',
        brand_name: 'Fake Brand',
        food_description: 'Per 1 bottle - Calories: 160kcal | Fat: 3.00g | Carbs: 5.00g | Protein: 30.00g',
      },
    ],
  },
};

export const FAKE_FATSECRET_DETAIL = {
  food: {
    food_id: '700001',
    food_name: 'Protein Shake',
    brand_name: 'Fake Brand',
    servings: {
      serving: {
        serving_description: '1 bottle',
        measurement_description: 'bottle',
        number_of_units: '1',
        metric_serving_amount: '330',
        metric_serving_unit: 'g',
        calories: '160',
        protein: '30',
        carbohydrate: '5',
        fat: '3',
        fiber: '1',
        sugar: '2',
        sodium: '200',
      },
    },
  },
};

const PER_SERVING = (calories: number, protein_g: number, carbs_g: number, fat_g: number): UncPerServing => ({
  calories, protein_g, carbs_g, fat_g,
  fiber_g: 2, sugar_g: 3, added_sugar_g: 0, sodium_mg: 400, cholesterol_mg: 30,
  sat_fat_g: 2, trans_fat_g: 0, calcium_mg: 50, iron_mg: 1, potassium_mg: 300, vitamin_d_mcg: 0,
});

const MENU_ITEM = (recipe_number: number, name: string): UncMenuItem => ({
  meal_period: 'Lunch (11am-2pm)',
  period_label: 'Lunch',
  period_start: '11:00',
  period_end: '14:00',
  station: 'Grill',
  recipe_number,
  name,
  allergens: [],
  dietary: [],
  ingredients_search: name.toLowerCase(),
});

export const FAKE_UNC_MENU_SLUG = 'chase';
export const FAKE_UNC_MENU_ITEMS: UncMenuItem[] = [
  MENU_ITEM(800001, 'Grilled Chicken Sandwich'),
  MENU_ITEM(800002, 'Garden Salad'),
];

export const FAKE_UNC_RECIPES: Record<number, UncRecipe> = {
  800001: {
    recipe_number: 800001, name: 'Grilled Chicken Sandwich', serving_label: '1 sandwich',
    per_serving: PER_SERVING(450, 35, 40, 15), allergens: ['wheat'], ingredients: 'chicken, bun, lettuce',
  },
  800002: {
    recipe_number: 800002, name: 'Garden Salad', serving_label: '1 bowl',
    per_serving: PER_SERVING(120, 4, 14, 6), allergens: [], ingredients: 'lettuce, tomato, cucumber',
  },
};
