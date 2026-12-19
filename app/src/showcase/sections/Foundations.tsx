import { View } from 'react-native';
import { toDisplayWeight } from '@shared/pure';
import { Text } from '@/components';
import { spacing, radii, useTheme, type ElevationLevel, type Palette, type TextVariant } from '@/theme';
import { Demo, Row } from '../ui';

const SWATCHES: (keyof Palette)[] = ['background', 'surface', 'surfaceMuted', 'border', 'text', 'textMuted', 'textSubtle', 'primary', 'primaryContainer', 'success', 'successContainer', 'warning', 'warningContainer', 'danger', 'dangerContainer'];
const VARIANTS: TextVariant[] = ['display', 'title', 'heading', 'body', 'bodyStrong', 'label', 'caption', 'overline', 'numeric'];
const LEVELS: ElevationLevel[] = ['none', 'low', 'medium', 'high'];

export function Foundations() {
  const { colors, elevation } = useTheme();
  return (
    <View style={{ gap: 24 }}>
      <Demo label="Colors">
        <Row gap={8}>
          {SWATCHES.map((name) => (
            <View key={name} testID={`swatch-${name}`} style={{ width: 96, gap: 4 }}>
              <View style={{ height: 40, borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors[name] }} />
              <Text variant="caption" color="textMuted" numberOfLines={1}>
                {name}
              </Text>
            </View>
          ))}
        </Row>
      </Demo>
      <Demo label="Type scale">
        {VARIANTS.map((v) => (
          <Text key={v} variant={v}>
            {v} {v === 'numeric' ? '1,240' : 'Peak 185 lb'}
          </Text>
        ))}
      </Demo>
      <Demo label="Spacing and radii">
        <Row gap={8}>
          {Object.entries(spacing).map(([name, value]) => (
            <View key={name} style={{ alignItems: 'center', gap: 4 }}>
              <View style={{ width: value, height: value, backgroundColor: colors.primary }} />
              <Text variant="caption" color="textMuted">
                {name} {value}
              </Text>
            </View>
          ))}
        </Row>
        <Row gap={8}>
          {Object.entries(radii).map(([name, value]) => (
            <View key={name} style={{ alignItems: 'center', gap: 4 }}>
              <View style={{ width: 56, height: 56, borderRadius: value, backgroundColor: colors.primaryContainer, borderWidth: 1, borderColor: colors.primary }} />
              <Text variant="caption" color="textMuted">
                {name}
              </Text>
            </View>
          ))}
        </Row>
      </Demo>
      <Demo label="Elevation">
        <Row gap={16}>
          {LEVELS.map((level) => (
            <View key={level} style={[{ width: 88, height: 64, borderRadius: 12, backgroundColor: colors.surfaceRaised, alignItems: 'center', justifyContent: 'center' }, elevation(level)]}>
              <Text variant="caption">{level}</Text>
            </View>
          ))}
        </Row>
      </Demo>
      <Demo label="Shared code (shared/pure)">
        <Text testID="shared-pure-demo">185 lb is {toDisplayWeight(185, 'kg')} kg</Text>
      </Demo>
    </View>
  );
}
