import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Pressable, View } from 'react-native';
import { useTheme } from '@/theme';
import { Text } from './Text';

type ToastInput = { message: string; actionLabel?: string; onAction?: () => void; durationMs?: number };
type ToastState = ToastInput & { id: number };

/** The visual toast; `actionLabel` (usually "Undo") renders a 44px action. Also used static in the showcase. */
export function ToastView({ message, actionLabel, onAction, testID = 'toast' }: { message: string; actionLabel?: string; onAction?: () => void; testID?: string }) {
  const { colors, radii, elevation } = useTheme();
  return (
    <View
      testID={testID}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={[
        { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 16, paddingRight: 4, backgroundColor: colors.inverseSurface, borderRadius: radii.md },
        elevation('medium'),
      ]}
    >
      <Text variant="label" style={{ flex: 1, color: colors.inverseText, paddingVertical: 8 }}>
        {message}
      </Text>
      {actionLabel ? (
        <Pressable testID={`${testID}-action`} accessibilityRole="button" onPress={onAction} style={{ minHeight: 44, minWidth: 44, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center' }}>
          <Text variant="label" style={{ color: colors.inverseAction }}>
            {actionLabel}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const ToastContext = createContext<{ show: (toast: ToastInput) => void; dismiss: () => void }>({ show: () => {}, dismiss: () => {} });

export function useToast() {
  return useContext(ToastContext);
}

/** Shows one toast at a time above `bottomOffset`; the action dismisses it after running. */
export function ToastProvider({ children, bottomOffset = 88 }: { children: React.ReactNode; bottomOffset?: number }) {
  const [toast, setToast] = useState<ToastState | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const counter = useRef(0);

  const dismiss = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    setToast(null);
  }, []);

  const show = useCallback(
    (input: ToastInput) => {
      if (timer.current) clearTimeout(timer.current);
      counter.current += 1;
      setToast({ ...input, id: counter.current });
      timer.current = setTimeout(() => setToast(null), input.durationMs ?? 6000);
    },
    [],
  );

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  return (
    <ToastContext.Provider value={{ show, dismiss }}>
      {children}
      {toast ? (
        <View pointerEvents="box-none" style={{ position: 'absolute', left: 16, right: 16, bottom: bottomOffset, alignItems: 'center', zIndex: 100 }}>
          <View style={{ width: '100%', maxWidth: 480 }}>
            <ToastView
              key={toast.id}
              message={toast.message}
              actionLabel={toast.actionLabel}
              onAction={() => {
                toast.onAction?.();
                dismiss();
              }}
            />
          </View>
        </View>
      ) : null}
    </ToastContext.Provider>
  );
}
