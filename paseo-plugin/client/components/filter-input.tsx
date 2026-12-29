import { useRef, useState } from 'react';
import { Platform, Pressable, View, type TextInput as Input } from 'react-native';
import { touchInput } from '../input-mode';
import { Icon, TextInput } from '../native-components';
import { workbenchTones } from '../theme';

type Props = {
  colors: { accent: string; border: string; foreground: string; foregroundMuted: string; surface0: string; surface1: string };
  testID?: string;
  label: string;
  placeholder: string;
  clearLabel: string;
  value: string;
  onChange(value: string): void;
  focusOnOpen?: boolean;
  onSubmit?(): void;
  height?: number;
};

export function FilterInput({
  colors,
  testID,
  label,
  placeholder,
  clearLabel,
  value,
  onChange,
  focusOnOpen,
  onSubmit,
  height,
}: Props) {
  const input = useRef<Input>(null);
  const [focused, setFocused] = useState(false);
  const touch = touchInput(),
    tones = workbenchTones(colors);
  const clear = () => {
    onChange('');
    input.current?.focus();
  };
  return (
    <View
      style={{
        flex: 1,
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingLeft: 8,
        minHeight: height ?? (touch ? 44 : 32),
        borderWidth: 1,
        borderRadius: 6,
        borderColor: focused ? tones.blue : tones.line,
        backgroundColor: colors.surface0,
      }}
    >
      <Icon name="Search" size={14} color={colors.foregroundMuted} />
      <TextInput
        ref={input}
        testID={testID}
        autoCapitalize="none"
        autoCorrect={false}
        autoFocus={focusOnOpen && !touch}
        accessibilityLabel={label}
        placeholder={placeholder}
        value={value}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChangeText={onChange}
        returnKeyType="search"
        onSubmitEditing={onSubmit}
        {...(Platform.OS === 'web'
          ? {
              onKeyDownCapture: (event: any) => {
                if (event.key !== 'Escape' || !value || event.nativeEvent?.isComposing) return;
                event.preventDefault();
                event.stopPropagation();
                clear();
              },
            }
          : {})}
        style={{
          flex: 1,
          minWidth: 0,
          alignSelf: 'stretch',
          paddingVertical: 0,
          paddingLeft: 0,
          paddingRight: value ? (touch ? 42 : 30) : 6,
          color: colors.foreground,
          fontSize: 12,
          // The full field already draws the focus ring, including the magnifier and clear affordance.
          ...(Platform.OS === 'web' ? { outlineColor: 'transparent', outlineWidth: 0 } : {}),
        }}
      />
      {value ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={clearLabel}
          {...(Platform.OS === 'web' ? { title: clearLabel } : {})}
          onPress={clear}
          style={({ hovered, pressed }: any) => ({
            position: 'absolute',
            top: 0,
            bottom: 0,
            right: 0,
            width: touch ? 42 : 30,
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: 5,
            backgroundColor: hovered || pressed ? tones.hover : 'transparent',
          })}
        >
          <Icon name="X" size={15} color={colors.foregroundMuted} />
        </Pressable>
      ) : null}
    </View>
  );
}
