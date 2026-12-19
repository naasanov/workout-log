import { Pressable, View } from 'react-native';
import { useTheme } from '@/theme';
import { Icon, type IconName } from './Icon';
import { SkeletonCircle, SkeletonGroup, SkeletonLine } from './Skeleton';
import { Text } from './Text';

type Props = {
  title: string;
  subtitle?: string;
  icon?: IconName;
  trailing?: React.ReactNode;
  trailingText?: string;
  onPress?: () => void;
  chevron?: boolean;
  destructive?: boolean;
  disabled?: boolean;
  divider?: boolean;
  testID?: string;
};

/** A 56px row; long titles truncate to one line so trailing content never moves. */
export function ListRow({ title, subtitle, icon, trailing, trailingText, onPress, chevron, destructive, disabled, divider = true, testID }: Props) {
  const { colors } = useTheme();
  const content = (
    <View style={{ minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 8 }}>
      {icon ? <Icon name={icon} size={22} color={destructive ? 'danger' : 'textMuted'} /> : null}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text variant="bodyStrong" color={destructive ? 'danger' : 'text'} numberOfLines={1}>
          {title}
        </Text>
        {subtitle ? (
          <Text variant="caption" color="textMuted" numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {trailingText ? (
        <Text variant="label" color="textMuted">
          {trailingText}
        </Text>
      ) : null}
      {trailing}
      {chevron ? <Icon name="chevron-forward" size={18} color="textSubtle" /> : null}
    </View>
  );
  const border = divider ? { borderBottomWidth: 1, borderBottomColor: colors.border } : null;
  if (!onPress) {
    return (
      <View testID={testID} style={[border, { opacity: disabled ? 0.45 : 1 }]}>
        {content}
      </View>
    );
  }
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [border, { backgroundColor: pressed ? colors.surfaceMuted : 'transparent', opacity: disabled ? 0.45 : 1 }]}
    >
      {content}
    </Pressable>
  );
}

export function ListRowSkeleton({ icon = true, divider = true, testID }: { icon?: boolean; divider?: boolean; testID?: string }) {
  const { colors } = useTheme();
  return (
    <SkeletonGroup testID={testID} style={[{ minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 8 }, divider ? { borderBottomWidth: 1, borderBottomColor: colors.border } : null]}>
      {icon ? <SkeletonCircle size={24} /> : null}
      <View style={{ flex: 1, gap: 8 }}>
        <SkeletonLine width="55%" />
        <SkeletonLine width="35%" height={11} />
      </View>
    </SkeletonGroup>
  );
}
