type Key = {
  key: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  defaultPrevented?: boolean;
};

/** Move keyboard focus without opening a page or starting an action. */
export function focusIndex(event: Key, current: number, count: number, axis: 'horizontal' | 'vertical') {
  if (!count || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
  const { key, shiftKey } = event;
  if (key === 'Tab' && axis === 'vertical') return (current + (shiftKey ? -1 : 1) + count) % count;
  if (shiftKey) return;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (key === (axis === 'horizontal' ? 'ArrowRight' : 'ArrowDown')) return (current + 1) % count;
  if (key === (axis === 'horizontal' ? 'ArrowLeft' : 'ArrowUp')) return current <= 0 ? count - 1 : current - 1;
}

export function revealTab(offset: number, viewport: number, x: number, width: number) {
  if (!viewport || !width) return offset;
  if (x < offset || width > viewport) return x;
  return Math.max(offset, x + width - viewport);
}
