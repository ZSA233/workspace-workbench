import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRpc } from '@getpaseo/plugin/client';
import { View } from 'react-native';
import { communicationsSkillsRpc } from '../shared/communications-skills';
import { Badge, Button, Card, Label, Row, Section } from './extensions/project-communications/ui';

type Props = { projectConfig: string; connectionRevision: number; foreground: boolean };
type SkillReference = { id: string; version: string };

function installationError(error: Error) {
  const message = error.message;
  if (/skill_bridge_scope_unavailable|document_connection_unavailable/.test(message)) {
    return '请在 Communications 的能力授权中绑定可用账号和资源。';
  }
  if (/skill_bridge_scope_forbidden/.test(message)) return 'Communications 的能力绑定不允许访问所需资源。';
  if (/agent_skill_tool_unavailable/.test(message)) return 'Communications 中的配套工具不可用。';
  if (/skill_user_file_conflict/.test(message)) return '区域技能文件有本地修改，请先处理文件冲突。';
  if (/revision|skill_selection_changed/.test(message)) return '安装状态已更新，请刷新后重试。';
  return '区域安装操作未完成。' + (message ? ' ' + message : '');
}

export function CommunicationsSkillsPanel({ projectConfig, connectionRevision, foreground }: Props) {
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
  const chosen = catalog.find(item => item.id === selected?.id);
  const saved = selections?.items.find(item => item.id === selected?.id);
  const details = useQuery({
    queryKey: [...key, selected?.id, selected?.version],
    enabled: foreground && Boolean(selected),
    queryFn: () => rpc({ ...scope, action: 'detail', ...selected! }),
    refetchOnWindowFocus: false,
  });
  const detail = details.data?.detail;
  const change = useMutation({
    mutationFn: async (input: { action: 'select' | 'remove'; skill: SkillReference }) => {
      if (!selections) throw Error('skill_selection_unavailable');
      const { id, version } = input.skill;
      const result = input.action === 'select'
        ? await rpc({ ...scope, action: 'select', id, version, revision: selections.revision })
        : await rpc({ ...scope, action: 'remove', id, revision: selections.revision });
      cache.setQueryData(key, { ...list.data, selections: result.selections });
    },
    onSettled: () => cache.invalidateQueries({ queryKey: key }),
  });
  const versions = selected ? [...new Set([
    chosen?.version, ...(chosen?.versions.map(item => item.version) || []), saved?.version, selected.version,
  ].filter((version): version is string => Boolean(version)))] : [];
  const unavailable = list.isError || list.data?.catalogUnavailable;
  const orphans = selections?.items.filter(item => !catalog.some(skill => skill.id === item.id)) || [];
  const installed = saved?.installed && saved.version === selected?.version;
  return <View style={{ gap: 8 }} testID="communications-skills-library">
    <Row>
      <View style={{ flex: 1 }}><Label strong>Communications 技能库</Label></View>
      <Button icon="RefreshCw" label="刷新技能库" disabled={list.isFetching} onPress={() => void list.refetch()} />
    </Row>
    {unavailable ? <Label muted>中央目录暂不可用。</Label> : list.isFetching && !list.data
      ? <Label muted>读取技能库…</Label> : !catalog.length && !orphans.length ? <Label muted>暂无共享技能</Label> : null}
    {[...catalog, ...orphans].map(item => {
      const pinned = selections?.items.find(skill => skill.id === item.id);
      return <Card key={item.id}>
        <Row>
          <View style={{ flex: 1, minWidth: 0 }}><Label strong>{pinned?.name || item.name}</Label><Label muted>{pinned ? (pinned.installed ? '区域已安装 ' : '区域已选 ') + pinned.version : item.version}</Label></View>
          <Badge tone={pinned?.installed ? 'success' : 'neutral'}>{pinned?.installed ? '已安装' : '未安装'}</Badge>
          <Button active={selected?.id === item.id} onPress={() => {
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
            {detail.toolIds.length ? <Section title="配套工具" collapsible>{detail.toolIds.map(id => <Label key={id}>{id}</Label>)}</Section> : null}
            {!detail.enabled || !detail.available ? <Label warning>该版本在 Communications 暂不可用。</Label> : null}
          </> : null}
          {installed ? <Label muted>新会话可使用此版本，已有会话需重新打开。</Label> : null}
          <Row>
            {detail?.enabled && detail.available && selections && !installed ? <Button variant="primary" disabled={change.isPending}
              onPress={() => change.mutate({ action: 'select', skill: selected })}>{saved?.installed ? '更新到此版本' : '安装到区域'}</Button> : null}
            {saved ? <Button disabled={change.isPending} onPress={() => change.mutate({ action: 'remove', skill: saved })}>{saved.installed ? '停用' : '移出区域'}</Button> : null}
          </Row>
          {change.error ? <Label warning>{installationError(change.error)}</Label> : null}
        </> : null}
      </Card>;
    })}
  </View>;
}
