import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRpc } from '@getpaseo/plugin/client';
import { View } from 'react-native';
import { communicationsSkillsRpc } from '../shared/communications-skills';
import type { InstallationPreview } from '../shared/skill-management';
import { SkillActivity } from './skill-activity';
import { IconButton } from './components/icon-button';
import { touchInput } from './input-mode';
import { SkillHeader } from './components/skill-rows';
import { Icon } from './native-components';
import { Badge, Button, Card, Label, Row, Section, useColors } from './extensions/project-communications/ui';

type Props = { projectConfig: string; connectionRevision: number; foreground: boolean };
type SkillReference = { id: string; version: string };

function installationError(error: Error) {
  const message = error.message;
  if (/skill_bridge_scope_unavailable|document_connection_unavailable/.test(message)) {
    return '请在 Communications 的能力授权中绑定可用账号和资源。';
  }
  if (/skill_preview_unavailable|skill_preview_mismatch|skill_bridge_scope_changed/.test(message)) return '无法确认当前授权范围，请刷新并核对服务绑定。';
  if (/skill_bridge_scope_forbidden/.test(message)) return 'Communications 的能力绑定不允许访问所需资源。';
  if (/agent_skill_tool_unavailable/.test(message)) return 'Communications 中的配套工具不可用。';
  if (/skill_user_file_conflict/.test(message)) return '区域技能文件有本地修改，请先处理文件冲突。';
  if (/revision|skill_selection_changed/.test(message)) return '安装状态已更新，请刷新后重试。';
  return '区域安装操作未完成。' + (message ? ' ' + message : '');
}

export function CommunicationsSkillsPanel({ projectConfig, connectionRevision, foreground }: Props) {
  const colors = useColors();
  const rpc = useRpc(communicationsSkillsRpc);
  const cache = useQueryClient();
  const scope = { projectConfig, connectionRevision };
  const key = ['communications-skills', projectConfig, connectionRevision];
  const [selected, setSelected] = useState<SkillReference>();
  const list = useQuery({
    queryKey: key,
    enabled: foreground,
    queryFn: () => rpc({ ...scope, action: 'list' }),
    refetchOnWindowFocus: false,
  });
  const selections = list.data?.selections;
  const catalog = list.data?.catalog?.items ?? [];
  const lookup = useMemo(() => ({
    catalog: new Map(list.data?.catalog?.items.map(item => [item.id, item])),
    pinned: new Map(list.data?.selections?.items.map(item => [item.id, item])),
    health: new Map(list.data?.health?.map(item => [item.id, item])),
  }), [list.data]);
  const chosen = selected && lookup.catalog.get(selected.id);
  const saved = selected && lookup.pinned.get(selected.id);
  const details = useQuery({
    queryKey: [...key, selected?.id, selected?.version],
    enabled: foreground && Boolean(selected),
    queryFn: () => rpc({ ...scope, action: 'detail', ...selected! }),
    refetchOnWindowFocus: false,
  });
  const detail = details.data?.detail;
  const preview = details.data?.preview;
  const change = useMutation({
    retry: false,
    mutationFn: async (input: { action: 'select' | 'remove'; skill: SkillReference }) => {
      if (!selections) throw Error('skill_selection_unavailable');
      const { id, version } = input.skill;
      if (input.action === 'select' && (!preview || preview.skillId !== id || preview.version !== version)) throw Error('skill_preview_mismatch');
      const result = input.action === 'select'
        ? await rpc({ ...scope, action: 'select', id, version, revision: selections.revision,
          authorityDigest: preview!.authorityDigest, installationRevision: preview!.revision })
        : await rpc({ ...scope, action: 'remove', id, revision: selections.revision });
      cache.setQueryData(key, { ...list.data, selections: result.selections });
    },
    onSettled: () => cache.invalidateQueries({ queryKey: key }),
  });
  const versions = selected ? [...new Set([
    chosen?.version, ...(chosen?.versions.map(item => item.version) || []), saved?.version, selected.version,
  ].filter((version): version is string => Boolean(version)))] : [];
  const unavailable = list.isError || list.data?.catalogUnavailable;
  const orphans = selections?.items.filter(item => !lookup.catalog.has(item.id)) || [];
  const installed = saved?.installed && saved.version === selected?.version;
  return <View style={{ gap: 8 }} testID="communications-skills-library">
    <SkillHeader title="Communications 技能库">
      <IconButton touch={touchInput()} icon="RefreshCw" label="刷新技能库" color={colors.foregroundMuted} busy={list.isFetching} disabled={list.isFetching} onPress={() => void cache.invalidateQueries({queryKey:key})} />
    </SkillHeader>
    {unavailable ? <View style={{ flexDirection:'row', alignItems:'center', gap:8, paddingHorizontal:10, minHeight:32 }}>
      <Icon name="CircleAlert" size={15} color={colors.statusWarning}/><Label muted>技能目录暂不可用</Label>
    </View> : list.isFetching && !list.data
      ? <Label muted>读取技能库…</Label> : !catalog.length && !orphans.length ? <Label muted>暂无共享技能</Label> : null}
    {list.data?.skipped ? <Label warning>有 {list.data.skipped} 项版本信息无效，已跳过。</Label> : null}
    {[...catalog, ...orphans].map(item => {
      const pinned = lookup.pinned.get(item.id);
      const health = lookup.health.get(item.id);
      const ready = !unavailable && health?.state === 'ready';
      return <Card key={item.id} style={{ backgroundColor: colors.surface1, borderRadius: 4, paddingVertical: 9 }}>
        <Row>
          <View style={{ flex: 1, minWidth: 0 }}><Label strong>{pinned?.name || item.name}</Label><Label muted>{pinned ? (pinned.installed ? '区域已安装 ' : '区域已选 ') + pinned.version : item.version}</Label></View>
          <Badge tone={!pinned ? 'neutral' : ready ? 'success' : 'warning'}>{!pinned ? '未安装' : ready ? '授权有效' :
            health?.state==='changed' ? '授权已变化' : health?.state==='inactive' ? '授权已停用' :
            health?.state==='damaged' ? '需修复' : '待核验'}</Badge>
          <Button active={selected?.id === item.id} disabled={change.isPending} onPress={() => {
            change.reset();
            setSelected(current => current?.id === item.id ? undefined : { id: item.id, version: pinned?.version || item.version });
          }}>{selected?.id === item.id ? '收起' : '查看'}</Button>
        </Row>
        {(!pinned || pinned.version === item.version) && 'description' in item && typeof item.description === 'string' && item.description && selected?.id !== item.id ? <Label muted>{item.description}</Label> : null}
        {selected?.id === item.id ? <>
          {versions.length > 1 ? <Row>{versions.map(version => <Button key={version} active={selected.version === version}
            disabled={change.isPending} onPress={() => { change.reset(); setSelected({ id: item.id, version }); }}>{version}</Button>)}</Row> : null}
          {details.isFetching ? <Label muted>读取版本 {selected.version}…</Label> : details.isError
            ? <Label warning>无法读取版本 {selected.version}。</Label> : null}
          {detail ? <>
            <Label strong>{detail.name} · {detail.version}</Label>
            {detail.description ? <Label>{detail.description}</Label> : null}
            <Section title="技能说明" collapsible initiallyOpen={false}><Label>{detail.instructions}</Label></Section>
            {!detail.enabled || !detail.available ? <Label warning>该版本在 Communications 暂不可用。</Label>
              : details.data?.previewError ? <Label warning>{installationError(Error(details.data.previewError))}</Label>
              : preview ? <AuthorityPreview preview={preview}/> : null}
          </> : null}
          {health?.reason ? <Label warning>{installationError(Error(health.reason))}</Label> : null}
          {installed && ready && preview && !details.isError ? <Label muted>已有会话需重新打开后使用此版本。</Label> : null}
          <Row>
            {preview && !details.isError && !unavailable && selections && (!installed || !ready) ?
              <Button variant="primary" disabled={change.isPending || list.isFetching || details.isFetching}
                onPress={() => change.mutate({ action: 'select', skill: selected })}>{installed ? '重新授权' : saved?.installed ? '更新到此版本' : '安装到区域'}</Button> : null}
            {saved ? <Button disabled={change.isPending} onPress={() => change.mutate({ action: 'remove', skill: saved })}>{saved.installed ? '停用' : '移出区域'}</Button> : null}
          </Row>
          {change.error ? <Label warning>{installationError(change.error)}</Label> : null}
        </> : null}
      </Card>;
    })}
    <SkillActivity projectConfig={projectConfig} connectionRevision={connectionRevision} foreground={foreground}/>
  </View>;
}

const effects = {read:'只读', draft:'提交草稿', write:'直接写入'};

function AuthorityPreview({preview}: {preview: InstallationPreview}) {
  return <View style={{gap:8}}>
    {preview.tools.map(tool => <View key={tool.id} style={{gap:4}}>
      <Row>
        <Badge tone={tool.effect === 'read' ? 'neutral' : 'warning'}>{effects[tool.effect]}</Badge>
        <View style={{flex:1,minWidth:0}}><Label>{tool.id}</Label></View>
      </Row>
      {tool.description && tool.description!==tool.id ? <Label muted>{tool.description}</Label> : null}
    </View>)}
    {preview.tools.some(tool=>tool.effect==='draft') ? <Label muted>草稿须在「写入与草稿」中审核后发布。</Label> : null}
    <Label strong>授权范围</Label>
    {preview.resources?.length ? preview.resources.map((item,index)=>{
      const target = [item.nodeId,item.folderId,item.tableId,item.formId,item.targetId].filter(Boolean).join(' · ');
      const access = [item.canRead && '可读',item.canCreate && '可新建',item.canEdit && '可编辑'].filter(Boolean).join('、');
      return <View key={index} style={{gap:2}}>
        <Label>{[item.bindingName||item.name||item.bindingId,item.toolId,access].filter(Boolean).join(' · ')}</Label>
        <Label muted>{[item.libraryId,item.sourceId,item.sourceAccountId].filter(Boolean).join(' / ')}</Label>
        {target ? <Label muted>目标 {target}</Label> : null}
      </View>;
    }) : <Label muted>服务未提供独立的资源绑定。</Label>}
  </View>;
}
