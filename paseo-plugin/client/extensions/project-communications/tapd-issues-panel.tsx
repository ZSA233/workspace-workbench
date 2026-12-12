import {IssueTransition} from './requirement-actions';
import {PendingActions} from './resource-controls';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { openExternalUrl } from '@getpaseo/plugin/client';
import { FlatList, ScrollView } from '../../native-components';
import { changeIssuePart, issueAttachmentSelectable, issuePartSelectable, issuePartSelected, removeIssue, selectIssue, type IssueBasket, type IssuePart } from '../../issue-selection';
import type { TopicsClient } from '../../use-topics';
import { retryPaseoRead, paseoReadRetryDelay } from '../../paseo-connection-errors';
import { archivePublicUrl } from '../../../shared/extensions';
import { type IssueConnection, type IssueDetail, type IssuePage, type IssueSource, type IssueSummary } from '../../../shared/extensions/project-communications/issues';
import { topicTime } from '../../../shared/extensions/project-communications/topics';
import { Button, Dialog, Label, Search, ignoreFailure, useColors } from './ui';
import { TopicAsset, TopicAssetGrid, TopicIcon, TopicMaterial, TopicRecord, topicError, topicTypography } from './topic-ui';
import { IssueText } from './issue-text';

type EditIssues = (change: (current: IssueBasket) => IssueBasket) => void;
const detailKey = (scope: string, issue: IssueSummary) => ['archive-issue', scope, issue.id, issue.version];
const statusLabels: Record<string, string> = { pending: '同步中', unavailable: '没有读取权限', stale: '等待更新', 'too-large': '原件超过大小上限' };

export function TapdIssuesPanel({ client, basket, edit, locked, onSettings, onError, onSend }: {
  client: TopicsClient; basket: IssueBasket; edit: EditIssues; locked: boolean; onSettings(): void; onError(message: string): void;
  onSend(): void;
}) {
  const c = useColors();
  const cache = useQueryClient();
  const [target, setTarget] = useState<IssueSummary>();
  const [observed, setObserved] = useState<Record<string, { version: string; status: string }>>({});
  const observedStatus = (issue: IssueSummary, status: string, verified: boolean) => {
    setObserved(current => ({ ...current, [issue.id]: { version: issue.version, status } }));
    if (verified) void cache.invalidateQueries({ queryKey: ['archive-issues', client.scopeKey] });
  };
  const [query, setQuery] = useState(''), [project, setProject] = useState(''), [picker, setPicker] = useState(false);
  const [expandedId, setExpandedId] = useState(''), [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const trimmed = query.trim(), tooLong = trimmed.length > 256;
  useEffect(() => {
    const timer = setTimeout(() => setSearch(trimmed), 200);
    return () => clearTimeout(timer);
  }, [trimmed]);
  const connected = client.enabled && client.active && Boolean(client.connection?.hasToken);
  const status = useQuery({ queryKey: ['archive-issues-status', client.scopeKey], queryFn: () => client.call<IssueConnection>({ action: 'issues.status' }),
    enabled: connected, staleTime: 15000, retry: retryPaseoRead, retryDelay: paseoReadRetryDelay, refetchOnWindowFocus: false, refetchInterval: connected ? 20000 : false });
  const info = status.data, source = info?.state === 'ready' ? info.source : undefined;
  const projects = source?.projects.filter(item => item.authorization === 'authorized') || [];
  const currentProject = projects.find(item => item.id === project);
  const ready = Boolean(source?.authorization === 'authorized' && projects.length && (!project || currentProject));
  const list = useInfiniteQuery({
    queryKey: ['archive-issues', client.scopeKey, source?.account, projects.map(item => item.id), project, search],
    queryFn: ({ pageParam }) => client.call<IssuePage>({ action: 'issues.list', query: search, projectId: project || undefined, cursor: pageParam }),
    initialPageParam: undefined as string | undefined, getNextPageParam: (page, pages) => page.next && !pages.slice(0, -1).some(item => item.next === page.next) ? page.next : undefined,
    enabled: connected && Boolean(info) && ready && !tooLong, staleTime: 15000, retry: retryPaseoRead, retryDelay: paseoReadRetryDelay, refetchOnWindowFocus: false,
    refetchInterval: connected && ready && !tooLong ? 20000 : false,
  });
  const items = [...new Map((list.data?.pages.flatMap(page => page.items) || []).map(issue => [issue.id, issue])).values()];
  const manageUrl = archivePublicUrl(info?.manageUrl)?.href;
  const manage = () => {
    if (manageUrl) void openExternalUrl(manageUrl).catch(() => setError('档案服务暂未打开，请重试'));
    else onSettings();
  };
  const refresh = () => {
    setError('');
    ignoreFailure(client.refresh());
  };
  const failure = error || status.error?.message || list.error?.message || (tooLong ? 'issue_query_too_long' : '');
  useEffect(() => { onError(failure); return () => onError(''); }, [failure, onError]);
  const lastSync = currentProject?.lastSuccessAt || Math.max(0, ...projects.map(item => item.lastSuccessAt || 0));
  const syncNote = issueSyncLabel(source, currentProject, lastSync);
  const message = !client.connection?.hasToken ? '请先连接档案服务'
    : info?.state === 'missing' ? '此资料库尚未添加 TAPD 来源'
    : info?.state === 'unavailable' ? '档案服务尚未开放 TAPD 读取'
    : source?.plugin === 'unconfigured' ? '档案服务尚未配置 TAPD 应用'
    : source?.authorization !== 'authorized' ? '请在档案服务授权 TAPD'
    : '此 TAPD 项目需要重新授权';
  return <View testID="tapd-issues-panel" style={{ flex: 1, minHeight: 0 }}>
    <View style={{ padding: 10, gap: 6, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', borderBottomWidth: 1, borderBottomColor: c.border }}>
      <View style={{ flex: 1, minWidth: 112 }}><Search value={query} onChange={setQuery} placeholder="搜索缺陷标题或编号" /></View>
      {projects.length > 1 || project ? <Button label={currentProject?.label || '全部授权项目'} icon="ListFilter" onPress={() => setPicker(true)} /> : null}
      <TopicIcon id="tapd-refresh" icon="RefreshCw" label="刷新缺陷列表" busy={client.refreshing || status.isFetching || list.isFetching}
        disabled={client.refreshing || status.isFetching || list.isFetching} onPress={refresh} />
      <TopicIcon id="tapd-settings" icon="Settings" label="TAPD 来源设置" onPress={manage} />
    </View>
    {ready ? <View style={{ paddingHorizontal: 12, paddingVertical: 6, flexDirection: 'row', alignItems: 'center', gap: 8, borderBottomWidth: 1, borderColor: c.border }}>
      <Text numberOfLines={1} style={[topicTypography.metadata, { flex: 1, minWidth: 0, color: c.foregroundMuted }]}>
        {['分配给我', currentProject?.label || source?.account].filter(Boolean).join(' · ')}
      </Text>
      {syncNote ? <Text numberOfLines={1} style={[topicTypography.metadata, { color: c.foregroundMuted }]}>{syncNote}</Text> : null}
    </View> : null}
    <PendingActions client={client} issues onVerified={receipt => {
      const issue = items.find(row => row.id === receipt.issueId);
      if (issue && receipt.status) observedStatus(issue, receipt.status, true);
    }}/>
    {target ? <IssueTransition client={client} issue={target} locked={locked} close={() => setTarget(undefined)}
      onObserved={(value, verified) => observedStatus(target, value, verified)}/> : null}
    <FlatList testID="tapd-issues-list" style={{ flex: 1, minHeight: 70 }}
      data={ready && !tooLong ? items : []} keyExtractor={item=>item.id} initialNumToRender={14} windowSize={5}
      ListHeaderComponent={status.isLoading || ready && list.isLoading ? <ActivityIndicator style={{ padding: 20 }} color={c.accent} />
        : !ready && !status.error ? <View style={{ alignItems: 'center', padding: 24, gap: 8 }}><Label muted>{message}</Label>
          <Button icon={manageUrl ? 'ArrowUpRight' : 'Link'} onPress={manage}>{manageUrl ? '打开档案服务' : info ? '配置档案服务公网地址' : '连接档案服务'}</Button>
        </View> : !items.length && !status.error && !list.error ? <View style={{ alignItems: 'center', padding: 26 }}><Label muted>{search ? '没有匹配的缺陷' : '暂无分配给你的缺陷'}</Label></View>
        : null}
      renderItem={({item:issue}) => <TapdIssueRow key={issue.id} {...{ client, issue, edit, locked, onSend }} selected={basket[issue.id]} projectLabel={projects.find(item => item.id === issue.projectId)?.label || issue.projectId}
          onStatus={() => setTarget(issue)}
          observed={observed[issue.id]?.version === issue.version || !issue.status ? observed[issue.id]?.status : undefined}
          expanded={expandedId === issue.id} onExpand={() => setExpandedId(current => current === issue.id ? '' : issue.id)} onSelect={() => setExpandedId(issue.id)} />}
      ListFooterComponent={list.hasNextPage && ready && !tooLong ? <View style={{ padding: 10 }}><Button disabled={list.isFetchingNextPage} onPress={() => ignoreFailure(list.fetchNextPage())}>更多缺陷</Button></View> : null}
    />
    {picker ? <Dialog title="TAPD 项目" onClose={() => setPicker(false)} width={480} height={430}>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 8 }}>
        <Button active={!project} onPress={() => { setProject(''); setPicker(false); }}>全部授权项目</Button>
        {projects.map(item => <Button key={item.id} active={project === item.id} onPress={() => { setProject(item.id); setPicker(false); }}>{item.label || item.id}</Button>)}
      </ScrollView>
    </Dialog> : null}
  </View>;
}

function issueSyncLabel(source: IssueSource | undefined, project: IssueSource['projects'][number] | undefined, lastSync: number) {
  if (!source?.enabled || source.plugin === 'paused') return '同步已暂停';
  if (source.plugin === 'offline') return '来源暂离线';
  const projects = project ? [project] : source.projects;
  if (projects.some(item => item.authorization !== 'authorized')) return '部分项目需重新授权';
  if (projects.some(item => item.error)) return '最近同步有异常';
  return lastSync ? '同步于 ' + topicTime(lastSync) : '';
}

function TapdIssueRow({ client, issue, selected, projectLabel, locked, edit, expanded, onExpand, onSelect, onSend, onStatus, observed }: {
  client: TopicsClient; issue: IssueSummary; selected?: IssueBasket[string]; projectLabel: string; locked: boolean;
  edit: EditIssues; expanded: boolean; onExpand(): void; onSelect(): void; onSend(): void; onStatus(): void; observed?: string;
}) {
  const c = useColors(), cache = useQueryClient(), [selecting, setSelecting] = useState(false), [error, setError] = useState('');
  const changed = Boolean(selected && selected.issue.version !== issue.version);
  const state = observed || issue.status?.trim() || '';
  const status = state === 'resolved' ? '已解决' : state === 'new' ? '新建' : state;
  const input = { queryKey: detailKey(client.scopeKey, issue), queryFn: () => client.call<IssueDetail>({ action: 'issues.read', issueId: issue.id, version: issue.version }) };
  const detail = useQuery({ ...input, enabled: expanded && client.active, retry: false, staleTime: 20000, refetchOnWindowFocus: false });
  const toggle = async (review = false) => {
    setError('');
    if (selected) {
      if (review) onSend();
      else edit(current => removeIssue(current, issue.id));
      return;
    }
    setSelecting(true);
    try {
      const value = await cache.fetchQuery({ ...input, retry: false, staleTime: 20000 });
      const picked = selectIssue({}, value)[issue.id];
      if (!picked.selection.body && !picked.selection.attachments.length) {
        onSelect();
        throw Error('请展开缺陷，选择可用的评论或附件。');
      }
      edit(current => current[issue.id] ? current : { ...current, [issue.id]: picked });
      if (review) onSend();
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setSelecting(false); }
  };
  const value = selected?.issue || detail.data;
  const disabled = locked || selecting;
  return <TopicRecord id={'tapd-issue-' + issue.id} selectId={'tapd-select-' + issue.id}
    expandId={'tapd-expand-' + issue.id} detailId={'tapd-detail-' + issue.id}
    title={issue.title} metadata={[issue.number, projectLabel].filter(Boolean).join(' · ')} updatedAt={issue.updatedAt}
    {...{ status, expanded }} recordLabel="缺陷" selected={Boolean(selected)} disabled={locked} loading={selecting}
    onSelect={() => ignoreFailure(toggle())} onExpand={onExpand}
    onStatus={onStatus} statusAction="查看与修改状态" onSend={() => ignoreFailure(toggle(true))}
    onReload={changed ? () => { edit(current => removeIssue(current, issue.id)); ignoreFailure(detail.refetch()); } : undefined}
    warning={error ? topicError(error) : undefined}>
    {detail.error ? <Label warning>{topicError(detail.error.message)}</Label> : value ? <>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
        <Text style={[topicTypography.metadata, { flex: 1, minWidth: 110, color: c.foregroundMuted }]}>
          {[value.assignee ? '处理人 ' + value.assignee : '', value.priority].filter(Boolean).join(' · ')}
        </Text>
        {value.sourceUrl ? <Button variant="link" icon="ArrowUpRight"
          onPress={() => void openExternalUrl(value.sourceUrl!).catch(() => setError('无法打开 TAPD 原站。'))}>在 TAPD 查看</Button> : null}
        <Button id="issue-change-status" disabled={locked} onPress={onStatus}>查看流转</Button>
      </View>
      {changed ? <Label muted>已选材料保留原版本。状态操作会核对当前缺陷。</Label> : null}
      <IssueParts {...{ client, disabled }} issue={value} selection={selected?.selection} onToggle={part => edit(current => changeIssuePart(current, value, part))} />
    </> : <ActivityIndicator color={c.accent} />}
  </TopicRecord>;
}

function IssueParts({ client, issue, selection, disabled, onToggle }: {
  client: TopicsClient; issue: IssueDetail; selection?: IssueBasket[string]['selection']; disabled: boolean; onToggle(part: IssuePart): void;
}) {
  const c = useColors();
  const bodyImages = issue.inlineImages?.filter(image => !image.commentId) || [];
  const onAsset = (asset: { id: string; version: string }) => onToggle({ kind: 'attachments', id: asset.id, version: asset.version });
  return <>
    {issue.body.trim() || bodyImages.length ? <TopicMaterial label="选择缺陷描述" selected={issuePartSelected(issue, selection, { kind: 'body' })}
      disabled={disabled || !issuePartSelectable(issue, { kind: 'body' })} onSelect={() => onToggle({ kind: 'body' })}
      header={<Text style={[topicTypography.detailLabel, { color: c.foregroundMuted }]}>缺陷描述</Text>}>
      <IssueText id={'tapd-body-content-' + issue.id} {...{ client, issue, selection, disabled, onAsset }} text={issue.body} images={bodyImages} />
    </TopicMaterial> : issue.bodyState === 'empty' ? <Label muted>暂无缺陷描述</Label> : null}
    {statusLabels[issue.bodyState] ? <Label muted>{'描述 · ' + statusLabels[issue.bodyState]}</Label> : null}
    {issue.comments.map(comment => <TopicMaterial key={comment.id}
      label={'选择评论 ' + (comment.author || '') + ' ' + comment.text.slice(0, 24)}
      selected={issuePartSelected(issue, selection, { kind: 'comments', id: comment.id, version: comment.version })}
      disabled={disabled || !issuePartSelectable(issue, { kind: 'comments', id: comment.id, version: comment.version })}
      onSelect={() => onToggle({ kind: 'comments', id: comment.id, version: comment.version })}
      header={<Text style={[topicTypography.detailLabel, { color: c.foregroundMuted }]}>{['评论', comment.author, comment.createdAt ? topicTime(comment.createdAt) : ''].filter(Boolean).join(' · ')}</Text>}>
      <IssueText id={'tapd-comment-content-' + comment.id} {...{ client, issue, selection, disabled, onAsset }} text={comment.text}
        images={issue.inlineImages?.filter(image => image.commentId === comment.id) || []} />
    </TopicMaterial>)}
    {statusLabels[issue.commentsState] ? <Label muted>{'评论 · ' + statusLabels[issue.commentsState]}</Label> : null}
    {issue.attachments.length ? <TopicAssetGrid>
      {issue.attachments.map(asset => <TopicAsset key={asset.id} {...{ client, issue, asset }} checked={Boolean(selection?.attachments.some(item => item.id === asset.id))}
        disabled={disabled || !issueAttachmentSelectable(issue, asset)} onToggle={() => onToggle({ kind: 'attachments', id: asset.id, version: asset.version })} />)}
    </TopicAssetGrid> : null}
    {statusLabels[issue.attachmentsState] ? <Label muted>{'附件 · ' + statusLabels[issue.attachmentsState]}</Label> : null}
  </>;
}
