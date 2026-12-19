import { useState } from 'react';
import { View } from 'react-native';
import Svg, { Line } from 'react-native-svg';
import { Card, Text } from '@/components';
import { CalorieBars, ChartEmpty, ChartSkeleton, NUTRITION_GOALS, PrMarker, RangeSelector, Sparkline, TooltipBubble, nutritionDays, useChartColors, weighIns, type RangeKey } from '@/charts';
import { useTheme } from '@/theme';
import { Demo, Row } from '../ui';

const FEW = nutritionDays('few');

/** Color per series, shown as chips, so charts across the app stay consistent in light and dark. */
function SeriesColors() {
  const c = useChartColors();
  const { colors } = useTheme();
  const items: [string, string][] = [
    ['Calories', c.calories],
    ['Over goal', c.caloriesOver],
    ['Under goal', c.caloriesMuted],
    ['Protein', c.protein],
    ['Carbs', c.carbs],
    ['Fat', c.fat],
    ['Fiber', c.fiber],
    ['Weigh-in', c.weight],
    ['Trend', c.weightTrend],
    ['Best set', c.lift],
    ['Est. 1RM', c.oneRepMax],
    ['PR', c.pr],
    ['Goal', c.goal],
    ['Goal reached', c.goalReached],
  ];
  return (
    <Row gap={10}>
      {items.map(([name, color]) => (
        <View key={name} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 108 }}>
          <View style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: color, borderWidth: 1, borderColor: colors.border }} />
          <Text variant="caption">{name}</Text>
        </View>
      ))}
    </Row>
  );
}

function Markers() {
  const c = useChartColors();
  return (
    <Svg width={260} height={56}>
      <Line x1={0} x2={260} y1={28} y2={28} stroke={c.goal} strokeWidth={1.5} strokeDasharray="5 4" />
      <PrMarker x={30} y={28} c={c} />
      <Line x1={110} x2={110} y1={4} y2={52} stroke={c.axisText} strokeWidth={1.5} strokeDasharray="4 3" />
      <PrMarker x={190} y={28} c={c} size={4.5} />
    </Svg>
  );
}

/** Chart kit building blocks: colors, axes, goal line, markers, tooltip, range selector, sparkline, skeleton and empty state. */
export function ChartStyles() {
  const [range, setRange] = useState<RangeKey>('3M');
  return (
    <View style={{ gap: 20 }}>
      <Demo label="Series colors (light and dark tuned)">
        <SeriesColors />
      </Demo>
      <Demo label="Axes, gridlines, bars and goal line">
        <Card elevation="none">
          <CalorieBars days={FEW} goal={NUTRITION_GOALS.calories} height={190} />
          <Text variant="caption" color="textSubtle" style={{ marginTop: 8 }}>
            Y labels sit left of faint gridlines, dates are thinned so none overlap, and the goal label moves to whichever corner is clear of the data.
          </Text>
        </Card>
      </Demo>
      <Demo label="Markers: goal line, PR ring, reset divider, small PR ring for dense data">
        <Markers />
      </Demo>
      <Demo label="Tooltip (hover on web, touch on phone)">
        <TooltipBubble
          data={{
            title: 'Sat, Dec 12, 2026',
            rows: [
              { color: '#7BA0F5', label: 'Weighed', value: '172.2 lb' },
              { color: '#B3C9FF', label: 'Trend', value: '173.1 lb' },
            ],
          }}
        />
      </Demo>
      <Demo label="Range selector (1W, 1M, 3M, 1Y, All)">
        <RangeSelector value={range} onChange={setRange} testID="showcase-chart-range" />
      </Demo>
      <Demo label="Sparkline (Home weight widget)">
        <Card elevation="none" style={{ gap: 6 }}>
          <Text variant="numeric">{weighIns('some').slice(-1)[0].lb.toFixed(1)} lb</Text>
          <Sparkline values={weighIns('some').map((w) => w.lb)} goal={168} />
        </Card>
      </Demo>
      <Demo label="Chart skeleton (bars and line)">
        <ChartSkeleton kind="bars" height={140} />
        <ChartSkeleton kind="line" height={140} />
      </Demo>
      <Demo label="Chart empty state">
        <Card elevation="none">
          <ChartEmpty height={160} title="Log 2 weigh-ins to see a chart" message="Your weight and trend show up here after your second weigh-in." actionLabel="Log a weigh-in" />
        </Card>
      </Demo>
    </View>
  );
}
