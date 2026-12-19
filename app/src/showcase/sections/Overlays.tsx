import { useState } from 'react';
import { View } from 'react-native';
import { Button, Dialog, Drawer, ListRow, Text, useToast } from '@/components';
import { Demo, Row } from '../ui';

export function Overlays() {
  const [drawer, setDrawer] = useState(false);
  const [dialog, setDialog] = useState(false);
  const [destructive, setDestructive] = useState(false);
  const [undone, setUndone] = useState(0);
  const toast = useToast();
  return (
    <View style={{ gap: 20 }}>
      <Demo label="Bottom drawer (no drag; close button, dim tap or back)">
        <Row>
          <Button label="Open drawer" variant="secondary" onPress={() => setDrawer(true)} testID="open-drawer" />
        </Row>
      </Demo>
      <Demo label="Dialogs">
        <Row>
          <Button label="Confirm dialog" variant="secondary" onPress={() => setDialog(true)} testID="open-dialog" />
          <Button label="Destructive dialog" variant="secondary" onPress={() => setDestructive(true)} testID="open-dialog-destructive" />
        </Row>
      </Demo>
      <Demo label="Toast with Undo">
        <Row>
          <Button
            label="Delete entry"
            variant="secondary"
            testID="show-toast"
            onPress={() => toast.show({ message: 'Deleted Chicken and rice', actionLabel: 'Undo', onAction: () => setUndone((n) => n + 1) })}
          />
          <Text testID="undo-count" color="textMuted">
            Undone: {undone}
          </Text>
        </Row>
      </Demo>
      <Drawer open={drawer} onClose={() => setDrawer(false)} title="Add food" testID="drawer">
        <ListRow title="Search foods" icon="search" chevron onPress={() => {}} />
        <ListRow title="Scan barcode" icon="barcode-outline" chevron onPress={() => {}} />
        <ListRow title="Describe it to Peak" icon="sparkles" chevron onPress={() => {}} divider={false} />
      </Drawer>
      <Dialog open={dialog} onCancel={() => setDialog(false)} onConfirm={() => setDialog(false)} title="Save changes?" message="Your edits to this workout will be saved." confirmLabel="Save" testID="dialog" />
      <Dialog
        open={destructive}
        onCancel={() => setDestructive(false)}
        onConfirm={() => setDestructive(false)}
        title="Delete Bench press?"
        message="Past workouts keep their sets, labeled by name."
        willLose="the exercise, its notes and its 14 history points"
        confirmLabel="Delete"
        destructive
        testID="dialog-destructive"
      />
    </View>
  );
}
