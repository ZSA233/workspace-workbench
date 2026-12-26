import { surfaceLuminance } from '../theme';
import { createElement, useEffect, useRef, useState } from 'react';
import { Platform, View, TextInput, Pressable, Text } from 'react-native';
import { useRpc } from '@getpaseo/plugin/client';
import { ChartTools, QuotaBand, Trend, quotaValue, row, usageColors } from './usage-visuals';
import { Icon, ScrollView } from '../native-components';
import { Choice, Meter, ResourceDrawer, RText, Rule, type ResourceTheme } from './ui';
import {
  dimensions,
  usageScopes,
  type UsageScope,
  usageRpc,
  compact,
  count,
  type Dimension,
  type UsageInput,
  type UsageIssue,
  type UsageRow,
  type UsageResult,
  type Totals,
  type Quota,
} from '../../shared/usage';
import { labels, parseTime, range, ranges, stamp, zone, type UsageLink } from './usage-range';

const scopeLabels: Record<UsageScope, string> = { host: '本机', project: '项目', workspace: '工作区', session: '会话' };
const issueLabels: Record<UsageIssue['code'], string> = {
  'pending-session': '等待会话标识',
  backfill: '等待索引',
  partial: '部分用量无法核对',
  waiting: '等待消息或用量补齐',
  identity: '来源身份不匹配',
  missing: '来源文件暂不可用',
  changed: '读取时文件发生变更',
  read: '读取失败',
  discovery: '会话清单核对未完成',
};
const sourceNames = { codex: 'Codex', opencode: 'OpenCode', paseo: 'Paseo' };
export type UsageProps = {
  project: string;
  workspaceId?: string;
  agentId?: string;
  link?: UsageLink;
  refresh: number;
  foreground: boolean;
};
type Interval = 'hour' | 'day' | 'month';
type Filter = Partial<Record<Dimension, { key: string; label: string }>>;
const line = { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 } as const;
const wrap = { ...line, flexWrap: 'wrap', justifyContent: 'flex-start', gap: 6 } as const;
const amount = (v: number | null) => (v == null ? '未提供' : v.toLocaleString());
function Breakdown({ r, theme }: { r: Totals; theme: ResourceTheme }) {
  return (
    <View style={{ gap: 8 }}>
      {(
        [
          ['Token 合计', count(r)],
          ['输入（含缓存）', r.input],
          ['输出（含推理）', r.output],
          ['缓存读取', r.read],
          ['缓存写入', r.write],
          ['推理', r.reason],
        ] as const
      ).map(([label, n]) => (
        <View key={label} style={line}>
          <RText theme={theme} muted>
            {label}
          </RText>
          <RText theme={theme}>{amount(n)}</RText>
        </View>
      ))}
    </View>
  );
}
function Calendar({
  rows,
  month,
  theme,
  choose,
  complete,
  from,
  to,
}: {
  rows: UsageRow[];
  month: Date;
  theme: ResourceTheme;
  choose: (r: UsageRow) => void;
  complete: boolean;
  from: number;
  to: number;
}) {
  const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate(),
    offset = (month.getDay() + 6) % 7;
  const byDate = new Map(rows.map((r) => [r.label, r]));
  const values = rows.map(count),
    peak = Math.max(0, ...values);
  return (
    <View style={{ gap: 8 }}>
      <RText theme={theme} muted size={12}>
        当月选区 {compact(values.reduce((a, b) => a + b, 0))} · 活跃 {values.filter((n) => n > 0).length} 天 · 峰值{' '}
        {compact(peak)}
      </RText>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
        {Array.from('一二三四五六日').map((d) => (
          <View style={{ width: '14.285%', alignItems: 'center' }} key={d}>
            <RText theme={theme} muted>
              {d}
            </RText>
          </View>
        ))}
        {Array.from({ length: offset + days }, (_, i) => {
          const day = i - offset + 1,
            date = new Date(month.getFullYear(), month.getMonth(), day);
          const label = stamp(+date).slice(0, 10),
            r = byDate.get(label),
            valid = day > 0 && +date < to && new Date(date.getFullYear(), date.getMonth(), day + 1).getTime() > from;
          return (
            <View key={i} style={{ width: '14.285%', padding: 2 }}>
              {day > 0 && (
                <Pressable
                  disabled={!r}
                  onPress={() => r && choose(r)}
                  accessibilityLabel={label + ' ' + (r ? amount(count(r)) : '—')}
                  style={{ height: 44, alignItems: 'center', justifyContent: 'center' }}
                >
                  <View
                    style={{
                      position: 'absolute',
                      inset: 0,
                      borderRadius: 6,
                      backgroundColor: r ? theme.colors.accent : theme.colors.surface2,
                      opacity: r?.input || r?.output ? Math.ceil((count(r!) / peak) * 4) * 0.16 : valid ? 0.55 : 0.12,
                    }}
                  />
                  <Text style={{ color: valid ? theme.colors.foreground : theme.colors.foregroundMuted, fontSize: 13 }}>
                    {day}
                    {valid && !r && !complete ? ' –' : ''}
                  </Text>
                </Pressable>
              )}
            </View>
          );
        })}
      </View>
    </View>
  );
}
export function UsagePanel({
  project,
  workspaceId,
  agentId,
  link,
  foreground,
  refresh,
  theme,
  mobile,
}: UsageProps & { theme: ResourceTheme; mobile: boolean }) {
  const rpc = useRpc(usageRpc),
    call = useRef(rpc);
  call.current = rpc;
  const [name, setName] = useState(
      link?.kind === 'session' ? '全部历史' : link?.kind === 'workspace' ? '今天' : '近 7 天',
    ),
    [custom, setCustom] = useState(range('今天')),
    [now, setNow] = useState(Date.now);
  const [editingRange, editRange] = useState(false);
  const [start, setStart] = useState(''),
    [end, setEnd] = useState(''),
    [warning, warn] = useState('');
  const [level, setLevel] = useState<UsageScope>(link && link.kind !== 'quota' ? link.kind : 'host');
  const currentAgent = agentId || link?.agent;
  const currentWorkspace = workspaceId || link?.workspaceId;
  const [group, setGroup] = useState<Dimension>(
      level === 'host' ? 'project' : level === 'session' ? 'model' : 'session',
    ),
    [interval, change] = useState<Interval>('day'),
    [filters, filter] = useState<Filter>({});
  const [offset, page] = useState(0),
    [drawer, show] = useState<'quotas' | 'time' | 'detail' | 'history' | 'models' | 'total'>();
  const [selected, pick] = useState<UsageRow>(),
    [dimension, drill] = useState<Dimension>(),
    [quota, selectQuota] = useState('');
  const [loaded, set] = useState<{ data: UsageResult; scope: string }>(),
    [history, setHistory] = useState<UsageResult>(),
    [historyOffset, nextHistory] = useState(0);
  const [heat, calendar] = useState(false),
    [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const [search, find] = useState(''),
    [models, setModels] = useState<UsageRow[]>([]),
    [error, fail] = useState(false);
  const lastRefresh = useRef(refresh),
    c = theme.colors;
  const span = name === '自定义' ? custom : range(name, now);
  const scope = JSON.stringify([
    project,
    level,
    currentAgent,
    currentWorkspace,
    name,
    custom,
    filters,
    group,
    offset,
    heat,
    interval,
  ]);
  const result = loaded?.scope === scope ? loaded.data : undefined;
  const zoneId = zone(),
    complete = !!result?.indexed && !result.errors && !result.pending;
  const request: UsageInput = {
    projectConfig: project,
    scope: level,
    agentId: level === 'session' ? currentAgent : undefined,
    workspaceId: level === 'workspace' ? currentWorkspace : undefined,
    action: 'query',
    ...span,
    zone: zoneId,
    group,
    interval: heat ? 'day' : interval,
    offset,
    filters: Object.fromEntries(Object.entries(filters).map(([k, v]) => [k, v.key])),
  };
  const key = JSON.stringify(request);
  function moveMonth(delta: number) {
    const next = new Date(month.getFullYear(), month.getMonth() + delta, 1);
    if (+next > Date.now()) return;
    const end = Math.min(Date.now() + 1, +new Date(next.getFullYear(), next.getMonth() + 1, 1));
    if (end <= span.from || +next >= span.to) {
      setCustom({ from: +next, to: end });
      setName('自定义');
      page(0);
    }
    setMonth(next);
  }
  const quotas = loaded?.data.quotas || [];
  const activeQuota = quotas.find((q) => q.key === quota);
  function details(row: UsageRow, d?: Dimension) {
    pick(row);
    drill(d);
    show('detail');
  }
  function goHistory(key: string) {
    if (drawer === 'history' && quota === key) return;
    selectQuota(key);
    nextHistory(0);
    setHistory(undefined);
    show('history');
  }
  function chooseRange(r: string) {
    setName(r);
    change(r.startsWith('最近') || ['今天', '昨天'].includes(r) ? 'hour' : r === '全部历史' ? 'month' : 'day');
    calendar(false);
    setNow(Date.now());
    page(0);
    show(undefined);
  }
  function switchScope(value: UsageScope) {
    if (value === level && !Object.keys(filters).length) return;
    setLevel(value);
    filter({});
    page(0);
    setGroup(({ host: 'project', project: 'workspace', workspace: 'session', session: 'model' } as const)[value]);
  }
  function apply(d: Dimension, r: UsageRow) {
    filter({ ...filters, [d]: { key: r.key, label: r.label } });
    page(0);
    show(undefined);
    setGroup(
      d === 'project'
        ? 'workspace'
        : d === 'workspace'
          ? 'session'
          : d === 'session'
            ? 'model'
            : d === 'model'
              ? 'workspace'
              : 'model',
    );
  }
  useEffect(() => {
    if (!link) return;
    if (link.kind === 'quota') {
      goHistory(link.key);
      return;
    }
    chooseRange(link.kind === 'session' ? '全部历史' : '今天');
    setLevel(link.kind);
    filter({});
    setGroup(link.kind === 'session' ? 'model' : 'session');
  }, [link]);
  useEffect(() => {
    if (!foreground) return;
    const t = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(t);
  }, [foreground]);
  useEffect(() => {
    if (!foreground) return;
    let active = true;
    const manual = lastRefresh.current !== refresh;
    lastRefresh.current = refresh;
    async function load(action: UsageInput['action']) {
      try {
        const data = await call.current({ ...request, action });
        if (active) {
          set({ data, scope });
          fail(false);
        }
      } catch {
        if (active) fail(true);
      }
    }
    void load(manual ? 'refresh' : 'query');
    const timer = manual ? setTimeout(() => void load('query'), 2500) : undefined;
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [key, scope, foreground, refresh, now]);
  useEffect(() => {
    if (!foreground) return;
    let active = true;
    if (drawer === 'history' && quota)
      void call
        .current({ ...request, action: 'history', quotaKey: quota, offset: historyOffset })
        .then((r) => {
          if (active) setHistory(r);
        })
        .catch(() => {
          if (active) fail(true);
        });
    if (drawer === 'models') {
      setModels([]);
      const { model, ...rest } = request.filters || {};
      void (async () => {
        const list: UsageRow[] = [];
        for (let i = 0; active && i < 3000; i += 200) {
          const r = await call.current({ ...request, action: 'models', filters: rest, group: 'model', offset: i });
          list.push(...r.rows);
          if (!r.more) break;
        }
        if (active) setModels(list);
      })().catch(() => {
        if (active) fail(true);
      });
    }
    return () => {
      active = false;
    };
  }, [foreground, drawer, quota, historyOffset, key]);
  const btn = (label: string, onPress: () => void, active = false) => (
    <Pressable
      key={label}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={{
        minHeight: 44,
        maxWidth: '100%',
        justifyContent: 'center',
        paddingHorizontal: active ? 10 : 5,
        borderRadius: 6,
        backgroundColor: active ? c.surface2 : undefined,
      }}
    >
      <Text style={{ fontSize: 14, color: c.accent, fontWeight: active ? '600' : '400' }}>{label}</Text>
    </Pressable>
  );
  const muted = (s: string) => (
    <RText theme={theme} muted size={12}>
      {s}
    </RText>
  );
  const heading = (s: string) => (
    <RText theme={theme} bold size={16}>
      {s}
    </RText>
  );
  const field = (label: string, value: string, update: (v: string) => void) => (
    <TextInput
      accessibilityLabel={label}
      placeholder={label}
      placeholderTextColor={c.foregroundMuted}
      value={value}
      onChangeText={update}
      style={{
        minHeight: 44,
        color: c.foreground,
        fontSize: 14,
        borderWidth: 1,
        borderColor: c.border,
        borderRadius: 6,
        paddingHorizontal: 10,
      }}
    />
  );
  const timeField = (label: string, value: string, update: (v: string) => void) =>
    Platform.OS === 'web'
      ? createElement('input', {
          'aria-label': label,
          type: 'datetime-local',
          value: value.replace(' ', 'T'),
          step: 60,
          onChange: (event: { target: { value: string } }) => {
            warn('');
            update(event.target.value.replace('T', ' '));
          },
          style: {
            colorScheme: (surfaceLuminance(c.surface0) ?? 0) < 0.35 ? 'dark' : 'light',
            font: 'inherit',
            fontSize: 14,
            color: c.foreground,
            backgroundColor: c.surface1,
            border: '1px solid ' + c.border,
            borderRadius: 8,
            padding: '10px 12px',
            minWidth: 0,
            width: '100%',
            minHeight: 44,
            boxSizing: 'border-box',
          },
        })
      : field(label, value, update);
  const trend = result?.trend || [],
    peak = trend.reduce((p, r) => Math.max(p, count(r)), 1);
  const dateRows = trend.filter((r) => r.label.startsWith(stamp(+month).slice(0, 7)));
  function quotaView(q: Quota) {
    const expired = q.reset != null && q.reset <= now;
    return (
      <Pressable
        accessibilityRole="button"
        key={q.key}
        disabled={drawer === 'history'}
        onPress={() => goHistory(q.key)}
        style={{ gap: 8, paddingVertical: 12 }}
      >
        <View style={line}>
          <View style={{ flex: 1 }}>
            <RText theme={theme}>
              {q.provider === 'codex' ? 'Codex' : q.provider} · {q.account}
            </RText>
            {muted([q.plan, q.label].filter(Boolean).join(' · '))}
          </View>
          <RText theme={theme} size={24} bold>
            {quotaValue(q, now)}
          </RText>
        </View>
        {q.unit === '%' && q.remaining != null && !expired && (
          <View style={{ flexDirection: 'row' }}>
            <Meter theme={theme} value={Math.max(0, Math.min(100, q.remaining))} max={100} />
          </View>
        )}
        {muted(
          [
            expired ? '等待新周期数据' : q.reset ? stamp(q.reset) + ' 重置' : '',
            stamp(q.at) + ' 更新',
            q.status === 'available' ? '' : q.status === 'stale' ? '上次成功记录' : '暂不可用',
          ]
            .filter(Boolean)
            .join(' · '),
        )}
      </Pressable>
    );
  }
  const palette = usageColors(theme);
  const outline = {
    ...row,
    borderRadius: 8,
    borderColor: c.border,
    borderWidth: 1,
    justifyContent: 'center',
    height: 38,
    gap: 8,
  } as const;
  const caution = !!(result?.errors || result?.pending || result?.unsupported.length);
  const timeLabel = name === '自定义' ? stamp(span.from).slice(5) + ' — ' + stamp(span.to).slice(5) : name;
  return (
    <View testID="workbench-usage-panel" style={{ flex: 1, minHeight: 0 }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: mobile ? 16 : 24, paddingBottom: 48 }}>
        <View style={{ maxWidth: 960, alignSelf: 'center', width: '100%' }}>
          <QuotaBand
            theme={theme}
            quotas={quotas}
            now={now}
            status={loaded?.data.quotaStatus || 'pending'}
            mobile={mobile}
            open={goHistory}
            all={() => show('quotas')}
          />
          <View style={{ ...line, zIndex: 10, marginTop: mobile ? 14 : 20, flexWrap: 'wrap' }}>
            <View style={{ zIndex: 10 }}>
              <View style={{ ...row, gap: 8, zIndex: 10 }}>
                <Choice<UsageScope>
                  compact
                  label="统计范围"
                  theme={theme}
                  value={level}
                  options={usageScopes
                    .filter((v) => (v !== 'session' || currentAgent) && (v !== 'workspace' || currentWorkspace))
                    .map((v) => ({ value: v, label: scopeLabels[v] }))}
                  onChange={switchScope}
                />
                <Text style={{ fontSize: 13, color: c.foregroundMuted }}>Token</Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Token 明细"
                disabled={!result}
                onPress={() => show('total')}
                style={{ gap: 4 }}
              >
                <View style={{ ...row, gap: 8 }}>
                  <Text
                    testID="usage-total"
                    style={{
                      fontSize: mobile ? 30 : 36,
                      color: c.foreground,
                      fontWeight: '600',
                      fontVariant: ['tabular-nums'],
                    }}
                  >
                    {result?.indexed ? compact(count(result.total)) : '—'}
                  </Text>
                  <Icon
                    name={caution ? 'CircleAlert' : 'Info'}
                    color={caution ? c.statusWarning : c.foregroundMuted}
                    size={17}
                  />
                </View>
              </Pressable>
            </View>
            <View style={{ ...row, gap: 8 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={name + ' ⌄'}
                hitSlop={3}
                onPress={() => {
                  setStart(stamp(span.from));
                  setEnd(stamp(span.to));
                  warn('');
                  editRange(name === '自定义');
                  show('time');
                }}
                style={{ ...outline, paddingHorizontal: mobile ? 9 : 12 }}
              >
                <Icon name="Calendar" color={c.foreground} size={16} />
                <Text style={{ fontSize: 14, color: c.foreground }}>{name}</Text>
                <Icon name="ChevronDown" color={c.foregroundMuted} size={15} />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="筛选模型"
                hitSlop={3}
                style={{ ...outline, width: 38, borderColor: filters.model ? c.accent : c.border }}
                onPress={() => {
                  find('');
                  show('models');
                }}
              >
                <Icon name="SlidersHorizontal" color={filters.model ? c.accent : c.foreground} size={18} />
              </Pressable>
            </View>
          </View>
          {name === '自定义' && muted(timeLabel)}
          {!!Object.keys(filters).length && (
            <View style={wrap}>
              {dimensions
                .filter((d) => filters[d])
                .map((d) =>
                  btn(
                    labels[d] + ' · ' + filters[d]!.label + ' ×',
                    () => {
                      const next = { ...filters };
                      delete next[d];
                      filter(next);
                      page(0);
                    },
                    true,
                  ),
                )}
            </View>
          )}
          {error && muted('查询失败，请刷新重试')}
          {result && (
            <>
              <View style={{ ...line, flexWrap: 'wrap', marginTop: 16, gap: 12 }}>
                <View style={{ ...row, gap: mobile ? 14 : 22 }}>
                  {(
                    [
                      ['输入', result.total.input, palette.input],
                      ['输出', result.total.output, palette.output],
                    ] as const
                  ).map(([label, n, color]) => (
                    <View key={label} style={{ ...row, gap: 7 }}>
                      <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: color }} />
                      <Text style={{ fontSize: 13, color: c.foreground }}>
                        {label} {result.indexed ? compact(n) : '—'}
                      </Text>
                    </View>
                  ))}
                </View>
                <ChartTools
                  interval={interval}
                  heat={heat}
                  theme={theme}
                  onChange={(v) => {
                    calendar(false);
                    change(v);
                  }}
                  onCalendar={() => {
                    const d = new Date(Math.min(Date.now(), span.to - 1));
                    setMonth(new Date(d.getFullYear(), d.getMonth(), 1));
                    calendar(true);
                  }}
                />
              </View>
              {heat ? (
                <>
                  <View style={line}>
                    {btn('‹ 上月', () => moveMonth(-1))}
                    {heading(stamp(+month).slice(0, 7))}
                    {btn('下月 ›', () => moveMonth(1))}
                  </View>
                  <Calendar
                    rows={dateRows}
                    month={month}
                    theme={theme}
                    choose={(r) => details(r)}
                    complete={complete}
                    {...span}
                  />
                </>
              ) : trend.length ? (
                <Trend
                  mobile={mobile}
                  key={name + interval + JSON.stringify(filters)}
                  rows={trend}
                  peak={peak}
                  theme={theme}
                  onPress={(r) => details(r)}
                />
              ) : (
                muted('所选时段暂无记录')
              )}
              <Rule theme={theme} />
              <View style={{ ...line, zIndex: 5, marginBottom: 8 }}>
                {heading('用量明细')}
                <Choice<Dimension>
                  label="明细分组"
                  above
                  theme={theme}
                  value={group}
                  options={dimensions
                    .filter((d) => d !== 'project' || level === 'host')
                    .map((d) => ({ value: d, label: '按' + labels[d] }))}
                  onChange={(d) => {
                    setGroup(d);
                    page(0);
                  }}
                />
              </View>
              {result.rows.map((r, i) => (
                <Pressable
                  key={r.key}
                  accessibilityRole="button"
                  onPress={() => details(r, group)}
                  style={({ pressed }) => ({
                    ...line,
                    borderTopWidth: i === 0 ? 0 : 1,
                    borderColor: c.border,
                    minHeight: 50,
                    backgroundColor: pressed ? c.surface2 : undefined,
                  })}
                >
                  <Text numberOfLines={1} style={{ width: mobile ? '36%' : '28%', color: c.foreground, fontSize: 14 }}>
                    {r.label}
                  </Text>
                  <Meter theme={theme} value={count(r)} max={Math.max(1, count(result.total))} />
                  <Text
                    numberOfLines={1}
                    style={{
                      textAlign: 'right',
                      width: mobile ? 72 : 96,
                      fontSize: 14,
                      fontWeight: '600',
                      color: c.foreground,
                      fontVariant: ['tabular-nums'],
                    }}
                  >
                    {compact(count(r))}
                  </Text>
                  <Icon name="ChevronRight" size={15} color={c.foregroundMuted} />
                </Pressable>
              ))}
              <View style={wrap}>
                {offset > 0 && btn('上一页', () => page(offset - 30))}
                {result.more && btn('下一页', () => page(offset + 30))}
              </View>
            </>
          )}
          {!result && !error && muted('读取用量…')}
        </View>
      </ScrollView>
      {drawer && (
        <ResourceDrawer
          theme={theme}
          mobile={mobile}
          title={
            drawer === 'quotas'
              ? '订阅额度'
              : drawer === 'time'
                ? '时间范围'
                : drawer === 'detail'
                  ? selected?.label || '详情'
                  : drawer === 'models'
                    ? '筛选模型'
                    : drawer === 'total'
                      ? 'Token 明细'
                      : '额度历史'
          }
          onClose={() => show(undefined)}
        >
          {drawer === 'quotas' ? (
            <>
              {quotas.map((q) => (
                <View key={q.key} style={{ borderBottomWidth: 1, borderColor: c.border, paddingVertical: 6 }}>
                  {quotaView(q)}
                </View>
              ))}
              {!quotas.length && muted(result?.quotaStatus === 'disabled' ? '宿主未开启额度读取' : '暂无额度报告')}
              {result?.quotaStatus === 'error' && muted('读取失败 · 保留上次记录')}
            </>
          ) : drawer === 'time' ? (
            <View style={{ gap: 12 }}>
              {[
                ['最近', ranges.slice(0, 5)],
                ['日期', ranges.slice(5, 9)],
                ['周期', ranges.slice(9, 13)],
              ].map(([title, options]) => (
                <View key={String(title)} style={{ gap: 6 }}>
                  {muted(String(title))}
                  <View style={{ ...wrap, gap: 8 }}>
                    {(options as string[]).map((n) => (
                      <Pressable
                        key={n}
                        accessibilityRole="button"
                        accessibilityLabel={n}
                        accessibilityState={{ selected: n === name }}
                        onPress={() => chooseRange(n)}
                        style={{
                          ...outline,
                          paddingHorizontal: 12,
                          minHeight: 42,
                          borderColor: n === name ? c.accent : c.border,
                          backgroundColor: n === name ? c.surface2 : undefined,
                        }}
                      >
                        <Text style={{ color: n === name ? c.accent : c.foreground, fontSize: 14 }}>
                          {n.replace('最近 ', '')}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
              ))}
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: editingRange }}
                accessibilityLabel="自定义"
                style={{ ...line, minHeight: 48, borderTopWidth: 1, borderColor: c.border }}
                onPress={() => editRange(!editingRange)}
              >
                <View style={{ ...row, gap: 9 }}>
                  <Icon name="Calendar" color={c.foregroundMuted} />
                  <RText theme={theme} bold>
                    自定义
                  </RText>
                </View>
                <Icon name={editingRange ? 'ChevronUp' : 'ChevronDown'} color={c.foregroundMuted} />
              </Pressable>
              {editingRange && (
                <>
                  {muted(Platform.OS === 'web' ? zoneId : zoneId + ' · YYYY-MM-DD HH:mm')}
                  {muted('开始')}
                  {timeField('开始时间', start, setStart)}
                  {muted('结束（不含）')}
                  {timeField('结束时间', end, setEnd)}
                  {warning && muted(warning)}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="应用"
                    style={{ ...outline, height: 44, backgroundColor: c.accent }}
                    onPress={() => {
                      const from = parseTime(start),
                        to = parseTime(end);
                      if (!(from < to)) {
                        warn('请检查日期、小时和分钟，结束时间须晚于开始时间');
                        return;
                      }
                      setCustom({ from, to });
                      chooseRange('自定义');
                      change(to - from <= 48 * 3600000 ? 'hour' : 'day');
                    }}
                  >
                    <Text style={{ color: c.surface0, fontWeight: '600' }}>应用</Text>
                  </Pressable>
                </>
              )}
            </View>
          ) : drawer === 'models' ? (
            <View style={{ gap: 8 }}>
              {field('搜索模型', search, find)}
              {models
                .filter((r) => r.key.toLowerCase().includes(search.trim().toLowerCase()))
                .map((r) => (
                  <Pressable
                    key={r.key}
                    accessibilityRole="button"
                    accessibilityLabel={r.label + ' · ' + compact(count(r))}
                    onPress={() => apply('model', r)}
                    style={{ ...line, borderBottomWidth: 1, borderColor: c.border, minHeight: 48 }}
                  >
                    <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 14, flex: 1 }}>
                      {r.label}
                    </Text>
                    {muted(compact(count(r)))}
                    <Icon
                      name={filters.model?.key === r.key ? 'Check' : 'ChevronRight'}
                      color={filters.model?.key === r.key ? c.accent : c.foregroundMuted}
                      size={15}
                    />
                  </Pressable>
                ))}
              {!models.some((r) => r.key.toLowerCase().includes(search.trim().toLowerCase())) &&
                muted(search ? '无匹配模型' : '当前范围暂无模型记录')}
            </View>
          ) : drawer === 'detail' && selected ? (
            <>
              {dimension &&
                result &&
                muted('占比 ' + ((100 * count(selected)) / Math.max(1, count(result.total))).toFixed(1) + '%')}
              <Breakdown theme={theme} r={selected} />
              {dimension && btn('仅看此' + labels[dimension], () => apply(dimension, selected), true)}
              {!dimension &&
                selected.label.length === 10 &&
                btn(
                  '按小时展开',
                  () => {
                    const from = parseTime(selected.label + ' 00:00'),
                      d = new Date(from);
                    d.setDate(d.getDate() + 1);
                    setCustom({ from: Math.max(from, span.from), to: Math.min(+d, span.to) });
                    chooseRange('自定义');
                    change('hour');
                  },
                  true,
                )}
            </>
          ) : drawer === 'total' && result ? (
            <View style={{ gap: 12 }}>
              {muted((span.from ? stamp(span.from) : '最早记录') + ' — ' + stamp(span.to) + ' · ' + zoneId)}
              <Breakdown r={result.total} theme={theme} />
              <Rule theme={theme} />
              {heading('采集状态')}
              {muted('已索引 ' + result.indexed + ' · 待处理 ' + result.pending + ' · 待核对 ' + result.errors)}
              {result.issues?.map(({ provider, code, count }) => (
                <RText key={provider + code} theme={theme} muted>
                  {sourceNames[provider] + ' · ' + issueLabels[code] + ' ' + count}
                </RText>
              ))}
              {!!result.updated && muted('最后写入 ' + stamp(result.updated))}
              {!!result.unsupported.length && muted('暂不支持 · ' + result.unsupported.join('、'))}
            </View>
          ) : (
            <>
              {activeQuota && quotaView(activeQuota)}
              {!activeQuota?.stable && muted('缺少稳定的账号标识，无法合并历史')}
              {btn('全部额度', () => show('quotas'))}
              {history?.history.some((q, i, rows) => i > 0 && rows[i - 1].at - q.at > 3600000) &&
                muted('虚线表示采样间隔超过 1 小时')}
              {history?.history.map((q, i, rows) => {
                const prev = rows[i - 1],
                  newCycle = prev && (prev.reset !== q.reset || prev.plan !== q.plan);
                const gap = prev && prev.at - q.at > 3600000;
                return (
                  <View key={q.at}>
                    {newCycle && (
                      <View style={{ paddingVertical: 10 }}>
                        {muted(q.reset ? '重置于 ' + stamp(q.reset) : q.label)}
                      </View>
                    )}
                    <View
                      style={{
                        ...line,
                        minHeight: 44,
                        borderTopWidth: i ? 1 : 0,
                        borderStyle: gap ? 'dashed' : 'solid',
                        borderColor: gap ? c.foregroundMuted : c.border,
                      }}
                    >
                      <Text style={{ fontSize: 13, color: c.foregroundMuted, width: 95 }}>{stamp(q.at).slice(5)}</Text>
                      {q.unit === '%' && <Meter theme={theme} value={q.remaining} max={100} />}
                      <Text style={{ textAlign: 'right', fontSize: 14, color: c.foreground, minWidth: 50 }}>
                        {quotaValue(q, 0)}
                      </Text>
                    </View>
                  </View>
                );
              })}
              {historyOffset > 0 && btn('较新记录', () => nextHistory(historyOffset - 60))}
              {history?.more && btn('较早记录', () => nextHistory(historyOffset + 60))}
            </>
          )}
        </ResourceDrawer>
      )}
    </View>
  );
}
