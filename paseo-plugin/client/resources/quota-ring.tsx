import { Platform, View } from 'react-native';
import { Circle, Svg } from '../graph/svg-web';
import { surfaceLuminance, workbenchTones } from '../theme';
import type { ResourceTheme } from './ui';

export function usageColors(theme: ResourceTheme) {
  const dark = (surfaceLuminance(theme.colors.surface0) ?? 0) < 0.35;
  return { input: theme.colors.accent, output: dark ? '#b8a0f5' : '#8760ca', remaining: dark ? '#7ce5b4' : '#12835d' };
}
export function QuotaRing({ theme, value, size = 36, overview = false }: { theme: ResourceTheme; value: number; size?: number; overview?: boolean }) {
  const c = theme.colors,
    tint = (overview ? value <= 0 : value < 10) ? c.statusDanger :
      value < 25 ? (overview ? workbenchTones(c).warn : c.statusWarning) : usageColors(theme).remaining;
  const fraction = Math.max(0, Math.min(100, value)) / 100;
  if (Platform.OS !== 'web')
    return (
      <View style={{ width: size, height: 5, borderRadius: 3, backgroundColor: c.surface2 }}>
        <View style={{ height: 5, borderRadius: 3, width: `${fraction * 100}%`, backgroundColor: tint }} />
      </View>
    );
  const length = 2 * Math.PI * 17;
  return (
    <Svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true">
      <Circle cx={20} cy={20} r={17} fill="none" stroke={overview ? workbenchTones(c).track : c.surface2} strokeWidth="5" />
      {fraction > 0 && (
        <Circle
          cx={20}
          cy={20}
          r={17}
          fill="none"
          stroke={tint}
          strokeWidth="5"
          strokeLinecap="round"
          strokeDasharray={`${length * fraction} ${length}`}
          transform="rotate(-90 20 20)"
        />
      )}
    </Svg>
  );
}
