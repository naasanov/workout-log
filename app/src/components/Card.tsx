import { Pressable, View, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme, type ElevationLevel } from '@/theme';
import { SkeletonGroup, SkeletonLine } from './Skeleton';

type Props = {
  children: React.ReactNode;
  onPress?: () => void;
  elevation?: ElevationLevel;
  padded?: boolean;
  testID?: string;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
};

/** A bordered surface; becomes a pressable when `onPress` is given. */
export function Card({ children, onPress, elevation = 'low', padded = true, testID, accessibilityLabel, style }: Props) {
  const { colors, radii, elevation: shadow } = useTheme();
  const base: ViewStyle = {
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: padded ? 16 : 0,
    overflow: 'hidden',
    ...shadow(elevation),
  };
  if (onPress) {
    return (
      <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={accessibilityLabel} onPress={onPress} style={({ pressed }) => [base, { opacity: pressed ? 0.9 : 1 }, style]}>
        {children}
      </Pressable>
    );
  }
  return (
    <View testID={testID} style={[base, style]}>
      {children}
    </View>
  );
}

/** Skeleton shaped like a card with a label, a headline and two body lines. */
export function CardSkeleton({ testID }: { testID?: string }) {
  return (
    <Card testID={testID} elevation="none">
      <SkeletonGroup>
        <SkeletonLine width="35%" height={12} />
        <View style={{ height: 12 }} />
        <SkeletonLine width="60%" height={24} />
        <View style={{ height: 14 }} />
        <SkeletonLine width="90%" />
        <View style={{ height: 8 }} />
        <SkeletonLine width="70%" />
      </SkeletonGroup>
    </Card>
  );
}
