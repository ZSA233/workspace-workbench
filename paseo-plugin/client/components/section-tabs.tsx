import { Platform, Text } from 'react-native';
import { workbenchTones } from '../theme';
import { TabStrip } from './tab-strip';

type Props<T extends string> = {
  label: string;
  testID?: string;
  idPrefix?: string;
  colors: { accent: string; border: string; foreground: string; foregroundMuted: string; surface0: string };
  items: readonly (readonly [T, string])[];
  value: T;
  onChange(value: T): void;
};

/** Reserve the underline for top-level navigation. */
export function SectionTabs<T extends string>({ label, colors, items, value, onChange, testID, idPrefix }: Props<T>) {
  const touch = Platform.OS !== 'web' || Boolean((globalThis as any).matchMedia?.('(pointer: coarse)').matches);
  const tones = workbenchTones(colors);
  return (
    <TabStrip
      label={label}
      testID={testID}
      style={{ flexGrow: 0, flexShrink: 0, borderBottomWidth: 1, borderBottomColor: colors.border }}
      contentStyle={{ paddingHorizontal: 12, paddingVertical: touch ? 3 : 6, alignItems: 'center', gap: 4 }}
      itemStyle={(active, highlighted, focused) => ({
        paddingHorizontal: 10,
        minHeight: touch ? 44 : 29,
        justifyContent: 'center',
        borderRadius: 6,
        backgroundColor: active ? tones.selected : highlighted || focused ? tones.hover : 'transparent',
      })}
      items={items.map(([key, title]) => ({
        id: key,
        testID: idPrefix ? idPrefix + key : undefined,
        label: title,
        active: value === key,
        onPress: () => onChange(key),
        content: (
          <Text numberOfLines={1} style={{
            fontSize: 13, lineHeight: 18, fontWeight: value === key ? '600' : '500',
            color: value === key ? tones.blue : colors.foregroundMuted,
          }}>
            {title}
          </Text>
        ),
      }))}
    />
  );
}
