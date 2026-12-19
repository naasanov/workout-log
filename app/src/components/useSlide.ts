import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Platform } from 'react-native';

/** Drives an enter/exit animation: `rendered` stays true until the exit finishes, `progress` runs 0 to 1. */
export function useSlide(open: boolean, duration = 240) {
  const progress = useRef(new Animated.Value(0)).current;
  const [rendered, setRendered] = useState(open);

  useEffect(() => {
    if (open) setRendered(true);
    const animation = Animated.timing(progress, {
      toValue: open ? 1 : 0,
      duration,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: Platform.OS !== 'web',
    });
    animation.start(({ finished }) => {
      if (finished && !open) setRendered(false);
    });
    return () => animation.stop();
  }, [open, duration, progress]);

  return { rendered, progress };
}
