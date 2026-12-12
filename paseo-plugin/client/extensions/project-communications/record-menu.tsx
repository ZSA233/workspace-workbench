import { createElement, useEffect, useRef, useState, type ReactNode } from 'react';
import { Platform, View, useWindowDimensions } from 'react-native';
import { ComparisonPopover, type PopoverAnchor } from '../../components/comparison-popover';
import { Button, Label, useCommunicationsTheme } from './ui';

type Action = { label: string; icon: string; run(): void; disabled?: boolean };

// Scope web shortcuts to the header. The expanded body keeps its native
// text, image and file menus, and a right click never toggles a checkbox.
export function RecordMenu({
  title,
  actions,
  children,
}: {
  title: string;
  actions: Action[];
  children: (open: () => void) => ReactNode;
}) {
  const theme = useCommunicationsTheme();
  const window = useWindowDimensions();
  const header = useRef<View>(null);
  const menu = useRef<View>(null);
  const [anchor, setAnchor] = useState<PopoverAnchor>();
  const open = () => header.current?.measureInWindow((x, y, width, height) => setAnchor({ x, y, width, height }));
  const close = () => setAnchor(undefined);
  useEffect(() => {
    if (!anchor || Platform.OS !== 'web') return;
    const doc = (globalThis as any).document;
    const previous = doc?.activeElement;
    const buttons = () =>
      Array.from((menu.current as any)?.querySelectorAll('[role="button"],button') ?? []).filter(
        (node: any) => !node.disabled && node.getAttribute('aria-disabled') !== 'true',
      ) as any[];
    const frame = (globalThis as any).requestAnimationFrame(() => {
      if (!(menu.current as any)?.contains(doc.activeElement)) buttons()[0]?.focus();
    });
    const key = (event: any) => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Tab'].includes(event.key)) return;
      const items = buttons();
      if (!items.length) return;
      event.preventDefault();
      event.stopPropagation();
      const delta = event.key === 'ArrowUp' || event.shiftKey ? -1 : 1;
      const next = (items.indexOf(doc.activeElement) + delta + items.length) % items.length;
      items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : next].focus();
    };
    doc.addEventListener('keydown', key, true);
    return () => {
      doc.removeEventListener('keydown', key, true);
      (globalThis as any).cancelAnimationFrame(frame);
      previous?.focus?.({ preventScroll: true });
    };
  }, [anchor]);
  const row = <View ref={header}>{children(open)}</View>;
  return (
    <>
      {Platform.OS === 'web'
        ? createElement(
            'div',
            {
              onContextMenu: (e: any) => {
                e.preventDefault();
                e.stopPropagation();
                if (e.clientX || e.clientY) setAnchor({ x: e.clientX, y: e.clientY, width: 0, height: 0 });
                else open();
              },
              onKeyDownCapture: (e: any) => {
                if (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return;
                e.preventDefault();
                e.stopPropagation();
                open();
              },
            },
            row,
          )
        : row}
      {anchor ? (
        <ComparisonPopover
          theme={theme}
          anchor={anchor}
          title="更多操作"
          closeLabel="关闭更多操作"
          testID="topic-record-menu"
          onClose={close}
          hideHeader
          bounds={{ x: 0, width: window.width }}
          preferredWidth={232}
        >
          <View ref={menu} style={{ gap: 2 }}>
            <Label muted lines={2}>
              {title}
            </Label>
            {actions.map((action) => (
              <Button
                key={action.label}
                align="start"
                variant="ghost"
                icon={action.icon}
                disabled={action.disabled}
                onPress={() => {
                  close();
                  action.run();
                }}
              >
                {action.label}
              </Button>
            ))}
          </View>
        </ComparisonPopover>
      ) : null}
    </>
  );
}
