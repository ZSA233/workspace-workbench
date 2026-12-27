import { Platform, Pressable, Text, View } from 'react-native';
import { ScrollView } from '../native-components';
import { workbenchTones } from '../theme';

type Props<T extends string> = {
  label: string;
  testID?: string;
  idPrefix?: string;
  colors: { accent: string; border: string; foreground: string; foregroundMuted: string; surface0: string };
  items: readonly (readonly [T, string])[];
  value: T;
  onChange(value: T): void;
};

/** Secondary destinations share one treatment, below the primary tab underline. */
export function SectionTabs<T extends string>({ label, colors, items, value, onChange, testID, idPrefix }: Props<T>) {
  const touch = Platform.OS !== 'web' || Boolean((globalThis as any).matchMedia?.('(pointer: coarse)').matches);
  const tones = workbenchTones(colors);
  return (
    <View
      accessibilityRole="tablist"
      accessibilityLabel={label}
      testID={testID}
      style={{ borderBottomWidth: 1, borderBottomColor: colors.border }}
    >
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={{ flexGrow: 0 }}
        contentContainerStyle={{ paddingHorizontal: 12, alignItems: 'center', gap: 8 }}
      >
        {items.map(([key, title]) => {
          const selected = value === key;
          return (
            <Pressable
              key={key}
              testID={idPrefix ? idPrefix + key : undefined}
              accessibilityRole="tab"
              accessibilityLabel={title}
              accessibilityState={{ selected }}
              aria-selected={selected}
              onPress={() => onChange(key)}
              style={({ hovered, pressed }: any) => ({
                borderBottomColor: selected ? tones.blue : 'transparent',
                borderBottomWidth: 2,
                paddingHorizontal: 9,
                minHeight: touch ? 44 : 37,
                justifyContent: 'center',
                backgroundColor: hovered || pressed ? tones.hover : 'transparent',
              })}
            >
              <Text
                numberOfLines={1}
                style={{
                  fontSize: 13,
                  lineHeight: 18,
                  fontWeight: selected ? '600' : '500',
                  color: selected ? colors.foreground : colors.foregroundMuted,
                }}
              >
                {title}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}
