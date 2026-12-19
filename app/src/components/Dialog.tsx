import { Animated, Modal, Pressable, View } from 'react-native';
import { useTheme } from '@/theme';
import { Button } from './Button';
import { Icon } from './Icon';
import { Text } from './Text';
import { useSlide } from './useSlide';

type Props = {
  open: boolean;
  title: string;
  message: string;
  /** Destructive dialogs name exactly what will be lost, e.g. "12 sets across 3 workouts". */
  willLose?: string;
  confirmLabel: string;
  cancelLabel?: string;
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  testID?: string;
};

/** A confirm dialog. Cancel, a tap on the dim and Android back all cancel. */
export function Dialog({ open, title, message, willLose, confirmLabel, cancelLabel = 'Cancel', destructive, onConfirm, onCancel, testID = 'dialog' }: Props) {
  const { colors, radii, elevation } = useTheme();
  const { rendered, progress } = useSlide(open, 160);
  return (
    <Modal visible={rendered} transparent animationType="none" onRequestClose={onCancel} statusBarTranslucent>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 }}>
        <Animated.View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: colors.scrim, opacity: progress }}>
          <Pressable testID={`${testID}-dim`} accessibilityLabel="Cancel" onPress={onCancel} style={{ flex: 1 }} />
        </Animated.View>
        <Animated.View
          testID={testID}
          accessibilityViewIsModal
          accessibilityRole="alert"
          style={[
            {
              width: '100%',
              maxWidth: 400,
              backgroundColor: colors.surface,
              borderRadius: radii.xl,
              padding: 20,
              gap: 12,
              opacity: progress,
              transform: [{ scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }) }],
            },
            elevation('high'),
          ]}
        >
          <Text variant="heading">{title}</Text>
          <Text color="textMuted">{message}</Text>
          {willLose ? (
            <View testID={`${testID}-loses`} style={{ flexDirection: 'row', gap: 10, backgroundColor: colors.dangerContainer, borderRadius: radii.md, padding: 12 }}>
              <Icon name="warning-outline" size={20} color="danger" />
              <Text variant="label" style={{ flex: 1 }}>
                You will lose: {willLose}
              </Text>
            </View>
          ) : null}
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
            <Button label={cancelLabel} variant="ghost" onPress={onCancel} testID={`${testID}-cancel`} />
            <Button label={confirmLabel} variant={destructive ? 'destructive' : 'primary'} onPress={onConfirm} testID={`${testID}-confirm`} />
          </View>
        </Animated.View>
      </View>
    </Modal>
  );
}
