import { ActivityIndicator, Pressable, View } from 'react-native';
import { useTheme } from '@/theme';
import { Button } from '../Button';
import { Card } from '../Card';
import { Icon } from '../Icon';
import { SkeletonGroup, SkeletonLine } from '../Skeleton';
import { Text } from '../Text';
import { CaloriesHero, NutrientRow, type Nutrient } from './NutrientRows';

/** Body and footer are separate so a button never nests inside the pressable body. */
function WidgetShell({ label, onOpen, accessibilityLabel, check, children, footer, testID }: { label: string; onOpen?: () => void; accessibilityLabel: string; check?: boolean; children: React.ReactNode; footer?: React.ReactNode; testID?: string }) {
  return (
    <Card testID={testID} padded={false} elevation="none">
      <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} onPress={onOpen} style={{ padding: 16, gap: 10 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Text variant="overline" color="textSubtle">
            {label}
          </Text>
          {check ? <Icon name="checkmark-circle" size={16} color="success" testID={testID ? `${testID}-check` : undefined} /> : null}
        </View>
        {children}
      </Pressable>
      {footer ? <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 10 }}>{footer}</View> : null}
    </Card>
  );
}

export function WidgetError({ label, onRetry, testID }: { label: string; onRetry?: () => void; testID?: string }) {
  return (
    <Card testID={testID} padded={false} elevation="none">
      <View accessibilityRole="alert" style={{ padding: 16, gap: 8 }}>
        <Text variant="overline" color="textSubtle">
          {label}
        </Text>
        <Text color="textMuted">Couldn't load this. Your data is safe.</Text>
        <Button label="Retry" variant="secondary" onPress={onRetry} testID={testID ? `${testID}-retry` : undefined} />
      </View>
    </Card>
  );
}

function SkeletonCard({ children, testID }: { children: React.ReactNode; testID?: string }) {
  return (
    <Card testID={testID} elevation="none">
      <SkeletonGroup style={{ gap: 12 }}>{children}</SkeletonGroup>
    </Card>
  );
}

/* Workout widget */

export type WeekInfo = { days: boolean[]; count: number; streak: number };

function WeekDots({ week, testID }: { week: WeekInfo; testID?: string }) {
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 12, rowGap: 4 }}>
      <View testID={testID} accessibilityLabel={`${week.days.filter(Boolean).length} of 7 days trained`} style={{ flexDirection: 'row', gap: 6 }}>
        {week.days.map((on, i) => (
          <View key={i} style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: on ? colors.primary : colors.surfaceMuted, borderWidth: on ? 0 : 1, borderColor: colors.border }} />
        ))}
      </View>
      <Text variant="caption" color="textMuted">
        {week.count} this week{week.streak > 1 ? ` · ${week.streak}-week streak` : ''}
      </Text>
    </View>
  );
}

export type WorkoutWidgetProps =
  | { state: 'none' }
  | { state: 'before'; last: { name: string; when: string; exercises: number; sets: number }; week: WeekInfo }
  | { state: 'during'; name: string; elapsed: string; sets: number }
  | { state: 'after'; name: string; minutes: number; exercises: number; sets: number; prs?: string[]; extraToday?: number; week: WeekInfo };

type WorkoutHandlers = { onOpen?: () => void; onStart?: () => void; testID?: string };

export function WorkoutWidget(props: WorkoutWidgetProps & WorkoutHandlers) {
  const { testID = 'widget-workout', onOpen, onStart } = props;
  const start = <Button label="Start workout" onPress={onStart} fullWidth testID={`${testID}-start`} />;
  switch (props.state) {
    case 'none':
      return (
        <WidgetShell testID={testID} label="Workouts" accessibilityLabel="Workouts, no workouts yet. Open Workouts" onOpen={onOpen} footer={start}>
          <Text variant="heading">No workouts yet</Text>
        </WidgetShell>
      );
    case 'before':
      return (
        <WidgetShell testID={testID} label="Workouts" accessibilityLabel="Workouts. Open Workouts" onOpen={onOpen} footer={start}>
          <View style={{ gap: 2 }}>
            <Text variant="heading" numberOfLines={1}>
              Last: {props.last.name} · {props.last.when}
            </Text>
            <Text variant="caption" color="textMuted">
              {props.last.exercises} exercises, {props.last.sets} sets
            </Text>
          </View>
          <WeekDots week={props.week} testID={`${testID}-dots`} />
        </WidgetShell>
      );
    case 'during':
      return (
        <WidgetShell testID={testID} label="Workout running" accessibilityLabel={`Workout running, ${props.elapsed}, ${props.sets} sets. Return to workout`} onOpen={onOpen}>
          <View style={{ flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 12 }}>
            <Text variant="numeric">{props.elapsed}</Text>
            <Text color="textMuted" numberOfLines={1}>
              {props.name} · {props.sets} {props.sets === 1 ? 'set' : 'sets'}
            </Text>
          </View>
          <Text variant="label" color="primary">
            Return to workout
          </Text>
        </WidgetShell>
      );
    case 'after':
      return (
        <WidgetShell testID={testID} label="Workouts" check accessibilityLabel="Workouts, done today. Open today's workout" onOpen={onOpen}>
          <View style={{ gap: 2 }}>
            <Text variant="heading" numberOfLines={2}>
              {props.name} · {props.minutes} min · {props.exercises} exercises, {props.sets} sets
            </Text>
            {props.extraToday ? (
              <Text variant="caption" color="textMuted">
                {props.extraToday + 1} workouts today
              </Text>
            ) : null}
          </View>
          {props.prs && props.prs.length > 0 ? (
            <Text variant="label" color="success" testID={`${testID}-prs`}>
              {props.prs.length} {props.prs.length === 1 ? 'PR' : 'PRs'}: {props.prs.join(', ')}
            </Text>
          ) : null}
          <WeekDots week={props.week} testID={`${testID}-dots`} />
        </WidgetShell>
      );
  }
}

export function WorkoutWidgetSkeleton({ testID = 'widget-workout-skeleton' }: { testID?: string }) {
  return (
    <SkeletonCard testID={testID}>
      <SkeletonLine width="25%" height={12} />
      <SkeletonLine width="70%" height={20} />
      <SkeletonLine width="40%" height={12} />
      <SkeletonLine height={48} />
    </SkeletonCard>
  );
}

/* Nutrition widget */

export type NutritionWidgetProps = {
  eaten: number;
  /** Calorie goal; without it the widget shows "N eaten" and plain totals. */
  goal?: number;
  /** Up to three rows, protein first. A row with no goal shows its total only. */
  rows: Nutrient[];
  pins?: string[];
  logging?: boolean;
  onOpen?: () => void;
  onQuickAdd?: () => void;
  onPin?: (name: string) => void;
  testID?: string;
};

export function NutritionWidget({ eaten, goal, rows, pins = [], logging, onOpen, onQuickAdd, onPin, testID = 'widget-nutrition' }: NutritionWidgetProps) {
  const { colors, radii } = useTheme();
  const shown = rows.slice(0, 3);
  return (
    <WidgetShell
      testID={testID}
      label="Nutrition"
      accessibilityLabel="Nutrition. Open today"
      onOpen={onOpen}
      footer={
        <>
          {logging ? (
            <View testID={`${testID}-logging`} accessibilityRole="progressbar" accessibilityLabel="Logging" style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, borderRadius: radii.md, backgroundColor: colors.surfaceMuted }}>
              <ActivityIndicator size="small" color={colors.primary} />
              <Text color="textMuted">Logging...</Text>
            </View>
          ) : null}
          <Button label="Quick add" icon="flash-outline" variant="secondary" onPress={onQuickAdd} disabled={logging} fullWidth testID={`${testID}-quick-add`} />
          {pins.length > 0 ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {pins.slice(0, 3).map((p) => (
                <Pressable key={p} testID={`${testID}-chip`} accessibilityRole="button" accessibilityLabel={`Log ${p}`} disabled={logging} onPress={() => onPin?.(p)} style={{ minHeight: 44, maxWidth: '100%', paddingHorizontal: 14, justifyContent: 'center', borderRadius: radii.pill, borderWidth: 1, borderColor: colors.borderStrong, backgroundColor: colors.surface, opacity: logging ? 0.45 : 1 }}>
                  <Text variant="label" numberOfLines={1}>
                    {p}
                  </Text>
                </Pressable>
              ))}
            </View>
          ) : null}
        </>
      }
    >
      <CaloriesHero eaten={eaten} goal={goal} compact testID={`${testID}-hero`} />
      {shown.length > 0 ? (
        <View style={{ gap: 2 }}>
          {shown.map((n) => (
            <NutrientRow key={n.key} nutrient={n} testID={`${testID}-${n.key}`} />
          ))}
        </View>
      ) : null}
    </WidgetShell>
  );
}

export function NutritionWidgetSkeleton({ testID = 'widget-nutrition-skeleton' }: { testID?: string }) {
  return (
    <SkeletonCard testID={testID}>
      <SkeletonLine width="25%" height={12} />
      <SkeletonLine width="40%" height={24} />
      <SkeletonLine height={10} />
      <SkeletonLine height={28} />
      <SkeletonLine height={28} />
      <SkeletonLine height={48} />
    </SkeletonCard>
  );
}

/* Weight widget */

export type WeightWidgetProps = {
  /** Undefined means no weigh-ins yet. */
  weight?: number;
  weekChange?: number;
  /** Pounds to the target; 0 or less with `reached` set reads "Goal reached". */
  toGo?: number;
  reached?: boolean;
  loggedToday?: boolean;
  /** The month trend sparkline, supplied by the chart components. */
  trend?: React.ReactNode;
  onOpen?: () => void;
  onLog?: () => void;
  testID?: string;
};

const lb = (n: number) => `${Math.round(n * 10) / 10}`;

export function WeightWidget({ weight, weekChange, toGo, reached, loggedToday, trend, onOpen, onLog, testID = 'widget-weight' }: WeightWidgetProps) {
  const { colors, radii } = useTheme();
  const empty = weight === undefined;
  const change = weekChange === undefined ? null : weekChange === 0 ? 'no change this week' : `${weekChange < 0 ? 'down' : 'up'} ${lb(Math.abs(weekChange))} lb this week`;
  return (
    <WidgetShell
      testID={testID}
      label="Body weight"
      accessibilityLabel="Body weight. Open Body Weight"
      onOpen={onOpen}
      footer={
        loggedToday ? (
          <Pressable testID={`${testID}-logged`} accessibilityRole="button" accessibilityLabel="Logged today. Fix today's entry" onPress={onLog} style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start', paddingHorizontal: 14, borderRadius: radii.pill, backgroundColor: colors.successContainer }}>
            <Icon name="checkmark-circle" size={20} color="success" />
            <Text variant="label" color="success">
              Logged today
            </Text>
          </Pressable>
        ) : (
          <Button label="Log weight" variant="secondary" onPress={onLog} fullWidth testID={`${testID}-log`} />
        )
      }
    >
      {empty ? (
        <Text variant="heading">Log your first weigh-in</Text>
      ) : (
        <>
          <View style={{ flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 10 }}>
            <Text variant="numeric">{lb(weight)} lb</Text>
            {change ? (
              <Text variant="caption" color="textMuted">
                {change}
              </Text>
            ) : null}
          </View>
          {reached ? (
            <Text variant="label" color="success" testID={`${testID}-goal`}>
              Goal reached
            </Text>
          ) : toGo !== undefined ? (
            <Text variant="caption" color="textMuted" testID={`${testID}-goal`}>
              {lb(toGo)} lb to go
            </Text>
          ) : null}
          {trend ? <View testID={`${testID}-trend`}>{trend}</View> : null}
        </>
      )}
    </WidgetShell>
  );
}

export function WeightWidgetSkeleton({ testID = 'widget-weight-skeleton' }: { testID?: string }) {
  return (
    <SkeletonCard testID={testID}>
      <SkeletonLine width="30%" height={12} />
      <SkeletonLine width="45%" height={28} />
      <SkeletonLine height={40} />
      <SkeletonLine height={48} />
    </SkeletonCard>
  );
}
