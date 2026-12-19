import { useCallback, useState, type ReactNode } from 'react';
import { Platform, View, type LayoutChangeEvent } from 'react-native';
import Svg from 'react-native-svg';
import { Text } from '@/components';
import { useTheme } from '@/theme';
import { clamp, textWidth } from './format';

export type TooltipRow = { color: string; label: string; value: string };
export type TooltipData = { x: number; y: number; title: string; rows: TooltipRow[] };

type Props = {
  height: number;
  /** Accessible summary, also read by tests. */
  label: string;
  testID?: string;
  /** Draws the SVG content for the measured width; `active` is the picked index, if any. */
  render: (width: number, active: number | null) => ReactNode;
  /** Maps an x position inside the chart to a data index. */
  pick: (x: number, width: number) => number | null;
  /** Tooltip content and anchor for a picked index. */
  tip: (index: number, width: number) => TooltipData | null;
};

/**
 * Measures its width, draws SVG, and turns hover (web pointer) or touch into a picked index
 * with a floating tooltip. Vertical scrolling stays with the page.
 */
export function ChartCanvas({ height, label, testID, render, pick, tip }: Props) {
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | null>(null);

  const onLayout = useCallback((e: LayoutChangeEvent) => setWidth(Math.round(e.nativeEvent.layout.width)), []);
  const update = useCallback((x: number) => setActive(pick(x, width)), [pick, width]);

  const handlers: Record<string, unknown> =
    Platform.OS === 'web'
      ? {
          onPointerDown: (e: any) => update(e.clientX - e.currentTarget.getBoundingClientRect().left),
          onPointerMove: (e: any) => update(e.clientX - e.currentTarget.getBoundingClientRect().left),
          onPointerLeave: (e: any) => {
            if (e.pointerType === 'mouse') setActive(null);
          },
        }
      : {
          onStartShouldSetResponder: () => true,
          onResponderGrant: (e: any) => update(e.nativeEvent.locationX),
          onResponderMove: (e: any) => update(e.nativeEvent.locationX),
          onResponderTerminationRequest: () => true,
        };

  const data = active != null && width > 0 ? tip(active, width) : null;
  const tipW = data ? Math.max(textWidth(data.title, 13), ...data.rows.map((r) => textWidth(`${r.label} ${r.value}`, 13) + 16)) + 20 : 0;
  const tipH = data ? 28 + data.rows.length * 18 : 0;
  const tipLeft = data ? clamp(data.x - tipW / 2, 0, Math.max(0, width - tipW)) : 0;
  const above = data ? data.y - tipH - 10 >= 0 : true;
  const tipTop = data ? (above ? data.y - tipH - 10 : Math.min(data.y + 14, height - tipH)) : 0;

  return (
    <View testID={testID} accessibilityRole="image" accessibilityLabel={label} onLayout={onLayout} style={{ height, width: '100%' }}>
      {width > 0 ? (
        <>
          <View pointerEvents="none" style={{ position: 'absolute', left: 0, top: 0, width, height }}>
            <Svg width={width} height={height}>
              {render(width, active)}
            </Svg>
          </View>
          <View
            testID={testID ? `${testID}-hit` : undefined}
            {...(handlers as object)}
            style={[{ position: 'absolute', left: 0, top: 0, width, height }, Platform.OS === 'web' ? ({ touchAction: 'pan-y', cursor: 'crosshair' } as object) : null]}
          />
          {data ? (
            <TooltipBubble data={data} left={tipLeft} top={tipTop} width={tipW} />
          ) : null}
        </>
      ) : null}
    </View>
  );
}

/** The dark floating readout: a title and one colored row per series. Positioned by the caller. */
export function TooltipBubble({ data, left, top, width }: { data: Pick<TooltipData, 'title' | 'rows'>; left?: number; top?: number; width?: number }) {
  const { colors, radii, elevation } = useTheme();
  const w = width ?? Math.max(textWidth(data.title, 13), ...data.rows.map((r) => textWidth(`${r.label} ${r.value}`, 13) + 16)) + 20;
  return (
    <View
      testID="chart-tooltip"
      pointerEvents="none"
      style={[
        { position: left == null ? 'relative' : 'absolute', left, top, width: w, paddingHorizontal: 10, paddingVertical: 6, borderRadius: radii.sm, backgroundColor: colors.inverseSurface },
        elevation('medium'),
      ]}
    >
      <Text variant="caption" style={{ color: colors.inverseText, fontWeight: '600' }} numberOfLines={1}>
        {data.title}
      </Text>
      {data.rows.map((r) => (
        <View key={r.label} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: r.color, borderWidth: 1, borderColor: colors.inverseText }} />
          <Text variant="caption" style={{ color: colors.inverseText }} numberOfLines={1}>
            {r.label} {r.value}
          </Text>
        </View>
      ))}
    </View>
  );
}
