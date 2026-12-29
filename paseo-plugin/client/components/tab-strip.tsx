import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { Platform, Pressable, type ScrollView as NativeScrollView, type StyleProp, type ViewStyle } from 'react-native';
import { ScrollView } from '../native-components';
import { focusIndex, revealTab } from '../navigation-keys';

type Tab = {
  id: string;
  testID?: string;
  label: string;
  active: boolean;
  onPress(): void;
  content: ReactNode;
};

type Props = {
  label: string;
  testID?: string;
  items: Tab[];
  style: StyleProp<ViewStyle>;
  contentStyle: StyleProp<ViewStyle>;
  itemStyle(active: boolean, highlighted: boolean, focused: boolean): StyleProp<ViewStyle>;
};

// Use manual activation. Moving through the row must not fetch data for
// intermediate pages or close an open workspace picker.
function navigate(event: any) {
  const tab = event.currentTarget;
  const tabs = tab.closest('[role="tablist"]')?.querySelectorAll('[role="tab"]');
  if (!tabs) return;
  const next = focusIndex(event, Array.prototype.indexOf.call(tabs, tab), tabs.length, 'horizontal');
  if (next === undefined) return;
  event.preventDefault();
  event.stopPropagation();
  tabs[next].focus();
}

export function TabStrip({ label, testID, items, style, contentStyle, itemStyle }: Props) {
  const scroll = useRef<NativeScrollView>(null);
  const offset = useRef(0);
  const viewport = useRef(0);
  const positions = useRef(new Map<string, { x: number; width: number }>());
  const current = items.find(item => item.active)?.id ?? items[0]?.id;
  function reveal() {
    const frame = positions.current.get(current);
    if (!frame) return;
    const x = revealTab(offset.current, viewport.current, frame.x, frame.width);
    if (x !== offset.current) {
      offset.current = x;
      scroll.current?.scrollTo({ x, animated: false });
    }
  }
  useLayoutEffect(reveal, [current]);
  return (
    <ScrollView
      ref={scroll}
      horizontal
      accessibilityRole="tablist"
      accessibilityLabel={label}
      testID={testID}
      showsHorizontalScrollIndicator={false}
      style={style}
      contentContainerStyle={contentStyle}
      onLayout={event => { viewport.current = event.nativeEvent.layout.width; reveal(); }}
      onScroll={event => { offset.current = event.nativeEvent.contentOffset.x; }}
      scrollEventThrottle={16}
    >
      {items.map(({ id, label, active, testID, content, onPress }) => (
        <Pressable
          key={id}
          testID={testID}
          accessibilityRole="tab"
          accessibilityLabel={label}
          accessibilityState={{ selected: active }}
          aria-selected={active}
          {...(Platform.OS === 'web' ? { tabIndex: id === current ? 0 as const : -1 as const, onKeyDownCapture: navigate } : {})}
          onLayout={event => {
            positions.current.set(id, event.nativeEvent.layout);
            if (id === current) reveal();
          }}
          onPress={onPress}
          style={({ hovered, pressed, focused }: any) => itemStyle(active, hovered || pressed, focused)}
        >
          {content}
        </Pressable>
      ))}
    </ScrollView>
  );
}
