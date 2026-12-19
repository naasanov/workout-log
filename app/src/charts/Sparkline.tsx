import { useState } from 'react';
import { View } from 'react-native';
import Svg, { Circle, Line } from 'react-native-svg';
import { scaleLinear } from 'd3-scale';
import { useChartColors } from './colors';
import { LinePath } from './parts';

type Props = {
  values: number[];
  height?: number;
  color?: string;
  /** Dashed reference line, drawn only when it falls inside the data range padded by 25%. */
  goal?: number;
  testID?: string;
};

/** Tiny axis-free trend line with a dot on the latest value, for Home widgets. */
export function Sparkline({ values, height = 36, color, goal, testID }: Props) {
  const c = useChartColors();
  const [w, setW] = useState(0);
  const stroke = color ?? c.weightTrend;
  const pad = 5;
  let body = null;
  if (w > 0 && values.length >= 2) {
    const lo = Math.min(...values);
    const hi = Math.max(...values);
    const slack = (hi - lo || 1) * 0.25;
    const y = scaleLinear().domain([lo - slack, hi + slack]).range([height - pad, pad]);
    const x = scaleLinear().domain([0, values.length - 1]).range([pad, w - pad]);
    const pts = values.map((v, i) => [x(i), y(v)] as [number, number]);
    const last = pts[pts.length - 1];
    body = (
      <Svg width={w} height={height}>
        {goal != null && goal >= lo - slack && goal <= hi + slack ? <Line x1={pad} x2={w - pad} y1={y(goal)} y2={y(goal)} stroke={c.goal} strokeWidth={1} strokeDasharray="3 3" /> : null}
        <LinePath points={pts} color={stroke} width={2} />
        <Circle cx={last[0]} cy={last[1]} r={3.5} fill={stroke} stroke={c.surface} strokeWidth={1.5} />
      </Svg>
    );
  }
  return (
    <View testID={testID} accessibilityRole="image" accessibilityLabel={`Trend of ${values.length} values`} onLayout={(e) => setW(Math.round(e.nativeEvent.layout.width))} style={{ height, width: '100%' }}>
      {body}
    </View>
  );
}
