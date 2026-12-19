import { View, type StyleProp, type ViewStyle } from 'react-native';
import { Card, Text } from '@/components';
import { useTheme } from '@/theme';

/** A labeled example inside a section. */
export function Demo({ label, children, style }: { label: string; children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[{ gap: 8 }, style]}>
      <Text variant="overline" color="textSubtle">
        {label}
      </Text>
      {children}
    </View>
  );
}

/** Wrapping row for small examples. */
export function Row({ children, gap = 12 }: { children: React.ReactNode; gap?: number }) {
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap }}>{children}</View>;
}

/** A phone-sized preview box; children position themselves absolutely inside it. */
export function PhoneFrame({ children, height = 520, testID }: { children: React.ReactNode; height?: number; testID?: string }) {
  const { colors, radii } = useTheme();
  return (
    <View testID={testID} style={{ width: '100%', maxWidth: 360, height, borderRadius: radii.xl, borderWidth: 1, borderColor: colors.borderStrong, overflow: 'hidden', backgroundColor: colors.background }}>
      {children}
    </View>
  );
}

/** Section body for features that land in a later task. */
export function ComingLater({ what, task }: { what: string; task: string }) {
  const { colors, radii } = useTheme();
  return (
    <Card elevation="none" style={{ borderStyle: 'dashed', borderColor: colors.borderStrong, borderRadius: radii.lg, backgroundColor: colors.surfaceMuted }}>
      <Text variant="bodyStrong">{what}</Text>
      <Text color="textMuted">Coming in a later task ({task}).</Text>
    </Card>
  );
}
