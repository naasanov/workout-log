import { View } from 'react-native';
import { Card } from '@/components';
import { QuickFoodChip, QuickFoodChipSkeleton } from '@/components/domain/QuickFoodChip';
import { PinnedFoodRow, QuickFoodRowSkeleton, ReorderPinRow, SuggestedPinRow } from '@/components/domain/QuickFoodRow';
import { PinnedFoodTile, PinnedFoodTileSkeleton, SuggestedPinCard } from '@/components/domain/QuickFoodTile';
import { LONG_NAME, PINS, SUGGESTION } from '@/mockups/quickFoods/data';
import { Demo, Row } from '../ui';

const long = { ...PINS[2], name: LONG_NAME };

export function QuickFoodRows() {
  return (
    <View style={{ gap: 20 }} testID="quick-food-rows">
      <Demo label="Pinned row: normal, long name, just logged">
        <Card elevation="none" style={{ paddingVertical: 4 }}>
          <PinnedFoodRow food={PINS[0]} />
          <PinnedFoodRow food={long} testID="qf-showcase-long" />
          <PinnedFoodRow food={PINS[1]} added divider={false} />
        </Card>
      </Demo>
      <Demo label="Suggested pin row">
        <SuggestedPinRow food={SUGGESTION.food} reason={SUGGESTION.reason} />
        <SuggestedPinRow food={long} reason="Logged 3 times in the last 2 weeks" />
      </Demo>
      <Demo label="Pin in reorder mode (grip is visual only)">
        <Card elevation="none" style={{ paddingVertical: 4 }}>
          <ReorderPinRow food={PINS[0]} />
          <ReorderPinRow food={long} dragging />
          <ReorderPinRow food={PINS[1]} divider={false} />
        </Card>
      </Demo>
      <Demo label="Option B: tiles and suggestion card">
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <PinnedFoodTile food={PINS[0]} />
          <PinnedFoodTile food={long} />
        </View>
        <SuggestedPinCard food={SUGGESTION.food} reason={SUGGESTION.reason} />
      </Demo>
      <Demo label="Home chips">
        <Row gap={8}>
          <QuickFoodChip name={PINS[0].name} />
          <QuickFoodChip name={long.name} />
        </Row>
      </Demo>
      <Demo label="Skeletons">
        <Card elevation="none" style={{ paddingVertical: 4 }}>
          <QuickFoodRowSkeleton kind="pinned" />
          <QuickFoodRowSkeleton kind="reorder" divider={false} />
        </Card>
        <QuickFoodRowSkeleton kind="suggested" />
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <PinnedFoodTileSkeleton />
          <PinnedFoodTileSkeleton />
        </View>
        <Row gap={8}>
          <QuickFoodChipSkeleton />
          <QuickFoodChipSkeleton width={90} />
        </Row>
      </Demo>
    </View>
  );
}
