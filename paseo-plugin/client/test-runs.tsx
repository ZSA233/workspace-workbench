import { useState, type ReactNode } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { Icon } from './native-components';
import {
  cellNumber, countLabel, durationLabel, durationMs, failureSamples, matchLabel, runLabel, targetTitle,
  filteredActivity, versionGroup, type ActivityFilter,
  runMix, runsInScope, runTone, timestamp, type ObservedRun,
} from './test-observation';
import { Details, disclosure, Evidence, figures, grow, hint, identifierText, line, Link, Version, wrapIdentifier, type UI } from './test-ui';

type Scope = ReturnType<typeof runsInScope>;
type RunProps = { ui: UI; row: ObservedRun };
type Selection = { id: string; at: 'strip' | 'row' | 'sample' };
export type RunFocus = { selected?: Selection; toggle(at: Selection['at'], id: string): void };

function status(ui: UI, row: ObservedRun) {
  const tone = runTone(row);
  return {
    good: { icon: 'CircleCheck', color: ui.tones.good },
    bad: { icon: 'CircleX', color: ui.tones.bad },
    pending: { icon: row.status === 'running' ? 'Clock' : 'CircleAlert', color: ui.c.foregroundMuted },
    skipped: { icon: 'CircleMinus', color: ui.c.foregroundMuted },
    exit: { icon: 'SquareTerminal', color: ui.tones.blue },
  }[tone];
}

function kindLabel(row: ObservedRun, zh: boolean) {
  return { tests: zh ? '测试' : 'Tests', command: zh ? '命令' : 'Command', checks: zh ? '检查' : 'Checks' }[row.kind];
}

function runDescription({ ui, row }: RunProps) {
  return [row.target?.title, row.target?.detail, row.name, kindLabel(row, ui.zh), runLabel(row, ui.zh),
    row.kind !== 'command' && countLabel(row.counts, ui.zh, !row.finishedAt),
    timestamp(row.startedAt), matchLabel(row.match, ui.zh)].filter(Boolean).join(' · ');
}

function RunDetails({ ui, row }: RunProps) {
  const { zh, meta, tones } = ui;
  const [showSamples, toggleSamples] = useState(!row.examples.length);
  const counts = row.kind !== 'command' && countLabel(row.counts, zh, !row.finishedAt);
  const label = runLabel(row, zh);
  return <Details ui={ui}>
    {row.target && !row.examples.some(example => example.endsWith('::' + row.target?.title)) &&
      <Text selectable style={[ui.text, wrapIdentifier, { fontWeight: '600' }]}>{identifierText(row.target.title)}</Text>}
    {row.target?.detail && !row.name.includes(row.target.detail) &&
      <Text selectable style={[meta, wrapIdentifier]}>{identifierText(row.target.detail)}</Text>}
    <View style={{ ...line, flexWrap: 'wrap', columnGap: 10, rowGap: 2 }}>
      <Text selectable style={[ui.text, { fontWeight: '600', flexShrink: 1 }]}>{row.name}</Text>
      <Text style={[meta, { color: status(ui, row).color }]}>
        {zh && row.kind === 'command' && row.status === 'passed' ? label : kindLabel(row, zh) + ' · ' + label}
      </Text>
    </View>
    <Text style={[meta, figures]}>{counts || (zh ? '无分项记录' : 'No case details')}</Text>
    {row.note && <Text selectable style={meta}>{row.note}</Text>}
    {row.examples.map((value, i) => <Evidence key={i} ui={ui} value={value} previous={row.examples[i - 1]} color={tones.bad}/>)}
    <View style={{ height: 1, backgroundColor: tones.line, marginVertical: 3 }}/>
    <RunProvenance ui={ui} row={row}>
      {!!row.samples?.length && <Link ui={ui} open={showSamples} text={(zh ? '通过样本 ' : 'Pass samples ') + row.samples.length}
        onPress={() => toggleSamples(v => !v)}/>}
    </RunProvenance>
    {showSamples && row.samples?.map((value, i) =>
      <Evidence key={'sample' + i} ui={ui} value={value} previous={row.samples?.[i - 1]}/>)}
  </Details>;
}

export function RunProvenance({ ui, row, children }: RunProps & { children?: ReactNode }) {
  const { zh, meta, tones } = ui;
  const [showSource, toggleSource] = useState(false);
  const start = timestamp(row.startedAt);
  const end = row.finishedAt && timestamp(row.finishedAt);
  return <>
    <Text selectable style={meta}>{row.agent ? 'Agent · ' + row.agent : (zh ? '未关联会话' : 'No session association')}</Text>
    <View style={{ ...line, flexWrap: 'wrap', columnGap: 10 }}>
      <Text style={[meta, figures]}>{start}{end && ' → ' + (start.slice(0, 10) === end.slice(0, 10) ? end.slice(11) : end)}</Text>
      {end && <Text style={[meta, figures]}>{durationLabel(durationMs(row))}</Text>}
      <Text style={[meta, figures, { color: row.exitCode ? tones.bad : meta.color }]}>
        {end ? (zh ? '退出码 ' : 'Exit ') + row.exitCode : (zh ? '尚无结束记录' : 'No finish recorded')}
      </Text>
    </View>
    {!row.finishedAt && row.updatedAt && <Text style={meta}>{zh ? '上次采样' : 'Last sample'} · {timestamp(row.updatedAt)}</Text>}
    {row.match !== 'current' && <Text style={meta}>{matchLabel(row.match, zh)}</Text>}
    <View style={{ ...line, columnGap: 18, flexWrap: 'wrap' }}>
      <Link ui={ui} open={showSource} text={zh ? '来源与版本' : 'Source and version'} onPress={() => toggleSource(v => !v)}/>
      {children}
    </View>
    {showSource && <>
      <Text selectable style={meta}>{zh ? '运行' : 'Run'} · {row.id}</Text>
      {row.workingDirectory && <Text style={meta} selectable>{zh ? '启动目录' : 'Working directory'} · {row.workingDirectory}</Text>}
      {row.evidence && <Text style={meta} selectable>{zh ? '仓库内原始摘要' : 'Summary in repository'} · {row.evidence}</Text>}
      {row.match === 'current' && <Text style={meta}>{matchLabel(row.match, zh)}</Text>}
      <Version ui={ui} version={row.version}/>
    </>}
  </>;
}

export function RunStrip({ ui, scope, focus, split, jump }: { ui: UI; scope: Scope; focus: RunFocus; split: boolean; jump?(): void }) {
  const { runs } = scope;
  const { c, zh, tones, width } = ui;
  const capacity = Math.max(1, Math.floor((width * (split ? 0.42 : 1) - ui.pad * 2) / (ui.touch ? 24 : 12)));
  const visible = runs.slice(0, capacity).reverse();
  const mix = runMix(visible, zh);
  const single = runs.length === 1;
  return <View style={{ minWidth: 0, gap: 3, ...(split ? { flex: 0.44, paddingLeft: ui.pad, borderLeftColor: tones.line, borderLeftWidth: 1 } : {}) }}>
    <View style={{ ...line, columnGap: 9, flexWrap: 'wrap' }}>
      <Text style={[ui.text, { fontWeight: '500' }]}>{zh ? '最近运行' : 'Recent runs'}</Text>
      <Text style={[ui.meta, figures]}>{visible.length}{zh ? ' 次' : ''}</Text>
      {!!mix && !ui.phone && <Text testID="test-activity-mix" style={[ui.meta, figures, { marginLeft: 'auto' }]}>{mix}</Text>}
      {jump && <Pressable testID="test-jump" accessibilityRole="button" onPress={jump}
        accessibilityLabel={zh ? '前往运行记录' : 'Jump to runs'} hitSlop={6}
        style={{ ...line, marginLeft: 'auto', gap: 3, minHeight: 28 }}>
        <Text style={[ui.meta, { color: tones.blue }]}>{zh ? '看记录' : 'View runs'}</Text>
        <Icon name="ChevronsDown" size={13} color={tones.blue}/>
      </Pressable>}
    </View>
    <View style={{ ...line, minHeight: ui.touch ? 38 : 30 }}>
      {visible.map(row => {
        const label = runDescription({ ui, row });
        const active = focus.selected?.id === row.id;
        const { color, icon } = status(ui, row);
        return <Pressable key={row.id} testID={'test-strip-' + row.id} accessibilityRole="button"
          accessibilityLabel={label} {...disclosure(active && focus.selected?.at === 'strip')}
          {...hint(label)} onPress={() => focus.toggle('strip', row.id)}
          style={({ hovered, pressed }: any) => ({ ...grow, maxWidth: single ? undefined : 55, paddingHorizontal: visible.length > 25 ? 1 : 2, minHeight: ui.touch ? 40 : 30,
            justifyContent: 'center', borderBottomWidth: 2, borderBottomColor: active || hovered || pressed ? c.foreground : 'transparent' })}>
          {single ? <View style={{ ...line, gap: 7 }}>
            <Icon name={icon} size={16} color={color}/>
            <Text style={[ui.text, grow]} numberOfLines={1}>{targetTitle(row)}</Text>
            <Text style={ui.meta}>{timestamp(row.startedAt).slice(11, 16)}</Text>
            <Icon name={active ? 'ChevronDown' : 'ChevronRight'} size={13} color={c.foregroundMuted}/>
          </View> : <View style={{ backgroundColor: color, height: ui.phone ? 15 : ui.roomy ? 17 : 14,
            borderRadius: 4, alignItems: 'center', justifyContent: 'center' }}>
            {icon !== 'CircleCheck' && <Icon name={icon === 'CircleX' ? 'X' : icon} color={c.surface0} size={visible.length > 25 ? 10 : 12}/>}
          </View>}
        </Pressable>;
      })}
    </View>
  </View>;
}

export function StripDetail({ ui, scope, focus }: { ui: UI; scope: Scope; focus: RunFocus }) {
  const row = focus.selected?.at === 'strip' && scope.runs.find(run => run.id === focus.selected?.id);
  if (!row) return null;
  return <View style={{ paddingHorizontal: ui.pad, paddingBottom: 10 }}>
    <RunDetails key={row.id} ui={ui} row={row}/>
  </View>;
}

export function FailureList({ ui, scope, focus }: { ui: UI; scope: Scope; focus: RunFocus }) {
  const samples = failureSamples(scope.runs);
  if (!samples.length) return null;
  return <View style={{ borderTopWidth: 1, borderTopColor: ui.tones.line, paddingVertical: 12, gap: 3 }}>
    <Text accessibilityRole="header" style={ui.heading}>{ui.zh ? '失败样本' : 'Failure samples'}</Text>
    {samples.map(({ row, example, name }) => {
      const open = focus.selected?.at === 'sample' && focus.selected.id === example;
      return <View key={example}>
        <Pressable accessibilityRole="button" accessibilityLabel={example} {...disclosure(open)}
          onPress={() => focus.toggle('sample', example)} {...hint(example)}
          style={({ hovered, pressed }: any) => ({ ...line, gap: 9, minHeight: ui.rowHeight, paddingHorizontal: 3,
            backgroundColor: open ? ui.tones.selected : hovered || pressed ? ui.tones.hover : undefined })}>
          <Icon name="File" size={15} color={ui.c.foregroundMuted}/>
          <Text numberOfLines={2} style={[ui.text, grow, wrapIdentifier]}>{identifierText(name)}</Text>
          <Icon name={open ? 'ChevronDown' : 'ChevronRight'} size={14} color={ui.c.foregroundMuted}/>
        </Pressable>
        {open && <RunDetails key={row.id} ui={ui} row={row}/>}
      </View>;
    })}
  </View>;
}

function Filter({ ui, id, selected, label, onPress, children }: {
  ui: UI; id: string; selected: boolean; label: string; onPress(): void; children: ReactNode;
}) {
  return <Pressable testID={id} accessibilityRole="button" accessibilityState={{ selected }} accessibilityLabel={label}
    {...(Platform.OS === 'web' && id !== 'test-scope' ? { 'aria-pressed': selected } : {})}
    {...hint(label)} onPress={onPress} style={({ hovered, pressed }: any) => ({
      ...line, justifyContent: 'center', gap: 5, paddingHorizontal: ui.phone ? 9 : 12, minHeight: ui.touch ? 40 : 29,
      borderWidth: 1, borderRadius: 6, borderColor: selected ? ui.tones.blue : ui.tones.track,
      backgroundColor: selected ? ui.tones.selected : hovered || pressed ? ui.tones.hover : ui.c.surface1,
    })}>
    <Text style={[ui.text, { color: selected ? ui.tones.blue : ui.c.foreground, fontWeight: selected ? '600' : '400' }]}>{children}</Text>
    {id === 'test-scope' && <Icon name="ArrowLeftRight" size={13} color={ui.c.foregroundMuted}/>}
  </Pressable>;
}

function columns(ui: UI, runs: ObservedRun[], sidebar: boolean) {
  const panel = (ui.wide && sidebar ? ui.width * 0.63 : ui.width) - ui.pad * 2;
  const skip = runs.some(row => row.kind !== 'command' && row.counts.skipped);
  const units = runs.some(row => row.target?.unit);
  const compact = panel < 535;
  const small = panel < (skip ? 415 : 368);
  const roomy = panel >= 650;
  const cell = (width: number) => ({ width, textAlign: 'right' as const });
  return {
    compact, small, roomy, skip, units,
    unit: cell(ui.zh ? 31 : compact ? 35 : 54),
    passed: cell(compact ? 42 : 57),
    other: cell(compact ? 32 : ui.zh ? 43 : 53),
    time: cell(compact ? 44 : 55),
    duration: cell(compact ? 51 : roomy ? ui.width >= 1240 ? 144 : 119 : 64),
    gap: small ? 3 : compact ? 5 : 8,
  };
}

type Columns = ReturnType<typeof columns>;

function Header({ ui, col }: { ui: UI; col: Columns }) {
  const { zh, meta, tones } = ui;
  return <View style={{ ...line, backgroundColor: ui.c.surface1, paddingHorizontal: 5, minHeight: 32,
    borderColor: tones.line, borderTopWidth: 1, gap: col.gap }}>
    <Text style={[meta, grow]}>{zh ? '任务' : 'Run'}</Text>
    {col.units && <Text style={[meta, col.unit]}>{zh ? '单位' : 'Unit'}</Text>}
    <Text style={[meta, col.passed]}>{zh ? '通过' : col.compact ? 'Pass' : 'Passed'}</Text>
    <Text style={[meta, col.other]}>{zh ? '失败' : col.compact ? 'Fail' : 'Failed'}</Text>
    {col.skip && <Text style={[meta, col.other]}>{zh ? '跳过' : col.compact ? 'Skip' : 'Skipped'}</Text>}
    {!col.small && <Text style={[meta, col.duration, { textAlign: col.roomy ? 'center' : 'right' }]}>{zh ? '耗时' : col.compact ? 'Took' : 'Duration'}</Text>}
    <Text style={[meta, col.time]}>{zh ? '时间' : 'Start'}</Text>
    {!col.compact && <View style={{ width: 14 }}/>}
  </View>;
}

// Preserve both the beginning and the distinguishing suffix of long identifiers.
// On the web, textWrap:balance overrides React Native's single-line ellipsis.
function TaskName({ ui, row }: RunProps) {
  const title = targetTitle(row);
  const style = [ui.text, ui.width < 360 && { fontSize: 12, lineHeight: 17 }];
  if (!row.target) return <Text style={[style, wrapIdentifier]} numberOfLines={2}>{identifierText(title)}</Text>;
  const slash = title.lastIndexOf('/');
  const split = slash > 0 && title.length - slash <= 14 && ui.width >= 380 ? slash :
    title.length - (ui.width < 380 ? 8 : 12);
  if (title.length <= 15 || !/^[!-~]+$/.test(title))
    return <Text style={style} numberOfLines={1}>{title}</Text>;
  return <View style={line}>
    <Text style={[style, { flexShrink: 1, minWidth: 0 }]} numberOfLines={1}>{title.slice(0, split)}</Text>
    <Text style={[style, { flexShrink: 0, maxWidth: '62%' }]} numberOfLines={1}>{title.slice(split)}</Text>
  </View>;
}

function RunRow({ ui, row, focus, maxMs, today, col }: RunProps & { focus: RunFocus; maxMs: number; today: string; col: Columns }) {
  const { zh, c, tones, meta, text } = ui;
  const label = runDescription({ ui, row });
  const { icon, color } = status(ui, row);
  const open = focus.selected?.at === 'row' && focus.selected.id === row.id;
  const ms = durationMs(row);
  const date = timestamp(row.startedAt);
  const kind = row.kind !== 'tests' ? kindLabel(row, zh) : '';
  const state = !['passed', 'failed'].includes(row.status) || !row.counts.failed && !row.counts.passed ? runLabel(row, zh) : '';
  const unit = row.target?.unit;
  const unitLabel = unit && { packages: zh ? '包' : col.compact ? 'pkg' : 'pkgs',
    cases: zh ? '用例' : col.compact ? 'case' : 'cases', checks: zh ? '检查' : 'check' }[unit];
  const details = [
    !row.target && !(zh && row.kind === 'command' && row.status === 'passed') && kind,
    !(row.target && (row.kind === 'command' && row.status === 'passed' ||
      row.status === 'running' && !row.counts.failed)) && state,
    !!row.counts.not_run && row.kind !== 'command' && (row.counts.not_run + (row.finishedAt ? (zh ? ' 未运行' : ' not run') : (zh ? ' 待报告' : ' pending'))),
  ].filter(Boolean).join(' · ');
  const count = (n: number, type: 'passed' | 'other', tone?: string) => {
    const value = row.kind === 'command' ? 0 : n;
    return <Text style={[text, figures, col[type], { fontSize: col.compact ? 12 : text.fontSize, color: value ? tone || c.foreground : c.foregroundMuted }]}>
      {value ? cellNumber(value, type === 'passed' ? 6 : col.compact ? 4 : 5) : '–'}
    </Text>;
  };
  return <View>
    <Pressable testID={'test-run-' + row.id} accessibilityRole="button" accessibilityLabel={label} {...hint(label)}
      {...disclosure(open)} onPress={() => focus.toggle('row', row.id)}
      style={({ hovered, pressed }: any) => ({ ...line, paddingHorizontal: 5, minHeight: ui.rowHeight, gap: col.gap,
        borderTopWidth: 1, borderTopColor: tones.line, paddingVertical: details ? 4 : 2,
        backgroundColor: open ? tones.selected : hovered || pressed ? tones.hover : undefined })}>
      <View style={{ ...line, ...grow, gap: col.compact ? 6 : 10 }}>
        <Icon name={icon} color={color} size={col.compact ? 15 : 17}/>
        <View style={grow}>
          <TaskName ui={ui} row={row}/>
          {!!details && <Text numberOfLines={1} style={meta}>{details}</Text>}
        </View>
      </View>
      {col.units && <Text style={[meta, col.unit]}>{unitLabel || ''}</Text>}
      {count(row.counts.passed, 'passed')}
      {count(row.counts.failed, 'other', tones.bad)}
      {col.skip && count(row.counts.skipped, 'other', c.foregroundMuted)}
      {!col.small && <View style={{ ...line, width: col.duration.width, justifyContent: 'flex-end', gap: 8 }}>
        {col.roomy && <View style={{ ...grow, height: 5, borderRadius: 3, backgroundColor: tones.track }}>
          {!!ms && <View style={{ height: 5, width: (100 * ms / maxMs) + '%' as `${number}%`, minWidth: 2, borderRadius: 3, backgroundColor: tones.blue }}/>}
        </View>}
        <Text style={[text, figures, { fontSize: ui.width >= 1240 ? 13 : 12, width: col.roomy ? 57 : undefined, textAlign: 'right' }]}>{durationLabel(ms)}</Text>
      </View>}
      <View style={{ width: col.time.width, alignItems: 'flex-end' }}>
        <Text style={[meta, figures, { color: c.foreground }]}>{date.slice(11, 16)}</Text>
        {date.slice(0, 10) !== today && <Text style={[meta, figures]}>{date.slice(5, 10)}</Text>}
        {col.small && date.slice(0, 10) === today && ms !== null && <Text numberOfLines={1} style={[meta, figures, {fontSize: 11}]}>{durationLabel(ms)}</Text>}
      </View>
      {!col.compact && <Icon name={open ? 'ChevronDown' : 'ChevronRight'} size={14} color={c.foregroundMuted}/>}
    </Pressable>
    {open && <RunDetails key={row.id} ui={ui} row={row}/>}
  </View>;
}

const pageSize = 16;
export function History({ ui, scope, focus, total, sidebar, position, switchScope }: {
  ui: UI; scope: Scope; focus: RunFocus; total: number; sidebar: boolean; position(y: number): void; switchScope(): void;
}) {
  const [filter, setFilter] = useState<ActivityFilter>('all');
  const [limit, setLimit] = useState(pageSize);
  const { zh, tones } = ui;
  const { runs, failed, pending, canSwitch, matching } = scope;
  const today = timestamp(new Date().toISOString()).slice(0, 10);
  const visible = filteredActivity(runs, filter);
  const col = columns(ui, runs, sidebar);
  const groups = visible.map((row, i) => versionGroup(row, visible[i - 1], zh));
  const headings = groups.filter(Boolean);
  // Interleaved revisions should not produce one extra line for every run.
  const grouped = headings.length > 1 && new Set(headings).size === headings.length;
  const maxMs = runs.reduce((max, row) => Math.max(durationMs(row) || 0, max), 1);
  const select = (next: ActivityFilter) => { setFilter(next); setLimit(pageSize); };
  const current = zh ? '当前提交' : 'Current';
  const all = zh ? '全部版本' : 'All versions';
  return <View onLayout={event => position(event.nativeEvent.layout.y)}
    style={{ paddingHorizontal: ui.pad, paddingBottom: 14, ...(ui.wide ? { flex: sidebar ? 0.63 : 1, minWidth: 0 } : {}) }}>
    <View style={{ ...line, flexWrap: 'wrap', justifyContent: 'space-between', gap: 8, paddingVertical: 12 }}>
      <View style={{ ...line, gap: 8 }}>
        <Text accessibilityRole="header" style={ui.heading}>{zh ? '运行记录' : 'Run history'}</Text>
        <Text style={[ui.text, figures, { color: ui.c.foregroundMuted }]}>
          <Text testID="test-runs-count">{visible.length}</Text>{canSwitch && matching && ' / ' + total}
        </Text>
      </View>
      <View style={{ ...line, flexWrap: 'wrap', gap: 7 }}>
        {(failed + pending > 0 || filter !== 'all') && <>
          <Filter ui={ui} id="test-all" selected={filter === 'all'} label={zh ? '查看全部' : 'View all'} onPress={() => select('all')}>
            {zh ? '全部' : 'All'}
          </Filter>
          {(failed > 0 || filter === 'failures') && <Filter ui={ui} id="test-issues" selected={filter === 'failures'}
            label={zh ? '只看失败' : 'Failures only'} onPress={() => select('failures')}>
            {zh ? '失败' : 'Failed'} <Text style={{ color: tones.bad }}>{failed}</Text>
          </Filter>}
          {(pending > 0 || filter === 'pending') && <Filter ui={ui} id="test-pending" selected={filter === 'pending'}
            label={zh ? '只看未完成' : 'Unfinished only'} onPress={() => select('pending')}>
            {zh ? '未完成' : 'Unfinished'} {pending}
          </Filter>}
        </>}
        {canSwitch ? <Filter ui={ui} id="test-scope" selected={false} onPress={() => { select('all'); switchScope(); }}
          label={matching ? (zh ? '含旧版本' : 'Include older versions') + ' (' + total + ')' : (zh ? '只看当前提交' : 'Matching commits only')}>
          {matching ? current : all}
        </Filter> : !!runs.length && <Text style={ui.meta}>{headings.length === 1 ? headings[0] : all}</Text>}
      </View>
    </View>
    {visible.length ? <>
      <Header ui={ui} col={col}/>
      {visible.slice(0, limit).map((row, index) => {
        const group = grouped && groups[index];
        return <View key={row.id}>
          {!!group && <View testID={'test-group-' + row.id} style={{ ...line, gap: 6, paddingHorizontal: 5, minHeight: 26,
            borderTopWidth: 1, borderTopColor: tones.line, backgroundColor: ui.c.surface1 }}>
            <Icon name="GitCommitHorizontal" size={14} color={ui.c.foregroundMuted}/>
            <Text style={ui.meta}>{group}</Text>
          </View>}
          <RunRow ui={ui} row={row} col={col} focus={focus} maxMs={maxMs} today={today}/>
        </View>;
      })}
      {visible.length > limit && <Link ui={ui} text={(zh ? '更多记录' : 'More runs') + ' (' + (visible.length - limit) + ')'} onPress={() => setLimit(n => n + pageSize)}/>}
    </> : <Text style={ui.meta}>{filter !== 'all' ? (zh ? '没有符合筛选的运行' : 'No matching runs') : (zh ? '未收到运行记录' : 'No runs reported')}</Text>}
  </View>;
}
