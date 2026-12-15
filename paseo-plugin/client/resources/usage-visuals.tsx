import { useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { Icon } from '../native-components';
import { Circle, Svg } from '../graph/svg-web';
import { surfaceLuminance } from '../theme';
import { compact, count, type Quota, type UsageRow } from '../../shared/usage';
import type { ResourceTheme } from './ui';

export function usageColors(theme: ResourceTheme) {
  const dark = (surfaceLuminance(theme.colors.surface0) ?? 0) < 0.35;
  return { input: theme.colors.accent, output: dark ? '#b8a0f5' : '#8760ca', remaining: dark ? '#7ce5b4' : '#12835d' };
}
export const row = { flexDirection: 'row', alignItems: 'center' } as const;
export const shortWindow = (q: Quota) => (q.key.endsWith(':weekly') ? '本周' : q.label);
export function quotaValue(q: Quota, now: number) {
  return q.remaining == null || (q.reset != null && q.reset <= now) ? '—' : Number(q.remaining.toFixed(2)) + q.unit;
}
export function QuotaRing({ theme, value, size = 36 }: { theme: ResourceTheme; value: number; size?: number }) {
  const c = theme.colors,
    tint = value < 10 ? c.statusDanger : value < 25 ? c.statusWarning : usageColors(theme).remaining;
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
      <Circle cx={20} cy={20} r={17} fill="none" stroke={c.surface2} strokeWidth="5" />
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
export function QuotaBand({
  theme,
  quotas,
  now,
  status,
  mobile,
  open,
  all,
}: {
  theme: ResourceTheme;
  quotas: Quota[];
  now: number;
  status: string;
  mobile: boolean;
  open: (key: string) => void;
  all: () => void;
}) {
  const c = theme.colors;
  const available = quotas.filter((q) => q.unit === '%' && quotaValue(q, now) !== '—');
  const first =
    available.find((q) => q.provider === 'codex' && q.key.endsWith(':weekly')) ||
    available.find((q) => q.provider === 'codex') ||
    available[0];
  const same = available.filter((q) => q.provider === first?.provider && q.account === first?.account);
  const multiple = available.some((q) => q.provider === first?.provider && q.account !== first?.account);
  const windows = multiple
    ? []
    : [...same]
        .sort(
          (a, b) =>
            Number(b.key.endsWith(':five_hour')) - Number(a.key.endsWith(':five_hour')) ||
            Number(b.key.endsWith(':weekly')) - Number(a.key.endsWith(':weekly')),
        )
        .slice(0, 2);
  const provider = first?.provider === 'codex' ? 'Codex' : first?.provider || '订阅额度';
  const empty =
    status === 'disabled' ? '未开启' : status === 'error' ? '暂不可用' : status === 'pending' ? '等待更新' : '查看额度';
  return (
    <View
      style={{
        ...row,
        borderWidth: 1,
        borderColor: c.border,
        borderRadius: 12,
        paddingHorizontal: mobile ? 12 : 20,
        minHeight: mobile ? 72 : 80,
        gap: mobile ? 8 : 22,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="全部额度"
        onPress={all}
        style={{
          ...row,
          gap: mobile ? 1 : 10,
          minHeight: 44,
          flexShrink: 1,
          flexDirection: mobile ? 'column' : 'row',
          justifyContent: 'center',
        }}
      >
        {!mobile && <Icon name="SquareTerminal" size={23} color={c.accent} />}
        <Text
          numberOfLines={1}
          style={{ fontSize: mobile ? 14 : 17, fontWeight: '600', color: c.foreground, flexShrink: 1 }}
        >
          {provider}
        </Text>
        {!mobile && first && <View style={{ height: 18, width: 1, backgroundColor: c.border, marginHorizontal: 8 }} />}
        {first && <Text style={{ fontSize: mobile ? 11 : 13, color: c.foregroundMuted }}>剩余</Text>}
      </Pressable>
      <View
        style={{
          ...row,
          flex: 1,
          justifyContent: mobile ? 'space-evenly' : 'flex-start',
          gap: mobile ? 4 : 48,
          paddingLeft: mobile ? 0 : 16,
        }}
      >
        {windows.length ? (
          windows.map((q) => (
            <Pressable
              key={q.key}
              accessibilityRole="button"
              accessibilityLabel={shortWindow(q) + '剩余 ' + quotaValue(q, now)}
              onPress={() => open(q.key)}
              style={{ ...row, gap: mobile ? 6 : 12, minHeight: 48, flexShrink: 1 }}
            >
              <QuotaRing value={q.remaining!} theme={theme} size={mobile ? 25 : 38} />
              <View style={{ gap: 2, flexShrink: 1 }}>
                <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12 }}>
                  {shortWindow(q)}
                </Text>
                <Text numberOfLines={1} style={{ fontSize: mobile ? 16 : 20, fontWeight: '600', color: c.foreground }}>
                  {quotaValue(q, now)}
                </Text>
              </View>
            </Pressable>
          ))
        ) : (
          <Pressable onPress={all} style={{ justifyContent: 'center', minHeight: 44 }}>
            <Text style={{ fontSize: 13, color: c.foregroundMuted }}>{multiple ? '选择账号' : empty}</Text>
          </Pressable>
        )}
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="查看全部额度"
        onPress={all}
        hitSlop={6}
        style={{ ...row, minHeight: 44, gap: 6 }}
      >
        {(status === 'error' || windows.some((q) => q.status === 'stale')) && (
          <Icon name="CircleAlert" color={c.statusWarning} size={16} />
        )}
        <Icon name="ChevronRight" color={c.foregroundMuted} size={18} />
      </Pressable>
    </View>
  );
}

export function ChartTools({
  interval,
  heat,
  onChange,
  onCalendar,
  theme,
}: {
  interval: string;
  heat: boolean;
  onChange: (v: 'hour' | 'day' | 'month') => void;
  onCalendar: () => void;
  theme: ResourceTheme;
}) {
  const c = theme.colors;
  return (
    <View style={{ ...row, gap: 8 }}>
      <View style={{ ...row, padding: 3, borderWidth: 1, borderColor: c.border, borderRadius: 8 }}>
        {(['hour', 'day', 'month'] as const).map((v, i) => {
          const selected = !heat && interval === v;
          return (
            <Pressable
              key={v}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              accessibilityLabel={['按小时', '按天', '按月'][i]}
              hitSlop={{ top: 7, bottom: 7 }}
              onPress={() => onChange(v)}
              style={{
                justifyContent: 'center',
                alignItems: 'center',
                borderRadius: 5,
                minWidth: 43,
                height: 28,
                backgroundColor: selected ? c.surface2 : undefined,
              }}
            >
              <Text
                style={{
                  color: selected ? c.foreground : c.foregroundMuted,
                  fontWeight: selected ? '600' : '400',
                  fontSize: 13,
                }}
              >
                {['小时', '日', '月'][i]}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="月度热力图"
        accessibilityState={{ selected: heat }}
        onPress={onCalendar}
        hitSlop={4}
        style={{
          ...row,
          justifyContent: 'center',
          borderWidth: 1,
          borderRadius: 8,
          borderColor: heat ? c.accent : c.border,
          backgroundColor: heat ? c.surface2 : undefined,
          width: 36,
          height: 36,
        }}
      >
        <Icon name="CalendarDays" size={17} color={heat ? c.accent : c.foregroundMuted} />
      </Pressable>
    </View>
  );
}

function tick(n: number) {
  return n >= 1e8
    ? +(n / 1e8).toFixed(2) + '亿'
    : n >= 1e6
      ? +(n / 1e6).toFixed(2) + 'M'
      : n >= 1e3
        ? +(n / 1e3).toFixed(1) + 'K'
        : String(n);
}
function dateLabel(label: string) {
  if (label.length > 10) return label.slice(11, 16);
  return label.length === 7 ? label.slice(2).replace('-', '/') : label.slice(5).replace('-', '/');
}
export function Trend({
  rows,
  peak,
  onPress,
  theme,
  mobile,
}: {
  rows: UsageRow[];
  peak: number;
  onPress: (r: UsageRow) => void;
  theme: ResourceTheme;
  mobile: boolean;
}) {
  const [back, move] = useState(0),
    width = 24,
    end = Math.max(1, rows.length - Math.min(back, rows.length - 1)),
    items = rows.slice(Math.max(0, end - width), end);
  const { input, output } = usageColors(theme),
    c = theme.colors;
  const step = 10 ** Math.floor(Math.log10(peak)),
    max = Math.max(2, Math.ceil(peak / step) * step);
  const height = mobile ? 136 : 162;
  const axis = { fontSize: 11, color: c.foregroundMuted };
  const stride = Math.ceil(items.length / (mobile ? 5 : 10));
  return (
    <View style={{ gap: 6, marginTop: 22 }}>
      <View style={{ flexDirection: 'row', height: height + 28 }}>
        <View style={{ width: mobile ? 40 : 54 }}>
          {[0, 0.5, 1].map((n) => (
            <Text key={n} style={{ ...axis, position: 'absolute', top: (1 - n) * height - 7 }}>
              {tick(Math.round(n * max))}
            </Text>
          ))}
        </View>
        <View style={{ flex: 1, flexDirection: 'row' }}>
          {[0, 0.5, 1].map((n) => (
            <View
              key={n}
              style={{
                position: 'absolute',
                left: 0,
                right: 0,
                top: (1 - n) * height,
                borderTopWidth: 1,
                borderStyle: n === 0 ? 'solid' : 'dashed',
                borderColor: c.border,
              }}
            />
          ))}
          {items.map((r, i) => {
            const total = count(r);

            return (
              <Pressable
                key={r.key}
                accessibilityRole="button"
                accessibilityLabel={r.label + ' ' + total}
                onPress={() => onPress(r)}
                style={({ pressed }) => ({ flex: 1, alignItems: 'center', opacity: pressed ? 0.64 : 1 })}
              >
                <View style={{ height, width: '100%', alignItems: 'center', justifyContent: 'flex-end' }}>
                  <View
                    style={{
                      height: Math.max(1, (total / max) * height),
                      width: items.length > 12 ? '70%' : '50%',
                      maxWidth: 56,
                      overflow: 'hidden',
                      borderTopLeftRadius: 5,
                      borderTopRightRadius: 5,
                    }}
                  >
                    <View style={{ flex: r.output, backgroundColor: output }} />
                    <View style={{ flex: r.input, backgroundColor: input }} />
                  </View>
                </View>
              </Pressable>
            );
          })}
          {items.map((r, i) =>
            i === items.length - 1 || (i % stride === 0 && i + stride <= items.length - 1) ? (
              <View
                pointerEvents="none"
                key={'tick-' + r.key}
                style={{
                  position: 'absolute',
                  top: height + 9,
                  width: 44,
                  left: `${((i + 0.5) * 100) / items.length}%`,
                  marginLeft: i === items.length - 1 && items.length > 10 ? -30 : -22,
                }}
              >
                <Text style={{ ...axis, textAlign: 'center' }}>{dateLabel(r.label)}</Text>
              </View>
            ) : null,
          )}
        </View>
      </View>
      {(back > 0 || end > width) && (
        <View style={{ ...row, justifyContent: 'space-between' }}>
          <Pressable
            accessibilityRole="button"
            disabled={end <= width}
            onPress={() => move(back + width)}
            style={{ ...row, minHeight: 44, opacity: end > width ? 1 : 0.3 }}
          >
            <Icon name="ChevronLeft" color={c.foregroundMuted} />
            <Text style={axis}>更早</Text>
          </Pressable>
          <Text style={axis}>
            {items[0].label.slice(0, 10)} — {items[items.length - 1].label.slice(0, 10)}
          </Text>
          <Pressable
            accessibilityRole="button"
            disabled={!back}
            onPress={() => move(Math.max(0, back - width))}
            style={{ ...row, minHeight: 44, opacity: back ? 1 : 0.3 }}
          >
            <Text style={axis}>更晚</Text>
            <Icon name="ChevronRight" color={c.foregroundMuted} />
          </Pressable>
        </View>
      )}
    </View>
  );
}
