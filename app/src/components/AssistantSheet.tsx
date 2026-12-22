import { useEffect, useRef, useState } from 'react';
import { Animated, BackHandler, KeyboardAvoidingView, Platform, Pressable, ScrollView, TextInput, View, useWindowDimensions, type TextInputInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useIsDesktop, useTheme } from '@/theme';
import { IconButton } from './IconButton';
import { SkeletonGroup, SkeletonLine } from './Skeleton';
import { Text } from './Text';
import { useSlide } from './useSlide';

export type TranscriptMessage = { id: string; role: 'user' | 'assistant'; text: string };

export const SAMPLE_TRANSCRIPT: TranscriptMessage[] = [
  { id: '1', role: 'user', text: 'How much protein have I had today?' },
  { id: '2', role: 'assistant', text: 'You are at 96 g of your 150 g goal, mostly from lunch. A chicken and rice dinner would close most of the gap.' },
  { id: '3', role: 'user', text: 'Log a protein shake for 30 g' },
  { id: '4', role: 'assistant', text: 'Here is what I would add to today. Tap Confirm to log it.' },
];

type Props = {
  open: boolean;
  onClose: () => void;
  messages?: TranscriptMessage[];
  loading?: boolean;
  testID?: string;
};

/** Absolute overlay for the screen root. A bottom sheet at 92% height on phones, a 440px right panel from 900px wide. It is never draggable. */
export function AssistantSheet({ open, onClose, messages = SAMPLE_TRANSCRIPT, loading, testID = 'assistant' }: Props) {
  const { colors, radii, sizes, elevation } = useTheme();
  const insets = useSafeAreaInsets();
  const desktop = useIsDesktop();
  const { height } = useWindowDimensions();
  const { rendered, progress } = useSlide(open, 260);
  const input = useRef<TextInputInstance>(null);
  const [draft, setDraft] = useState('');

  useEffect(() => {
    if (!open) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    // Capture phase, so Escape still closes while the composer (which stops key events) has focus.
    if (Platform.OS === 'web') document.addEventListener('keydown', onKey, true);
    const focusTimer = setTimeout(() => input.current?.focus(), 60);
    return () => {
      sub.remove();
      clearTimeout(focusTimer);
      if (Platform.OS === 'web') document.removeEventListener('keydown', onKey, true);
    };
  }, [open, onClose]);

  if (!rendered) return null;

  const travel = desktop ? sizes.assistantPanelWidth + 20 : height;
  return (
    <View testID={`${testID}-root`} pointerEvents="box-none" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 200 }}>
      {!desktop ? (
        <Animated.View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: colors.scrim, opacity: progress }}>
          <Pressable testID={`${testID}-dim`} accessibilityLabel="Close assistant" onPress={onClose} style={{ flex: 1 }} />
        </Animated.View>
      ) : null}
      <Animated.View
        testID={`${testID}-sheet`}
        accessibilityViewIsModal={!desktop}
        style={[
          desktop
            ? { position: 'absolute', top: 0, bottom: 0, right: 0, width: sizes.assistantPanelWidth, borderLeftWidth: 1, borderColor: colors.border }
            : { position: 'absolute', left: 0, right: 0, bottom: 0, height: Math.round(height * 0.92), borderTopLeftRadius: radii.xl, borderTopRightRadius: radii.xl },
          { backgroundColor: colors.surface, overflow: 'hidden', transform: [desktop ? { translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [travel, 0] }) } : { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [travel, 0] }) }] },
          elevation('high'),
        ]}
      >
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 56, paddingLeft: 20, paddingRight: 8, borderBottomWidth: 1, borderBottomColor: colors.border }}>
            <Text variant="heading">Ask Peak</Text>
            <IconButton icon="close" label="Close assistant" onPress={onClose} testID={`${testID}-close`} />
          </View>
          <ScrollView testID={`${testID}-transcript`} style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 12 }}>
            {loading ? <AssistantTranscriptSkeleton /> : messages.map((m) => <Bubble key={m.id} message={m} />)}
          </ScrollView>
          <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8, padding: 12, paddingBottom: Math.max(insets.bottom, 12), borderTopWidth: 1, borderTopColor: colors.border }}>
            <TextInput
              ref={input}
              testID={`${testID}-composer`}
              accessibilityLabel="Message Peak"
              value={draft}
              onChangeText={setDraft}
              placeholder="Ask about your day, or log something"
              placeholderTextColor={colors.textSubtle}
              multiline
              style={{ flex: 1, minHeight: 48, maxHeight: 120, fontSize: 16, color: colors.text, backgroundColor: colors.surfaceMuted, borderRadius: radii.lg, paddingHorizontal: 14, paddingTop: 13, paddingBottom: 13, lineHeight: 22, textAlignVertical: 'center', outlineStyle: 'none' } as object}
            />
            <IconButton icon="arrow-up" label="Send" filled color={draft.trim() ? 'primary' : 'textSubtle'} disabled={!draft.trim()} onPress={() => setDraft('')} testID={`${testID}-send`} style={{ height: 48, width: 48 }} />
          </View>
        </KeyboardAvoidingView>
      </Animated.View>
    </View>
  );
}

function Bubble({ message }: { message: TranscriptMessage }) {
  const { colors, radii } = useTheme();
  const mine = message.role === 'user';
  return (
    <View
      testID={`assistant-message-${message.id}`}
      style={{ alignSelf: mine ? 'flex-end' : 'flex-start', maxWidth: '85%', backgroundColor: mine ? colors.primary : colors.surfaceMuted, borderRadius: radii.lg, paddingHorizontal: 14, paddingVertical: 10 }}
    >
      <Text color={mine ? 'onPrimary' : 'text'}>{message.text}</Text>
    </View>
  );
}

/** Skeleton for a transcript still loading: alternating bubbles. */
export function AssistantTranscriptSkeleton({ testID = 'assistant-skeleton' }: { testID?: string }) {
  return (
    <SkeletonGroup testID={testID} style={{ gap: 12 }}>
      <View style={{ alignSelf: 'flex-end', width: '55%', gap: 6 }}>
        <SkeletonLine height={36} />
      </View>
      <View style={{ width: '80%', gap: 6 }}>
        <SkeletonLine />
        <SkeletonLine width="90%" />
        <SkeletonLine width="60%" />
      </View>
      <View style={{ alignSelf: 'flex-end', width: '40%' }}>
        <SkeletonLine height={36} />
      </View>
    </SkeletonGroup>
  );
}
