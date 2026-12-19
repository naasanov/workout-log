import { View } from 'react-native';
import { Icon, Text } from '@/components';
import { useTheme } from '@/theme';

/** Simple stand-ins for the stacking demo; the real pills are designed in a later task. */
export function WorkoutPill({ compact }: { compact?: boolean }) {
  const { colors, radii, elevation } = useTheme();
  return (
    <View testID="pill-workout" style={[{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, borderRadius: radii.pill, backgroundColor: colors.primary }, elevation('low')]}>
      <Icon name="timer-outline" size={20} color="onPrimary" />
      <Text variant="label" color="onPrimary">
        {compact ? '32:10' : 'Push · 32:10 · 6 sets'}
      </Text>
    </View>
  );
}

export function TrayPill({ compact }: { compact?: boolean }) {
  const { colors, radii, elevation } = useTheme();
  return (
    <View testID="pill-tray" style={[{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, borderRadius: radii.pill, backgroundColor: colors.primaryContainer, borderWidth: 1, borderColor: colors.primary }, elevation('low')]}>
      <Icon name="restaurant-outline" size={20} color="onPrimaryContainer" />
      <Text variant="label" style={{ color: colors.onPrimaryContainer }}>
        {compact ? '3 · 640' : 'Tray · 3 items · 640 kcal'}
      </Text>
    </View>
  );
}

/** A single strip holding both pills, left-aligned. */
export function StackPills({ children }: { children: React.ReactNode }) {
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 12, paddingBottom: 12 }}>{children}</View>;
}
