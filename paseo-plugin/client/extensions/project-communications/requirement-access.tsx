import { useState } from 'react';
import { View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { openExternalUrl } from '@getpaseo/plugin/client';
import type { TopicsClient } from '../../use-topics';
import { tableSettingsUrl } from '../../../shared/group-settings';
import type { TableAccessSummary } from '../../../shared/extensions/project-communications/project-resources';
import { Button, Label, Row, Section, useColors } from './ui';
import { problem } from './resource-controls';

type Entry = TableAccessSummary['groups'][number] | TableAccessSummary['direct'][number];
const scopes = [
  ['read', '查看'],
  ['create', '登记'],
  ['append', '补充'],
] as const;

function AccessRow({ entry, distinguish }: { entry: Entry; distinguish: boolean }) {
  const c = useColors();
  const group = 'channelId' in entry;
  const label = entry.label?.trim();
  const suffix = group ? entry.channelId.slice(-6) : entry.userId.slice(-6) + ' / ' + entry.botId.slice(-6);
  const details = scopes.filter(([op]) => entry.operations.includes(op)).map(([, text]) => text);
  const restricted =
    group && entry.operations.some((op) => op === 'create' || op === 'append') ? entry.memberIds?.length : 0;
  return (
    <View style={{ gap: 3, paddingVertical: 8, borderBottomWidth: 1, borderColor: c.border }}>
      <Row>
        <View style={{ flex: 1, minWidth: 96 }}>
          <Label strong>{label || (group ? '群聊' : '单聊成员') + ' · ' + suffix}</Label>
        </View>
        <Label muted={entry.active} warning={!entry.active}>
          {entry.active ? '可用' : '暂不可用'}
        </Label>
      </Row>
      {label && distinguish ? (
        <Label muted>{group ? '群 ID 尾号 ' + suffix : '成员 / 机器人尾号 ' + suffix}</Label>
      ) : null}
      <Label>
        {[...details, ...(group ? [entry.operations.includes('notify') ? '可手动通知' : '通知关闭'] : [])].join(
          ' · ',
        ) || '未开放基础操作'}
      </Label>
      {restricted ? <Label muted>限指定的 {restricted} 人发起写入</Label> : null}
      {!entry.active && entry.reason ? <Label warning>{entry.reason}</Label> : null}
    </View>
  );
}

function AccessList({ title, entries, empty }: { title: string; entries: Entry[]; empty: string }) {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    const name = entry.label?.trim();
    if (name) counts.set(name, (counts.get(name) || 0) + 1);
  }
  return (
    <Section title={title + ' · ' + entries.length}>
      {entries.length ? (
        entries.map((entry) => (
          <AccessRow
            key={'channelId' in entry ? entry.channelId : JSON.stringify([entry.userId, entry.botId])}
            entry={entry}
            distinguish={(counts.get(entry.label?.trim() || '') || 0) > 1}
          />
        ))
      ) : (
        <Label muted>{empty}</Label>
      )}
    </Section>
  );
}

export function RequirementAccess({
  client,
  bindingId,
  fingerprint,
  name,
}: {
  client: TopicsClient;
  bindingId: string;
  fingerprint: string;
  name: string;
}) {
  const [failed, setFailed] = useState(false);
  const url = tableSettingsUrl(client.connection?.connection, bindingId);
  const access = useQuery({
    queryKey: ['requirements-access', client.scopeKey, bindingId, fingerprint],
    queryFn: () => client.call<TableAccessSummary>({ action: 'requirements.access', bindingId, fingerprint }),
    enabled: client.active,
    retry: false,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    gcTime: 0,
  });
  const data = !client.active || access.isFetching || access.error ? undefined : access.data;
  return (
    <View testID="requirement-access" style={{ gap: 8 }}>
      <Section
        title={name}
        action={
          <Button variant="link" icon="RefreshCw" disabled={access.isFetching} onPress={() => void access.refetch()}>
            刷新权限
          </Button>
        }
      >
        <Label muted>权限名单只读。请使用管理员账号调整表格权限。</Label>
        {url ? (
          <Row>
            <Button
              icon="ArrowUpRight"
              id="requirement-access-open"
              onPress={() => {
                setFailed(false);
                void openExternalUrl(url).catch(() => setFailed(true));
              }}
            >
              在 Communications 管理权限
            </Button>
          </Row>
        ) : (
          <Label muted>请在 Communications 打开「机器人 → 表格权限」。配置档案服务公网地址后可直接跳转。</Label>
        )}
        {failed ? <Label warning>无法打开 Communications，请检查站点地址。</Label> : null}
      </Section>
      {access.isFetching ? (
        <Label muted>正在读取权限…</Label>
      ) : access.error ? (
        <Label warning>权限读取失败 · {problem(access.error)}</Label>
      ) : data ? (
        <>
          {data.groups.length + data.direct.length > 0 ? (
            <Label muted>「可用」表示助手配置和身份有效，执行时仍需核对平台权限。</Label>
          ) : null}
          <AccessList title="群聊" entries={data.groups} empty="尚未授权群聊" />
          <AccessList title="单聊" entries={data.direct} empty="尚未授权单聊成员" />
          <Label muted>有查看权限的群和成员可见表内记录，以及登记时纳入的原话和附件。</Label>
        </>
      ) : (
        <Label muted>连接恢复后可刷新权限。</Label>
      )}
    </View>
  );
}
