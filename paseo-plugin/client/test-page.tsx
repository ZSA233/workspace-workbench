import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View, type ScrollView as ScrollHandle } from 'react-native';
import { useRpc, type PluginWorkspacePanelProps } from '@getpaseo/plugin/client';
import { observerQuery } from '../shared/observer';
import type { TestObservation, TestSource } from '../shared/test-observation';
import { Icon, ScrollView } from './native-components';
import { EmptyState } from './components/empty-state';
import { useRefreshOnForeground } from './foreground-refresh';
import { matchLabel, methodText, numberLabel, reviewTarget, runsInScope, selectedSource, testSections, timestamp, type Review } from './test-observation';
import { Details, figures, grow, Info, line, testUI, Version, type UI } from './test-ui';
import { ChangedTests, Expectations } from './test-review';
import { FailureList, History, RunStrip, StripDetail, type RunFocus } from './test-runs';

type Display = { zh: boolean; c: PluginWorkspacePanelProps['theme']['colors'] };
type Props = Display & {
  project: string; workspace: string; instance?: string; enabled: boolean; refresh: number;
  onState(busy: boolean, failed: boolean): void;
};

export default function TestPage({ project, workspace, instance, enabled, refresh, onState, zh, c }: Props) {
  const query = useRpc(observerQuery);
  const scroll = useRef<ScrollHandle>(null);
  const [data, set] = useState<TestObservation | null>();
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [provider, setProvider] = useState<string>();
  const [focus, setFocus] = useState(0);
  const previous = useRef({ refresh, focus });
  useRefreshOnForeground(enabled && !!workspace && !!instance, () => setFocus(n => n + 1));
  useEffect(() => {
    if (!enabled || !workspace || !instance) return;
    let active = true;
    const trigger = previous.current.refresh !== refresh ? 'manual' : previous.current.focus !== focus ? 'focus' : 'open';
    previous.current = { refresh, focus };
    onState(true, false);
    void query({ method: 'workspace.tests', projectConfig: project, params: { workspaceId: workspace, instanceKey: instance },
      io: { source: 'workspace', trigger } }).then(result => {
      if (!active) return;
      const view = result.result as TestObservation | undefined;
      if (!result.ok || view?.workspaceId !== workspace || view.instanceKey !== instance) throw Error('unavailable');
      set(view);
      onState(false, false);
    }).catch(() => {
      if (active) { set(null); onState(false, true); }
    });
    return () => { active = false; onState(false, false); };
  }, [project, instance, workspace, query, enabled, refresh, focus, onState]);
  if (!instance || !workspace) return <EmptyState colors={c} icon="Folder"
    title={zh ? '请选择可用的工作区' : 'Select an available workspace'}/>;
  if (data === undefined) return <ActivityIndicator color={c.foregroundMuted} style={{ margin: 18 }}/>;
  if (!data) return <EmptyState colors={c} icon="CircleAlert" warning title={zh ? '无法读取测试记录' : 'Test records unavailable'}
    detail={zh ? '请刷新工作区重试。' : 'Refresh the workspace to try again.'}/>;
  const ui = testUI(c, zh, size.width, size.height);
  const current = selectedSource(data.sources, provider);
  return <ScrollView ref={scroll} testID="workbench-tests" style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1 }}
    onLayout={event => {
      const { width, height } = event.nativeEvent.layout;
      setSize({ width: Math.floor(width), height: Math.floor(height) });
    }}>
    {data.truncated && <Text style={{ color: ui.tones.warn, padding: 12 }}>{zh ? '已达到读取上限，部分来源未显示。' : 'Some sources could not be shown.'}</Text>}
    {!data.sources.length && <EmptyState colors={c} icon="FlaskConical"
      title={zh ? '未收到测试记录' : 'No test records received'}
      detail={zh ? '没有记录，无法判断是否做过测试。' :
        'The project or command may not be connected. Test execution is unknown.'}/>}
    {current && data.sources.length > 1 &&
      <SourcePicker ui={ui} sources={data.sources} current={current} select={setProvider}/>}
    {current && <Source key={current.repository} source={current} ui={ui} multi={data.sources.length > 1}
      jump={y => scroll.current?.scrollTo({ y, animated: false })}/>}
  </ScrollView>;
}

function SourcePicker({ ui, sources, current, select }: {
  ui: UI; sources: TestSource[]; current: TestSource; select(repository: string): void;
}) {
  const { c, text, meta, pad, tones, zh } = ui;
  return <View style={{ ...line, flexWrap: 'wrap', gap: 5, paddingHorizontal: pad, paddingTop: 8, paddingBottom: 4 }}>
    {sources.map(source => {
      const active = current === source;
      const name = sources.some(other => other !== source && other.provider === source.provider) ?
        source.repository : source.provider;
      const scope = runsInScope(source.runs, false);
      const alert = source.invalid.length || scope.failed || source.review?.counts.failed;
      const label = name + (source.review ? ' · ' + source.review.scope : '');
      return <Pressable key={source.repository} testID={'test-source-' + source.repository}
        accessibilityRole="button" accessibilityState={{ selected: active }} accessibilityLabel={label +
          (alert ? zh ? '，有异常' : ', issues' : '')} onPress={() => select(source.repository)}
        style={({ hovered, pressed }: any) => ({ ...line, gap: 7, maxWidth: '100%', minHeight: ui.touch ? 44 : 32,
          paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, borderColor: active ? tones.blue : tones.line,
          backgroundColor: active ? tones.selected : hovered || pressed ? tones.hover : 'transparent' })}>
        <Text numberOfLines={1} style={[text, { flexShrink: 1, fontWeight: active ? '600' : '500',
          color: active ? c.foreground : c.foregroundMuted }]}>{label}</Text>
        {!!scope.runs.length && <Text style={[meta, figures]}>{scope.runs.length}</Text>}
        {!!alert && <Icon name="CircleAlert" size={14} color={tones.bad}/>}
      </Pressable>;
    })}
  </View>;
}

function Metadata({ ui, source, scope, multi }: { ui: UI; source: TestSource; multi: boolean; scope: ReturnType<typeof runsInScope> }) {
  const [info, toggle] = useState(false);
  const { provider, review, repository, invalid } = source;
  const { text, meta, c, zh, tones, pad, phone } = ui;
  const summary = review && methodText(review, 'summary', zh);
  const explanation = review && methodText(review, 'counts', zh);
  const divider = <View style={{ width: 1, height: 14, backgroundColor: tones.track }}/>;
  const warn = [meta, { color: tones.warn }];
  const target = reviewTarget(source);
  const version = review?.match;
  const asOf = review && timestamp(review.asOf);
  const today = asOf && asOf.slice(0, 10) === timestamp(new Date().toISOString()).slice(0, 10);
  const age = version && version !== 'current' ? {
    changed: zh ? '历史统计' : 'Earlier revision',
    dirty: zh ? '有未提交改动' : 'Uncommitted changes',
    unknown: zh ? '版本待核对' : 'Unverified version',
  }[version] : '';
  const extra = review?.newer ? source.runs.filter(run =>
    Date.parse(run.finishedAt ?? run.updatedAt ?? run.startedAt) > Date.parse(review.asOf)).length : 0;
  const context = [age, extra && (zh ? '另有 ' + extra + ' 次运行未计入' : extra + ' newer runs excluded'),
    review?.differentBase && (zh ? '基线已变化' : 'Baseline changed'),
    review && !review.executions && (zh ? '暂无可核对明细' : 'No verified details')].filter(Boolean).join(' · ');
  const warnings = [
    invalid.length && (zh ? '部分记录格式异常，已忽略' : 'Invalid records omitted') + ' · ' + invalid.join(', '),
    ...(review?.limits ?? []),
  ].filter((v): v is string => !!v);
  return <View style={{ paddingHorizontal: pad, paddingVertical: phone ? 1 : 6 }}>
    <View style={{ ...line, gap: phone ? 9 : 14, minHeight: 34 }}>
      {!multi && <Text style={[text, { maxWidth: phone ? '33%' : '19%', fontWeight: '600' }]} numberOfLines={1}>{provider}</Text>}
      {(!phone || !review) && !multi && repository !== provider.toLowerCase() && <Text style={[meta, { flexShrink: 1, maxWidth: '15%' }]} numberOfLines={1}>{repository}</Text>}
      {multi && !review && <Text style={meta} numberOfLines={1}>{repository}</Text>}
      {review && <>
        {!multi && <>{divider}
        <Text style={[text, { flexShrink: 1, maxWidth: phone ? '24%' : '18%', color: c.foregroundMuted }]} numberOfLines={1}>{review.scope}</Text>
        {divider}</>}
        {(!phone || multi) && !target && <Icon name="GitBranch" size={15} color={c.foregroundMuted}/>}
        <Text style={[text, { flexShrink: 1, maxWidth: target ? '47%' : phone ? '35%' : '21%' }]}
          numberOfLines={1} ellipsizeMode="head">{target?.title ?? review.baseRef}</Text>
        {ui.width >= 720 && <>
          {divider}
          <Icon name="GitCommitHorizontal" size={16} color={c.foregroundMuted}/>
          <Text style={[text, figures]} numberOfLines={1}>{review.version.id.slice(0, 8)}</Text>
        </>}
      </>}
      <View style={grow}/>
      {review && ui.width >= 910 && !!review.executions &&
        <Text style={[meta, figures, { flexShrink: 1 }]} numberOfLines={1}>{summary ? summary + ' · ' : ''}
          {review.executions}{zh ? ' 次纳入复核' : review.executions === 1 ? ' run reviewed' : ' runs reviewed'}</Text>}
      {review && multi && ui.width >= 480 && ui.width < 910 && !!summary &&
        <Text style={[meta, {flexShrink: 1}]} numberOfLines={1}>{summary}</Text>}
      {review && (!phone || multi || ui.width >= 410) && <View style={{ ...line, gap: 7, flexShrink: 0 }}>
        <Icon name="Clock" size={15} color={c.foregroundMuted}/>
        <Text style={[phone ? meta : text, figures]}>{asOf?.slice(phone && today ? 11 : 5, 16)}</Text>
      </View>}
      <Info ui={ui} label={zh ? '来源、版本与统计口径' : 'Source, version and counting method'}
        open={info} onPress={() => toggle(v => !v)}/>
    </View>
    {!!context && <View testID="test-review-context" style={{ ...line, gap: 6, paddingBottom: 5 }}>
      <Icon name="History" size={14} color={c.foregroundMuted}/>
      <Text style={[meta, { flexShrink: 1 }]}>{context}</Text>
    </View>}
    {!!warnings.length && <View style={{ ...line, gap: 8, paddingVertical: 5 }}>
      <Icon name="CircleAlert" size={16} color={tones.warn}/>
      <View style={grow}>{warnings.map((item, i) => <Text key={i} style={warn}>{item}</Text>)}</View>
    </View>}
    {info && <Details ui={ui}>
      <Text selectable style={text}>{provider} · {repository}</Text>
      {target && <Text selectable style={text}>{target.title} {target.detail}</Text>}
      {review?.newer && <Text style={meta}>{zh ? '有更新的运行，尚未纳入复核。' : 'Newer activity is not included in this review.'}</Text>}
      {scope.uniformMatch && scope.uniformMatch !== review?.match && <Text style={meta}>{matchLabel(scope.uniformMatch, zh)}</Text>}
      {review && <>
        <Text style={text} selectable>{zh ? '版本复核' : 'Version review'} · {review.scope} · {timestamp(review.asOf)} · {matchLabel(review.match, zh)}</Text>
        <Text style={meta}>{review.executions}{zh ? ' 次运行参与复核' : review.executions === 1 ? ' run reviewed' : ' runs reviewed'}
          {explanation ? ' · ' + explanation : ''}</Text>
        <Version ui={ui} version={review.version}/>
        <Text selectable style={meta}>{zh ? '对比基线' : 'Baseline'} · {review.baseRef}</Text>
        {review.bases.map(base => <Text key={base.path} style={meta} selectable>{base.path} · {base.head.slice(0, 12)}</Text>)}
      </>}
      <Text style={meta}>{zh ? '只展示项目采集的记录。运行按启动时间排列，色带右端是最近一次。检查与命令单列，命令成功不能证明测试通过。' :
        'Reported activity only. The latest start is on the right. Checks and commands are separate. A zero exit code alone cannot confirm tests.'}</Text>
    </Details>}
  </View>;
}

function Metrics({ ui, review, split }: { ui: UI; review: Review; split: boolean }) {
  const { c, tones, width, phone, zh } = ui;
  const { passed, failed, skipped, not_run } = review.counts;
  const executed = review.unit === 'packages' ? (zh ? '已测包' : 'Packages') :
    review.unit === 'checks' ? (zh ? '已检查' : 'Checks') : (zh ? '已执行' : 'Executed');
  const stats = [
    { key: 'executed', label: executed, value: passed + failed, color: c.foreground, icon: 'Play' },
    { key: 'passed', label: zh ? '通过' : 'Passed', value: passed, color: tones.good, icon: 'Check' },
    { key: 'failed', label: zh ? '失败' : 'Failed', value: failed, color: tones.bad, icon: 'CircleX' },
    { key: 'skipped', label: zh ? '跳过' : 'Skipped', value: skipped, color: c.foregroundMuted, icon: 'CircleMinus' },
  ];
  const largest = Math.max(...stats.map(s => numberLabel(s.value).length));
  const iconSize = phone || largest > 7 ? 0 : ui.roomy ? 21 : 19;
  const gap = 6;
  const digits = Math.min(ui.roomy ? 34 : phone ? 22 : 27,
    Math.max(15, Math.floor(((split ? width * 0.56 : width) / 4 - (iconSize ? 46 : 16)) / (largest * 0.61))));
  const wrap = largest > 7 && (phone || largest > 10);
  return <View style={split ? { flex: 0.56, minWidth: 0 } : {}}>
    <View accessibilityLabel={methodText(review, 'summary', zh) || (zh ? '项目统计' : 'Reported totals')} style={{ ...line, flexWrap: 'wrap', rowGap: 12 }}>
      {stats.map(({ key, label, value, color, icon: name }, i) => <View key={key} testID={'test-metric-' + key}
        style={{ gap: 5, alignItems: phone ? 'center' : 'flex-start',
          ...(wrap ? { width: '50%' } : { flex: i < 2 ? 1.16 : 1 }), borderLeftWidth: i % (wrap ? 2 : 4) ? 1 : 0,
          paddingLeft: i && !phone ? ui.pad : 0, borderLeftColor: tones.line }}>
        <Text style={[ui.meta, { fontSize: ui.roomy ? 14 : 12, color: c.foreground, fontWeight: '500',
          paddingLeft: iconSize ? iconSize + gap : 0 }]}>{label}</Text>
        <View style={{ ...line, gap }}>
          {!!iconSize && <Icon name={name} size={iconSize} color={value ? color : c.foregroundMuted}/>}
          <Text style={[figures, { color: value ? color : c.foregroundMuted, fontSize: digits, fontWeight: '600', lineHeight: digits + 6 }]}>{numberLabel(value)}</Text>
        </View>
      </View>)}
    </View>
    {!!not_run && <Text style={[ui.meta, { marginTop: 7, color: tones.warn }]}>{numberLabel(not_run)}{zh ? ' 未运行' : ' not run'}</Text>}
  </View>;
}

function Source({ ui, source, jump, multi }: { ui: UI; source: TestSource; multi: boolean; jump(y: number): void }) {
  // Account for the provider selector and changes to the panel width.
  const offsets = useRef({ source: 0, body: 0, history: 0 });
  const [history, setHistory] = useState(false);
  const [selected, select] = useState<RunFocus['selected']>();
  const { review } = source;
  const { tones, wide, pad } = ui;
  const scope = runsInScope(source.runs, history);
  const focus: RunFocus = {
    selected,
    toggle: (at, id) => select(old => old?.at === at && old.id === id ? undefined : { at, id }),
  };
  const sections = testSections(source);
  const sidebar = sections.changes || sections.selection || wide && scope.runs.some(row => row.examples.length);
  const paired = sections.changes && sections.selection && (!wide || !sections.history) && ui.width >= 680;
  const showStrip = scope.runs.length > 1 || (sidebar && !!review && scope.runs.length > 0);
  const split = wide && sections.metrics && showStrip;
  const toHistory = () => jump(offsets.current.source + offsets.current.body + offsets.current.history);
  return <View style={{ borderBottomWidth: 1, borderBottomColor: tones.line }}
    onLayout={event => { offsets.current.source = event.nativeEvent.layout.y; }}>
    <Metadata ui={ui} source={source} scope={scope} multi={multi}/>
    {(!!review?.executions || showStrip) && <View style={{
      flexDirection: split ? 'row' : 'column', paddingHorizontal: pad, paddingTop: ui.roomy ? 16 : 10,
      paddingBottom: ui.phone ? 6 : ui.roomy ? 22 : 18, gap: split ? 0 : 14, alignItems: split ? 'center' : 'stretch',
    }}>
      {!!review?.executions && <Metrics ui={ui} review={review} split={split}/>}
      {showStrip && <RunStrip ui={ui} split={split} scope={scope} focus={focus}
        jump={!wide && sidebar ? toHistory : undefined}/>}
    </View>}
    <StripDetail ui={ui} scope={scope} focus={focus}/>
    <View style={{ flexDirection: wide && sections.history ? 'row' : 'column', borderTopWidth: 1, borderTopColor: tones.line }}
      onLayout={event => { offsets.current.body = event.nativeEvent.layout.y; }}>
      {sidebar && <View style={{ paddingHorizontal: pad, borderColor: tones.line, ...(wide && sections.history ?
        { flex: 0.37, minWidth: 0, borderRightWidth: 1 } : { borderBottomWidth: 1 }) }}>
        {review && <View style={paired ? { flexDirection: 'row', gap: pad * 2 } : {}}>
          {sections.changes && <View style={paired ? { flex: 0.45, minWidth: 0 } : {}}><ChangedTests ui={ui} review={review} runs={source.runs}/></View>}
          {sections.selection && review.expectations && <View style={paired ? { flex: 0.55, minWidth: 0 } : {}}>
            <Expectations ui={ui} value={review.expectations} note={methodText(review, 'expectations', ui.zh)} divider={sections.changes && !paired}/>
          </View>}
        </View>}
        {wide && <FailureList ui={ui} scope={scope} focus={focus}/>}
      </View>}
      {sections.history && <History ui={ui} sidebar={sidebar} position={y => { offsets.current.history = y; }} scope={scope} total={source.runs.length} focus={focus} switchScope={() => {
        select(undefined);
        setHistory(v => !v);
      }}/>}
      {!sections.history && !review && !source.invalid.length && <Text style={[ui.meta, { padding: pad }]}>
        {ui.zh ? '暂无执行记录' : 'No activity yet'}
      </Text>}
      {!wide && <View style={{ paddingHorizontal: pad }}><FailureList ui={ui} scope={scope} focus={focus}/></View>}
    </View>
  </View>;
}
