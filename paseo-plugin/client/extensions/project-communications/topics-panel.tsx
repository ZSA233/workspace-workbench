import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { FlatList, Icon, ScrollView } from '../../native-components';
import type { TopicsClient } from '../../use-topics';
import { isPaseoConnectionError, retryPaseoRead, paseoReadRetryDelay } from '../../paseo-connection-errors';
import { basketContentEntries, materialCounts, materialLimitExceeded, basketSelections, changeAsset, changeMessage, compact, editSelectedMessage, selectTopic, type TopicBasket } from '../../topic-selection';
import { removeIssue, type IssueBasket } from '../../issue-selection';
import { groupKey, type ArchiveTopic, type ArchiveTopicDetail, type TopicMaterialPreview, type TopicPage, type TopicTarget, type WatchedGroup } from '../../../shared/extensions/project-communications/topics';
import { Button, Dialog, Label, Search, ignoreFailure, useColors, useTouch } from './ui';
import { Check, ContextDialog, MediaCount, TopicIcon, TopicStatus, topicError, topicTypography } from './topic-ui';
import { TopicRow } from './topic-row';
import { TopicMaterialBasket } from './topic-basket';
import { TopicSendDialog } from './topic-send-dialog';
import { RequirementsPanel } from './requirements-panel';
import { removeRequirement, sendableRequirements } from '../../requirement-selection';
import type { ContextMessage, RequirementBasket } from '../../../shared/extensions/project-communications/requirements';
import { TapdIssuesPanel } from './tapd-issues-panel';
import { GroupChatPanel } from './group-chat-panel';
import { useTopicSessionPreferences } from '../../use-topic-session-preferences';
import {defaultTopicMaterialSettings,topicContentPeople,topicMessageKey,type TopicContentAlias} from '../../../shared/extensions/project-communications/topic-content';
import {useTopicMaterialDraft} from './topic-material-editor';
import { topicTargetKey as targetKey,resolveTopicTarget } from '../../topic-target-choice';

type TopicsPanelProps = {
  client: TopicsClient; width: number; onSettings(page?: '连接'): void; workspaceNames: Record<string, string>; currentWorkspaceId?: string;
  currentAgentId?: string; currentHostWorkspaceId?:string; onOpenSession?(agentId: string): void | Promise<void>;
};
type TopicSource = 'chat' | 'group' | 'tapd' | 'requirements';

function SourceTabs({ source, chatLabel, onChange }: { source: TopicSource; chatLabel: string; onChange(value: TopicSource): void }) {
  const c = useColors(), touch = useTouch();
  return <View testID="topics-source-tabs" accessibilityRole="tablist" accessibilityLabel="材料来源"
    style={{ flexDirection: 'row', alignItems: 'flex-end', paddingHorizontal: 8, justifyContent:'space-between', gap: 3, borderBottomWidth: 1, borderBottomColor: c.border }}>
    {([['chat', chatLabel], ['group', '群聊记录'], ['tapd', 'TAPD 缺陷'], ['requirements', '需求']] as const).map(([key, label]) => <Pressable key={key} testID={'topics-source-' + key}
      accessibilityRole="tab" aria-selected={source === key} accessibilityState={{ selected: source === key }} accessibilityLabel={label} onPress={() => onChange(key)}
      style={{ minHeight: touch ? 44 : 33, justifyContent: 'center', paddingHorizontal: 2, borderBottomWidth: 2, borderBottomColor: source === key ? c.accent : 'transparent' }}>
      <Text numberOfLines={1} style={[topicTypography.title, { fontSize:13, color: source === key ? c.accent : c.foregroundMuted, fontWeight: source === key ? '600' : '400' }]}>{label}</Text>
    </Pressable>)}
  </View>;
}

export function TopicsPanel(props: TopicsPanelProps) {
  const c = useColors(), { client, onSettings } = props;
  const [error, setError] = useState(''), [statusOpen, setStatusOpen] = useState(false);
  // Navigation stays available in every project; activation only gates data and delivery.
  if (client.enabled) return <ActiveTopicsPanel key={client.projectConfig} {...props} />;
  const failure = error || client.error;
  return <View testID="workbench-topics-panel" style={{ flex: 1, minHeight: 0, backgroundColor: c.surface1 }}>
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 12 }}>
      {!client.state && !failure ? <ActivityIndicator color={c.accent} /> : <>
        <Icon name="Layers" size={28} color={c.foregroundMuted} />
        <Label muted>此项目尚未启用话题</Label>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Button id="topics-enable" variant="primary" icon={client.connection?.hasToken ? 'Power' : 'Link'}
            disabled={client.changing} onPress={() => {
              if (!client.connection?.hasToken) { onSettings(); return; }
              setError('');
              void client.setEnabled(true).catch(failure => setError(failure instanceof Error ? failure.message : String(failure)));
            }}>{client.connection?.hasToken ? '启用话题' : '连接 AI 助手'}</Button>
          {client.connection?.hasToken ? <TopicIcon icon="Settings" label="关注设置" onPress={onSettings} /> : null}
        </View>
      </>}
    </View>
    <TopicStatus error={failure} state="" onDetails={() => { if (failure) setStatusOpen(true); }} />
    {statusOpen && !isPaseoConnectionError(failure) ? <Dialog title="话题状态" onClose={() => setStatusOpen(false)} width={600} height={360}>
      <ScrollView contentContainerStyle={{ padding: 18 }}><Label>{failure}</Label></ScrollView>
    </Dialog> : null}
  </View>;
}

function ActiveTopicsPanel({ client, width, onSettings, workspaceNames, currentWorkspaceId, currentAgentId,currentHostWorkspaceId, onOpenSession }: TopicsPanelProps) {
  const c = useColors(), cache = useQueryClient(), narrow = width > 0 && width < 580;
  const [source, setSource] = useState<TopicSource>('chat');
  const [visited,setVisited]=useState<Set<TopicSource>>(new Set(['chat']));
  const [chatGroup,setChatGroup]=useState<WatchedGroup>();
  const [context,setContext]=useState<ContextMessage>();
  const inactive=useCallback(()=>{},[]);
  const sourceKey = client.scopeKey + ':' + source, currentSource = useRef(sourceKey); currentSource.current = sourceKey;
  const [sourceFailure, setSourceFailure] = useState<{ key: string; message: string }>();
  const onSourceError = useCallback((message: string) => {
    if (currentSource.current !== sourceKey) return;
    setSourceFailure(value => value?.key === sourceKey && value.message === message ? value : { key: sourceKey, message });
  }, [sourceKey]);
  const [query, setQuery] = useState(''), [group, setGroup] = useState<WatchedGroup>();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [linkedTopics, setLinkedTopics] = useState<Record<string, ArchiveTopic>>({});
  useEffect(() => { setLinkedTopics({}); }, [client.scopeKey]);
  const [selection,setSelection]=useState<{basket:TopicBasket;issues:IssueBasket;requirements:RequirementBasket;aliases:TopicContentAlias[];registry:TopicContentAlias[]}>({basket:{},issues:{},requirements:{},aliases:[],registry:[]});
  const {basket,issues}=selection;
  const requirements=useMemo(()=>sendableRequirements(selection.requirements),[selection.requirements]);
  const [loading, setLoading] = useState<Set<string>>(new Set());
  const [picker, setPicker] = useState<'group' | ''>('');
  const [note, setNote] = useState('');
  const preferences=useTopicSessionPreferences(client),{newSession}=preferences.value;
  const deliveryScope=client.scopeKey+':'+(currentHostWorkspaceId||currentAgentId||'');
  const [deliveryChoice,setDeliveryChoice]=useState<{scope:string;targetId?:string;destination?:'existing'|'new'}>();
  const choice=deliveryChoice?.scope===deliveryScope?deliveryChoice:undefined;
  const destination=choice?.destination||(currentHostWorkspaceId||currentAgentId?'existing':preferences.value.destination);
  const materialSettings=preferences.value.material||defaultTopicMaterialSettings;
  const [preview, setPreview] = useState<TopicMaterialPreview>(), [previewOpen, setPreviewOpen] = useState(false);
  const material=useTopicMaterialDraft(basket,issues,materialSettings,note,selection.aliases,requirements,previewOpen);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [statusOpen, setStatusOpen] = useState(false);
  const locked = busy || preview?.state === 'sending' || preview?.state === 'uncertain';
  const lockedRef = useRef(locked); lockedRef.current = locked;
  const list = useInfiniteQuery({
    queryKey: ['archive-topics', client.scopeKey, query, group ? groupKey(group) : 'all'],
    initialPageParam: undefined as { beforeUpdated: number; beforeId: string } | undefined,
    queryFn: ({ pageParam }) => client.call<TopicPage>({ action: 'list', query, group, limit: 30, ...pageParam }),
    getNextPageParam: page => page.hasMore ? page.next : undefined,
    staleTime: 15000, enabled: source === 'chat' && client.enabled && client.active && Boolean(client.connection?.hasToken),
    retry: retryPaseoRead, retryDelay: paseoReadRetryDelay, refetchOnWindowFocus: false, refetchInterval: source === 'chat' && client.active ? 20000 : false,
  });
  const targets = useQuery({
    queryKey: ['archive-targets', client.scopeKey],
    queryFn: () => client.call<TopicTarget[]>({ action: 'targets' }),
    enabled: client.enabled && client.active, retry: retryPaseoRead, retryDelay: paseoReadRetryDelay, staleTime: 10000, refetchOnWindowFocus: false,
  });
  const selectedTarget = preview&&(locked||preview.state==='accepted')
    ?targets.data?.find(item=>targetKey(item)===preview.targetId||item.agentId===preview.targetAgentId)
    :resolveTopicTarget(targets.data||[],{manualId:choice?.targetId,rememberedId:preferences.value.targetId,currentAgentId,currentHostWorkspaceId,currentWorkspaceId});
  const target=selectedTarget?targetKey(selectedTarget):'';
  const deliveredAgentId = preview?.targetAgentId || selectedTarget?.agentId;
  const openSession = deliveredAgentId && onOpenSession ? () => {
    const failed = () => setError('会话暂未打开，请重试');
    try { void Promise.resolve(onOpenSession(deliveredAgentId)).catch(failed); } catch { failed(); }
  } : undefined;
  const indexed = new Map<string, ArchiveTopic>(Object.entries(linkedTopics));
  useEffect(()=>{if(!lockedRef.current)setPreview(current=>current?.state==='accepted'?current:undefined);},[deliveryScope]);
  const openDelivery=()=>{if(!lockedRef.current&&!preview)setDeliveryChoice({scope:deliveryScope});setPreviewOpen(true);void targets.refetch();};
  for (const item of list.data?.pages.flatMap(page => page.items) || []) if (!indexed.has(item.id) || item.revision >= indexed.get(item.id)!.revision) indexed.set(item.id, item);
  const items = [...indexed.values()], counts = materialCounts(basket, issues, requirements);
  useEffect(() => { if (!counts.records) setNote(''); }, [counts.records]);
  const watched = client.connection?.connection.watchedGroups || [];
  const channels = (client.directory?.channels || []).filter(channel => watched.some(value => groupKey(value) === groupKey(channel)));
  const chatLabel = channels.some(channel => channel.provider ? channel.provider !== 'dingtalk' : !channel.sourceId.startsWith('dingtalk:')) ? '群聊话题' : '钉钉话题';
  const groupName = (value: WatchedGroup) => client.directory?.channels.find(channel => groupKey(channel) === groupKey(value))?.name
    || client.directory?.groups.find(item => groupKey(item) === groupKey(value))?.name || value.channelId;
  const edit = (change: (current: TopicBasket) => TopicBasket) => {
    if (lockedRef.current) return;
    setSelection(current=>{
      const basket=change(current.basket);
      if(!Object.keys(basket).length)return {...current,basket,aliases:[],registry:[]};
      const aliases=topicContentPeople(basketContentEntries(basket),current.registry).map(({key,label})=>({key,label}));
      return {...current,basket,aliases,registry:[...current.registry,...aliases.filter(item=>!current.registry.some(saved=>saved.key===item.key))]};
    }); setPreview(undefined); setError('');
  };
  const editIssues = (change: (current: IssueBasket) => IssueBasket) => {
    if (lockedRef.current) return;
    setSelection(current => ({ ...current, issues: change(current.issues) }));
    setPreview(undefined); setError('');
  };
  const editRequirements = (change: (current: RequirementBasket) => RequirementBasket) => {
    if (lockedRef.current) return;
    setSelection(current => ({ ...current, requirements: change(current.requirements) }));
    setPreview(undefined); setError('');
  };
  const clearMaterials = () => {
    if (lockedRef.current) return;
    setSelection({ basket: {}, issues: {}, requirements: {}, aliases: [], registry: [] });
    setPreview(undefined); setError('');
  };
  // A row shortcut opens the existing human confirmation dialog. It never
  // dispatches, changes platform state or expands an existing partial pick.
  const reviewSelection = () => {
    if (lockedRef.current) return;
    setPreview(undefined);
    setError('');
    openDelivery();
  };
  const select = async (topic: ArchiveTopic, review = false) => {
    if (basket[topic.id]) {
      if (review) reviewSelection();
      else edit(current => selectTopic(current, current[topic.id].topic));
      return;
    }
    setLoading(current => new Set(current).add(topic.id));
    try {
      const detail = await cache.fetchQuery({
        queryKey: ['archive-topic', client.scopeKey, topic.id],
        queryFn: () => client.call<ArchiveTopicDetail>({ action: 'read', topicId: topic.id }),
        staleTime: query => {
          const cached = query.state.data;
          return cached?.inputRevision === topic.inputRevision && cached.revision === topic.revision ? 15000 : 0;
        },
      });
      if (review && !detail.messages.length) throw Error('暂无可发送的原话，请展开后选择材料。');
      edit(current => current[topic.id] ? current : selectTopic(current, detail));
      if (review) reviewSelection();
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setLoading(current => { const next = new Set(current); next.delete(topic.id); return next; }); }
  };
  const perform = async () => {
    if (busy) return;
    const pending = preview?.state === 'sending' || preview?.state === 'uncertain';
    if (!pending && (destination === 'existing' && !target || destination === 'new' && !newSession)) return;
    lockedRef.current = true;
    setBusy(true); setError('');
    try {
      if (preview?.state === 'sending' || preview?.state === 'uncertain') {
        const receipt = await client.call<TopicMaterialPreview>({ action: 'receipt', id: preview.id });
        setPreview(receipt);
        if (receipt.state === 'accepted') setPreviewOpen(false);
        void cache.invalidateQueries({queryKey:['requirements-history',client.scopeKey]});
        return;
      }
      const prepared = preview || await client.call<TopicMaterialPreview>({
        action: 'preview', ...(destination === 'new' ? { newSession } : { targetId: target }), note,content:material.options, selections: basketSelections(basket),
        ...(counts.issues ? { issueSelections: Object.values(issues).map(item => item.selection) } : {}),
        ...(counts.requirements ? { requirementSelections: Object.values(requirements).map(item => item.selection) } : {}),
      });
      // Keep the frozen request locked even if its acknowledgement is lost.
      setPreview({...prepared,state:'sending'});
      const sent = await client.call<TopicMaterialPreview>({ action: 'send', id: prepared.id });
      setPreview(sent);
      if (sent.state === 'accepted') setPreviewOpen(false);
      void cache.invalidateQueries({queryKey:['requirements-history',client.scopeKey]});
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure);
      if (/\b(issue_selection_changed|issue_outside_todo|issue_login_required|issue_project_not_authorized|issue_record_missing|issue_source_missing)\b/.test(message)) setPreview(undefined);
      setError(message);
    }
    finally { setBusy(false); }
  };
  const overLimit = materialLimitExceeded(counts);
  const shownError = error || preferences.error || client.error || (sourceFailure?.key === sourceKey ? sourceFailure.message : '')
    || (source === 'chat' ? list.error?.message : '') || (overLimit ? 'topic_material_limit' : '');
  const state = preview?.state === 'accepted' ? '已交接' : preview?.state === 'uncertain' || preview?.state === 'sending' ? '回执待确认' : '';
  const selectPage = async () => {
    if (items.every(item => basket[item.id])) { edit(current => Object.fromEntries(Object.entries(current).filter(([id]) => !indexed.has(id)))); return; }
    for (const topic of items.filter(item => !basket[item.id]).slice(0, Math.max(0, 20 - counts.records))) await select(topic);
  };
  const linked:ArchiveTopicDetail|undefined=context?{id:'requirement-group-'+context.key,title:groupName(context),
    sourceId:context.sourceId,sourceAccountId:context.sourceAccountId,channelId:context.channelId,
    revision:0,inputRevision:0,status:'',updatedAt:context.createdAt,messages:[],messageCount:0,hasMoreMessages:false,selectionKind:'group'}:undefined;
  const activePanel=(key:TopicSource)=>({flex:1,minHeight:0,display:source===key?'flex' as const:'none' as const});
  const scoped=(key:TopicSource)=>({client:source===key?client:{...client,active:false},onError:source===key?onSourceError:inactive});
  return <View testID="workbench-topics-panel" style={{ flex: 1, minHeight: 0, backgroundColor: c.surface1 }}>
    <SourceTabs {...{source,chatLabel}} onChange={value=>{setVisited(old=>new Set([...old,value]));setSource(value);client.clearError();}} />
    {visited.has('requirements')?<View style={activePanel('requirements')}><RequirementsPanel {...scoped('requirements')} {...{locked,onOpenSession}} onSend={reviewSelection}
      onContext={setContext} onSettings={()=>onSettings('连接')} basket={selection.requirements} edit={editRequirements}/></View>:null}
    {visited.has('tapd')?<View style={activePanel('tapd')}><TapdIssuesPanel {...scoped('tapd')} locked={locked} onSend={reviewSelection}
      onSettings={()=>onSettings('连接')} basket={issues} edit={editIssues}/></View>:null}
    {visited.has('group')?<View style={activePanel('group')}><GroupChatPanel {...scoped('group')} {...{basket,edit,locked}}
      group={chatGroup} onSettings={onSettings} onGroup={setChatGroup} groups={watched.map(value=>({...value,name:groupName(value)}))}/></View>:null}
    <View style={activePanel('chat')}>
    <View style={{ padding: 10, gap: 6, flexDirection: 'row', alignItems: 'center', borderBottomWidth: 1, borderBottomColor: c.border }}>
      <View style={{ flex: 1, minWidth: 80 }}><Search value={query} onChange={setQuery} placeholder="搜索话题" /></View>
      <Button icon="Users" label={!watched.length ? '选择关注群' : group ? groupName(group) : '全部关注群'}
        onPress={() => watched.length ? setPicker('group') : onSettings()}>{width > 0 && width < 430 ? undefined : !watched.length ? '选择关注群' : group ? groupName(group).slice(0, 12) : '全部关注群'}</Button>
      <TopicIcon id="topics-refresh" icon="RefreshCw" label="刷新话题" busy={list.isFetching || client.refreshing}
        disabled={list.isFetching || client.refreshing} onPress={() => ignoreFailure(client.refresh())} />
      <TopicIcon id="topics-settings" icon="Settings" label="关注设置" onPress={onSettings} />
    </View>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 33, paddingHorizontal: 8, borderBottomWidth: 1, borderBottomColor: c.border }}>
      <Check checked={items.length > 0 && items.every(item => Boolean(basket[item.id]))}
        disabled={locked || loading.size > 0 || !items.length} label="选择当前页话题" onPress={() => ignoreFailure(selectPage())} />
      <View style={{ flex: 1 }}><Label muted>话题</Label></View>
      <MediaCount icon="MessageSquare" count={counts.messages} label="已选原文" /><MediaCount icon="Image" count={counts.assets} label="已选附件" />
    </View>
    <FlatList testID="topics-list" style={{ flex: 1, minHeight: 70 }} data={items} keyExtractor={item=>item.id}
      initialNumToRender={14} windowSize={5} ListHeaderComponent={<>
      {list.isLoading ? <ActivityIndicator style={{ padding: 20 }} /> : null}
      {!list.isLoading && !items.length ? <View style={{ alignItems: 'center', padding: 30, gap: 10 }}>
        <Icon name="Layers" size={28} color={c.foregroundMuted} /><Label muted>{query ? '没有匹配话题' : !watched.length ? '此项目尚未关注群' : '暂无话题'}</Label>
        {!client.connection?.hasToken ? <Button onPress={onSettings}>连接 AI 助手</Button> : null}
        {client.connection?.hasToken && !watched.length ? <Button onPress={onSettings}>选择关注群</Button> : null}
      </View> : null}
      </>} renderItem={({item: topic}) => <TopicRow key={topic.id} {...{ topic, client, narrow }} busy={locked} groupName={groupName(topic)}
        onNavigate={id => ignoreFailure(client.call<ArchiveTopicDetail>({ action: 'read', topicId: id }).then(detail => {
          setLinkedTopics(current => ({ ...current, [detail.id]: detail }));
          setExpanded(current => new Set([...current, detail.id]));
        }).catch(failure => setError(topicError(failure instanceof Error ? failure.message : String(failure)))))}
        selected={basket[topic.id]} expanded={expanded.has(topic.id)} loading={loading.has(topic.id)}
        onExpand={() => setExpanded(current => { const next = new Set(current); if (next.has(topic.id)) next.delete(topic.id); else next.add(topic.id); return next; })}
        onSelect={() => ignoreFailure(select(topic))}
        onSend={() => ignoreFailure(select(topic, true))}
        onMessage={(detail, message, anchor,part) => edit(current => changeMessage(current, detail, message, anchor,part))}
        onAsset={(detail, message, asset, anchor) => edit(current => changeAsset(current, detail, message, asset, anchor))}
        onAnalysis={detail => edit(current => {
          const selected = current[detail.id] || { topic: detail, messages: [], assetIds: [], contexts: {}, includeAnalysis: false };
          return compact({ ...current, [detail.id]: { ...selected, includeAnalysis: !selected.includeAnalysis,
            analysisText: selected.includeAnalysis ? undefined : detail.lastAnswer || detail.summary || '' } });
        })} />}
      ListFooterComponent={list.hasNextPage ? <View style={{ padding: 10 }}><Button disabled={list.isFetchingNextPage} onPress={() => ignoreFailure(list.fetchNextPage())}>更多话题</Button></View> : null}
    />
    </View>
    {context&&linked?<ContextDialog client={client} topicId={linked.id} group={{sourceId:context.sourceId,sourceAccountId:context.sourceAccountId,channelId:context.channelId}}
      anchor={context.anchorId} selected={basket[linked.id]?.messages.map(m=>m.id)||[]} selectedAssets={basket[linked.id]?.assetIds||[]}
      selectedParts={basket[linked.id]?.selectedParts} frozen={basket[linked.id]?.messages} disabled={locked}
      onMessage={(message,part)=>edit(old=>changeMessage(old,linked,message,context.anchorId,part))}
      onAsset={(message,asset)=>edit(old=>changeAsset(old,linked,message,asset,context.anchorId))} onClose={()=>setContext(undefined)}/>:null}
    <TopicMaterialBasket {...{ client, basket, issues, requirements, edit, busy, narrow, preview }} hasNote={Boolean(note.trim())} onOpenSession={openSession}
      onClear={clearMaterials} onRemoveIssue={id=>editIssues(current=>removeIssue(current,id))} onRemoveRequirement={key=>editRequirements(current=>removeRequirement(current,key))}
      onEdit={openDelivery}
      onSend={openDelivery} />
    <TopicStatus error={shownError} state={state} onDetails={() => { if (shownError || state) setStatusOpen(true); }} />
    {picker ? <Dialog title="关注群" onClose={() => setPicker('')} width={540} height={450}>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 8 }}>
          <Button active={!group} onPress={() => { setGroup(undefined); setPicker(''); }}>全部关注群</Button>
          {channels.map(channel => <Button key={groupKey(channel)} active={Boolean(group && groupKey(group) === groupKey(channel))}
            onPress={() => { setGroup(channel); setPicker(''); }}>{channel.name}</Button>)}
      </ScrollView>
    </Dialog> : null}
    {previewOpen ? <TopicSendDialog {...{client,basket,issues,requirements,note,destination,newSession,targets,workspaceNames,currentAgentId,currentHostWorkspaceId,groupName,busy,preview}}
      preferencesReady={preferences.ready} preferencesError={Boolean(preferences.error)} onRetryPreferences={preferences.retry}
      materialSettings={materialSettings} materialDraft={material.draft}
      onMaterialSettings={value=>{preferences.update({material:value});setPreview(undefined);}}
      onEditText={(message,text)=>{
        edit(current=>editSelectedMessage(current,message,text));
        editRequirements(old=>Object.fromEntries(Object.entries(old).map(([key,item])=>{
          const m=item.requirement.messages?.find(m=>item.selection.messages?.includes(m.key)&&topicMessageKey({...m,assets:[]})===topicMessageKey(message));
          if(!m)return [key,item];
          const messageEdits={...item.selection.messageEdits};
          if(text===undefined)delete messageEdits[m.key];else messageEdits[m.key]=text;
          return [key,{...item,selection:{...item.selection,messageEdits}}];
        })));
      }}
      onCopy={(kind,id,text)=>{
        if(kind==='issue')editIssues(old=>text===null?removeIssue(old,id):{...old,[id]:{...old[id],selection:{...old[id].selection,editedText:text}}});
        else editRequirements(old=>text===null?removeRequirement(old,id):{...old,[id]:{...old[id],selection:{...old[id].selection,editedText:text}}});
      }}
      target={selectedTarget} error={shownError} onClose={() => setPreviewOpen(false)} onOpenSession={openSession}
      onNote={value => { setNote(value); setPreview(undefined); }}
      onDestination={value => { setDeliveryChoice({...choice,scope:deliveryScope,destination:value});preferences.update({destination:value}); setPreview(undefined); }}
      onTarget={value => { setDeliveryChoice({...choice,scope:deliveryScope,targetId:targetKey(value)});preferences.update({targetId:targetKey(value)}); setPreview(undefined); }}
      onModel={value => { preferences.update({newSession:value}); setPreview(undefined); }} onConfirm={() => ignoreFailure(perform())} /> : null}
    {statusOpen && (!isPaseoConnectionError(shownError) || state === '回执待确认') ? <Dialog id="topics-status-dialog" title={state || '操作详情'} onClose={() => setStatusOpen(false)} width={520} height={260}>
      <ScrollView contentContainerStyle={{ padding: 18, gap: 8 }}><Label>{shownError ? topicError(shownError) : state || '当前读取状态正常'}</Label>
        {shownError && topicError(shownError) !== shownError ? <Label muted>{shownError}</Label> : null}
        {preview ? <Label muted>{preview.id}</Label> : null}
        {shownError ? <Button icon="RefreshCw" disabled={client.refreshing} onPress={() => ignoreFailure(client.refresh())}>重试读取</Button> : null}
      </ScrollView>
    </Dialog> : null}
  </View>;
}
