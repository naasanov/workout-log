import { View } from 'react-native';
import { EmptyState, SkeletonBlock, SkeletonGroup, SkeletonLine } from '@/components';
import type { IconName } from '@/components';

const BAR_HEIGHTS = [0.55, 0.7, 0.45, 0.8, 0.65, 0.9, 0.5, 0.75, 0.6, 0.85, 0.4, 0.7];

/** Skeleton shaped like a chart: axis stubs on the left, bars or a line block, date stubs underneath. */
export function ChartSkeleton({ height = 200, kind = 'bars', testID }: { height?: number; kind?: 'bars' | 'line'; testID?: string }) {
  const plotH = height - 28;
  return (
    <SkeletonGroup testID={testID} style={{ height }}>
      <View style={{ flexDirection: 'row', height: plotH, gap: 10 }}>
        <View style={{ justifyContent: 'space-between', paddingVertical: 4 }}>
          {[0, 1, 2, 3].map((i) => (
            <SkeletonLine key={i} width={28} height={9} />
          ))}
        </View>
        {kind === 'bars' ? (
          <View style={{ flex: 1, flexDirection: 'row', alignItems: 'flex-end', gap: 6 }}>
            {BAR_HEIGHTS.map((h, i) => (
              <SkeletonBlock key={i} width={0} height={plotH * h} radius={4} style={{ flex: 1 }} />
            ))}
          </View>
        ) : (
          <View style={{ flex: 1, justifyContent: 'center' }}>
            <SkeletonBlock height={plotH * 0.7} radius={16} />
          </View>
        )}
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 12, marginLeft: 38 }}>
        {[0, 1, 2, 3].map((i) => (
          <SkeletonLine key={i} width={32} height={9} />
        ))}
      </View>
    </SkeletonGroup>
  );
}

type EmptyProps = { height?: number; title: string; message: string; actionLabel?: string; onAction?: () => void; icon?: IconName; testID?: string };

/** Chart empty state: says what is missing and what to do, in the space the chart would take. */
export function ChartEmpty({ height = 200, title, message, actionLabel, onAction, icon = 'analytics-outline', testID }: EmptyProps) {
  return (
    <View style={{ minHeight: height, justifyContent: 'center' }}>
      <EmptyState testID={testID} icon={icon} title={title} message={message} actionLabel={actionLabel} onAction={onAction} />
    </View>
  );
}
