import { View } from 'react-native';
import { useTheme } from '@/theme';
import { Button } from './Button';
import { Icon } from './Icon';
import { Text } from './Text';

type Props = { title?: string; message: string; onRetry?: () => void; retrying?: boolean; testID?: string };

/** A specific message (what failed and why, when known) with a Retry button. */
export function ErrorState({ title = 'Something went wrong', message, onRetry, retrying, testID }: Props) {
  const { colors } = useTheme();
  return (
    <View testID={testID} accessibilityRole="alert" style={{ alignItems: 'center', paddingVertical: 32, paddingHorizontal: 24, gap: 8 }}>
      <View style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: colors.dangerContainer, alignItems: 'center', justifyContent: 'center', marginBottom: 8 }}>
        <Icon name="alert-circle-outline" size={32} color="danger" />
      </View>
      <Text variant="heading" style={{ textAlign: 'center' }}>
        {title}
      </Text>
      <Text color="textMuted" style={{ textAlign: 'center', maxWidth: 320 }}>
        {message}
      </Text>
      {onRetry ? (
        <View style={{ marginTop: 12 }}>
          <Button label="Retry" variant="secondary" icon="refresh" loading={retrying} onPress={onRetry} testID={testID ? `${testID}-retry` : undefined} />
        </View>
      ) : null}
    </View>
  );
}
