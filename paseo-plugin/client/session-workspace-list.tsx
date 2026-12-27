import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { productionLabels, requirementState, type WorkspaceAnalysis } from '../shared/organizer';
import { isIntegrationCarrier, readWorkspaceUsage, purposeLabels } from '../shared/workspace-usage';
import { Button, Label, useColors } from './extensions/project-communications/ui';
import { Icon } from './native-components';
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
  const detail = retired
    ? [shortDate(w.retired?.at), w.retired?.historyOnly ? '仅存历史' : '已回收', m.priorDeployment ? '上次已上线' : '']
    : [title !== m.name ? m.name : '', !row.needsVerification && !own ? '0 个提交' : ''];
  const brief = carrier
    ? (usage!.requirements.map((r) => r.displayName).join('、') || '未指定需求来源') +
      (m.contribution?.unattributed.length ? ' · ' + m.contribution.unattributed.length + ' 个提交待归属' : '')
    : w.manual
      ? w.brief
      : digest?.brief;
  return (
    <Pressable
      testID={'session-workspace-' + row.id}
      accessibilityRole="button"
      accessibilityState={{ selected, busy: opening }}
      accessibilityLabel={(retired ? '查看摘要：' : '打开工作区：') + m.name}
      onPress={onPress}
      style={({ hovered, pressed }: any) => ({
        paddingVertical: 10,
        paddingHorizontal: 9,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 11,
        borderBottomWidth: 1,
        borderBottomColor: tones.line,
        backgroundColor: selected ? tones.selected : hovered || pressed ? tones.hover : c.surface0,
      })}
    >
      <Icon name={retired ? 'Archive' : 'GitBranch'} size={17} color={selected ? c.accent : c.foregroundMuted} />
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text
            numberOfLines={retired ? 2 : 1}
            ellipsizeMode="middle"
            style={{
              fontSize: 14,
              lineHeight: 20,
              fontWeight: retired ? '500' : '600',
              color: c.foreground,
              flexShrink: 1,
            }}
          >
            {title}
          </Text>
          {!retired ? (
            <Text numberOfLines={1} style={{ fontSize: 12, color, flexShrink: 0 }}>{status}</Text>
          ) : null}
        </View>
        {(detail.some(Boolean) || !retired && dirty) && <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center', minWidth: 0 }}>
          <Text
            numberOfLines={1}
            ellipsizeMode="middle"
            style={{ flexShrink: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 12, lineHeight: 18 }}
          >
            {detail.filter(Boolean).join(' · ')}
          </Text>
          {retired && w.retired?.checkedAt && !carrier && !row.needsVerification && own ? (
            <Text style={{ color, fontSize: 11 }}>{status}</Text>
          ) : null}
          {!retired && dirty ? (
            <Text numberOfLines={1} style={{ color: c.statusWarning, fontSize: 11, flexShrink: 0 }}>
              ✎ 有未提交改动
            </Text>
          ) : null}
        </View>}
        {!retired && brief ? (
          <Text numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
            {brief}
          </Text>
        ) : null}
      </View>
      <View style={{ flexDirection: 'row', gap: 4, alignItems: 'center' }}>
        {failed ? <Text style={{ color: c.statusWarning, fontSize: 12 }}>重试</Text>
          : retired ? <Text style={{ color: c.accent, fontSize: 12 }}>查看摘要</Text>
          : <Text style={{ color: c.foregroundMuted, fontSize: 12, fontVariant: ['tabular-nums'] }}>{shortDate(row.changedAt)}</Text>}
        {opening ? <ActivityIndicator testID="linked-workspace-opening" size="small" color={c.accent} />
          : <Icon name="ChevronRight" size={14} color={retired ? c.accent : c.foregroundMuted} />}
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
        {live ? (
          <Button variant="link" onPress={() => { setOpening(undefined); setDetail('all'); }}>
            上线依据
          </Button>
        ) : null}
        <View style={{ flex: 1 }} />
        <Button variant="link" label="关联工作区" icon="Link" onPress={() => { setOpening(undefined); onManage(); }}>
          {rows.length ? '管理关联' : '关联工作区'}
        </Button>
      </View>
      {rows.map((row) => (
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
