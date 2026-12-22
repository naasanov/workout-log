import { Animated, Modal, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useIsDesktop, useTheme } from '@/theme';
import { IconButton } from './IconButton';
import { Text } from './Text';
import { useSlide } from './useSlide';

type Props = {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  testID?: string;
  /** Extra content pinned to the top of the screen above the dim, outside the sheet (mockup chrome). */
  chrome?: React.ReactNode;
};

/** A bottom drawer on phones and a centered dialog from 900px wide. Opened by a button; closed by the
 * close button, a tap on the dim, or Android back. It has no drag gesture. */
export function Drawer({ open, onClose, title, children, testID = 'drawer', chrome }: Props) {
  const { colors, radii, elevation } = useTheme();
  const insets = useSafeAreaInsets();
  const desktop = useIsDesktop();
  const { rendered, progress } = useSlide(open);
  return (
    <Modal visible={rendered} transparent animationType="none" onRequestClose={onClose} statusBarTranslucent>
      <View style={desktop ? { flex: 1, justifyContent: 'center', padding: 24 } : { flex: 1, justifyContent: 'flex-end' }} testID={`${testID}-root`}>
        <Animated.View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: colors.scrim, opacity: progress }}>
          <Pressable testID={`${testID}-dim`} accessibilityLabel="Close" onPress={onClose} style={{ flex: 1 }} />
        </Animated.View>
        {chrome ? <View style={{ position: 'absolute', top: insets.top, left: 0, right: 0, zIndex: 2 }}>{chrome}</View> : null}
        <Animated.View
          testID={testID}
          accessibilityViewIsModal
          style={[
            {
              alignSelf: 'center',
              width: '100%',
              maxWidth: 560,
              maxHeight: '85%',
              backgroundColor: colors.surface,
              paddingBottom: desktop ? 16 : Math.max(insets.bottom, 16),
            },
            desktop
              ? { borderRadius: radii.xl, opacity: progress, transform: [{ scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }) }] }
              : { borderTopLeftRadius: radii.xl, borderTopRightRadius: radii.xl, transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [400, 0] }) }] },
            elevation('high'),
          ]}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 20, paddingRight: 8, minHeight: 56 }}>
            <Text variant="heading" numberOfLines={1} style={{ flex: 1 }}>
              {title}
            </Text>
            <IconButton icon="close" label="Close" onPress={onClose} testID={`${testID}-close`} />
          </View>
          <View style={{ paddingHorizontal: 20, paddingBottom: 8 }}>{children}</View>
        </Animated.View>
      </View>
    </Modal>
  );
}
