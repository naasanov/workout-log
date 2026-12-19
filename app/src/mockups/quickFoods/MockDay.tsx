import { Pressable, View } from 'react-native';
import { Card, Icon, IconButton, Text } from '@/components';
import { useTheme } from '@/theme';
import { DAY } from './data';

/** A static Nutrition day behind the drawer; each plus button reopens the add-food drawer. */
export function MockDay({ onAdd, trayCount, onTray }: { onAdd: () => void; trayCount: number; onTray: () => void }) {
  const { colors, radii } = useTheme();
  const left = DAY.goal - DAY.eaten;
  return (
    <View testID="qf-day" style={{ gap: 12 }}>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {['Today', 'Trends', 'My foods'].map((t, i) => (
          <View key={t} style={{ minHeight: 40, paddingHorizontal: 14, justifyContent: 'center', borderRadius: radii.pill, backgroundColor: i === 0 ? colors.primaryContainer : 'transparent' }}>
            <Text variant="label" style={{ color: i === 0 ? colors.onPrimaryContainer : colors.textMuted }}>
              {t}
            </Text>
          </View>
        ))}
      </View>
      <Card style={{ gap: 8 }}>
        <Text variant="numeric">{left} left</Text>
        <View style={{ height: 8, borderRadius: 4, backgroundColor: colors.surfaceMuted, overflow: 'hidden' }}>
          <View style={{ width: `${(DAY.eaten / DAY.goal) * 100}%`, height: 8, backgroundColor: colors.primary }} />
        </View>
        <Text variant="caption" color="textMuted">
          {DAY.eaten} of {DAY.goal} kcal
        </Text>
      </Card>
      {DAY.meals.map((m) => (
        <Card key={m.name} padded={false}>
          <View style={{ minHeight: 52, flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 4 }}>
            <Text variant="heading" style={{ flex: 1 }}>
              {m.name}
            </Text>
            <Text variant="label" color="textMuted">
              {m.kcal} kcal
            </Text>
            <IconButton icon="add-circle-outline" label={`Add food to ${m.name}`} color="primary" onPress={onAdd} testID={`qf-day-add-${m.name.toLowerCase()}`} />
          </View>
          {m.entries.length ? (
            m.entries.map((e) => (
              <View key={e.name} style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, borderTopWidth: 1, borderTopColor: colors.border }}>
                <Text variant="body" numberOfLines={1} style={{ flex: 1, minWidth: 0 }}>
                  {e.name}
                </Text>
                <Text variant="label" color="textMuted">
                  {e.kcal}
                </Text>
              </View>
            ))
          ) : (
            <Text variant="caption" color="textSubtle" style={{ paddingHorizontal: 16, paddingBottom: 12 }}>
              Nothing logged
            </Text>
          )}
        </Card>
      ))}
      {trayCount ? (
        <Pressable testID="qf-tray-pill" accessibilityRole="button" onPress={onTray} style={{ alignSelf: 'flex-start', minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, borderRadius: radii.pill, backgroundColor: colors.primary }}>
          <Icon name="basket-outline" size={18} color="onPrimary" />
          <Text variant="label" color="onPrimary">
            Tray · {trayCount} items
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}
