import { useState } from 'react';
import { View } from 'react-native';
import { Card, EmptyState, ErrorState } from '@/components';
import { Demo } from '../ui';

export function EmptyAndError() {
  const [retrying, setRetrying] = useState(false);
  return (
    <View style={{ gap: 20 }}>
      <Demo label="Empty state">
        <Card>
          <EmptyState testID="empty-state" icon="barbell-outline" title="No workouts yet" message="Start your first workout and it will show up here." actionLabel="Start workout" onAction={() => {}} />
        </Card>
      </Demo>
      <Demo label="Error state (tap Retry to see the loading state)">
        <Card>
          <ErrorState
            testID="error-state"
            message="Couldn't load your meals for Tuesday. Check your connection and try again."
            retrying={retrying}
            onRetry={() => {
              setRetrying(true);
              setTimeout(() => setRetrying(false), 1500);
            }}
          />
        </Card>
      </Demo>
    </View>
  );
}
