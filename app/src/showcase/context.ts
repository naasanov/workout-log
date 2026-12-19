import { createContext, useContext } from 'react';

type ShowcaseActions = { openAssistant: () => void };

export const ShowcaseContext = createContext<ShowcaseActions>({ openAssistant: () => {} });

export function useShowcase() {
  return useContext(ShowcaseContext);
}
