import type { ComponentType } from 'react';
import { BottomStacking } from './BottomStacking';
import { Foundations } from './Foundations';
import { Buttons } from './Buttons';
import { CardsAndRows } from './CardsAndRows';
import { Forms } from './Forms';
import { Skeletons } from './Skeletons';
import { Navigation } from './Navigation';
import { Overlays } from './Overlays';
import { Assistant } from './Assistant';
import { EmptyAndError } from './EmptyAndError';
import { DragHandles } from './DragHandles';
import { SetCards } from './SetCards';
import { NutrientRows } from './NutrientRows';
import { TrayBar } from './TrayBar';
import { QuickFoodRows } from './QuickFoodRows';
import { ProposalCards } from './ProposalCards';
import { HomeWidgets } from './HomeWidgets';
import { Pills } from './Pills';
import { ChartStyles } from './ChartStyles';

export type ShowcaseSection = { id: string; title: string; Component: ComponentType };

/** The one place sections are registered; a new section is one file plus one line here. */
export const SECTIONS: ShowcaseSection[] = [
  { id: 'foundations', title: 'Foundations', Component: Foundations },
  { id: 'buttons', title: 'Buttons', Component: Buttons },
  { id: 'cards-rows', title: 'Cards and rows', Component: CardsAndRows },
  { id: 'forms', title: 'Text fields', Component: Forms },
  { id: 'skeletons', title: 'Skeletons', Component: Skeletons },
  { id: 'navigation', title: 'Navigation', Component: Navigation },
  { id: 'overlays', title: 'Drawer, dialog, toast', Component: Overlays },
  { id: 'assistant', title: 'Assistant', Component: Assistant },
  { id: 'empty-error', title: 'Empty and error', Component: EmptyAndError },
  { id: 'drag-handles', title: 'Drag handles', Component: DragHandles },
  { id: 'bottom-stacking', title: 'Bottom of the screen', Component: BottomStacking },
  { id: 'set-cards', title: 'Set cards', Component: SetCards },
  { id: 'nutrient-rows', title: 'Nutrient rows', Component: NutrientRows },
  { id: 'tray-bar', title: 'Tray bar', Component: TrayBar },
  { id: 'quick-food-rows', title: 'Quick-food rows', Component: QuickFoodRows },
  { id: 'proposal-cards', title: 'Proposal cards', Component: ProposalCards },
  { id: 'home-widgets', title: 'Home widget cards', Component: HomeWidgets },
  { id: 'pills', title: 'Workout and tray pills', Component: Pills },
  { id: 'chart-styles', title: 'Chart styles', Component: ChartStyles },
];
