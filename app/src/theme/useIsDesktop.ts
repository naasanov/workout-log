import { useWindowDimensions } from 'react-native';
import { sizes } from './tokens';

/** True at 900px wide and up, where the assistant becomes a right-hand panel. */
export function useIsDesktop(): boolean {
  return useWindowDimensions().width >= sizes.desktopBreakpoint;
}
