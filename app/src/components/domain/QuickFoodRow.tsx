import { Pressable, View } from 'react-native';
import { useTheme } from '@/theme';
import { DragHandle } from '../DragHandle';
import { Icon } from '../Icon';
import { IconButton } from '../IconButton';
import { SkeletonCircle, SkeletonGroup, SkeletonLine } from '../Skeleton';
import { Text } from '../Text';

export type QuickFood = {
  id: string;
  name: string;
  serving: string;
  kcal: number;
  /** The meal the pin was last logged in. */
  meal: string;
};

type PinnedProps = { food: QuickFood; onAdd?: () => void; added?: boolean; divider?: boolean; testID?: string };

/** One-line name that truncates, so the Log button never leaves the row however long the name is. */
export function PinnedFoodRow({ food, onAdd, added, divider = true, testID }: PinnedProps) {
  const { colors, radii } = useTheme();
  return (
    <View
      testID={testID}
      style={{ minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, borderBottomWidth: divider ? 1 : 0, borderBottomColor: colors.border }}
    >
      <Icon name="pin" size={18} color="primary" />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text variant="bodyStrong" numberOfLines={1}>
          {food.name}
        </Text>
        <Text variant="caption" color="textMuted" numberOfLines={1}>
          {food.serving} · {food.kcal} kcal · {food.meal}
        </Text>
      </View>
      <Pressable
        testID={testID ? `${testID}-add` : undefined}
        accessibilityRole="button"
        accessibilityLabel={`Log ${food.name}`}
        onPress={onAdd}
        style={({ pressed }) => ({
          minWidth: 64,
          height: 44,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 4,
          paddingHorizontal: 14,
          borderRadius: radii.pill,
          backgroundColor: added ? colors.successContainer : colors.primaryContainer,
          opacity: pressed ? 0.8 : 1,
        })}
      >
        <Icon name={added ? 'checkmark' : 'add'} size={18} color={added ? 'success' : 'onPrimaryContainer'} />
        <Text variant="label" style={{ color: added ? colors.success : colors.onPrimaryContainer }}>
          {added ? 'Logged' : 'Log'}
        </Text>
      </Pressable>
    </View>
  );
}

type SuggestedProps = { food: QuickFood; reason: string; onPin?: () => void; onDismiss?: () => void; testID?: string };

/** A suggestion tinted apart from pins; Pin keeps it, the close button dismisses it for good. */
export function SuggestedPinRow({ food, reason, onPin, onDismiss, testID }: SuggestedProps) {
  const { colors, radii } = useTheme();
  return (
    <View
      testID={testID}
      style={{ minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 12, paddingRight: 4, paddingVertical: 8, borderRadius: radii.md, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.borderStrong, backgroundColor: colors.surfaceMuted }}
    >
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text variant="bodyStrong" numberOfLines={1}>
          {food.name}
        </Text>
        <Text variant="caption" color="textMuted" numberOfLines={1}>
          {reason}
        </Text>
      </View>
      <Pressable
        testID={testID ? `${testID}-pin` : undefined}
        accessibilityRole="button"
        accessibilityLabel={`Pin ${food.name}`}
        onPress={onPin}
        style={({ pressed }) => ({ minWidth: 64, height: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, paddingHorizontal: 12, borderRadius: radii.pill, backgroundColor: colors.primary, opacity: pressed ? 0.85 : 1 })}
      >
        <Icon name="pin-outline" size={16} color="onPrimary" />
        <Text variant="label" color="onPrimary">
          Pin
        </Text>
      </Pressable>
      <IconButton icon="close" label={`Dismiss ${food.name}`} color="textMuted" onPress={onDismiss} testID={testID ? `${testID}-dismiss` : undefined} />
    </View>
  );
}

type ReorderProps = { food: QuickFood; onUnpin?: () => void; divider?: boolean; dragging?: boolean; testID?: string };

/** Pin in reorder mode: the grip is visual only, the list owns the drag. */
export function ReorderPinRow({ food, onUnpin, divider = true, dragging, testID }: ReorderProps) {
  const { colors } = useTheme();
  return (
    <View
      testID={testID}
      style={{ minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 8, borderBottomWidth: divider ? 1 : 0, borderBottomColor: colors.border, backgroundColor: dragging ? colors.surfaceMuted : 'transparent' }}
    >
      <DragHandle active={dragging} testID={testID ? `${testID}-handle` : undefined} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text variant="bodyStrong" numberOfLines={1}>
          {food.name}
        </Text>
        <Text variant="caption" color="textMuted" numberOfLines={1}>
          {food.serving} · {food.kcal} kcal · {food.meal}
        </Text>
      </View>
      <IconButton icon="remove-circle-outline" label={`Unpin ${food.name}`} color="danger" onPress={onUnpin} testID={testID ? `${testID}-unpin` : undefined} />
    </View>
  );
}

export type QuickFoodSkeletonKind = 'pinned' | 'suggested' | 'reorder';

/** Skeleton with the same height and slots as the row it stands in for. */
export function QuickFoodRowSkeleton({ kind = 'pinned', divider = true, testID }: { kind?: QuickFoodSkeletonKind; divider?: boolean; testID?: string }) {
  const { colors, radii } = useTheme();
  const boxed = kind === 'suggested';
  return (
    <SkeletonGroup
      testID={testID}
      style={[
        { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8 },
        boxed ? { paddingHorizontal: 12, borderRadius: radii.md, backgroundColor: colors.surfaceMuted } : { borderBottomWidth: divider ? 1 : 0, borderBottomColor: colors.border },
      ]}
    >
      {kind === 'reorder' ? <SkeletonLine width={14} height={22} /> : kind === 'pinned' ? <SkeletonCircle size={18} /> : null}
      <View style={{ flex: 1, gap: 8 }}>
        <SkeletonLine width="60%" />
        <SkeletonLine width="40%" height={11} />
      </View>
      <SkeletonLine width={64} height={44} />
    </SkeletonGroup>
  );
}
