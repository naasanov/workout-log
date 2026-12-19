import { Pressable, View } from 'react-native';
import { useTheme } from '@/theme';
import { Icon } from '../Icon';
import { SkeletonGroup, SkeletonLine } from '../Skeleton';
import { Text } from '../Text';
import type { QuickFood } from './QuickFoodRow';

/** Option B for the drawer: a pin as a two-line tile in a two-column grid, with Log in the corner. */
export function PinnedFoodTile({ food, onAdd, added, testID }: { food: QuickFood; onAdd?: () => void; added?: boolean; testID?: string }) {
  const { colors, radii } = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={`Log ${food.name}`}
      onPress={onAdd}
      style={({ pressed }) => ({ flex: 1, minWidth: 0, minHeight: 92, padding: 12, gap: 6, justifyContent: 'space-between', borderRadius: radii.md, borderWidth: 1, borderColor: colors.border, backgroundColor: pressed ? colors.surfaceMuted : colors.surface })}
    >
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
        <Text variant="label" numberOfLines={2} style={{ flex: 1, minWidth: 0 }}>
          {food.name}
        </Text>
        <View style={{ width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: added ? colors.successContainer : colors.primaryContainer }}>
          <Icon name={added ? 'checkmark' : 'add'} size={18} color={added ? 'success' : 'onPrimaryContainer'} />
        </View>
      </View>
      <Text variant="caption" color="textMuted" numberOfLines={1}>
        {food.kcal} kcal · {food.meal}
      </Text>
    </Pressable>
  );
}

export function PinnedFoodTileSkeleton({ testID }: { testID?: string }) {
  const { colors, radii } = useTheme();
  return (
    <SkeletonGroup testID={testID} style={{ flex: 1, minHeight: 92, padding: 12, gap: 10, borderRadius: radii.md, borderWidth: 1, borderColor: colors.border }}>
      <SkeletonLine width="80%" />
      <SkeletonLine width="55%" height={11} />
    </SkeletonGroup>
  );
}

/** Option B suggestion: a stacked card with the reason on top and full-width Pin and Dismiss buttons. */
export function SuggestedPinCard({ food, reason, onPin, onDismiss, testID }: { food: QuickFood; reason: string; onPin?: () => void; onDismiss?: () => void; testID?: string }) {
  const { colors, radii } = useTheme();
  const button = (label: string, onPress: (() => void) | undefined, filled: boolean, id: string) => (
    <Pressable
      testID={testID ? `${testID}-${id}` : undefined}
      accessibilityRole="button"
      accessibilityLabel={`${label} ${food.name}`}
      onPress={onPress}
      style={({ pressed }) => ({ flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: radii.pill, backgroundColor: filled ? colors.primary : 'transparent', borderWidth: filled ? 0 : 1, borderColor: colors.borderStrong, opacity: pressed ? 0.85 : 1 })}
    >
      <Text variant="label" color={filled ? 'onPrimary' : 'text'}>
        {label}
      </Text>
    </Pressable>
  );
  return (
    <View testID={testID} style={{ padding: 12, gap: 10, borderRadius: radii.md, backgroundColor: colors.primaryContainer }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Icon name="sparkles" size={16} color="onPrimaryContainer" />
        <Text variant="caption" numberOfLines={1} style={{ flex: 1, color: colors.onPrimaryContainer }}>
          {reason}
        </Text>
      </View>
      <Text variant="bodyStrong" numberOfLines={1} style={{ color: colors.onPrimaryContainer }}>
        {food.name}
      </Text>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {button('Pin', onPin, true, 'pin')}
        {button('Dismiss', onDismiss, false, 'dismiss')}
      </View>
    </View>
  );
}
