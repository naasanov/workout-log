import { View } from 'react-native';
import { PillSkeleton, TrayPill, WorkoutPill } from '@/components/domain/Pills';
import { Demo, Row } from '../ui';

export function Pills() {
  return (
    <View style={{ gap: 20 }}>
      <Demo label="Workout running">
        <Row>
          <WorkoutPill elapsed="32:10" sets={6} name="Push" onPress={() => {}} />
          <WorkoutPill elapsed="1:02:44" sets={1} onPress={() => {}} testID="pill-workout-one" />
        </Row>
      </Demo>
      <Demo label="Tray">
        <Row>
          <TrayPill count={3} kcal={640} onPress={() => {}} />
          <TrayPill count={1} kcal={95} onPress={() => {}} testID="pill-tray-one" />
        </Row>
      </Demo>
      <Demo label="Compact (when both show)">
        <Row>
          <WorkoutPill elapsed="32:10" sets={6} compact testID="pill-workout-compact" />
          <TrayPill count={3} kcal={1640} compact testID="pill-tray-compact" />
        </Row>
      </Demo>
      <Demo label="Long workout name">
        <WorkoutPill elapsed="32:10" sets={6} name="Upper body hypertrophy day with a long custom split name that keeps going" testID="pill-workout-long" />
      </Demo>
      <Demo label="Skeleton">
        <Row>
          <PillSkeleton />
          <PillSkeleton width={170} />
        </Row>
      </Demo>
    </View>
  );
}
