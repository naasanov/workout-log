import { useEffect, useRef } from 'react';
import { Animated, Pressable, TextInput, View } from 'react-native';
import { useTheme } from '@/theme';
import { Button } from '../Button';
import { Icon } from '../Icon';
import { IconButton } from '../IconButton';
import { SkeletonCircle, SkeletonGroup, SkeletonLine } from '../Skeleton';
import { Text } from '../Text';

export type SetMeasurement = 'weight_reps' | 'bodyweight_reps' | 'time' | 'distance';

/** Weight and load are signed pounds (negative load is assisted); time is seconds; distance is miles. */
export type SetValues = { weight?: number; reps?: number; seconds?: number; distance?: number };

const num = (n: number) => String(Math.round(n * 100) / 100);

export function formatSeconds(total: number): string {
  const m = Math.floor(total / 60);
  const s = Math.round(total % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** The one-line text for a set, shaped by the variation's measurement type. */
export function formatSet(type: SetMeasurement, v: SetValues): string {
  switch (type) {
    case 'weight_reps':
      return `${num(v.weight ?? 0)} lb × ${num(v.reps ?? 0)}`;
    case 'bodyweight_reps': {
      const load = v.weight ?? 0;
      const head = load > 0 ? `Bodyweight +${num(load)} lb` : load < 0 ? `Assisted ${num(-load)} lb` : 'Bodyweight';
      return `${head} × ${num(v.reps ?? 0)}`;
    }
    case 'time':
      return formatSeconds(v.seconds ?? 0);
    case 'distance':
      return `${num(v.distance ?? 0)} mi${v.weight ? ` with ${num(v.weight)} lb` : ''}`;
  }
}

type FieldSpec = { key: keyof SetValues; label: string; placeholder?: string };

const FIELDS: Record<SetMeasurement, FieldSpec[]> = {
  weight_reps: [
    { key: 'weight', label: 'Weight (lb)' },
    { key: 'reps', label: 'Reps' },
  ],
  bodyweight_reps: [
    { key: 'weight', label: 'Added load (lb)', placeholder: '-40 assisted' },
    { key: 'reps', label: 'Reps' },
  ],
  time: [{ key: 'seconds', label: 'Time (seconds)' }],
  distance: [
    { key: 'distance', label: 'Distance (mi)' },
    { key: 'weight', label: 'Weight (lb)', placeholder: 'Optional' },
  ],
};

type Props = {
  number: number;
  type: SetMeasurement;
  values: SetValues;
  /** This set beat the record; shows the badge and plays the one-time celebration. */
  pr?: boolean;
  editing?: boolean;
  /** The save failed; the card shows the message and a Retry button. */
  error?: string;
  note?: string;
  onPress?: () => void;
  onChange?: (values: SetValues) => void;
  onDone?: () => void;
  onDelete?: () => void;
  onRetry?: () => void;
  testID?: string;
};

/** One logged set. Tapping it (when `onPress` is set) swaps it for editable fields. */
export function SetCard({ number, type, values, pr, editing, error, note, onPress, onChange, onDone, onDelete, onRetry, testID = 'set-card' }: Props) {
  const { colors, radii } = useTheme();
  const pop = useRef(new Animated.Value(pr ? 0 : 1)).current;
  useEffect(() => {
    if (!pr) return;
    pop.setValue(0);
    Animated.spring(pop, { toValue: 1, friction: 4, tension: 120, useNativeDriver: false }).start();
  }, [pr, pop]);

  const border = error ? colors.danger : editing ? colors.primary : pr ? colors.primary : colors.border;
  const shell = { backgroundColor: pr && !editing ? colors.primaryContainer : colors.surface, borderRadius: radii.md, borderWidth: editing || pr || error ? 2 : 1, borderColor: border, overflow: 'hidden' as const };

  if (editing) {
    return (
      <View testID={testID} style={[shell, { padding: 12, gap: 12 }]}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <Text variant="label" color="textMuted">
            Editing set {number}
          </Text>
          <IconButton icon="trash-outline" label={`Delete set ${number}`} color="danger" onPress={onDelete} testID={`${testID}-delete`} />
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
          {FIELDS[type].map((f) => (
            <View key={f.key} style={{ flexGrow: 1, flexBasis: 120, gap: 6 }}>
              <Text variant="label" color="textMuted">
                {f.label}
              </Text>
              <TextInput
                testID={`${testID}-${f.key}`}
                accessibilityLabel={f.label}
                value={values[f.key] === undefined ? '' : String(values[f.key])}
                placeholder={f.placeholder}
                placeholderTextColor={colors.textSubtle}
                keyboardType="numbers-and-punctuation"
                onChangeText={(t) => {
                  const n = t.trim() === '' ? undefined : Number(t);
                  if (n === undefined || !Number.isNaN(n)) onChange?.({ ...values, [f.key]: n });
                }}
                style={{ minHeight: 48, fontSize: 16, color: colors.text, backgroundColor: colors.surface, borderRadius: radii.md, borderWidth: 1, borderColor: colors.borderStrong, paddingHorizontal: 12, outlineStyle: 'none' } as object}
              />
            </View>
          ))}
        </View>
        <Button label="Done" onPress={onDone} testID={`${testID}-done`} fullWidth />
      </View>
    );
  }

  const body = (
    <View style={{ minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingVertical: 8 }}>
      <View style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: pr ? colors.primary : colors.surfaceMuted, alignItems: 'center', justifyContent: 'center' }}>
        <Text variant="label" color={pr ? 'onPrimary' : 'textMuted'}>
          {number}
        </Text>
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text variant="bodyStrong" numberOfLines={2} testID={`${testID}-text`}>
          {formatSet(type, values)}
        </Text>
        {note ? (
          <Text variant="caption" color="textMuted" numberOfLines={1}>
            {note}
          </Text>
        ) : null}
      </View>
      {pr ? (
        <Animated.View testID={`${testID}-pr`} style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: colors.primary, borderRadius: radii.pill, paddingHorizontal: 10, paddingVertical: 4, transform: [{ scale: pop.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1] }) }] }}>
          <Icon name="trophy" size={14} color="onPrimary" />
          <Text variant="label" color="onPrimary">
            PR
          </Text>
        </Animated.View>
      ) : null}
      {onPress ? <Icon name="create-outline" size={18} color="textSubtle" /> : null}
    </View>
  );

  return (
    <View testID={testID} style={shell}>
      {onPress ? (
        <Pressable accessibilityRole="button" accessibilityLabel={`Edit set ${number}: ${formatSet(type, values)}`} onPress={onPress}>
          {body}
        </Pressable>
      ) : (
        body
      )}
      {pr ? (
        <Text variant="caption" style={{ color: colors.onPrimaryContainer, paddingHorizontal: 12, paddingBottom: 8, marginTop: -4 }}>
          New record
        </Text>
      ) : null}
      {error ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 12, paddingRight: 4, backgroundColor: colors.dangerContainer }}>
          <Text variant="caption" color="danger" style={{ flex: 1, minWidth: 0 }} accessibilityRole="alert">
            {error}
          </Text>
          <Button label="Retry" variant="ghost" onPress={onRetry} testID={`${testID}-retry`} />
        </View>
      ) : null}
    </View>
  );
}

/** The line under an exercise name. Hidden until the variation has been done once. */
export function LastBestLine({ last, lastWhen, best, testID = 'last-best' }: { last?: string; lastWhen?: string; best?: string; testID?: string }) {
  if (!last && !best) return null;
  return (
    <View testID={testID} style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 16 }}>
      {last ? (
        <Text variant="caption" color="textMuted">
          Last {last}
          {lastWhen ? ` · ${lastWhen}` : ''}
        </Text>
      ) : null}
      {best ? (
        <Text variant="caption" color="textMuted">
          Best {best}
        </Text>
      ) : null}
    </View>
  );
}

/** Shown on an exercise card before its first set. */
export function SetsEmpty({ testID = 'sets-empty' }: { testID?: string }) {
  const { colors, radii } = useTheme();
  return (
    <View testID={testID} style={{ minHeight: 56, justifyContent: 'center', paddingHorizontal: 12, borderRadius: radii.md, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.borderStrong }}>
      <Text color="textMuted">No sets yet. Add the first one.</Text>
    </View>
  );
}

export function SetCardSkeleton({ testID = 'set-card-skeleton' }: { testID?: string }) {
  const { colors, radii } = useTheme();
  return (
    <SkeletonGroup testID={testID} style={{ minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, borderRadius: radii.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface }}>
      <SkeletonCircle size={32} />
      <View style={{ flex: 1, gap: 6 }}>
        <SkeletonLine width="45%" />
        <SkeletonLine width="25%" height={11} />
      </View>
    </SkeletonGroup>
  );
}
