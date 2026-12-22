import { Pressable, View } from 'react-native';
import { useTheme } from '@/theme';
import { Icon } from '../Icon';
import { SkeletonBlock } from '../Skeleton';
import { Text } from '../Text';

type WorkoutPillProps = { elapsed: string; sets: number; name?: string; compact?: boolean; iconOnly?: boolean; onPress?: () => void; testID?: string };

/** Shown on every other screen while a workout runs; tapping returns to it. */
export function WorkoutPill({ elapsed, sets, name, compact, iconOnly, onPress, testID = 'pill-workout' }: WorkoutPillProps) {
  const { colors, radii, elevation } = useTheme();
  const setsText = `${sets} ${sets === 1 ? 'set' : 'sets'}`;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={`Workout running, ${elapsed}, ${setsText}. Return to workout`}
      onPress={onPress}
      style={({ pressed }) => [{ minHeight: 44, maxWidth: '100%', flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: iconOnly ? 4 : 8, paddingHorizontal: iconOnly ? 12 : 14, borderRadius: radii.pill, backgroundColor: colors.primary, opacity: pressed ? 0.88 : 1 }, elevation('low')]}
    >
      <Icon name="timer-outline" size={20} color="onPrimary" />
      {iconOnly ? null : (
        <Text variant="label" color="onPrimary" numberOfLines={1} style={{ flexShrink: 1, fontVariant: ['tabular-nums'] }}>
          {compact ? elapsed : [name, elapsed, setsText].filter(Boolean).join(' · ')}
        </Text>
      )}
    </Pressable>
  );
}

type TrayPillProps = { count: number; kcal: number; compact?: boolean; iconOnly?: boolean; onPress?: () => void; testID?: string };

/** Shown while a tray holds items; tapping reopens the add-food drawer. */
export function TrayPill({ count, kcal, compact, iconOnly, onPress, testID = 'pill-tray' }: TrayPillProps) {
  const { colors, radii, elevation } = useTheme();
  const kcalText = Math.round(kcal).toLocaleString('en-US');
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={`Tray, ${count} ${count === 1 ? 'item' : 'items'}, ${kcalText} kcal. Open tray`}
      onPress={onPress}
      style={({ pressed }) => [{ minHeight: 44, maxWidth: '100%', flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: iconOnly ? 4 : 8, paddingHorizontal: iconOnly ? 12 : 14, borderRadius: radii.pill, backgroundColor: colors.primaryContainer, borderWidth: 1, borderColor: colors.primary, opacity: pressed ? 0.88 : 1 }, elevation('low')]}
    >
      <Icon name="restaurant-outline" size={20} color="onPrimaryContainer" />
      <Text variant="label" numberOfLines={1} style={{ flexShrink: 1, color: colors.onPrimaryContainer, fontVariant: ['tabular-nums'] }}>
        {iconOnly ? String(count) : compact ? `${count} · ${kcalText}` : `Tray · ${count} ${count === 1 ? 'item' : 'items'} · ${kcalText} kcal`}
      </Text>
    </Pressable>
  );
}

/** A single strip holding both pills, left-aligned. */
export function PillStrip({ children }: { children: React.ReactNode }) {
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 12, paddingBottom: 12 }}>{children}</View>;
}

export function PillSkeleton({ width = 150, testID = 'pill-skeleton' }: { width?: number; testID?: string }) {
  return <SkeletonBlock width={width} height={44} radius={22} style={{ maxWidth: '100%' }} />;
}
