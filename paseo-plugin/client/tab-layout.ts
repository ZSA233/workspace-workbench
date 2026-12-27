// Compute one decision for the row. Text is measured by the host, including
// its font, locale and accessibility scaling. Keep horizontal scrolling as
// the last resort when even the text-only layout does not fit.
export const tabIconSize = 18;
export const tabIconGap = 5;

export function tabLayout(width: number, labels: readonly number[], compact: boolean, roomy: boolean, narrow: boolean) {
  const n = labels.length;
  const available = width - 2 * (compact ? 7 : 10) - 5;
  const maxPad = narrow ? 3 : compact ? 5 : roomy ? 20 : 11;
  const maxGap = compact ? 3 : roomy ? 18 : 8;
  const text = labels.reduce((total, size) => total + Math.ceil(size), 0);
  const icons = n * (tabIconSize + tabIconGap);
  const showIcons = n > 0 && labels.every(size => size > 0) &&
    available >= text + icons + n * 10 + (n - 1) * 3;
  const space = available - text - (showIcons ? icons : 0);
  const pad = Math.max(3, Math.min(maxPad, Math.floor((space - (n - 1) * 3) / (2 * n || 1))));
  const gap = Math.max(3, Math.min(maxGap, Math.floor((space - pad * n * 2) / Math.max(1, n - 1))));
  return { showIcons, pad, gap };
}
