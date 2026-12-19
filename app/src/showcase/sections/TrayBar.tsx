import { useState } from 'react';
import { View } from 'react-native';
import { TrayBar as Tray, TrayBarSkeleton, type TrayItem } from '@/components/domain/TrayBar';
import { PhoneFrame, Demo } from '../ui';

const ITEMS: TrayItem[] = [
  { id: '1', name: 'Brioche bun', amount: '1 bun', kcal: 190 },
  { id: '2', name: 'Beef patty, 85% lean', amount: '150 g', kcal: 375 },
  { id: '3', name: 'Cheddar cheese slice', amount: '1 slice', kcal: 110 },
  { id: '4', name: 'Hand-cut fries with the longest name a restaurant could possibly print on a menu', amount: '120 g', kcal: 145 },
];

function Interactive() {
  const [items, setItems] = useState(ITEMS);
  const [name, setName] = useState('');
  const [expanded, setExpanded] = useState(false);
  return (
    <PhoneFrame height={420} testID="tray-frame">
      <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0 }}>
        <Tray testID="tray-live" name={name} items={items} expanded={expanded} onToggle={() => setExpanded((e) => !e)} onRename={setName} onRemove={(id) => setItems((l) => l.filter((i) => i.id !== id))} onLog={() => { setItems([]); setExpanded(false); }} />
      </View>
    </PhoneFrame>
  );
}

function Frame({ children, height = 120 }: { children: React.ReactNode; height?: number }) {
  return (
    <PhoneFrame height={height}>
      <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0 }}>{children}</View>
    </PhoneFrame>
  );
}

export function TrayBar() {
  return (
    <View style={{ gap: 20 }}>
      <Demo label="Interactive: tap the bar to open the list, remove items, name it, Log">
        <Interactive />
      </Demo>
      <Demo label="Collapsed, untitled">
        <Frame>
          <Tray testID="tray-collapsed" items={ITEMS.slice(0, 3)} />
        </Frame>
      </Demo>
      <Demo label="Named, one item">
        <Frame>
          <Tray testID="tray-one" name="Protein shake" items={ITEMS.slice(0, 1)} />
        </Frame>
      </Demo>
      <Demo label="Long name">
        <Frame>
          <Tray testID="tray-long" name="Extra large loaded burrito bowl with everything on it and then some more" items={ITEMS} />
        </Frame>
      </Demo>
      <Demo label="Logging">
        <Frame>
          <Tray testID="tray-logging" items={ITEMS} logging />
        </Frame>
      </Demo>
      <Demo label="Empty">
        <Frame>
          <Tray testID="tray-empty" items={[]} />
        </Frame>
      </Demo>
      <Demo label="Log failed">
        <Frame height={150}>
          <Tray testID="tray-error" items={ITEMS} error="Couldn't log. Nothing was saved." />
        </Frame>
      </Demo>
      <Demo label="Skeleton">
        <Frame>
          <TrayBarSkeleton />
        </Frame>
      </Demo>
    </View>
  );
}
