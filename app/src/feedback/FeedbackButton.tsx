import { useCallback, useEffect, useState } from 'react';
import { Linking, Platform, View, useWindowDimensions } from 'react-native';
import { usePathname } from 'expo-router';
import { Button, Drawer, IconButton, Text, TextField, useToast } from '@/components';
import { useTheme } from '@/theme';
import { getFeedbackStatus, sendFeedback, type FeedbackStatus } from './api';

// The draft outlives the dialog (and the page component) for the page session.
let draft = '';

type Load = { kind: 'loading' } | { kind: 'error' } | FeedbackStatus;

function currentPage(fallback: string) {
  return Platform.OS === 'web' && typeof window !== 'undefined' ? window.location.pathname + window.location.search : fallback;
}

/** A header button that opens the UI feedback dialog; must sit inside a ToastProvider. */
export function FeedbackButton() {
  const { scheme } = useTheme();
  const toast = useToast();
  const pathname = usePathname();
  const { width, height } = useWindowDimensions();
  const [open, setOpen] = useState(false);
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [note, setNote] = useState(draft);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const page = currentPage(pathname).slice(0, 500);

  const check = useCallback(() => {
    setLoad({ kind: 'loading' });
    getFeedbackStatus().then(setLoad, () => setLoad({ kind: 'error' }));
  }, []);

  useEffect(() => {
    if (open) check();
  }, [open, check]);

  const change = (text: string) => {
    draft = text;
    setNote(text);
  };

  const send = async () => {
    const trimmed = note.trim();
    if (!trimmed || sending) return;
    setSending(true);
    setError(null);
    const result = await sendFeedback({ note: trimmed.slice(0, 4000), page: currentPage(pathname).slice(0, 500), viewport: { width: Math.round(width), height: Math.round(height) }, theme: scheme });
    setSending(false);
    if (result.ok) {
      change('');
      setOpen(false);
      toast.show({ message: 'Sent' });
    } else {
      setError(result.message);
    }
  };

  const canSend = note.trim().length > 0 && !sending;
  const compact = width < 360;

  return (
    <>
      {compact ? (
        <IconButton icon="chatbox-ellipses-outline" label="Feedback" onPress={() => setOpen(true)} testID="ui-feedback-open" />
      ) : (
        <Button label="Feedback" variant="secondary" icon="chatbox-ellipses-outline" onPress={() => setOpen(true)} testID="ui-feedback-open" style={{ minHeight: 44, paddingHorizontal: 12 }} />
      )}
      <Drawer open={open} onClose={() => setOpen(false)} title="UI feedback" testID="ui-feedback-drawer">
        <View testID="ui-feedback-status" style={{ gap: 12, paddingBottom: 8 }}>
          {load.kind === 'loading' ? <Text color="textMuted">Checking access...</Text> : null}
          {load.kind === 'error' ? (
            <>
              <Text color="danger">Could not reach the server.</Text>
              <Button label="Retry" variant="secondary" onPress={check} testID="ui-feedback-retry" />
            </>
          ) : null}
          {load.kind === 'disabled' ? <Text color="textMuted">Feedback isn't turned on for this account here.</Text> : null}
          {load.kind === 'signed-out' ? (
            <>
              <Text color="textMuted">Sign in on this site first</Text>
              <Button label="Sign in" variant="secondary" onPress={() => (Platform.OS === 'web' ? window.location.assign('/') : Linking.openURL('/'))} testID="ui-feedback-signin" />
            </>
          ) : null}
          {load.kind === 'enabled' ? (
            <>
              <TextField
                label="Your note"
                value={note}
                onChangeText={change}
                multiline
                autoFocus
                placeholder="What should change?"
                testID="ui-feedback-input"
                onKeyPress={(e) => {
                  const k = e.nativeEvent as unknown as { key: string; metaKey?: boolean; ctrlKey?: boolean };
                  if (Platform.OS === 'web' && k.key === 'Enter' && (k.metaKey || k.ctrlKey)) void send();
                }}
              />
              <Text variant="caption" color="textSubtle" testID="ui-feedback-page">
                Attached page: {page}
              </Text>
              {error ? (
                <Text color="danger" accessibilityRole="alert" testID="ui-feedback-error">
                  {error}
                </Text>
              ) : null}
              <Button label="Send" onPress={send} disabled={!canSend} loading={sending} fullWidth testID="ui-feedback-send" />
            </>
          ) : null}
        </View>
      </Drawer>
    </>
  );
}
