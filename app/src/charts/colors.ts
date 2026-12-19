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
  calories: '#1B5E43',
  caloriesOver: '#C2621B',
  caloriesMuted: '#8FB5A2',
  protein: '#3563C9',
  carbs: '#B8770B',
  fat: '#B83A72',
  fiber: '#127C80',
  weight: '#4A6FD0',
  weightTrend: '#1E3F9C',
  lift: '#1E3F9C',
  oneRepMax: '#7A3FC4',
  pr: '#C2621B',
  goal: '#455A50',
  goalReached: '#2B7A4B',
};

const dark = {
  calories: '#5CC08F',
  caloriesOver: '#F0A35C',
  caloriesMuted: '#3E6B58',
  protein: '#7BA0F5',
  carbs: '#E8B552',
  fat: '#F08DB4',
  fiber: '#5CC8C8',
  weight: '#7BA0F5',
  weightTrend: '#B3C9FF',
  lift: '#9DB8FF',
  oneRepMax: '#C6A3F5',
  pr: '#F0A35C',
  goal: '#A9BCB2',
  goalReached: '#6FD49A',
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
