import { useEffect, useRef } from 'react';
import { Animated, Easing, View, type DimensionValue, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from '@/theme';

type BaseProps = { width?: DimensionValue; height?: number; radius?: number; style?: StyleProp<ViewStyle> };

function usePulse() {
  const value = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(value, { toValue: 1, duration: 800, easing: Easing.inOut(Easing.quad), useNativeDriver: false }),
        Animated.timing(value, { toValue: 0, duration: 800, easing: Easing.inOut(Easing.quad), useNativeDriver: false }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [value]);
  return value;
}

/** A pulsing placeholder rectangle; the base for every skeleton shape. */
export function SkeletonBlock({ width = '100%', height = 16, radius = 8, style }: BaseProps) {
  const { colors } = useTheme();
  const pulse = usePulse();
  const backgroundColor = pulse.interpolate({ inputRange: [0, 1], outputRange: [colors.skeleton, colors.skeletonHighlight] });
  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[{ width, height, borderRadius: radius, backgroundColor }, style]}
    />
  );
}

export function SkeletonLine({ width = '100%', height = 14, style }: Omit<BaseProps, 'radius'>) {
  return <SkeletonBlock width={width} height={height} radius={height / 2} style={style} />;
}

export function SkeletonCircle({ size = 40, style }: { size?: number; style?: StyleProp<ViewStyle> }) {
  return <SkeletonBlock width={size} height={size} radius={size / 2} style={style} />;
}

/** Wraps a skeleton composition so tests and screen readers see one loading region. */
export function SkeletonGroup({ testID, children, style }: { testID?: string; children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <View testID={testID} accessibilityRole="progressbar" accessibilityLabel="Loading" style={style}>
      {children}
    </View>
  );
}
