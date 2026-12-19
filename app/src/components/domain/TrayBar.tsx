import { Pressable, TextInput, View } from 'react-native';
import { useTheme } from '@/theme';
import { Button } from '../Button';
import { Icon } from '../Icon';
import { IconButton } from '../IconButton';
import { SkeletonGroup, SkeletonLine } from '../Skeleton';
import { Text } from '../Text';

export type TrayItem = { id: string; name: string; amount: string; kcal: number };

type Props = {
  name?: string;
  items: TrayItem[];
  expanded?: boolean;
  /** A log attempt is in flight; Log is blocked so a double tap cannot log twice. */
  logging?: boolean;
  error?: string;
  onToggle?: () => void;
  onLog?: () => void;
  onRename?: (name: string) => void;
  onRemove?: (id: string) => void;
  testID?: string;
};

/** The tray: one summary bar that never grows, with the item list opening above it. */
export function TrayBar({ name, items, expanded, logging, error, onToggle, onLog, onRename, onRemove, testID = 'tray-bar' }: Props) {
  const { colors, radii } = useTheme();
  const kcal = items.reduce((sum, i) => sum + i.kcal, 0);
  const count = items.length;
  const summary = count === 0 ? `${name || 'Tray'} · empty` : `${name || 'Tray'} · ${count} ${count === 1 ? 'item' : 'items'} · ${Math.round(kcal).toLocaleString('en-US')} kcal`;
  return (
    <View testID={testID} style={{ backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.border }}>
      {expanded ? (
        <View testID={`${testID}-list`} style={{ padding: 16, gap: 8, borderBottomWidth: 1, borderBottomColor: colors.border }}>
          <TextInput
            testID={`${testID}-name`}
            accessibilityLabel="Tray name"
            value={name ?? ''}
            onChangeText={onRename}
            placeholder="e.g. Burger"
            placeholderTextColor={colors.textSubtle}
            style={{ minHeight: 48, fontSize: 16, color: colors.text, backgroundColor: colors.surfaceMuted, borderRadius: radii.md, paddingHorizontal: 14, outlineStyle: 'none' } as object}
          />
          {count === 0 ? (
            <Text color="textMuted" style={{ paddingVertical: 8 }}>
              Nothing in the tray yet. Pick a food and tap Add.
            </Text>
          ) : (
            items.map((item) => (
              <View key={item.id} testID={`${testID}-item`} style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text variant="bodyStrong" numberOfLines={1}>
                    {item.name}
                  </Text>
                  <Text variant="caption" color="textMuted" numberOfLines={1}>
                    {item.amount} · {Math.round(item.kcal)} kcal
                  </Text>
                </View>
                <IconButton icon="close" label={`Remove ${item.name}`} color="textMuted" onPress={() => onRemove?.(item.id)} />
              </View>
            ))
          )}
        </View>
      ) : null}
      {error ? (
        <Text testID={`${testID}-error`} variant="caption" color="danger" accessibilityRole="alert" style={{ paddingHorizontal: 16, paddingTop: 8 }}>
          {error}
        </Text>
      ) : null}
      <View style={{ minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 4, paddingRight: 12, paddingVertical: 8 }}>
        <Pressable
          testID={`${testID}-toggle`}
          accessibilityRole="button"
          accessibilityState={{ expanded: !!expanded }}
          accessibilityLabel={expanded ? 'Collapse tray' : 'Expand tray'}
          onPress={onToggle}
          style={{ flex: 1, minWidth: 0, minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 12 }}
        >
          <Icon name={expanded ? 'chevron-down' : 'chevron-up'} size={20} color="textMuted" />
          <Text variant="bodyStrong" numberOfLines={2} style={{ flex: 1, minWidth: 0 }} testID={`${testID}-summary`}>
            {summary}
          </Text>
        </Pressable>
        <Button label={error ? 'Retry' : 'Log'} onPress={onLog} loading={logging} disabled={count === 0} testID={`${testID}-log`} />
      </View>
    </View>
  );
}

export function TrayBarSkeleton({ testID = 'tray-bar-skeleton' }: { testID?: string }) {
  const { colors } = useTheme();
  return (
    <SkeletonGroup testID={testID} style={{ minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 16, backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.border }}>
      <SkeletonLine width="55%" height={16} />
      <View style={{ flex: 1 }} />
      <SkeletonLine width={72} height={36} />
    </SkeletonGroup>
  );
}
