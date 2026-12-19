import { Pressable, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from '@/theme';
import { Icon } from './Icon';

/** The floating button that opens the assistant; 56px, placed by its parent. */
export function AssistantButton({ onPress, size = 56, testID = 'assistant-button', style }: { onPress?: () => void; size?: number; testID?: string; style?: StyleProp<ViewStyle> }) {
  const { colors, elevation } = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel="Ask Peak"
      onPress={onPress}
      style={({ pressed }) => [
        { width: size, height: size, borderRadius: size / 2, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.88 : 1 },
        elevation('medium'),
        style,
      ]}
    >
      <Icon name="sparkles" size={size * 0.46} color="onPrimary" />
    </Pressable>
  );
}
