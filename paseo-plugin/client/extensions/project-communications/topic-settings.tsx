import { serviceEndpointKind } from '../../../shared/service-endpoint';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { openExternalUrl } from '@getpaseo/plugin/client';
import { groupPolicyLabel, groupSettingsUrl } from '../../../shared/group-settings';
import { Icon, ScrollView } from '../../native-components';
import type { TopicsClient } from '../../use-topics';
import type { ArchiveChannel, WatchedGroup } from '../../../shared/extensions/project-communications/topics';
import { groupKey } from '../../../shared/extensions/project-communications/topics';
import { Button, Dialog, Field, Label, Search, ignoreFailure, useColors } from './ui';
import { Check, TopicIcon, TopicStatus, topicError } from './topic-ui';

export function TopicSettings({ client, open, onClose, initialPage }: {
  client: TopicsClient; open: boolean; onClose(): void; initialPage?: string;
}) {
  const c = useColors();
  const [page, setPage] = useState<'connection' | 'groups'>(initialPage === '连接与来源' ? 'groups' : 'connection');
  const [endpoint, setEndpoint] = useState(''), [libraryId, setLibraryId] = useState('default'), [token, setToken] = useState<string>();
  const [publicUrl, setPublicUrl] = useState('');
  const [watched, setWatched] = useState<WatchedGroup[]>([]), [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [connected, setConnected] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);
  useEffect(() => {
    if (!client.connection) return;
    setEndpoint(client.connection.connection.endpoint);
    setPublicUrl(client.connection.connection.publicUrl || '');
    setLibraryId(client.connection.connection.libraryId || 'default');
    setWatched(client.connection.connection.watchedGroups || []);
    setToken(undefined);
  }, [client.connection?.revision]);
  useEffect(() => {
    if (open) setPage(client.connection?.hasToken && initialPage === '连接与来源' ? 'groups' : 'connection');
  }, [open, initialPage]);
  const run = async (operation: () => Promise<unknown>) => {
    setBusy(true); setError('');
    try { await operation(); return true; } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); return false; }
    finally { setBusy(false); }
  };
  const save = (connection: boolean) => run(async () => {
    if (!client.connection) return;
    await client.updateConnection({
      ...client.connection.connection, endpoint: connection ? endpoint.trim() : client.connection.connection.endpoint,
      publicUrl: connection ? publicUrl.trim() || undefined : client.connection.connection.publicUrl,
      libraryId: connection ? libraryId : client.connection.connection.libraryId || 'default',
      watchedGroups: connection && libraryId !== (client.connection.connection.libraryId || 'default') ? [] : watched,
    }, client.connection.revision, connection ? token : undefined);
  });
  const selected = new Set(watched.map(groupKey));
  const channels = (client.directory?.channels || []).filter(channel => !filter || channel.name.toLowerCase().includes(filter.toLowerCase()));
  const toggle = (channel: ArchiveChannel) => setWatched(current => selected.has(groupKey(channel))
    ? current.filter(item => groupKey(item) !== groupKey(channel)) : [...current, { sourceId: channel.sourceId, channelId: channel.channelId }]);
  const dirty = JSON.stringify(watched) !== JSON.stringify(client.connection?.connection.watchedGroups || []);
  const connectionDirty = endpoint !== client.connection?.connection.endpoint || publicUrl !== (client.connection?.connection.publicUrl || '') ||
    libraryId !== (client.connection?.connection.libraryId || 'default') || token !== undefined;
  return <Dialog open={open} id="communications-settings-dialog" title="话题设置" onClose={onClose} width={900} height={690}
    footer={<>
      <View style={{ flex: 1 }}><Button icon={client.enabled ? 'Pause' : 'Power'} disabled={busy || client.changing || !client.connection?.hasToken}
        onPress={() => ignoreFailure(run(() => client.setEnabled(!client.enabled)))}>{client.enabled ? '停用话题' : '启用话题'}</Button></View>
      <Button onPress={onClose}>完成</Button>
      <Button variant="primary" disabled={busy || !client.connection || (page === 'groups' ? !dirty : !connectionDirty && !dirty)}
        onPress={() => ignoreFailure(save(page === 'connection'))}>保存</Button>
    </>}>
    <View style={{ flexDirection: 'row', paddingHorizontal: 16, gap: 8, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: c.border }}>
      <Button icon="Link" active={page === 'connection'} variant="ghost" onPress={() => setPage('connection')}>连接</Button>
      <Button icon="Users" active={page === 'groups'} variant="ghost" onPress={() => setPage('groups')}>关注群</Button>
      <TopicIcon icon="RefreshCw" label="刷新设置" busy={busy} onPress={() => ignoreFailure(client.refresh())} />
      <View style={{ flex: 1 }} />{busy ? <ActivityIndicator size="small" /> : null}
    </View>
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 18, gap: 18 }}>
      {page === 'connection' ? <>
        <Field id="communications-service-endpoint" label="服务地址" value={endpoint} onChange={setEndpoint} />
        {serviceEndpointKind(endpoint.trim())==='lan' ? <Label warning>HTTP 会明文传输令牌和资料，仅在可信局域网使用。</Label> : null}
        <Field id="communications-public-url" label="档案服务公网地址" value={publicUrl} placeholder="https://archive.example.com/communications/" onChange={setPublicUrl} />
        <Field id="communications-service-token" label="API Token" value={token || ''} secret placeholder={client.connection?.hasToken ? '已保存' : '服务端 Token'} onChange={setToken} />
        <Field id="topics-library" label="资料库" value={libraryId} onChange={value => { setLibraryId(value); setWatched([]); }} />
        {client.directory?.libraries.length ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 7 }}>
          {client.directory.libraries.map(library => <Button key={library.id} active={libraryId === library.id}
            onPress={() => { setLibraryId(library.id); if (library.id !== client.connection?.connection.libraryId) setWatched([]); }}>{library.name}</Button>)}
        </View> : null}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Button icon="Plug" disabled={busy || connectionDirty} onPress={() => ignoreFailure(run(async () => {
            const status = await client.checkConnection(); setConnected(Boolean(status.connected));
            if (!status.connected) throw Error(status.detail || '连接失败');
          }))}>检测连接</Button>
          {connected ? <Icon name="CircleCheck" size={17} color={c.statusSuccess} /> : null}
        </View>
      </> : <>
        <Search value={filter} onChange={setFilter} placeholder="搜索群" />
        <Label muted>勾选仅更改本区域的关注列表。群回复和授权在 Communications 管理。</Label>
        {channels.length && !groupSettingsUrl(client.connection?.connection, channels[0]) ?
          <Button variant="link" onPress={() => setPage('connection')}>配置公网地址以打开群设置</Button> : null}
        {channels.map(channel => {
          const group = client.directory?.groups.find(item => groupKey(item) === groupKey(channel));
          const url = groupSettingsUrl(client.connection?.connection, channel);
          return <View key={groupKey(channel)} style={{ gap: 5, borderBottomWidth: 1, borderBottomColor: c.border, paddingVertical: 7 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
              <Check checked={selected.has(groupKey(channel))} disabled={busy} label={'关注 ' + channel.name} onPress={() => toggle(channel)} />
              <View style={{ flex: 1 }}><Text style={{ color: c.foreground, fontSize: 13 }}>{channel.name}</Text></View>
              {url ? <Button variant="link" icon="ArrowUpRight" label={'管理群设置 ' + channel.name}
                onPress={() => void openExternalUrl(url).catch(() => setError('无法打开 Communications 群设置'))}>群设置</Button> : null}
            </View>
            <View style={{ paddingLeft: 39 }}><Label muted>{groupPolicyLabel(group)}</Label></View>
          </View>;
        })}
        {!channels.length ? <Label muted>{client.connection?.hasToken ? '暂无群' : '先连接 AI 助手'}</Label> : null}
      </>}
    </ScrollView>
    <TopicStatus error={error || client.error} state={connected ? '已连接' : ''} onDetails={() => { if (error || client.error) setStatusOpen(true); }} />
    {statusOpen ? <Dialog title="连接状态" onClose={() => setStatusOpen(false)} width={540} height={280}>
      <View style={{ padding: 18, gap: 10 }}><Label>{topicError(error || client.error)}</Label><Label muted>{error || client.error}</Label></View>
    </Dialog> : null}
  </Dialog>;
}
