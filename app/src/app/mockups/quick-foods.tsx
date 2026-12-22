import { useState } from 'react';
import { Pressable, ScrollView, View, useWindowDimensions } from 'react-native';
import { Card, Drawer, Text, ToastProvider } from '@/components';
import { FeedbackButton } from '@/feedback/FeedbackButton';
import { useIsDesktop, useTheme } from '@/theme';
import { AddFoodBody, type BodyConfig } from '@/mockups/quickFoods/AddFoodBody';
import { MockDay } from '@/mockups/quickFoods/MockDay';
import { HomeNutritionWidget } from '@/mockups/quickFoods/HomeWidget';
import { PINS, RECENT, SEARCH_RESULTS, SUGGESTION, TRAY } from '@/mockups/quickFoods/data';

const base: BodyConfig = { variant: 'A', pins: PINS, suggestion: SUGGESTION, recent: RECENT, tray: TRAY };

type StateDef = { id: string; label: string; kind: 'drawer' | 'compare' | 'widget'; config?: Partial<BodyConfig>; note: string };

const STATES: StateDef[] = [
  { id: 'before-a', label: 'Before typing A', kind: 'drawer', config: { variant: 'A' }, note: 'Option A: pins as rows, the suggestion as a row below them.' },
  { id: 'before-b', label: 'Before typing B', kind: 'drawer', config: { variant: 'B' }, note: 'Option B: pins as a two-column tile grid, the suggestion as a stacked card.' },
  { id: 'compare', label: 'A and B together', kind: 'compare', note: 'Both layouts side by side.' },
  { id: 'typing', label: 'Search results', kind: 'drawer', config: { query: 'chicken' }, note: 'Own foods first, then generic, then branded.' },
  { id: 'food', label: 'Food step', kind: 'drawer', config: { selected: SEARCH_RESULTS[1] }, note: 'Amount, grams or servings, meal and date, Add to tray.' },
  { id: 'myfoods', label: 'My foods', kind: 'drawer', config: { tab: 'myfoods', reorder: true }, note: 'Pinned section in reorder mode at the top of My foods.' },
  { id: 'widget', label: 'Home widget', kind: 'widget', note: 'Pinned chips under Quick add: three pins, one pin, none.' },
  { id: 'skeleton', label: 'Skeletons', kind: 'drawer', config: { loading: true }, note: 'Loading rows for pins, suggestion and recents.' },
  { id: 'skeleton-b', label: 'Skeletons B', kind: 'drawer', config: { loading: true, variant: 'B' }, note: 'Loading tiles for option B.' },
  { id: 'no-pins', label: 'No pins', kind: 'drawer', config: { pins: [], suggestion: null }, note: 'No pins and no suggestion: the area looks as it does today.' },
  { id: 'no-recent', label: 'No recents', kind: 'drawer', config: { recent: [] }, note: 'Pins and suggestion, but nothing logged recently.' },
  { id: 'empty', label: 'Empty tray', kind: 'drawer', config: { pins: [], suggestion: null, recent: [], tray: [] }, note: 'A new user: no pins, no recents, empty tray.' },
];

function StateChip({ def, on, onPress, testID }: { def: StateDef; on: boolean; onPress: () => void; testID: string }) {
  const { colors } = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      onPress={onPress}
      style={{ minHeight: 44, paddingHorizontal: 14, justifyContent: 'center', borderRadius: 999, borderWidth: 1, borderColor: on ? colors.primary : colors.borderStrong, backgroundColor: on ? colors.primaryContainer : colors.surface }}
    >
      <Text variant="label" numberOfLines={1} style={{ color: on ? colors.onPrimaryContainer : colors.text }}>
        {def.label}
      </Text>
    </Pressable>
  );
}

function Panel({ title, children, testID, basis }: { title: string; children: React.ReactNode; testID?: string; basis?: number }) {
  const { colors, radii } = useTheme();
  return (
    <View testID={testID} style={{ minWidth: 0, gap: 8, ...(basis ? { flexGrow: 1, flexShrink: 1, flexBasis: basis } : { flexGrow: 0, flexShrink: 0 }) }}>
      <Text variant="label" color="textMuted">
        {title}
      </Text>
      <View style={{ padding: 16, borderRadius: radii.xl, borderWidth: 1, borderColor: colors.borderStrong, backgroundColor: colors.surface }}>{children}</View>
    </View>
  );
}

export default function QuickFoodsMockup() {
  const { colors } = useTheme();
  const desktop = useIsDesktop();
  const win = useWindowDimensions();
  const [stateId, setStateId] = useState('before-a');
  const [open, setOpen] = useState(true);
  const [run, setRun] = useState(0);
  const state = STATES.find((s) => s.id === stateId)!;
  const config: BodyConfig = { ...base, ...state.config };
  // The desktop dialog sits in a root with 24px padding, so its 85% max height is of the inner box.
  const drawerBody = Math.max(380, Math.round((win.height - (desktop ? 48 : 0)) * 0.85) - 56 - 16 - 8 - 1);

  const pick = (id: string) => {
    setStateId(id);
    setRun((r) => r + 1);
    setOpen(STATES.find((s) => s.id === id)!.kind === 'drawer');
  };

  return (
    <ToastProvider bottomOffset={24}>
    <ScrollView testID="qf-page" style={{ flex: 1, backgroundColor: colors.background }} contentContainerStyle={{ padding: 16, paddingBottom: 48, gap: 16, alignSelf: 'center', width: '100%', maxWidth: 1040 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <View style={{ gap: 4, flex: 1 }}>
          <Text variant="title" accessibilityRole="header">
            Quick foods mockup
          </Text>
          <Text variant="caption" color="textMuted">
            Static, no server. Pick a state; light or dark follows the system setting.
          </Text>
        </View>
        <FeedbackButton />
      </View>
      <View testID="qf-switcher" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {STATES.map((s) => (
          <StateChip key={s.id} def={s} on={s.id === stateId} onPress={() => pick(s.id)} testID={`qf-state-${s.id}`} />
        ))}
      </View>
      <Text variant="body" color="textMuted" testID="qf-note">
        {state.note}
      </Text>

      {state.kind === 'compare' ? (
        <View testID="qf-compare" style={{ flexDirection: desktop ? 'row' : 'column', gap: 16, alignItems: 'stretch' }}>
          <Panel title="Option A: rows" testID="qf-compare-a">
            <AddFoodBody key={`a${run}`} config={{ ...config, variant: 'A' }} height={640} />
          </Panel>
          <Panel title="Option B: tiles" testID="qf-compare-b">
            <AddFoodBody key={`b${run}`} config={{ ...config, variant: 'B' }} height={640} />
          </Panel>
        </View>
      ) : state.kind === 'widget' ? (
        <View testID="qf-widgets" style={{ flexDirection: desktop ? 'row' : 'column', ...(desktop ? { flexWrap: 'wrap' as const } : null), gap: 16 }}>
          <Panel title="Three pins" testID="qf-widget-three" basis={desktop ? 440 : undefined}>
            <HomeNutritionWidget pins={PINS} testID="qf-widget-3" />
          </Panel>
          <Panel title="One pin" testID="qf-widget-one" basis={desktop ? 440 : undefined}>
            <HomeNutritionWidget pins={PINS.slice(1, 2)} testID="qf-widget-1" />
          </Panel>
          <Panel title="No pins" testID="qf-widget-none" basis={desktop ? 440 : undefined}>
            <HomeNutritionWidget pins={[]} testID="qf-widget-0" />
          </Panel>
          <Panel title="Loading" testID="qf-widget-loading" basis={desktop ? 440 : undefined}>
            <HomeNutritionWidget pins={PINS} loading testID="qf-widget-l" />
          </Panel>
        </View>
      ) : (
        <Card elevation="none" padded={false} style={{ padding: 16 }}>
          <MockDay onAdd={() => { setRun((r) => r + 1); setOpen(true); }} trayCount={config.tray.length} onTray={() => setOpen(true)} />
        </Card>
      )}

      <Drawer
        open={open && state.kind === 'drawer'}
        onClose={() => setOpen(false)}
        title="Add food"
        chrome={
          <View testID="qf-float-switcher" accessibilityLabel="Mockup states" style={{ marginHorizontal: 8, marginTop: 8, paddingVertical: 4, borderRadius: 12, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.borderStrong, backgroundColor: colors.surfaceMuted }}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingHorizontal: 6, alignItems: 'center' }}>
              <Text variant="overline" color="textSubtle">
                Mockup
              </Text>
              {STATES.map((s) => (
                <StateChip key={s.id} def={s} on={s.id === stateId} onPress={() => pick(s.id)} testID={`qf-float-state-${s.id}`} />
              ))}
            </ScrollView>
          </View>
        }
      >
        <AddFoodBody key={`${stateId}-${run}`} config={config} height={drawerBody} />
      </Drawer>
    </ScrollView>
    </ToastProvider>
  );
}
