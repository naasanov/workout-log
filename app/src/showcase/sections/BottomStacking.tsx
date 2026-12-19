import { View } from 'react-native';
import { AssistantButton, TabBar, Text } from '@/components';
import { PhoneFrame } from '../ui';
import { PillStrip as StackPills, TrayPill, WorkoutPill } from '@/components/domain/Pills';
import { useTheme } from '@/theme';
import { useShowcase } from '../context';

function FakeContent() {
  const { colors } = useTheme();
  return (
    <View style={{ padding: 16, gap: 10 }}>
      {[0, 1, 2, 3].map((i) => (
        <View key={i} style={{ height: 64, borderRadius: 12, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }} />
      ))}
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
      <Option id="b" title="B. Button and pills on one line" note="Pills sit bottom-left, the assistant button bottom-right, all level above the tab bar. Pills collapse to icons if both show.">
        <PhoneFrame>
          <FakeContent />
          <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingBottom: 12 }}>
              <WorkoutPill elapsed="32:10" sets={6} compact />
              <TrayPill count={3} kcal={640} compact />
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
            <View style={{ alignItems: 'flex-start', gap: 8, paddingHorizontal: 12, paddingBottom: 12 }}>
              <WorkoutPill elapsed="32:10" sets={6} name="Push" />
              <TrayPill count={3} kcal={640} />
            </View>
            <View style={{ position: 'absolute', right: 16, bottom: 36, zIndex: 2 }}>
              <AssistantButton onPress={openAssistant} testID="stack-c-assistant" />
            </View>
            <TabBar active="weight" safeArea={false} testID="stack-c-tabs" />
          </View>
        </PhoneFrame>
      </Option>
    </View>
  );
}
