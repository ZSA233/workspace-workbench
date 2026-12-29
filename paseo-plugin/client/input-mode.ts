import { Platform } from 'react-native';

/** A narrow desktop panel still has a precise pointer and a physical keyboard. */
export function touchInput() {
  return Platform.OS !== 'web' || Boolean((globalThis as any).matchMedia?.('(pointer: coarse)').matches);
}
