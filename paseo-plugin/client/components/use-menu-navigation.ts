import { useLayoutEffect, useRef } from 'react';
import { BackHandler, Platform, type View } from 'react-native';
import { focusIndex } from '../navigation-keys';

export function useMenuNavigation(open: boolean, onClose: () => void, commands: boolean) {
  const close = useRef(onClose);
  close.current = onClose;
  const root = useRef<View>(null);
  useLayoutEffect(() => {
    if (!open) return;
    if (Platform.OS !== 'web') {
      const subscription = BackHandler?.addEventListener?.('hardwareBackPress', () => { close.current(); return true; });
      return () => subscription?.remove();
    }
    const el = root.current as any;
    const doc = el?.ownerDocument;
    if (!doc) return;
    const previous = doc.activeElement;
    const enabled = () => [...el.querySelectorAll('[role="button"]:not([aria-disabled="true"])')]
      .filter(item => item.tabIndex >= 0 && item.getClientRects().length);

    // Only the command list owns arrows. Storage and runtime popovers can
    // contain editable text, whose cursor and selection must stay native.
    if (commands) enabled()[0]?.focus({ preventScroll: true });
    const keydown = (event: any) => {
      if (event.defaultPrevented || event.isComposing) return;
      const inside = el.contains(doc.activeElement);
      if (!inside && doc.activeElement !== previous && doc.activeElement !== doc.body) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close.current();
        return;
      }
      if (!commands || !inside || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target?.tagName)) return;
      const items = enabled();
      const next = focusIndex(event, items.indexOf(doc.activeElement), items.length, 'vertical');
      if (next === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      items[next].focus();
    };
    doc.addEventListener('keydown', keydown, true);
    return () => {
      doc.removeEventListener('keydown', keydown, true);
      if (commands && previous?.isConnected && (el.contains(doc.activeElement) || doc.activeElement === doc.body)) {
        previous.focus?.({ preventScroll: true });
      }
    };
  }, [open, commands]);
  return root;
}
