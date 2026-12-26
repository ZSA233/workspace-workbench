import { Platform, Pressable, Text, View } from 'react-native';
import { ScrollView } from '../native-components';

type Props<T extends string> = {
  label: string;
  testID?: string;
  idPrefix?: string;
  colors: { accent: string; border: string; foregroundMuted: string; surface2: string };
  items: readonly (readonly [T, string])[];
  value: T;
  onChange(value: T): void;
};

/** Secondary destinations share one treatment, below the primary tab underline. */
export function SectionTabs<T extends string>({ label, colors, items, value, onChange, testID, idPrefix }: Props<T>) {
  const touch = Platform.OS !== 'web' || Boolean((globalThis as any).matchMedia?.('(pointer: coarse)').matches);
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
        contentContainerStyle={{ paddingHorizontal: 8, paddingVertical: touch ? 1 : 5, alignItems: 'center', gap: 4 }}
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
                borderRadius: 5,
                paddingHorizontal: 8,
                minHeight: touch ? 44 : 27,
                justifyContent: 'center',
                backgroundColor: selected || hovered || pressed ? colors.surface2 : 'transparent',
              })}
            >
              <Text
                numberOfLines={1}
                style={{
                  fontSize: 12,
                  lineHeight: 18,
                  fontWeight: selected ? '600' : '500',
                  color: selected ? colors.accent : colors.foregroundMuted,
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
