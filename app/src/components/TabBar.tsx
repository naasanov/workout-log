import { Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '@/theme';
import { Icon, type IconName } from './Icon';
import { Text } from './Text';

export type TabKey = 'home' | 'workouts' | 'nutrition' | 'weight';

export const TABS: { key: TabKey; label: string; icon: IconName; activeIcon: IconName }[] = [
  { key: 'home', label: 'Home', icon: 'home-outline', activeIcon: 'home' },
  { key: 'workouts', label: 'Workouts', icon: 'barbell-outline', activeIcon: 'barbell' },
  { key: 'nutrition', label: 'Nutrition', icon: 'restaurant-outline', activeIcon: 'restaurant' },
  { key: 'weight', label: 'Body Weight', icon: 'scale-outline', activeIcon: 'scale' },
];

type Props = { active: TabKey; onChange?: (key: TabKey) => void; safeArea?: boolean; testID?: string };

/** Four fixed tabs, each at least 44px wide and 60px tall. */
export function TabBar({ active, onChange, safeArea = true, testID = 'tab-bar' }: Props) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View
      testID={testID}
      accessibilityRole="tablist"
      style={{ flexDirection: 'row', backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.border, paddingBottom: safeArea ? insets.bottom : 0 }}
    >
      {TABS.map((tab) => {
        const selected = tab.key === active;
        return (
          <Pressable
            key={tab.key}
            testID={`tab-${tab.key}`}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={tab.label}
            onPress={() => onChange?.(tab.key)}
            style={{ flex: 1, minHeight: 60, alignItems: 'center', justifyContent: 'center', gap: 2 }}
          >
            <View style={{ width: 56, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: selected ? colors.primaryContainer : 'transparent' }}>
              <Icon name={selected ? tab.activeIcon : tab.icon} size={22} color={selected ? 'onPrimaryContainer' : 'textMuted'} />
            </View>
            <Text variant="caption" color={selected ? 'text' : 'textMuted'} numberOfLines={1} style={{ fontWeight: selected ? '600' : '400', fontSize: 12 }}>
              {tab.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
