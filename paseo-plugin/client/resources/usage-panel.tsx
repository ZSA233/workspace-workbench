import { useEffect, useRef, useState } from 'react';
import { View, TextInput, Pressable, Text } from 'react-native';
import { useRpc } from '@getpaseo/plugin/client';
import { ScrollView } from '../native-components';
import { Meter, ResourceDrawer, RText, Rule, type ResourceTheme } from './ui';
import {
  dimensions,
  usageRpc,
  compact,
  count,
  type Dimension,
  type UsageInput,
  type UsageRow,
  type UsageResult,
  type Totals,
  type Quota,
} from '../../shared/usage';
import { labels, parseTime, range, ranges, stamp, zone, type UsageLink } from './usage-range';

export type UsageProps = { project: string; link?: UsageLink; refresh: number; foreground: boolean };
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
  const [start, setStart] = useState(''),
    [end, setEnd] = useState(''),
    [warning, warn] = useState('');
  const [group, setGroup] = useState<Dimension>('workspace'),
    [interval, change] = useState<Interval>('day'),
    [filters, filter] = useState<Filter>({});
  const [offset, page] = useState(0),
    [drawer, show] = useState<'time' | 'detail' | 'history' | 'models' | 'total'>();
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
  const scope = JSON.stringify([project, name, custom, filters, group, offset, heat, interval]);
  const result = loaded?.scope === scope ? loaded.data : undefined;
  const zoneId = zone(),
    complete = !!result?.indexed && !result.errors && !result.pending;
  const request: UsageInput = {
    projectConfig: project,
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
  function apply(d: Dimension, r: UsageRow) {
    filter({ ...filters, [d]: { key: r.key, label: r.label } });
    page(0);
    show(undefined);
    setGroup(d === 'workspace' ? 'session' : d === 'session' ? 'model' : d === 'model' ? 'workspace' : 'model');
  }
  useEffect(() => {
    if (!link) return;
    if (link.kind === 'quota') {
      goHistory(link.key);
      return;
    }
    chooseRange(link.kind === 'session' ? '全部历史' : '今天');
    filter({ [link.kind]: { key: link.key, label: link.label } });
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
  const trend = result?.trend || [],
    peak = trend.reduce((p, r) => Math.max(p, count(r)), 1);
  const dateRows = trend.filter((r) => r.label.startsWith(stamp(+month).slice(0, 7)));
  function quotaView(q: Quota) {
    const expired = q.reset != null && q.reset <= now;
    return (
      <Pressable
        accessibilityRole="button"
        key={q.key}
        onPress={() => goHistory(q.key)}
        style={{ gap: 6, paddingVertical: 8 }}
      >
        <View style={line}>
          <View style={{ flex: 1 }}>
            <RText theme={theme}>
              {q.provider} · {q.account}
            </RText>
            {muted([q.plan, q.label].filter(Boolean).join(' · '))}
          </View>
          <RText theme={theme} size={24} bold>
            {q.remaining == null || expired ? '—' : q.remaining + q.unit} ›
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
  return (
    <View testID="workbench-usage-panel" style={{ flex: 1, minHeight: 0 }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: mobile ? 16 : 24, paddingBottom: 48 }}>
        <View style={line}>
          {heading('订阅额度')}
          {muted('账号全局 · 剩余')}
        </View>
        {quotas.map(quotaView)}
        {!quotas.length && muted(result?.quotaStatus === 'disabled' ? '宿主未开启额度读取' : '等待宿主额度报告')}
        {result?.quotaStatus === 'error' && muted('读取失败 · 保留上次记录')}
        <Rule theme={theme} />
        <View style={line}>
          {heading('Token 消耗')}
          {btn(name + ' ⌄', () => {
            setStart(stamp(span.from));
            setEnd(stamp(span.to));
            warn('');
            show('time');
          })}
        </View>
        {muted((span.from ? stamp(span.from) : '最早记录') + ' — ' + stamp(span.to) + ' · ' + zoneId)}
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
          {btn('筛选模型', () => {
            find('');
            show('models');
          })}
        </View>
        {error && muted('查询失败，请刷新重试')}
        {result &&
          !!(result.pending || result.errors) &&
          muted('部分记录 · 待处理 ' + result.pending + ' · 待核对 ' + result.errors)}
        {!result ? (
          muted('读取用量…')
        ) : (
          <>
            <Pressable accessibilityRole="button" onPress={() => show('total')} style={{ gap: 4 }}>
              <RText theme={theme} size={30} bold>
                {result.indexed ? compact(count(result.total)) : '—'} ›
              </RText>
              {muted(
                result.indexed
                  ? '输入 ' +
                      compact(result.total.input) +
                      '　输出 ' +
                      compact(result.total.output) +
                      '　合计 ' +
                      amount(count(result.total))
                  : '尚无已核对记录',
              )}
            </Pressable>
            <View style={wrap}>
              {(['hour', 'day', 'month'] as const).map((v, i) =>
                btn(
                  ['按小时', '按天', '按月'][i],
                  () => {
                    calendar(false);
                    change(v);
                  },
                  !heat && interval === v,
                ),
              )}
              {btn(
                '月度热力图',
                () => {
                  const d = new Date(Math.min(Date.now(), span.to - 1));
                  setMonth(new Date(d.getFullYear(), d.getMonth(), 1));
                  calendar(true);
                },
                heat,
              )}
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
            {heading('用量明细')}
            <View style={wrap}>
              {dimensions.map((d) =>
                btn(
                  labels[d],
                  () => {
                    setGroup(d);
                    page(0);
                  },
                  group === d,
                ),
              )}
            </View>
            {result.rows.map((r) => (
              <Pressable
                key={r.key}
                accessibilityRole="button"
                onPress={() => details(r, group)}
                style={{ ...line, borderTopWidth: 1, borderColor: c.border, minHeight: 54 }}
              >
                <View style={{ flex: 1 }}>
                  <RText theme={theme} bold>
                    {r.label}
                  </RText>
                  {muted('输入 ' + compact(r.input) + ' · 输出 ' + compact(r.output))}
                </View>
                <View style={{ width: mobile ? '18%' : '28%' }}>
                  <View style={{ flexDirection: 'row' }}>
                    <Meter theme={theme} value={count(r)} max={Math.max(1, count(result.total))} />
                  </View>
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                  <RText theme={theme}>{compact(count(r))} ›</RText>
                  {muted(((100 * count(r)) / Math.max(1, count(result.total))).toFixed(1) + '%')}
                </View>
              </Pressable>
            ))}
            <View style={wrap}>
              {offset > 0 && btn('上一页', () => page(offset - 30))}
              {result.more && btn('下一页', () => page(offset + 30))}
            </View>
            <Rule theme={theme} />
            {muted('已索引 ' + result.indexed + ' 个会话 · 待处理 ' + result.pending + ' · 待核对 ' + result.errors)}
            {!!result.updated && muted('最后写入 ' + stamp(result.updated))}
            {!!result.unsupported.length && muted('暂不支持统计 · ' + result.unsupported.join('、'))}
          </>
        )}
      </ScrollView>
      {drawer && (
        <ResourceDrawer
          theme={theme}
          mobile={mobile}
          title={
            drawer === 'time'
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
          {drawer === 'time' ? (
            <View style={{ gap: 10 }}>
              <View style={wrap}>{ranges.slice(0, -1).map((n) => btn(n, () => chooseRange(n), n === name))}</View>
              <Rule theme={theme} />
              {heading('自定义')}
              {muted(zoneId + ' · YYYY-MM-DD HH:mm')}
              {muted('开始（含）')}
              {field('开始时间', start, setStart)}
              {muted('结束（不含）')}
              {field('结束时间', end, setEnd)}
              {warning && muted(warning)}
              {btn(
                '应用',
                () => {
                  const from = parseTime(start),
                    to = parseTime(end);
                  if (!(from < to)) {
                    warn('请检查日期、小时和分钟，结束时间须晚于开始时间');
                    return;
                  }
                  setCustom({ from, to });
                  chooseRange('自定义');
                  change(to - from <= 48 * 3600000 ? 'hour' : 'day');
                },
                true,
              )}
            </View>
          ) : drawer === 'models' ? (
            <View style={{ gap: 8 }}>
              {field('搜索完整模型名', search, find)}
              {models
                .filter((r) => r.key.toLowerCase().includes(search.trim().toLowerCase()))
                .map((r) => btn(r.label + ' · ' + compact(count(r)), () => apply('model', r)))}
              {!models.length && muted('当前范围暂无模型记录')}
            </View>
          ) : drawer === 'detail' && selected ? (
            <>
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
            <Breakdown r={result.total} theme={theme} />
          ) : (
            <>
              {activeQuota && quotaView(activeQuota)}
              {activeQuota?.unit === '%' &&
                activeQuota.remaining != null &&
                muted('本周期已用 ' + (100 - activeQuota.remaining).toFixed(1) + '%')}
              {muted(
                activeQuota?.stable
                  ? '账号全局 · 仅展示实际采样点，未采样时段留空'
                  : '当前报告缺少稳定账号标识，无法拼接历史',
              )}
              {history?.history.map((q, i, rows) => (
                <View key={q.at} style={{ gap: 6, paddingVertical: 8 }}>
                  {i > 0 && rows[i - 1].at - q.at > 3600000 && muted('期间未采样')}
                  {(!i || rows[i - 1].reset !== q.reset || rows[i - 1].plan !== q.plan) &&
                    muted(q.reset ? '重置于 ' + stamp(q.reset) : q.label)}
                  <View style={line}>
                    <RText theme={theme}>{stamp(q.at)}</RText>
                    <RText theme={theme}>
                      {q.remaining}
                      {q.unit}
                    </RText>
                  </View>
                  {q.unit === '%' && (
                    <View style={{ flexDirection: 'row' }}>
                      <Meter theme={theme} value={q.remaining} max={100} />
                    </View>
                  )}
                </View>
              ))}
              {historyOffset > 0 && btn('较新记录', () => nextHistory(historyOffset - 60))}
              {history?.more && btn('较早记录', () => nextHistory(historyOffset + 60))}
            </>
          )}
        </ResourceDrawer>
      )}
    </View>
  );
}
function Trend({
  rows,
  peak,
  onPress,
  theme,
}: {
  rows: UsageRow[];
  peak: number;
  onPress: (r: UsageRow) => void;
  theme: ResourceTheme;
}) {
  const [back, move] = useState(0),
    width = 24,
    end = Math.max(1, rows.length - Math.min(back, rows.length - 1)),
    items = rows.slice(Math.max(0, end - width), end);
  return (
    <View style={{ gap: 6 }}>
      <View
        style={{ height: 134, flexDirection: 'row', gap: 3, borderBottomWidth: 1, borderColor: theme.colors.border }}
      >
        {[0, 1, 2, 3].map((i) => (
          <View
            key={i}
            style={{
              position: 'absolute',
              height: 1,
              left: 0,
              right: 0,
              backgroundColor: theme.colors.border,
              opacity: 0.6,
              bottom: i * 30,
            }}
          />
        ))}
        {items.map((r) => (
          <Pressable
            key={r.key}
            onPress={() => onPress(r)}
            accessibilityRole="button"
            accessibilityLabel={r.label + ' ' + count(r)}
            style={{ flex: 1, justifyContent: 'flex-end', alignItems: 'center' }}
          >
            {items.length <= 7 && (
              <Text numberOfLines={1} style={{ fontSize: 10, color: theme.colors.foregroundMuted, marginBottom: 4 }}>
                {compact(count(r))}
              </Text>
            )}
            <View
              style={{
                backgroundColor: theme.colors.accent,
                opacity: 0.8,
                borderTopLeftRadius: 4,
                borderTopRightRadius: 4,
                maxWidth: 44,
                width: '86%',
                height: `${Math.max(2, (count(r) * 82) / peak)}%`,
              }}
            />
          </Pressable>
        ))}
      </View>
      <View style={line}>
        <RText theme={theme} muted size={12}>
          {items[0].label.split(' GMT')[0]}
        </RText>
        <RText theme={theme} muted size={12}>
          {items.at(-1)!.label.split(' GMT')[0]}
        </RText>
      </View>
      <View style={wrap}>
        {end > width && (
          <Pressable onPress={() => move(back + width)} style={{ minHeight: 44 }}>
            <RText theme={theme}>‹ 更早</RText>
          </Pressable>
        )}
        {back > 0 && (
          <Pressable onPress={() => move(Math.max(0, back - width))} style={{ minHeight: 44 }}>
            <RText theme={theme}>更晚 ›</RText>
          </Pressable>
        )}
      </View>
    </View>
  );
}
