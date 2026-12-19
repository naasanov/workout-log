import { View } from 'react-native';
import { Button } from './Button';
import { Icon, type IconName } from './Icon';
import { Text } from './Text';
import { useTheme } from '@/theme';

type Props = { icon?: IconName; title: string; message: string; actionLabel?: string; onAction?: () => void; testID?: string };

/** Says what to do next, with one primary action. */
export function EmptyState({ icon = 'leaf-outline', title, message, actionLabel, onAction, testID }: Props) {
  const { colors } = useTheme();
  return (
    <View testID={testID} style={{ alignItems: 'center', paddingVertical: 32, paddingHorizontal: 24, gap: 8 }}>
      <View style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: colors.primaryContainer, alignItems: 'center', justifyContent: 'center', marginBottom: 8 }}>
        <Icon name={icon} size={30} color="onPrimaryContainer" />
      </View>
      <Text variant="heading" style={{ textAlign: 'center' }}>
        {title}
      </Text>
      <Text color="textMuted" style={{ textAlign: 'center', maxWidth: 320 }}>
        {message}
      </Text>
      {actionLabel ? (
        <View style={{ marginTop: 12 }}>
          <Button label={actionLabel} onPress={onAction} testID={testID ? `${testID}-action` : undefined} />
        </View>
      ) : null}
    </View>
  );
}
