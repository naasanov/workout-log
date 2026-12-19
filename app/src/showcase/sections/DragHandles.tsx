import { View } from 'react-native';
import { Card, DragHandle, ListRow } from '@/components';
import { Demo } from '../ui';

export function DragHandles() {
  return (
    <Demo label="Visual only; shown on reorderable rows, never on sheets or drawers">
      <Card padded={false}>
        <ListRow title="Bench press" subtitle="Chest" trailing={<DragHandle testID="drag-handle" />} />
        <ListRow title="Incline press" subtitle="Chest" trailing={<DragHandle active />} divider={false} />
      </Card>
      <View />
    </Demo>
  );
}
