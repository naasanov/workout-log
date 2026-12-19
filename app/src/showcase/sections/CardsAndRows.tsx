import { View } from 'react-native';
import { Card, CardSkeleton, ListRow, ListRowSkeleton, Text } from '@/components';
import { Demo } from '../ui';

const LONG = 'Incline dumbbell press with a very long name that keeps going well past the edge of any phone screen';

export function CardsAndRows() {
  return (
    <View style={{ gap: 20 }}>
      <Demo label="Card">
        <Card testID="card-default">
          <Text variant="overline" color="textSubtle">
            Nutrition
          </Text>
          <Text variant="numeric">640 left</Text>
          <Text color="textMuted">Protein 96 of 150 g</Text>
        </Card>
      </Demo>
      <Demo label="Pressable card, no elevation">
        <Card onPress={() => {}} elevation="none" accessibilityLabel="Open card">
          <Text variant="bodyStrong">Tap anywhere to open</Text>
        </Card>
      </Demo>
      <Demo label="Card skeleton">
        <CardSkeleton testID="card-skeleton" />
      </Demo>
      <Demo label="List rows">
        <Card padded={false}>
          <ListRow title="Bench press" subtitle="Chest" trailingText="120 lb" icon="barbell-outline" chevron onPress={() => {}} />
          <ListRow title={LONG} subtitle="Truncates to one line" trailingText="8 x 70" chevron onPress={() => {}} />
          <ListRow title="Not pressable" subtitle="Plain row" />
          <ListRow title="Disabled row" disabled onPress={() => {}} />
          <ListRow title="Delete everything" destructive icon="trash-outline" onPress={() => {}} divider={false} />
        </Card>
      </Demo>
      <Demo label="List row skeletons">
        <Card padded={false}>
          <ListRowSkeleton testID="row-skeleton" />
          <ListRowSkeleton />
          <ListRowSkeleton divider={false} icon={false} />
        </Card>
      </Demo>
    </View>
  );
}
