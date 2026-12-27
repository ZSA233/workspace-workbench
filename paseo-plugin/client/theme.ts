export type ObserverTheme = {
  colors: {
    surface0: string;
    accent: string;
  };
};

export function surfaceLuminance(surface: string): number | null {
  const match = /^#([0-9a-f]{6})$/i.exec(surface.trim());
  if (!match) return null;
  const channels = [0, 2, 4].map((offset) => Number.parseInt(match[1].slice(offset, offset + 2), 16) / 255);
  const linear = channels.map((channel) => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

/** Keep the selected/graph semantic distinct from clean/healthy green. */
export function observerAccent(theme: ObserverTheme): string {
  const luminance = surfaceLuminance(theme.colors.surface0);
  if (luminance === null) return theme.colors.accent;
  return luminance < 0.35 ? "#68bbff" : "#2069aa";
}

/** Keep small labels legible on both plain and blue-tinted rows. A pale
 * selected surface can have about 85% of the luminance of the base. */
export function panelTextTheme<T extends { colors: { surface0: string; foregroundMuted: string } }>(theme: T): T {
  const surface = surfaceLuminance(theme.colors.surface0);
  const muted = surfaceLuminance(theme.colors.foregroundMuted);
  if (surface === null || surface < 0.8 || muted === null || (surface * 0.85 + 0.05) / (muted + 0.05) >= 4.5)
    return theme;
  return { ...theme, colors: { ...theme.colors, foregroundMuted: '#5e626c' } };
}

/** Reserve blue for selection and neutral amounts, including on green-accent hosts. */
export function workbenchTones(colors: ObserverTheme['colors']) {
  const dark = (surfaceLuminance(colors.surface0) ?? 0) < 0.35;
  return {
    blue: observerAccent({ colors }),
    selected: dark ? 'rgba(102,187,255,0.15)' : 'rgba(35,118,189,0.09)',
    hover: dark ? 'rgba(219,234,254,0.055)' : 'rgba(30,64,110,0.045)',
    track: dark ? 'rgba(202,219,240,0.21)' : 'rgba(44,66,89,0.14)',
    line: dark ? 'rgba(212,226,241,0.13)' : 'rgba(36,56,81,0.13)',
    good: dark ? '#62d3a3' : '#12784f',
    bad: dark ? '#ff887f' : '#bc3933',
    warn: dark ? '#f6c667' : '#936007',
  };
}
