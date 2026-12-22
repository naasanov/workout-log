import { useCallback, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, View, useWindowDimensions, type ScrollViewInstance } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AssistantSheet, Text, ToastProvider } from '@/components';
import { ThemeProvider, useTheme, type ColorScheme } from '@/theme';
import { useColorScheme } from 'react-native';
import { useRouter } from 'expo-router';
import { FeedbackButton } from '@/feedback/FeedbackButton';
import { ShowcaseContext } from './context';
import { SECTIONS } from './sections';

const MOCKUPS = [
  { href: '/mockups/charts', label: 'Chart mockups', testID: 'link-mockup-charts' },
  { href: '/mockups/quick-foods', label: 'Quick foods mockup', testID: 'link-mockup-quick-foods' },
];

function Header({ mode, onMode, onJump }: { mode: ColorScheme; onMode: (m: ColorScheme) => void; onJump: (id: string) => void }) {
  const { colors, radii } = useTheme();
  const router = useRouter();
  const narrow = useWindowDimensions().width < 360;
  return (
    <View testID="showcase-header" style={{ backgroundColor: colors.background, borderBottomWidth: 1, borderBottomColor: colors.border }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, minHeight: 56 }}>
        <Text variant={narrow ? 'heading' : 'title'} numberOfLines={1} style={{ flexShrink: 1, marginRight: 8 }}>
          Peak showcase
        </Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: narrow ? 4 : 8 }}>
        <FeedbackButton />
        <View style={{ flexDirection: 'row', backgroundColor: colors.surfaceMuted, borderRadius: radii.pill, padding: 2 }}>
          {(['light', 'dark'] as const).map((m) => (
            <Pressable
              key={m}
              testID={`theme-${m}`}
              accessibilityRole="button"
              accessibilityState={{ selected: mode === m }}
              onPress={() => onMode(m)}
              style={{ minHeight: 44, minWidth: narrow ? 52 : 64, paddingHorizontal: narrow ? 10 : 14, alignItems: 'center', justifyContent: 'center', borderRadius: radii.pill, backgroundColor: mode === m ? colors.primary : 'transparent' }}
            >
              <Text variant="label" color={mode === m ? 'onPrimary' : 'textMuted'}>
                {m === 'light' ? 'Light' : 'Dark'}
              </Text>
            </Pressable>
          ))}
        </View>
        </View>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} testID="showcase-index" contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 8, gap: 6 }}>
        {MOCKUPS.map((m) => (
          <Pressable key={m.href} testID={m.testID} accessibilityRole="link" onPress={() => router.push(m.href as never)} style={{ minHeight: 44, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 6, justifyContent: 'center', borderRadius: radii.pill, borderWidth: 1, borderColor: colors.primary, backgroundColor: colors.primaryContainer }}>
            <Text variant="label" style={{ color: colors.onPrimaryContainer }}>
              {m.label}
            </Text>
          </Pressable>
        ))}
        {SECTIONS.map((s) => (
          <Pressable key={s.id} testID={`index-${s.id}`} accessibilityRole="link" onPress={() => onJump(s.id)} style={{ minHeight: 44, paddingHorizontal: 12, justifyContent: 'center', borderRadius: radii.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface }}>
            <Text variant="label" color="textMuted">
              {s.title}
            </Text>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

function Body({ mode, onMode }: { mode: ColorScheme; onMode: (m: ColorScheme) => void }) {
  const { colors, sizes } = useTheme();
  const { width } = useWindowDimensions();
  const [assistant, setAssistant] = useState(false);
  const scroll = useRef<ScrollViewInstance>(null);
  const offsets = useRef<Record<string, number>>({});
  const closeAssistant = useCallback(() => setAssistant(false), []);
  const actions = useMemo(() => ({ openAssistant: () => setAssistant(true) }), []);
  const jump = useCallback((id: string) => scroll.current?.scrollTo({ y: Math.max((offsets.current[id] ?? 0) - 120, 0), animated: true }), []);

  return (
    <ShowcaseContext.Provider value={actions}>
      <ToastProvider bottomOffset={24}>
        <SafeAreaView edges={['top', 'left', 'right']} style={{ flex: 1, backgroundColor: colors.background }} testID="showcase-root">
          <ScrollView ref={scroll} stickyHeaderIndices={[0]} testID="showcase-scroll" style={{ marginRight: assistant && width >= sizes.desktopBreakpoint ? sizes.assistantPanelWidth : 0 }} contentContainerStyle={{ paddingBottom: 96 }}>
            <Header mode={mode} onMode={onMode} onJump={jump} />
            <View style={{ width: '100%', maxWidth: 960, alignSelf: 'center', paddingHorizontal: width < 400 ? 12 : 16, gap: 40, paddingTop: 24 }}>
              {SECTIONS.map(({ id, title, Component }) => (
                <View key={id} testID={`section-${id}`} onLayout={(e) => { offsets.current[id] = e.nativeEvent.layout.y; }} style={{ gap: 16 }}>
                  <Text variant="title" accessibilityRole="header" testID={`section-title-${id}`}>
                    {title}
                  </Text>
                  <Component />
                </View>
              ))}
            </View>
          </ScrollView>
          <AssistantSheet open={assistant} onClose={closeAssistant} />
        </SafeAreaView>
      </ToastProvider>
    </ShowcaseContext.Provider>
  );
}

/** Every component in every state, with a light/dark toggle that overrides the system scheme. */
export function ShowcaseScreen() {
  const system = useColorScheme();
  const [mode, setMode] = useState<ColorScheme>(system === 'dark' ? 'dark' : 'light');
  return (
    <ThemeProvider override={mode}>
      <Body mode={mode} onMode={setMode} />
    </ThemeProvider>
  );
}
