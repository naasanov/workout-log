import { useState } from 'react';
import { View } from 'react-native';
import { TabBar, TopBar, type TabKey } from '@/components';
import { Demo } from '../ui';

export function Navigation() {
  const [tab, setTab] = useState<TabKey>('home');
  const [unread, setUnread] = useState(true);
  return (
    <View style={{ gap: 20 }}>
      <Demo label="Top bar (What's New has an unread dot until opened)">
        <TopBar title="Nutrition" safeArea={false} whatsNewUnread={unread} onWhatsNew={() => setUnread(false)} testID="top-bar-demo" />
      </Demo>
      <Demo label="Top bar, long title">
        <TopBar title="A very long page title that must truncate" safeArea={false} testID="top-bar-long" />
      </Demo>
      <Demo label="Bottom tab bar (Home, Workouts, Nutrition, Body Weight)">
        <TabBar active={tab} onChange={setTab} safeArea={false} testID="tab-bar-demo" />
      </Demo>
    </View>
  );
}
