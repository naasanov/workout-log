import { Pressable, View, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme, type Palette } from '@/theme';
import { Icon, type IconName } from './Icon';

type Props = {
  icon: IconName;
  label: string;
  onPress?: () => void;
  color?: keyof Palette;
  disabled?: boolean;
  filled?: boolean;
  badge?: boolean;
  testID?: string;
  style?: StyleProp<ViewStyle>;
};

/** A 44px square tap target around an icon; `badge` draws the unread dot. */
export function IconButton({ icon, label, onPress, color = 'text', disabled, filled, badge, testID, style }: Props) {
  const { colors, radii } = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        {
          width: 44,
          height: 44,
          borderRadius: radii.pill,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: filled ? colors.surfaceMuted : pressed ? colors.surfaceMuted : 'transparent',
          opacity: disabled ? 0.45 : 1,
        },
        style,
      ]}
    >
      <Icon name={icon} size={24} color={color} />
      {badge ? (
        <View
          testID={testID ? `${testID}-badge` : undefined}
          style={{ position: 'absolute', top: 9, right: 9, width: 10, height: 10, borderRadius: 5, backgroundColor: colors.danger, borderWidth: 2, borderColor: colors.background }}
        />
      ) : null}
    </Pressable>
  );
}
