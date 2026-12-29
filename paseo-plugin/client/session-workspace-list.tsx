import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, Text, View } from 'react-native';
import { productionLabels, requirementState, type WorkspaceAnalysis } from '../shared/organizer';
import { isIntegrationCarrier, readWorkspaceUsage, purposeLabels } from '../shared/workspace-usage';
import { Button, Label, useColors } from './extensions/project-communications/ui';
import { Icon } from './native-components';
import { FilterInput } from './components/filter-input';
import { filterSessionWorkspaces } from './session-workspace-order';
import { workbenchTones } from './theme';
import { SessionProductionDialog } from './session-production-dialog';
import type { SessionWorkspaceRow } from './session-workspace-order';

function shortDate(iso?: string | null) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return '';
  const date = new Date(iso);
  return date.getMonth() + 1 + '月' + date.getDate() + '日';
}

function WorkspaceRow({ row, selected, opening, failed, onPress }: {
  row: SessionWorkspaceRow;
  opening: boolean;
  failed: boolean;
  selected: boolean;
  onPress(): void;
}) {
  const c = useColors(),
    w = row.analysis,
    m = w.material;
  const usage = readWorkspaceUsage(m.usage),
    carrier = isIntegrationCarrier(usage),
    retired = row.state === 'removed';
  const own = m.evidence.some((e) => e.kind === 'commit');
  const digest = own && !carrier ? w.digest : undefined;
  const title = retired ? m.name : w.manual ? w.title : digest?.title || m.name;
  const state = m.state === 'discussion' ? 'discussion' : requirementState(m.state);
  const dirty = m.repositories.some((r) => r.dirty);
  const color =
    carrier || row.needsVerification || state === 'discussion'
      ? c.foregroundMuted
      : state === 'deployed'
        ? c.statusSuccess
        : c.accent;
  const tones = workbenchTones(c);
  const status = carrier
    ? purposeLabels[usage!.purpose]
    : row.needsVerification
      ? '待核对'
      : (state === 'deployed' ? '✓ ' : '') + productionLabels[state];
  const showStatus = !retired || !!(w.retired?.checkedAt && !carrier && !row.needsVerification && own);
  const detail = retired
    ? [shortDate(w.retired?.at), w.retired?.historyOnly ? '仅存历史' : '已回收', m.priorDeployment ? '上次已上线' : '']
    : [title !== m.name ? m.name : '', !row.needsVerification && !own ? '0 个提交' : ''];
  const brief = carrier
    ? (usage!.requirements.map((r) => r.displayName).join('、') || '未指定需求来源') +
      (m.contribution?.unattributed.length ? ' · ' + m.contribution.unattributed.length + ' 个提交待归属' : '')
    : w.manual
      ? w.brief
      : digest?.brief;
  const secondary = detail.filter(Boolean).join(' · ');
  const date = shortDate(row.changedAt);
  const subtitle = [title, title === m.name ? '' : m.name, retired ? secondary : status, !retired && brief]
    .filter(Boolean).join('\n');
  return (
    <Pressable
      testID={'session-workspace-' + row.id}
      accessibilityRole="button"
      accessibilityState={{ selected, busy: opening }}
      accessibilityLabel={(retired ? '查看摘要：' : '打开工作区：') + m.name}
      {...(Platform.OS === 'web' ? { title: subtitle, 'aria-current': selected, 'aria-busy': opening } : {})}
      onPress={onPress}
      style={({ hovered, pressed, focused }: any) => ({
        paddingVertical: 10,
        paddingHorizontal: 6,
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 8,
        borderBottomWidth: 1,
        borderBottomColor: tones.line,
        backgroundColor: selected ? tones.selected : hovered || pressed || focused ? tones.hover : c.surface0,
      })}
    >
      <View style={{height:20, justifyContent:'center'}}>
        <Icon name={retired ? 'Archive' : 'GitBranch'} size={16} color={selected ? c.accent : c.foregroundMuted} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Text numberOfLines={title === m.name ? 3 : 2} style={{
            flex: 1, minWidth: 0, fontSize: 14, lineHeight: 20, fontWeight: retired ? '500' : '600', color: c.foreground,
          }}>
            {title}
          </Text>
          {failed ? <Text style={{ color: tones.warn, fontSize: 12 }}>重试</Text>
            : retired ? <Text style={{ color: c.accent, fontSize: 12 }}>查看摘要</Text>
            : date ? <Text style={{ color: c.foregroundMuted, fontSize: 11, fontVariant: ['tabular-nums'] }}>{date}</Text> : null}
          <View style={{width:16, height:20, justifyContent:'center', alignItems:'center'}}>
            {opening ? <ActivityIndicator testID="linked-workspace-opening" size="small" color={c.accent} />
              : <Icon name="ChevronRight" size={14} color={retired ? c.accent : c.foregroundMuted} />}
          </View>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, minWidth: 0 }}>
          {showStatus ? (
            <Text testID="session-deployment-state" numberOfLines={1} style={{
              flexShrink: 0, color, fontSize: 11, fontWeight:'500', lineHeight: 18, paddingHorizontal: 5, borderRadius: 4,
              backgroundColor: color === c.accent ? tones.selected : c.surface2,
            }}>{status}</Text>
          ) : null}
          {!retired && dirty ? (
            <Text testID="session-dirty-label" numberOfLines={1} style={{ flexShrink: 0, color: tones.warn, fontSize: 11, lineHeight: 18 }}>
              ✎ 有未提交改动
            </Text>
          ) : null}
          {secondary && (retired || !dirty || title === m.name) ? (
            <Text numberOfLines={2} style={{ flexShrink: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
              {secondary}
            </Text>
          ) : null}
        </View>
        {!retired && dirty && title !== m.name && secondary ? (
          <Text numberOfLines={2} style={{color:c.foregroundMuted,fontSize:12,lineHeight:18}}>{secondary}</Text>
        ) : null}
        {!retired && brief ? (
          <Text numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{brief}</Text>
        ) : null}
      </View>
    </Pressable>
  );
}

type Props = {
  rows: SessionWorkspaceRow[];
  workspaces: WorkspaceAnalysis[];
  selectedId: string;
  pending: boolean;
  issue?: string;
  onVerify(key: string): Promise<void>;
  onManage(): void;
  foreground: boolean;
  onLoad(id: string, key: string): Promise<boolean>;
  onSelect(id: string): void;
};
export function SessionWorkspaceList({
  rows,
  workspaces,
  selectedId,
  pending,
  issue,
  onVerify,
  onManage,
  foreground,
  onLoad,
  onSelect,
}: Props) {
  const c = useColors();
  const [detail, setDetail] = useState<string>();
  const [search, setSearch] = useState('');
  const visible = useMemo(() => filterSessionWorkspaces(rows, search), [rows, search]);
  const [opening, setOpening] = useState<{ key: string; from: string; failed?: boolean }>();
  const requested = opening && rows.find(row => row.analysis.key === opening.key);
  // Wait for the selector to render the same instance. Selecting against its old
  // roster would trigger the missing-workspace fallback and persist "main".
  useEffect(() => {
    if (!opening) return;
    if (!foreground || (opening.from && selectedId !== opening.from) || !requested || requested.state === 'removed') {
      setOpening(undefined);
    } else if (!opening.failed && requested.inRoster) {
      setOpening(undefined);
      onSelect(requested.id);
    }
  }, [opening, foreground, requested, selectedId, onSelect]);

  function open(row: SessionWorkspaceRow) {
    if (row.state === 'removed' || row.inRoster) {
      setOpening(undefined);
      if (row.state === 'removed') setDetail(row.analysis.key);
      else onSelect(row.id);
      return;
    }
    if (opening?.key === row.analysis.key && !opening.failed) return;
    const intent = { key: row.analysis.key, from: selectedId };
    setOpening(intent);
    void onLoad(row.id, intent.key).catch(() => false).then(found => {
      if (!found) setOpening(current => current === intent ? { ...intent, failed: true } : current);
    });
  }
  const summary = detail
    ? rows.find((row) => row.state === 'removed' && row.analysis.key === detail)?.analysis
    : undefined;
  const live = rows.some((row) => row.state !== 'removed');
  return (
    <>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          minHeight: 46,
          gap: 4,
          borderBottomColor: c.border,
          borderBottomWidth: rows.length ? 1 : 0,
        }}
      >
        <Text style={{ fontSize: 15, fontWeight: '600', color: c.foreground }}>
          {rows.length ? '关联工作区 ' + rows.length : pending ? '读取关联中…' : '尚未关联工作区'}
        </Text>
        <View style={{ flex: 1 }} />
        {live ? (
          <Button variant="link" onPress={() => { setOpening(undefined); setDetail('all'); }}>
            上线依据
          </Button>
        ) : null}
        <Button variant="link" label="关联工作区" icon="Link" onPress={() => { setOpening(undefined); onManage(); }}>
          {rows.length ? '管理关联' : '关联工作区'}
        </Button>
      </View>
      {(rows.length >= 7 || search) && rows.length > 0 ? (
        <View style={{ flexDirection: 'row', paddingVertical: 8 }}>
          <FilterInput
            colors={c}
            label="筛选关联工作区"
            placeholder="筛选名称或标题"
            clearLabel="清除筛选"
            value={search}
            onChange={value => { setOpening(undefined); setSearch(value); }}
          />
        </View>
      ) : null}
      {rows.length > 0 && !visible.length && <View style={{ paddingVertical: 10 }}><Label muted>没有匹配的工作区</Label></View>}
      {visible.map((row) => (
        <WorkspaceRow
          key={row.analysis.key}
          row={row}
          selected={row.state !== 'removed' && row.id === selectedId}
          opening={requested === row && !opening?.failed}
          failed={requested === row && !!opening?.failed}
          onPress={() => open(row)}
        />
      ))}
      {issue ? (
        <View style={{ paddingVertical: 12 }}>
          <Label warning>{issue}</Label>
        </View>
      ) : null}
      {detail === 'all' || summary ? (
        <SessionProductionDialog
          workspaces={summary ? [summary] : workspaces}
          summary={!!summary}
          onVerify={summary && !summary.retired?.historyOnly ? () => onVerify(summary.key) : undefined}
          onClose={() => setDetail(undefined)}
        />
      ) : null}
    </>
  );
}
