import { useTheme } from '@/theme';

export type ChartColors = {
  calories: string;
  caloriesOver: string;
  caloriesMuted: string;
  protein: string;
  carbs: string;
  fat: string;
  fiber: string;
  weight: string;
  weightTrend: string;
  lift: string;
  oneRepMax: string;
  pr: string;
  goal: string;
  goalReached: string;
  grid: string;
  axisText: string;
  old: string;
  surface: string;
  text: string;
};

const light = {
  calories: '#15803D',
  caloriesOver: '#C2621B',
  caloriesMuted: '#A7D7B5',
  protein: '#3563C9',
  carbs: '#B8770B',
  fat: '#B83A72',
  fiber: '#127C80',
  weight: '#4A6FD0',
  weightTrend: '#1E3F9C',
  lift: '#1E3F9C',
  oneRepMax: '#7A3FC4',
  pr: '#C2621B',
  goal: '#52525B',
  goalReached: '#15803D',
};

const dark = {
  calories: '#22C55E',
  caloriesOver: '#F0A35C',
  caloriesMuted: '#2F5C3E',
  protein: '#7BA0F5',
  carbs: '#E8B552',
  fat: '#F08DB4',
  fiber: '#5CC8C8',
  weight: '#7BA0F5',
  weightTrend: '#B3C9FF',
  lift: '#9DB8FF',
  oneRepMax: '#C6A3F5',
  pr: '#F0A35C',
  goal: '#B4B4BC',
  goalReached: '#4ADE80',
};

/** Series colors per scheme, with grid and axis text drawn from the app palette. */
export function useChartColors(): ChartColors {
  const { scheme, colors } = useTheme();
  return {
    ...(scheme === 'dark' ? dark : light),
    grid: colors.border,
    axisText: colors.textSubtle,
    old: colors.borderStrong,
    surface: colors.surface,
    text: colors.text,
  };
}
