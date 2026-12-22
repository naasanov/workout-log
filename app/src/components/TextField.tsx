import { useState } from 'react';
import { TextInput, View, type KeyboardTypeOptions, type TextInputProps, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from '@/theme';
import { Text } from './Text';

type Props = {
  label: string;
  value: string;
  onChangeText: (text: string) => void;
  placeholder?: string;
  error?: string;
  helper?: string;
  disabled?: boolean;
  secureTextEntry?: boolean;
  keyboardType?: KeyboardTypeOptions;
  multiline?: boolean;
  autoFocus?: boolean;
  onKeyPress?: TextInputProps['onKeyPress'];
  testID?: string;
  style?: StyleProp<ViewStyle>;
};

/** Input text is 16px so iPhone Safari never zooms on focus; the error message names the problem. */
export function TextField({ label, value, onChangeText, placeholder, error, helper, disabled, secureTextEntry, keyboardType, multiline, autoFocus, onKeyPress, testID, style }: Props) {
  const { colors, radii } = useTheme();
  const [focused, setFocused] = useState(false);
  const borderColor = error ? colors.danger : focused ? colors.primary : colors.borderStrong;
  return (
    <View style={[{ gap: 6 }, style]}>
      <Text variant="label" color="textMuted">
        {label}
      </Text>
      <TextInput
        testID={testID}
        accessibilityLabel={label}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.textSubtle}
        editable={!disabled}
        secureTextEntry={secureTextEntry}
        keyboardType={keyboardType}
        multiline={multiline}
        autoFocus={autoFocus}
        onKeyPress={onKeyPress}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={{
          minHeight: multiline ? 120 : 48,
          paddingVertical: multiline ? 12 : 0,
          textAlignVertical: multiline ? 'top' : 'center',
          fontSize: 16,
          color: colors.text,
          backgroundColor: disabled ? colors.surfaceMuted : colors.surface,
          borderRadius: radii.md,
          borderWidth: focused || error ? 2 : 1,
          borderColor,
          paddingHorizontal: 14,
          opacity: disabled ? 0.6 : 1,
          // Removes the browser's default focus outline in favor of the border.
          outlineStyle: 'none',
        } as object}
      />
      {error ? (
        <Text testID={testID ? `${testID}-error` : undefined} variant="caption" color="danger" accessibilityRole="alert">
          {error}
        </Text>
      ) : helper ? (
        <Text variant="caption" color="textSubtle">
          {helper}
        </Text>
      ) : null}
    </View>
  );
}
