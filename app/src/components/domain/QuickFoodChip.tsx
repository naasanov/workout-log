import { Pressable, View } from 'react-native';
import { useTheme } from '@/theme';
import { Icon } from '../Icon';
import { SkeletonBlock } from '../Skeleton';
import { Text } from '../Text';

/** One-tap pinned chip for the Home nutrition widget; the name truncates so three chips never overflow. */
export function QuickFoodChip({ name, onPress, testID }: { name: string; onPress?: () => void; testID?: string }) {
  const { colors, radii } = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={`Log ${name}`}
      onPress={onPress}
      style={({ pressed }) => ({ maxWidth: '100%', flexShrink: 1, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 12, paddingRight: 14, borderRadius: radii.pill, borderWidth: 1, borderColor: colors.borderStrong, backgroundColor: pressed ? colors.surfaceMuted : colors.surface })}
    >
      <Icon name="add" size={18} color="primary" />
      <Text variant="label" numberOfLines={1} style={{ flexShrink: 1 }}>
        {name}
      </Text>
    </Pressable>
  );
}

export function QuickFoodChipSkeleton({ width = 110 }: { width?: number }) {
  return (
    <View accessibilityRole="progressbar" accessibilityLabel="Loading">
      <SkeletonBlock width={width} height={44} radius={22} />
    </View>
  );
}
