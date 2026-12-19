import { line as d3line, area as d3area, curveMonotoneX } from 'd3-shape';
import { Platform } from 'react-native';
import { Circle, G, Line, Path, Rect, Text as RawSvgText, type TextProps as SvgTextProps } from 'react-native-svg';
import { textWidth, type XTick } from './format';
import type { ChartColors } from './colors';

export const AXIS_FONT = 11;

const FONT = Platform.OS === 'web' ? 'system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif' : undefined;

/** SVG text in the app's system font (SVG text does not inherit it on web). */
export function SvgText(props: SvgTextProps) {
  return <RawSvgText fontFamily={FONT} {...props} />;
}

type Box = { x0: number; x1: number; y0: number; y1: number };

export function YGrid({ ticks, y, x0, x1, c, format }: { ticks: number[]; y: (v: number) => number; x0: number; x1: number; c: ChartColors; format: (v: number) => string }) {
  return (
    <G>
      {ticks.map((t) => (
        <G key={t}>
          <Line x1={x0} x2={x1} y1={y(t)} y2={y(t)} stroke={c.grid} strokeWidth={1} />
          <SvgText x={x0 - 6} y={y(t) + 4} fontSize={AXIS_FONT} fill={c.axisText} textAnchor="end">
            {format(t)}
          </SvgText>
        </G>
      ))}
    </G>
  );
}

/** Right-hand axis labels for a second series; no gridlines of its own. */
export function YLabelsRight({ ticks, y, x, c, color, format }: { ticks: number[]; y: (v: number) => number; x: number; c: ChartColors; color?: string; format: (v: number) => string }) {
  return (
    <G>
      {ticks.map((t) => (
        <SvgText key={t} x={x + 6} y={y(t) + 4} fontSize={AXIS_FONT} fill={color ?? c.axisText} textAnchor="start">
          {format(t)}
        </SvgText>
      ))}
    </G>
  );
}

/** Tick labels along the bottom; labels near an edge are anchored inward so none are clipped. */
export function XLabels({ ticks, y, width, c }: { ticks: XTick[]; y: number; width: number; c: ChartColors }) {
  return (
    <G>
      {ticks.map((t, i) => {
        const w = textWidth(t.label);
        const anchor = t.x - w / 2 < 0 ? 'start' : t.x + w / 2 > width ? 'end' : 'middle';
        const x = anchor === 'start' ? Math.max(t.x - 2, 0) : anchor === 'end' ? Math.min(t.x + 2, width) : t.x;
        return (
          <SvgText key={`${t.label}-${i}`} x={x} y={y} fontSize={AXIS_FONT} fill={c.axisText} textAnchor={anchor}>
            {t.label}
          </SvgText>
        );
      })}
    </G>
  );
}

type Occupied = Box[];

/** Picks a corner of the goal line for its label that avoids the data, falling back to the top margin. */
export function placeGoalLabel(o: { y: number; x0: number; x1: number; top: number; bottom: number; w: number; h: number; occupied: Occupied }): { x: number; y: number } {
  const { y, x0, x1, top, bottom, w, h, occupied } = o;
  const candidates = [
    { x: x1 - w, y: y - h - 2 },
    { x: x0, y: y - h - 2 },
    { x: x1 - w, y: y + 2 },
    { x: x0, y: y + 2 },
  ];
  for (const c of candidates) {
    if (c.y < top - 2 || c.y + h > bottom) continue;
    const hit = occupied.some((b) => b.x1 > c.x - 3 && b.x0 < c.x + w + 3 && b.y1 > c.y - 2 && b.y0 < c.y + h + 2);
    if (!hit) return c;
  }
  return { x: x1 - w, y: top - h - 3 };
}

/** Dashed horizontal reference line with a pill label placed clear of the data. */
export function GoalLine({ y, x0, x1, top, bottom, label, color, c, occupied = [] }: { y: number; x0: number; x1: number; top: number; bottom: number; label: string; color: string; c: ChartColors; occupied?: Occupied }) {
  const w = textWidth(label, AXIS_FONT) + 12;
  const h = 16;
  const pos = placeGoalLabel({ y, x0, x1, top, bottom, w, h, occupied });
  return (
    <G>
      <Line x1={x0} x2={x1} y1={y} y2={y} stroke={color} strokeWidth={1.5} strokeDasharray="5 4" />
      <Rect x={pos.x} y={pos.y} width={w} height={h} rx={8} fill={c.surface} stroke={color} strokeWidth={1} />
      <SvgText x={pos.x + w / 2} y={pos.y + 11.5} fontSize={AXIS_FONT} fontWeight="600" fill={color} textAnchor="middle">
        {label}
      </SvgText>
    </G>
  );
}

export function linePath(points: [number, number][]): string {
  return d3line<[number, number]>().x((p) => p[0]).y((p) => p[1]).curve(curveMonotoneX)(points) ?? '';
}

export function areaPath(points: [number, number][], baseline: number): string {
  return d3area<[number, number]>().x((p) => p[0]).y0(baseline).y1((p) => p[1]).curve(curveMonotoneX)(points) ?? '';
}

export function LinePath({ points, color, width = 2, opacity = 1, dash }: { points: [number, number][]; color: string; width?: number; opacity?: number; dash?: string }) {
  if (points.length < 2) return null;
  return <Path d={linePath(points)} stroke={color} strokeWidth={width} fill="none" strokeLinecap="round" strokeLinejoin="round" opacity={opacity} strokeDasharray={dash} />;
}

export function AreaPath({ points, baseline, color, opacity = 0.14 }: { points: [number, number][]; baseline: number; color: string; opacity?: number }) {
  if (points.length < 2) return null;
  return <Path d={areaPath(points, baseline)} fill={color} opacity={opacity} />;
}

/** Vertical cursor line plus a ring on each active point. */
export function Crosshair({ x, y0, y1, c }: { x: number; y0: number; y1: number; c: ChartColors }) {
  return <Line x1={x} x2={x} y1={y0} y2={y1} stroke={c.axisText} strokeWidth={1} strokeDasharray="3 3" />;
}

export function ActiveDot({ x, y, color, c }: { x: number; y: number; color: string; c: ChartColors }) {
  return <Circle cx={x} cy={y} r={5.5} fill={color} stroke={c.surface} strokeWidth={2} />;
}

/** A star-less PR marker: ring with a filled center, readable at small sizes. */
export function PrMarker({ x, y, c, size = 7 }: { x: number; y: number; c: ChartColors; size?: number }) {
  return (
    <G>
      <Circle cx={x} cy={y} r={size} fill={c.surface} stroke={c.pr} strokeWidth={size > 5 ? 2 : 1.5} />
      <Circle cx={x} cy={y} r={size * 0.42} fill={c.pr} />
    </G>
  );
}
