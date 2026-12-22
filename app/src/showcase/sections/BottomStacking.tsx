import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { AssistantButton, Icon, TABS, TabBar, Text, type TabKey } from '@/components';
import { PhoneFrame } from '../ui';
import { PillStrip as StackPills, TrayPill, WorkoutPill } from '@/components/domain/Pills';
import { useTheme } from '@/theme';
import { useShowcase } from '../context';

const FAKE_ROWS = [
  { title: 'Bench press', meta: '3 sets · 185 lb' },
  { title: 'Chicken and rice', meta: '640 kcal · 52 g protein' },
  { title: 'Body weight', meta: '183.4 lb · down 0.6' },
  { title: 'Barbell row', meta: '4 sets · 155 lb' },
  { title: 'Greek yogurt', meta: '150 kcal · 15 g protein' },
];

/** Placeholder screen content so overlap with the bottom stack can be judged. */
function FakeContent() {
  const { colors } = useTheme();
  return (
    <View style={{ padding: 16, gap: 10 }}>
      <Text variant="heading">Today</Text>
      {FAKE_ROWS.map((r) => (
        <View key={r.title} style={{ minHeight: 56, justifyContent: 'center', paddingHorizontal: 14, borderRadius: 12, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
          <Text variant="bodyStrong" numberOfLines={1}>
            {r.title}
          </Text>
          <Text variant="caption" color="textMuted" numberOfLines={1}>
            {r.meta}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** A tab bar with a 64px notch in the middle where the assistant button rises; the last tab's label shortens when the bar is under 360px wide. */
function DockedTabBar({ active, testID }: { active: TabKey; testID: string }) {
  const { colors } = useTheme();
  // The bar is measured, not the window: the showcase draws it inside a narrow phone frame on desktop.
  const [barWidth, setBarWidth] = useState(390);
  const narrow = barWidth < 360;
  const tab = (t: (typeof TABS)[number]) => {
    const selected = t.key === active;
    return (
      <Pressable key={t.key} testID={`${testID}-${t.key}`} accessibilityRole="tab" accessibilityState={{ selected }} accessibilityLabel={t.label} style={{ flex: 1, minHeight: 60, alignItems: 'center', justifyContent: 'center', gap: 2 }}>
        <View style={{ width: 44, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: selected ? colors.primaryContainer : 'transparent' }}>
          <Icon name={selected ? t.activeIcon : t.icon} size={22} color={selected ? 'onPrimaryContainer' : 'textMuted'} />
        </View>
        <Text variant="caption" color={selected ? 'text' : 'textMuted'} numberOfLines={1} style={{ fontWeight: selected ? '600' : '400', fontSize: 11 }}>
          {t.key === 'weight' && narrow ? 'Weight' : t.label}
        </Text>
      </Pressable>
    );
  };
  return (
    <View testID={testID} accessibilityRole="tablist" onLayout={(e) => setBarWidth(e.nativeEvent.layout.width)} style={{ flexDirection: 'row', backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.border }}>
      {TABS.slice(0, 2).map(tab)}
      <View style={{ width: 64 }} />
      {TABS.slice(2).map(tab)}
    </View>
  );
}

function Option({ id, title, note, children }: { id: string; title: string; note: string; children: React.ReactNode }) {
  return (
    <View testID={`stack-${id}`} style={{ gap: 8, flexGrow: 1, flexBasis: 280, maxWidth: 360 }}>
      <Text variant="bodyStrong">{title}</Text>
      <Text variant="caption" color="textMuted">
        {note}
      </Text>
      {children}
    </View>
  );
}

export function BottomStacking() {
  const { openAssistant } = useShowcase();
  const [rowWidth, setRowWidth] = useState(360);
  const iconOnly = rowWidth < 330;
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 24 }}>
      <Option id="a" title="A. Pills dock above the tab bar" note="Both pills share one strip over the tab bar; the assistant button floats over the strip's right end.">
        <PhoneFrame>
          <FakeContent />
          <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0 }}>
            <View style={{ position: 'absolute', right: 16, bottom: 124, zIndex: 2 }}>
              <AssistantButton onPress={openAssistant} testID="stack-a-assistant" />
            </View>
            <StackPills>
              <WorkoutPill elapsed="32:10" sets={6} name="Push" />
              <TrayPill count={3} kcal={640} />
            </StackPills>
            <TabBar active="workouts" safeArea={false} testID="stack-a-tabs" />
          </View>
        </PhoneFrame>
      </Option>
      <Option id="b" title="B. Button and pills on one line" note="Pills sit bottom-left, the assistant button bottom-right, all level above the tab bar. Pills shrink to an icon and a short count when space is short.">
        <PhoneFrame>
          <FakeContent />
          <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0 }}>
            <View onLayout={(e) => setRowWidth(e.nativeEvent.layout.width)} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingBottom: 12 }}>
              <WorkoutPill elapsed="32:10" sets={6} compact iconOnly={iconOnly} />
              <TrayPill count={3} kcal={640} compact iconOnly={iconOnly} />
              <View style={{ flex: 1 }} />
              <AssistantButton onPress={openAssistant} testID="stack-b-assistant" />
            </View>
            <TabBar active="nutrition" safeArea={false} testID="stack-b-tabs" />
          </View>
        </PhoneFrame>
      </Option>
      <Option id="c" title="C. Assistant docked in the tab bar" note="The assistant button rises from the middle of the tab bar; pills stack as a column above it, left.">
        <PhoneFrame>
          <FakeContent />
          <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0 }}>
            <View style={{ alignItems: 'flex-start', gap: 8, paddingHorizontal: 12, paddingBottom: 40 }}>
              <WorkoutPill elapsed="32:10" sets={6} name="Push" />
              <TrayPill count={3} kcal={640} />
            </View>
            <View style={{ position: 'absolute', left: 0, right: 0, bottom: 32, alignItems: 'center', zIndex: 2 }} pointerEvents="box-none">
              <AssistantButton onPress={openAssistant} testID="stack-c-assistant" />
            </View>
            <DockedTabBar active="weight" testID="stack-c-tabs" />
          </View>
        </PhoneFrame>
      </Option>
    </View>
  );
}
