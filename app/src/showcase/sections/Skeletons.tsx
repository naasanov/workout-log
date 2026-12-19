import { View } from 'react-native';
import { SkeletonBlock, SkeletonCircle, SkeletonGroup, SkeletonLine } from '@/components';
import { Demo, Row } from '../ui';

export function Skeletons() {
  return (
    <View style={{ gap: 20 }}>
      <Demo label="Primitives">
        <SkeletonGroup testID="skeleton-primitives">
          <Row>
            <SkeletonBlock width={120} height={64} />
            <SkeletonLine width={160} />
            <SkeletonCircle size={48} />
          </Row>
        </SkeletonGroup>
      </Demo>
      <Demo label="Composed: avatar and text">
        <SkeletonGroup style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
          <SkeletonCircle size={48} />
          <View style={{ flex: 1, gap: 8 }}>
            <SkeletonLine width="50%" />
            <SkeletonLine width="80%" height={11} />
          </View>
        </SkeletonGroup>
      </Demo>
    </View>
  );
}
