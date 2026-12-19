import { View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { useTheme } from '@/theme';

/** Visual grip for reorderable lists only (never used on sheets or drawers). The list supplies the gesture. */
export function DragHandle({ testID, active }: { testID?: string; active?: boolean }) {
  const { colors } = useTheme();
  const fill = active ? colors.primary : colors.textSubtle;
  return (
    <View testID={testID} accessibilityLabel="Drag to reorder" accessibilityRole="adjustable" style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
      <Svg width={14} height={22} viewBox="0 0 14 22">
        {[3, 11, 19].map((y) => (
          <Circle key={`l${y}`} cx={3} cy={y} r={1.8} fill={fill} />
        ))}
        {[3, 11, 19].map((y) => (
          <Circle key={`r${y}`} cx={11} cy={y} r={1.8} fill={fill} />
        ))}
      </Svg>
    </View>
  );
}
