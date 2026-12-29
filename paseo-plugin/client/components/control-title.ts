import { Platform, type View } from 'react-native';

/** The web host filters title from React Native Pressable props. Attach a
 * browser tooltip to the rendered control without inserting a layout row. */
export function controlTitle(title: string, ref?: { current: View | null }) {
  if (Platform.OS !== 'web') return ref;
  return (node: View | null) => {
    if (ref) ref.current = node;
    const control = node as (View & { setAttribute?(name: string, value: string): void }) | null;
    control?.setAttribute?.('title', title);
  };
}
