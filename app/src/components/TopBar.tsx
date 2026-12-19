import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '@/theme';
import { IconButton } from './IconButton';
import { Text } from './Text';

type Props = {
  title: string;
  whatsNewUnread?: boolean;
  onProfile?: () => void;
  onFeedback?: () => void;
  onWhatsNew?: () => void;
  safeArea?: boolean;
  testID?: string;
};

/** Title on the left; What's New (with unread dot), Feedback and Profile on the right. */
export function TopBar({ title, whatsNewUnread, onProfile, onFeedback, onWhatsNew, safeArea = true, testID = 'top-bar' }: Props) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View
      testID={testID}
      style={{ flexDirection: 'row', alignItems: 'center', minHeight: 56, paddingLeft: 16, paddingRight: 4, paddingTop: safeArea ? insets.top : 0, backgroundColor: colors.background }}
    >
      <Text variant="title" numberOfLines={1} accessibilityRole="header" style={{ flex: 1 }}>
        {title}
      </Text>
      <IconButton icon="gift-outline" label="What's New" badge={whatsNewUnread} onPress={onWhatsNew} testID="topbar-whats-new" />
      <IconButton icon="chatbox-ellipses-outline" label="Feedback" onPress={onFeedback} testID="topbar-feedback" />
      <IconButton icon="person-circle-outline" label="Profile" onPress={onProfile} testID="topbar-profile" />
    </View>
  );
}
