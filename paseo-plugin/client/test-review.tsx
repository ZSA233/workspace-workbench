import { useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Icon } from './native-components';
import { cellNumber, methodText, numberLabel, reviewedRuns, runTitle, timestamp, type ObservedRun, type Review } from './test-observation';
import { RunProvenance } from './test-runs';
import { Details, disclosure, Evidence, figures, grow, hint, identifierText, Info, line, Link, type UI } from './test-ui';

type Changes = NonNullable<Review['changes']>;
type Kind = 'added' | 'modified';
type Selection = NonNullable<Review['expectations']>[number];

type ChangeProps = { ui: UI; value: Changes; kind: Kind; byId: ReadonlyMap<string, ObservedRun>; note: string };

function ChangeOrigin({ ui, row, test, state, color }: {
  ui: UI; row: ObservedRun; test: string; state: string; color: string;
}) {
  const [open, toggle] = useState(false);
  const { zh, meta, tones } = ui;
  const start = timestamp(row.startedAt);
  const label = [test, state, zh ? '查看运行' : 'View run', row.name, start].join(' · ');
  return <>
    <Pressable testID="test-change-origin" accessibilityRole="button" accessibilityLabel={label}
      {...disclosure(open)} onPress={() => toggle(v => !v)} {...hint(label)}
      style={({ hovered, pressed }: any) => ({ ...line, minHeight: ui.touch ? 40 : 26, gap: 7,
        backgroundColor: open ? tones.selected : hovered || pressed ? tones.hover : undefined })}>
      <Text style={[meta, { color }]}>{state}</Text>
      <Text style={[meta, grow, { color: tones.blue }]} numberOfLines={open ? undefined : 1}>{open ? row.name : runTitle(row.name)}</Text>
      <Text style={[meta, figures]}>{start.slice(11, 16)}</Text>
      <Icon name={open ? 'ChevronDown' : 'ChevronRight'} color={tones.blue} size={13}/>
    </Pressable>
    {open && <View style={{ gap: 4, paddingVertical: 6 }} testID="test-change-provenance">
      <RunProvenance ui={ui} row={row}/>
    </View>}
  </>;
}

function ChangeList({ ui, value, kind, byId, note }: ChangeProps) {
  const [limit, setLimit] = useState(10);
  const [issues, filter] = useState(false);
  const { tones, meta, zh } = ui;
  const rows = value.items.filter(i => i.change === kind);
  const items = issues ? rows.filter(item => item.status !== 'passed') : rows;
  const { total, seen, failed } = value[kind];
  const count = total - seen + failed;
  return <Details ui={ui}>
    {!!note && <Text style={meta}>{note}</Text>}
    {!!count && <Link ui={ui} text={issues ? (zh ? '查看全部明细' : 'All details') :
      (zh ? '仅失败或无执行记录' : 'Failures or no execution') + ' (' + count + ')'}
      onPress={() => { filter(v => !v); setLimit(10); }}/>}
    {items.slice(0, limit).map((item, i) => {
      const state = { passed: ['有通过记录', 'Pass observed'], failed: ['有失败', 'Failed'], skipped: ['跳过', 'Skipped'],
        not_run: ['未运行', 'Not run'], missing: ['未见执行记录', 'No evidence'] }[item.status][zh ? 0 : 1];
      const color = item.status === 'failed' ? tones.bad : item.status === 'passed' ? ui.c.foregroundMuted : tones.warn;
      const row = item.run && byId.get(item.run);
      return <View key={item.name} style={{ gap: 2, paddingVertical: 3 }}>
        <Evidence ui={ui} value={item.name} previous={items[i - 1]?.name}/>
        {row ? <ChangeOrigin key={row.id} ui={ui} row={row} state={state} test={item.name} color={color}/> :
          <Text selectable style={meta}><Text style={{ color }}>{state}</Text>{item.run ? ' · ' + item.run : ''}</Text>}
      </View>;
    })}
    {items.length > limit && <Link ui={ui} text={zh ? '更多测试' : 'More tests'} onPress={() => setLimit(v => v + 15)}/>}
    {items.length < (issues ? count : total) && <Text style={meta}>{zh ? '项目仅提供了部分明细。' : 'Only partial details supplied.'}</Text>}
  </Details>;
}

function ChangeRow({ ui, value, kind, byId, note }: ChangeProps) {
  const [open, toggle] = useState(false);
  const { seen, total, failed } = value[kind];
  const { zh, text, tones, meta, phone } = ui;
  const title = kind === 'added' ? (zh ? '新增' : 'Added') : (zh ? '修改' : 'Modified');
  const ratio = numberLabel(seen) + '/' + numberLabel(total);
  const errors = failed + (zh ? ' 失败' : ' failed');
  const missing = (total - seen) + (zh ? ' 未见执行' : ' unobserved');
  const description = [title, ratio, errors, missing].join(' · ');
  if (!total) return <View style={{ ...line, justifyContent: 'space-between', minHeight: 34 }}>
    <Text style={text}>{title}</Text><Text style={meta}>{zh ? '未发现' : 'None identified'}</Text>
  </View>;
  const meter = <View style={{ ...line, height: phone ? 7 : 8, borderRadius: 4, backgroundColor: tones.track,
    overflow: 'hidden', ...(phone ? grow : {}) }}>
    {seen > failed && <View style={{ height: '100%', flex: seen - failed, backgroundColor: tones.good }}/>}
    {!!failed && <View style={{ height: '100%', flex: failed, minWidth: 2, backgroundColor: tones.bad }}/>}
    {seen < total && <View style={{ flex: total - seen, minWidth: 2 }}/>}
  </View>;
  return <View>
    <Pressable testID={'test-change-' + kind} accessibilityRole="button" accessibilityLabel={description}
      {...disclosure(open)} onPress={() => toggle(v => !v)} {...hint(description)}
      style={({ hovered, pressed }: any) => ({ paddingVertical: phone ? 9 : 8, gap: 7, minHeight: ui.touch ? 44 : 38,
        justifyContent: 'center', backgroundColor: hovered || pressed ? tones.hover : undefined })}>
      <View style={{ ...line, gap: 8 }}>
        <Text style={text}>{title}</Text>
        {phone ? meter : <View style={{ ...grow, ...line, flexWrap: 'wrap', gap: 7 }}>
          {!!failed && <Text style={[meta, { color: tones.bad }]}>{errors}</Text>}
          {seen < total && <Text style={[meta, { color: tones.warn }]}>{missing}</Text>}
        </View>}
        <Text style={[text, figures]}>{ratio}</Text>
        <Icon name={open ? 'ChevronDown' : 'ChevronRight'} size={13} color={ui.c.foregroundMuted}/>
      </View>
      {phone && (!!failed || seen < total) && <View style={{ ...line, gap: 9 }}>
        {!!failed && <Text style={[meta, { color: tones.bad }]}>{errors}</Text>}
        {seen < total && <Text style={[meta, { color: tones.warn }]}>{missing}</Text>}
      </View>}
      {!phone && meter}
    </Pressable>
    {open && <ChangeList ui={ui} value={value} kind={kind} byId={byId} note={note}/>}
  </View>;
}

export function ChangedTests({ ui, review, runs }: { ui: UI; review: Review; runs: ObservedRun[] }) {
  const [open, toggle] = useState(false);
  const { zh } = ui;
  const value = review.changes;
  const byId = useMemo(() => reviewedRuns(review, runs), [review, runs]);
  const note = methodText(review, 'changes', zh);
  if (!value) return null;
  return <View style={{ paddingTop: 14, paddingBottom: 10, gap: 3 }}>
    <Text accessibilityRole="header" style={ui.heading}>{zh ? '变更测试' : 'Changed tests'}</Text>
    <ChangeRow ui={ui} value={value} kind="added" byId={byId} note={note}/>
    <ChangeRow ui={ui} value={value} kind="modified" byId={byId} note={note}/>
    {!!value.otherCount && <Link ui={ui} text={(zh ? '其他测试文件' : 'Other test files') + ' ' + numberLabel(value.otherCount)}
      onPress={() => toggle(v => !v)} open={open}/>}
    {open && !!value.otherCount && <Details ui={ui}>
      <Text style={ui.meta}>{zh ? '以下文件未计入变更测试' : 'Excluded from changed tests'}</Text>
      {value.otherFiles.map(path => <Text key={path} selectable style={ui.text}>{path}</Text>)}
      {value.otherCount > value.otherFiles.length && <Text style={ui.meta}>{zh ? '仅提供了部分路径' : 'Only partial paths supplied'}</Text>}
    </Details>}
  </View>;
}

function unitLabel(unit: Selection['unit'], zh: boolean) {
  return { cases: ['用例', 'cases'], files: ['文件', 'files'], checks: ['检查', 'checks'], packages: ['包', 'packages'] }[unit][zh ? 0 : 1];
}

function Expectation({ ui, row, index }: { ui: UI; row?: Selection; index?: number }) {
  const [open, toggle] = useState(false);
  const { zh, tones, meta, text } = ui;
  const compact = ui.phone || ui.width >= 680 && ui.width < 1080;
  const cell = (width: number) => ({ width, textAlign: 'right' as const });
  const ratio = cell(compact ? 82 : 100);
  const other = cell(compact ? 34 : 42);
  const style = { ...line, gap: compact ? 4 : 7, minHeight: row ? ui.rowHeight : 28 };
  if (!row) return <View style={style}>
    <Text style={[meta, grow]}>{zh ? '名称' : 'Name'}</Text>
    <Text style={[meta, ratio]}>{zh ? '执行 / 选中' : 'Seen / total'}</Text>
    <Text style={[meta, other]}>{zh ? '失败' : 'Fail'}</Text>
    <Text style={[meta, other]}>{zh ? '缺失' : 'Gap'}</Text>
  </View>;
  const unit = unitLabel(row.unit, zh);
  const missing = row.total - row.seen;
  const observed = numberLabel(row.seen) + '/' + numberLabel(row.total);
  const full = observed.length > (compact ? 11 : 12);
  const label = [row.label, observed + ' ' + unit, row.failed + (zh ? ' 失败' : ' failed'), missing + (zh ? ' 缺失' : ' missing')].join(' · ');
  const numerical = [compact ? meta : text, figures, { color: ui.c.foreground }];
  return <View>
    <Pressable testID={'test-expectation-' + index} accessibilityRole="button" accessibilityLabel={label}
      {...disclosure(open)} onPress={() => toggle(v => !v)} {...hint(label)}
      style={({ hovered, pressed }: any) => ({ ...style, borderTopColor: tones.line, borderTopWidth: 1,
        backgroundColor: open ? tones.selected : hovered || pressed ? tones.hover : undefined })}>
      <View style={{ ...line, ...grow, gap: 6 }}>
        <Icon name={{ files: 'File', cases: 'FlaskConical', checks: 'List', packages: 'Package' }[row.unit]} size={14} color={ui.c.foregroundMuted}/>
        <Text numberOfLines={2} style={[text, grow, compact && { fontSize: 12, lineHeight: 17 }]}>{identifierText(row.label)}</Text>
      </View>
      <Text style={[numerical, ratio]}>{full ? cellNumber(row.seen, 10) + '/\n' + cellNumber(row.total, 10) : observed}</Text>
      <Text style={[numerical, other, { color: row.failed ? tones.bad : ui.c.foregroundMuted }]}>{row.failed ? cellNumber(row.failed, compact ? 4 : 5) : '–'}</Text>
      <Text style={[numerical, other, { color: missing ? tones.warn : ui.c.foregroundMuted }]}>{missing ? cellNumber(missing, compact ? 4 : 5) : '–'}</Text>
    </Pressable>
    {open && <Details ui={ui}>
      <Text style={text} selectable>{label}</Text>
      {row.note && <Text style={meta} selectable>{row.note}</Text>}
      {!!missing && <Text style={[meta, { color: tones.warn }]}>{zh ? '未见执行记录 · ' : 'No execution evidence · '}{missing} {unit}</Text>}
      {row.missing.map((item, i) => <Evidence key={i} ui={ui} value={item} previous={row.missing[i - 1]}/>)}
    </Details>}
  </View>;
}

export function Expectations({ ui, value, note, divider }: {
  ui: UI; value: NonNullable<Review['expectations']>; note: string; divider: boolean;
}) {
  const [info, toggle] = useState(false);
  const { zh, meta } = ui;
  return <View style={{ borderTopColor: ui.tones.line, borderTopWidth: divider ? 1 : 0, paddingTop: 8, paddingBottom: 12 }}>
    <View style={{ ...line, justifyContent: 'space-between' }}>
      <Text accessibilityRole="header" style={ui.heading}>{zh ? '项目选测' : 'Project selection'}</Text>
      {!!value?.length && <Info ui={ui} label={zh ? '选测统计口径' : 'Counting method'} open={info} onPress={() => toggle(v => !v)}/>}
    </View>
    {info && <Details ui={ui}>
      {!!note && <Text style={meta}>{note}</Text>}
      <Text style={meta}>{zh ? '点开各行查看单位、选测说明和缺项示例。' : 'Open a row for units, selection notes and missing examples.'}</Text>
    </Details>}
    {value?.length ? <>
      <Expectation ui={ui}/>
      {value.map((row, i) => <Expectation key={row.label + i} ui={ui} row={row} index={i}/>)}
    </> : <Text style={meta}>{zh ? '规则未选中测试。' : 'The policy selected no tests.'}</Text>}
  </View>;
}
