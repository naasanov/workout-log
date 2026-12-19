import { Pressable, TextInput, View } from 'react-native';
import { Icon, IconButton, Text, type IconName } from '@/components';
import { useTheme } from '@/theme';

/** Two or three option switch used across the mockup; options keep a 44px tap height. */
export function Segmented<T extends string>({ options, value, onChange, testID }: { options: { value: T; label: string }[]; value: T; onChange: (v: T) => void; testID?: string }) {
  const { colors, radii } = useTheme();
  return (
    <View testID={testID} accessibilityRole="tablist" style={{ flexDirection: 'row', padding: 3, gap: 2, borderRadius: radii.md, backgroundColor: colors.surfaceMuted }}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={o.value}
            testID={testID ? `${testID}-${o.value}` : undefined}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            onPress={() => onChange(o.value)}
            style={{ flex: 1, minHeight: 40, alignItems: 'center', justifyContent: 'center', borderRadius: radii.md - 3, backgroundColor: on ? colors.surface : 'transparent' }}
          >
            <Text variant="label" color={on ? 'text' : 'textMuted'} numberOfLines={1}>
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Search field with the photo and barcode buttons at its right end. */
export function SearchBar({ value, onChange, testID = 'qf-search' }: { value: string; onChange: (v: string) => void; testID?: string }) {
  const { colors, radii } = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 48, borderRadius: radii.md, borderWidth: 1, borderColor: colors.borderStrong, backgroundColor: colors.surface, paddingLeft: 12 }}>
      <Icon name="search" size={20} color="textMuted" />
      <TextInput
        testID={testID}
        accessibilityLabel="Search foods"
        value={value}
        onChangeText={onChange}
        placeholder="Search foods"
        placeholderTextColor={colors.textSubtle}
        style={{ flex: 1, minWidth: 0, height: 46, fontSize: 16, color: colors.text, paddingHorizontal: 8, outlineStyle: 'none' } as object}
      />
      {value ? <IconButton icon="close-circle" label="Clear search" color="textSubtle" onPress={() => onChange('')} testID={`${testID}-clear`} /> : <IconButton icon="camera-outline" label="Photo" color="textMuted" testID={`${testID}-photo`} />}
      <IconButton icon="barcode-outline" label="Scan barcode" color="textMuted" testID={`${testID}-barcode`} />
    </View>
  );
}

export function SectionLabel({ children, right }: { children: string; right?: React.ReactNode }) {
  return (
    <View style={{ minHeight: 32, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingTop: 8 }}>
      <Text variant="overline" color="textSubtle">
        {children}
      </Text>
      {right}
    </View>
  );
}

/** Slim entry-point button; the label may wrap to two lines on a 320px screen. */
export function SlimButton({ label, icon, testID }: { label: string; icon: IconName; testID?: string }) {
  const { colors, radii } = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => ({ flex: 1, minWidth: 0, minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 8, paddingVertical: 4, borderRadius: radii.md, borderWidth: 1, borderColor: colors.borderStrong, backgroundColor: pressed ? colors.surfaceMuted : colors.surface })}
    >
      <Icon name={icon} size={18} color="primary" />
      <Text variant="label" numberOfLines={2} style={{ flexShrink: 1, textAlign: 'center' }}>
        {label}
      </Text>
    </Pressable>
  );
}

export function TextButton({ label, onPress, testID }: { label: string; onPress?: () => void; testID?: string }) {
  return (
    <Pressable testID={testID} accessibilityRole="button" onPress={onPress} style={{ minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 }}>
      <Text variant="label" color="primary">
        {label}
      </Text>
    </Pressable>
  );
}
