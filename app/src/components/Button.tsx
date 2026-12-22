import { useEffect, useRef } from 'react';
import { Animated, Easing, Pressable, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from '@/theme';
import { Icon, type IconName } from './Icon';
import { Text, type TextColor } from './Text';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'destructive';

type Props = {
  label: string;
  onPress?: () => void;
  variant?: ButtonVariant;
  loading?: boolean;
  disabled?: boolean;
  icon?: IconName;
  fullWidth?: boolean;
  testID?: string;
  style?: StyleProp<ViewStyle>;
};

/** A thick three-quarter ring in the label color; stays legible on every button variant in both themes. */
function Spinner({ color }: { color: string }) {
  const turn = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(Animated.timing(turn, { toValue: 1, duration: 800, easing: Easing.linear, useNativeDriver: false }));
    loop.start();
    return () => loop.stop();
  }, [turn]);
  const rotate = turn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  return <Animated.View style={{ width: 20, height: 20, borderRadius: 10, borderWidth: 3, borderColor: color, borderTopColor: 'transparent', transform: [{ rotate }] }} />;
}

/** 48px tall (never under the 44px tap minimum). Loading blocks presses and keeps the label's width. */
export function Button({ label, onPress, variant = 'primary', loading = false, disabled = false, icon, fullWidth, testID, style }: Props) {
  const { colors, radii } = useTheme();
  const inactive = disabled || loading;

  const look = {
    primary: { bg: colors.primary, border: colors.primary, fg: 'onPrimary' as TextColor },
    secondary: { bg: colors.surface, border: colors.borderStrong, fg: 'text' as TextColor },
    ghost: { bg: 'transparent', border: 'transparent', fg: 'primary' as TextColor },
    destructive: { bg: colors.danger, border: colors.danger, fg: 'onDanger' as TextColor },
  }[variant];
  const spinnerColor = colors[look.fg];

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: inactive, busy: loading }}
      disabled={inactive}
      onPress={onPress}
      style={({ pressed }) => [
        {
          minHeight: 48,
          minWidth: 44,
          paddingHorizontal: 20,
          borderRadius: radii.md,
          borderWidth: 1,
          backgroundColor: look.bg,
          borderColor: look.border,
          alignItems: 'center',
          justifyContent: 'center',
          flexDirection: 'row',
          gap: 8,
          opacity: disabled ? 0.45 : pressed ? 0.85 : 1,
          alignSelf: fullWidth ? 'stretch' : 'flex-start',
        },
        style,
      ]}
    >
      {loading ? <Spinner color={spinnerColor} /> : icon ? <Icon name={icon} size={20} color={look.fg} /> : null}
      <Text variant="bodyStrong" color={look.fg}>
        {label}
      </Text>
    </Pressable>
  );
}
