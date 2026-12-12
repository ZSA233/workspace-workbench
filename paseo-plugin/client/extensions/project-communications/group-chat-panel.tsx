import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useInfiniteQuery } from '@tanstack/react-query';
import { FlatList, Icon, ScrollView } from '../../native-components';
import type { TopicsClient } from '../../use-topics';
import { retryPaseoRead, paseoReadRetryDelay } from '../../paseo-connection-errors';
import { changeAsset, changeMessage, type TopicBasket } from '../../topic-selection';
import { groupKey, type ArchiveTopicDetail, type GroupChatPage, type WatchedGroup } from '../../../shared/extensions/project-communications/topics';
import { Button, Choice, Dialog, Label, Search, ignoreFailure, useColors } from './ui';
import { ContextDialog, OriginalMessage, TopicIcon } from './topic-ui';

export function GroupChatPanel({client,group,groups,onGroup,onSettings,onError,basket,edit,locked}: {
  client:TopicsClient;group?:WatchedGroup;groups:Array<WatchedGroup & {name:string}>;
  onGroup(group:WatchedGroup):void;onSettings():void;onError(message:string):void;basket:TopicBasket;
  edit(change:(current:TopicBasket)=>TopicBasket):void;locked:boolean;
}) {
  const c=useColors(),[query,setQuery]=useState(''),[picker,setPicker]=useState(false),[anchor,setAnchor]=useState('');
  const current=groups.find(item=>group && groupKey(item)===groupKey(group)) || groups[0];
  const page=useInfiniteQuery({queryKey:['archive-group-chat',client.scopeKey,current&&groupKey(current),query],
    initialPageParam:undefined as string|undefined,
    queryFn:({pageParam})=>client.call<GroupChatPage>({action:'group.messages',group:current!,query,cursor:pageParam}),
    getNextPageParam:value=>value.hasMore?value.next:undefined,
    enabled:client.active&&Boolean(current),retry:retryPaseoRead,retryDelay:paseoReadRetryDelay,refetchOnWindowFocus:false,staleTime:20000});
  const failure=page.error?.message||'';
  useEffect(()=>{onError(failure);return()=>onError('');},[failure,onError]);
  const first=page.data?.pages[0],liveItems=[...new Map((page.data?.pages.flatMap(value=>value.items)||[]).map(message=>[message.id,message])).values()]
    .sort((a,b)=>b.createdAt-a.createdAt||b.id.localeCompare(a.id));
  // A local basket container, not a remotely created or inferred archive topic.
  const record:ArchiveTopicDetail|undefined=current&&first?{id:first.selectionId,title:current.name,sourceId:current.sourceId,
    channelId:current.channelId,revision:0,inputRevision:0,status:'',updatedAt:liveItems[0]?.createdAt||0,
    messages:[],messageCount:liveItems.length,hasMoreMessages:page.hasNextPage,selectionKind:'group'}:undefined;
  const selected=record&&basket[record.id];
  const items=liveItems.map(message=>selected?.messages.find(saved=>saved.id===message.id)||message);
  return <View testID="group-chat-panel" style={{flex:1,minHeight:0}}>
    <View style={{padding:10,gap:6,flexDirection:'row',alignItems:'center',borderBottomWidth:1,borderBottomColor:c.border}}>
      <View style={{flex:1,minWidth:60}}><Search value={query} onChange={setQuery} placeholder="搜索群聊天"/></View>
      <View style={{width:130,maxWidth:'40%',flexShrink:1}}><Choice id="group-chat-choice" icon="Users" disabled={false} label={current?.name||'选择关注群'} onPress={()=>groups.length?setPicker(true):onSettings()}/></View>
      <TopicIcon id="group-chat-refresh" icon="RefreshCw" label="刷新群聊天" busy={page.isFetching||client.refreshing}
        disabled={page.isFetching||client.refreshing} onPress={()=>ignoreFailure(client.refresh())}/>
    </View>
    <FlatList testID="group-chat-messages" style={{flex:1,minHeight:60}} contentContainerStyle={{padding:12}}
      data={items} keyExtractor={item=>item.id} initialNumToRender={12} windowSize={5} ListHeaderComponent={<>
      {page.isLoading?<ActivityIndicator style={{padding:20}}/>:null}
      {!items.length&&!page.isLoading&&(!page.error||Boolean(first))?<View style={{alignItems:'center',padding:24,gap:10}}>
        <Icon name="MessagesSquare" size={26} color={c.foregroundMuted}/><Label muted>{current?'暂无匹配的群聊天':'此项目尚未关注群'}</Label>
        {!current?<Button onPress={onSettings}>选择关注群</Button>:null}
      </View>:null}
      </>} renderItem={({item:message})=>record?<OriginalMessage key={message.id} client={client} topicId={record.id} message={message} disabled={locked}
        selected={selected?.messages.some(value=>value.id===message.id)||false} selectedAssets={selected?.assetIds||[]}
        selectedParts={selected?.selectedParts?.[message.id]}
        onMessage={part=>edit(value=>changeMessage(value,record,message,undefined,part))}
        onAsset={asset=>edit(value=>changeAsset(value,record,message,asset))} onContext={()=>setAnchor(message.id)}/>:null}
      ListFooterComponent={<>
      {page.hasNextPage?<Button disabled={page.isFetchingNextPage} onPress={()=>ignoreFailure(page.fetchNextPage())}>更早聊天</Button>:null}
      {page.data?.pages.at(-1)?.hasMore&&!page.hasNextPage?<Label muted>后续聊天暂不可读取</Label>:null}
      </>} />
    {picker?<Dialog title="选择群聊" onClose={()=>setPicker(false)} width={520} height={460}>
      <ScrollView contentContainerStyle={{padding:16,gap:8}}>{groups.map(value=><Button key={groupKey(value)} align="start"
        active={Boolean(current&&groupKey(current)===groupKey(value))} onPress={()=>{onGroup(value);setAnchor('');setPicker(false);}}>{value.name}</Button>)}</ScrollView>
    </Dialog>:null}
    {anchor&&record&&current?<ContextDialog client={client} topicId={record.id} group={current} anchor={anchor} disabled={locked}
      selected={selected?.messages.map(value=>value.id)||[]} selectedAssets={selected?.assetIds||[]} onClose={()=>setAnchor('')}
      selectedParts={selected?.selectedParts}
      frozen={selected?.messages}
      onMessage={(message,part)=>edit(value=>changeMessage(value,record,message,undefined,part))} onAsset={(message,asset)=>edit(value=>changeAsset(value,record,message,asset))}/>:null}
  </View>;
}
