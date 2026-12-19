import { useState } from 'react';
import { View } from 'react-native';
import { Card, Text } from '@/components';
import { LastBestLine, SetCard, SetCardSkeleton, SetsEmpty, type SetMeasurement, type SetValues } from '@/components/domain/SetCard';
import { Demo } from '../ui';

const LONG = 'Single-arm cable crossover with a very long variation name that keeps going past the edge of any phone screen';

const TYPES: { type: SetMeasurement; title: string; values: SetValues }[] = [
  { type: 'weight_reps', title: 'Weight × reps', values: { weight: 115, reps: 10 } },
  { type: 'bodyweight_reps', title: 'Bodyweight, weighted', values: { weight: 25, reps: 8 } },
  { type: 'bodyweight_reps', title: 'Bodyweight, assisted', values: { weight: -40, reps: 6 } },
  { type: 'time', title: 'Time', values: { seconds: 95 } },
  { type: 'distance', title: 'Distance with weight', values: { distance: 0.25, weight: 70 } },
];

function Editable() {
  const [values, setValues] = useState<SetValues>({ weight: 115, reps: 10 });
  const [editing, setEditing] = useState(false);
  return <SetCard testID="set-card-editable" number={3} type="weight_reps" values={values} editing={editing} onPress={() => setEditing(true)} onChange={setValues} onDone={() => setEditing(false)} onDelete={() => setEditing(false)} />;
}

export function SetCards() {
  return (
    <View style={{ gap: 20 }}>
      <Demo label="One card per measurement type">
        <View style={{ gap: 8 }}>
          {TYPES.map((t, i) => (
            <View key={t.title} style={{ gap: 4 }}>
              <Text variant="caption" color="textSubtle">
                {t.title}
              </Text>
              <SetCard testID={`set-card-${t.type}-${i}`} number={i + 1} type={t.type} values={t.values} />
            </View>
          ))}
        </View>
      </Demo>
      <Demo label="New record: badge and one-time pop">
        <SetCard testID="set-card-pr" number={4} type="weight_reps" values={{ weight: 120, reps: 1 }} pr />
      </Demo>
      <Demo label="Editing: tap a set to edit (fields match the type; Done and Delete)">
        <Editable />
        <SetCard testID="set-card-editing-time" number={2} type="time" values={{ seconds: 95 }} editing />
        <SetCard testID="set-card-editing-distance" number={2} type="distance" values={{ distance: 0.25, weight: 70 }} editing />
      </Demo>
      <Demo label="Long note and long name">
        <SetCard testID="set-card-long" number={5} type="weight_reps" values={{ weight: 77.5, reps: 12 }} note={LONG} onPress={() => {}} />
      </Demo>
      <Demo label="Last and best line (hidden for a variation never done)">
        <Card elevation="none">
          <Text variant="bodyStrong" numberOfLines={1}>
            Bench press
          </Text>
          <LastBestLine last="110 × 8" lastWhen="5d ago" best="120 × 1" />
        </Card>
      </Demo>
      <Demo label="Empty and error">
        <SetsEmpty />
        <SetCard testID="set-card-error" number={6} type="weight_reps" values={{ weight: 115, reps: 10 }} error="Couldn't save this set." onRetry={() => {}} />
      </Demo>
      <Demo label="Skeleton">
        <SetCardSkeleton />
      </Demo>
    </View>
  );
}
