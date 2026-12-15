import { useEffect, useRef, useState } from 'react';
import { useRpc } from '@getpaseo/plugin/client';
import { Pressable, Text, TextInput, View } from 'react-native';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Modal, ScrollView } from './native-components';
import { useWorkbenchLocale } from './i18n';
import { fileBytes } from './files-transfer-panel';
import { newFileId } from './files-platform';
import { outboundError, outboundExecutionLabel, outboundState, pollOutbound } from './outbound-display';
import { OutboundRecipientAvatar } from './outbound-recipient-avatar';
import { communicationsConnectionRpc } from '../shared/extensions';
import { outboundIdentity, recipientError, outboundFileName, outboundRpc, type OutboundEntry, type OutboundPage, type OutboundPreparation, type OutboundRecipient, type OutboundRequest, type OutboundSource } from '../shared/outbound';

export function FilesOutboundDialog({project,entries,theme,onClose}:{project:string;entries:OutboundEntry[];theme:any;onClose():void}){
 const zh=useWorkbenchLocale()==='zh-CN',c=theme.colors,cache=useQueryClient();
 const rpc=useRpc(outboundRpc),connectionRpc=useRpc(communicationsConnectionRpc);
 const [source,setSource]=useState(''),[query,setQuery]=useState(''),[search,setSearch]=useState(''),[kind,setKind]=useState<'all'|'group'|'direct'>('all');
 const [selected,setSelected]=useState<{snapshotId:string;recipient:OutboundRecipient}>(),[jobId,setJobId]=useState('');
 const [recovery,setRecovery]=useState<OutboundPreparation>();
 const [finding,setFinding]=useState(false);
 const [error,setError]=useState(''),[busy,setBusy]=useState(false),[historyOpen,setHistoryOpen]=useState(entries.length===0);
 const inFlight=useRef(false),actionIds=useRef(new Map<string,string>());
 const connection=useQuery({queryKey:['workbench-outbound-connection',project],queryFn:()=>connectionRpc({projectConfig:project,extensionId:'project-communications',action:'read'}),retry:false});
 const revision=connection.data?.revision;
 const call=async<T,>(request:OutboundRequest):Promise<T>=>{
  const result=await rpc({projectConfig:project,connectionRevision:revision,request});
  if(!result.ok)throw Error(result.error||'outbound_request_failed');return result.result as T;
 };
 const sources=useQuery({queryKey:['workbench-outbound-sources',project,revision],queryFn:()=>call<OutboundSource[]>({action:'sources'}),enabled:!!revision,retry:false});
 const sourceId=source||(sources.data?.length===1?sources.data[0].id:'');
 useEffect(()=>{const timer=setTimeout(()=>setSearch(query.trim()),250);return()=>clearTimeout(timer);},[query]);
 const directoryKey=['workbench-outbound-recipients',project,revision,sourceId,search,kind];
 const recipients=useInfiniteQuery({
  queryKey:directoryKey,initialPageParam:'',staleTime:30000,refetchOnWindowFocus:false,
  queryFn:({pageParam})=>call<OutboundPage>({action:'recipients',sourceId,query:search,kind,cursor:pageParam||undefined}),
  getNextPageParam:page=>page.nextCursor||undefined,enabled:!!revision&&!!sourceId&&!historyOpen&&!jobId&&search===query.trim(),retry:false,
 });
 const pages=search===query.trim()&&!recipients.isRefetching?recipients.data?.pages:undefined;
 const rows=pages?.flatMap(page=>page.items.filter(row=>!search||row.kind!=='direct'||outboundIdentity(row)).map(recipient=>({snapshotId:page.snapshotId,recipient})));
 const peopleUnavailable=pages?.some(p=>p.diagnostic==='outbound_people_unavailable'||p.diagnostic==='outbound_people_contract');
 const chosen=rows?.find(row=>row.snapshotId===selected?.snapshotId&&row.recipient.id===selected.recipient.id);
 const resetPicker=(prior?:OutboundPreparation)=>{
  setSelected(undefined);setRecovery(prior);setHistoryOpen(false);setJobId('');setError('');
  setQuery('');setSearch('');setFinding(false);setKind(prior?.error?.includes('outbound_person_unresolved')?'direct':'all');
  if(prior)setSource(prior.sourceId);
 };
 const choose=(snapshotId:string,recipient:OutboundRecipient)=>{
  setError('');
  if(outboundIdentity(recipient)){setSelected({snapshotId,recipient});setFinding(false);return;}
  const name=recipient.name.trim();
  const term=name===recipient.conversationId||name.length>200?'':name;
  setSelected(undefined);setFinding(true);setKind('direct');setQuery(term);setSearch(term);
 };
 const jobKey=['workbench-outbound-job',project,revision,jobId];
 const jobQuery=useQuery({queryKey:jobKey,queryFn:()=>call<OutboundPreparation>({action:'preparation',id:jobId}),enabled:!!revision&&!!jobId,retry:false,
  refetchInterval:q=>q.state.data?.state==='preparing'?1000:pollOutbound(q.state.data?.delivery)});
 const job=jobQuery.data;
 const history=useQuery({queryKey:['workbench-outbound-history',project,revision],queryFn:()=>call<OutboundPreparation[]>({action:'history'}),enabled:!!revision&&historyOpen,retry:false});
 const run=(work:()=>Promise<void>)=>{
  if(inFlight.current)return;inFlight.current=true;setBusy(true);setError('');
  void work().catch(e=>setError(e instanceof Error?e.message:String(e))).finally(()=>{inFlight.current=false;setBusy(false);});
 };
 const accept=(result:OutboundPreparation)=>{
  cache.setQueryData(['workbench-outbound-job',project,revision,result.id],result);setJobId(result.id);
  void cache.invalidateQueries({queryKey:['workbench-outbound-history',project,revision]});
 };
 const prepare=()=>run(async()=>{
  if(!chosen)return;
  const target={requestId:newFileId(),sourceId,snapshotId:chosen.snapshotId,recipientId:chosen.recipient.id};
  try{
   accept(await call<OutboundPreparation>(recovery?{action:'retarget',id:recovery.id,...target}:{action:'prepare',...target,sender:'bot-first',entries}));
   setRecovery(undefined);
  }catch(e){
   if(e instanceof Error&&recipientError(e.message)){setSelected(undefined);void cache.resetQueries({queryKey:directoryKey});}
   throw e;
  }
 });
 const control=(command:'cancel'|'retry-failed')=>run(async()=>{
  if(!job?.delivery)return;
  const key=job.id+':'+job.delivery.revision+':'+command;
  if(!actionIds.current.has(key))actionIds.current.set(key,newFileId());
  accept(await call<OutboundPreparation>({action:'control',id:job.id,requestId:actionIds.current.get(key)!,revision:job.delivery.revision,command}));
 });
 const button=(label:string,onPress:()=>void,disabled=false)=><Pressable key={label} accessibilityRole="button" accessibilityLabel={label} disabled={disabled||busy} onPress={onPress} style={{paddingVertical:9,paddingHorizontal:8,opacity:disabled||busy?0.4:1}}><Text style={{color:c.foreground,fontSize:12}}>{label}</Text></Pressable>;
 const label=(text:string,muted=false)=><Text selectable style={{color:muted?c.foregroundMuted:c.foreground,fontSize:12,lineHeight:18}}>{text}</Text>;
 const failure=error||jobQuery.error?.message||connection.error?.message||sources.error?.message||recipients.error?.message||history.error?.message;
 const actual=job?.delivery||job?.preview;
 return <Modal open title={zh?'发送到钉钉':'Send to DingTalk'} onOpenChange={open=>{if(!open)onClose();}}><Modal.Content contentContainerStyle={{padding:12,gap:8,maxHeight:650}}>
  <View style={{flexDirection:'row',flexWrap:'wrap'}}>
   {entries.length?button(zh?'新发送':'New send',()=>resetPicker()):null}
   {button(zh?'发送记录':'Send history',()=>{resetPicker();setHistoryOpen(true);})}
   {button(zh?'关闭':'Close',onClose)}
  </View>
  {failure?label(outboundError(failure,zh)):null}
  {jobId?<>
   {!job?label(zh?'正在读取发送任务…':'Loading delivery…'):null}
   {actual?<>
    {label(actual.sender==='bot'?(zh?'机器人 · ':'Robot · ')+(actual.botId||actual.accountId):(zh?'钉钉用户 · ':'DingTalk user · ')+actual.accountId)}
    {actual.sender==='bot'?label((zh?'账号：':'Account: ')+actual.accountId,true):null}
    <View style={{flexDirection:'row',alignItems:'center',gap:10,paddingVertical:6}}>
     <OutboundRecipientAvatar recipient={actual.target} project={project} revision={revision} sourceId={job?.sourceId||sourceId}/>
     <View style={{flex:1,minWidth:0}}>
      {label((zh?'收件人：':'Recipient: ')+actual.target.name+' · '+(actual.target.kind==='group'?(zh?'群聊':'Group'):(zh?'单聊':'Direct')))}
      {label(actual.target.userId||actual.target.openDingTalkId||actual.target.conversationId||'',true)}
     </View>
    </View>
    {job?.preview?.fallbackReason?label(zh?'此对象的机器人发送不可用，将以当前钉钉账号发送。':'Robot delivery is unavailable; the current DingTalk user will send.',true):null}
   </>:null}
   {job?label(job.needsRecipient?(zh?'待选收件人':'Choose recipient'):outboundExecutionLabel(job.delivery,job.state,zh)):null}
   <ScrollView style={{maxHeight:280}}>
    {(job?.delivery?.files||job?.preview?.files||job?.files||[]).map((file,i)=><View key={i} style={{paddingVertical:5,borderBottomWidth:1,borderColor:c.border}}>
     {label(file.name+' · '+fileBytes(file.bytes))}
     {'state' in file?label(outboundState(String(file.state),zh),true):null}
     {'error' in file&&file.error?label(outboundError(String(file.error),zh),true):null}
    </View>)}
   </ScrollView>
   {job?.error?label(outboundError(job.error,zh)):null}
   {job?.state==='ready'||job?.state==='sending'?button(job.state==='sending'?(zh?'核对原提交':'Check original submission'):(job.preview?.sender==='bot'?(zh?'以机器人发送':'Send as robot'):(zh?'以钉钉用户发送':'Send as user')),()=>run(async()=>accept(await call<OutboundPreparation>({action:'send',id:jobId})))):null}
   {job?.needsRecipient?button(zh?'重选收件人':'Reselect recipient',()=>resetPicker(job)):job?.state==='failed'&&!job.delivery?button(zh?'继续准备原文件':'Resume preparation',()=>run(async()=>accept(await call<OutboundPreparation>({action:'resume',id:jobId})))):null}
   {job?.delivery?.files.some(f=>f.state==='queued')?button(zh?'取消未发送文件':'Cancel unsent files',()=>control('cancel')):null}
   {job?.delivery?.files.some(f=>f.state==='failed')?button(zh?'重试明确失败的文件':'Retry failed files',()=>control('retry-failed')):null}
   {job?.delivery?.sender==='bot'&&job.delivery.files.some(f=>f.state==='failed')?button(zh?'改用钉钉用户发送失败文件…':'Send failed files as user…',()=>run(async()=>{
    const key=job.id+':fallback-user';if(!actionIds.current.has(key))actionIds.current.set(key,newFileId());
    accept(await call<OutboundPreparation>({action:'fallback-user',id:job.id,requestId:actionIds.current.get(key)!}));
   })):null}
   {button(zh?'刷新结果':'Refresh result',()=>{void jobQuery.refetch();})}
  </>:historyOpen?<>
   <ScrollView style={{maxHeight:400}}>
    {history.data?.length===0?label(zh?'暂无发送记录':'No deliveries yet',true):null}
    {history.data?.map(item=>{const target=item.delivery?.target||item.preview?.target;const title=(target?.name||item.files[0]?.name||'文件')+' · '+(item.needsRecipient?(zh?'待选收件人':'Choose recipient'):outboundState(item.delivery?.state||item.state,zh));return <Pressable key={item.id} accessibilityRole="button" accessibilityLabel={title} onPress={()=>{setHistoryOpen(false);setJobId(item.id);}} style={{padding:8,flexDirection:'row',alignItems:'center',gap:10}}>
     {target?<OutboundRecipientAvatar recipient={target} project={project} revision={revision} sourceId={item.sourceId} size={34}/>:null}
     <View style={{flex:1,minWidth:0}}>{label(title)}</View>
    </Pressable>;})}
   </ScrollView>
  </>:<>
   <ScrollView style={{maxHeight:72,flexGrow:0}}>{label((zh?'已选文件：':'Selected files: ')+(recovery?recovery.files.map(f=>f.name):entries.map(e=>outboundFileName(e.path))).join('、'))}</ScrollView>
   <View style={{flexDirection:'row',flexWrap:'wrap'}}>
    {sources.data?.map(s=>button((sourceId===s.id?'✓ ':'')+s.name,()=>{setSource(s.id);setSelected(undefined);setFinding(false);},!!recovery ))}
   </View>
   {sources.data?.length===0?label(zh?'请先在档案服务连接钉钉账号。':'Connect a DingTalk source in the archive service first.'):null}
   {sourceId?<>
    <TextInput accessibilityLabel={zh?'搜索群或人员':'Search groups or people'} value={query} maxLength={200} onChangeText={value=>{setQuery(value);setSelected(undefined);setError('');}} placeholder={zh?'搜索群或人员':'Search groups or people'} placeholderTextColor={c.foregroundMuted} style={{color:c.foreground,borderWidth:1,borderColor:c.border,borderRadius:5,padding:8,fontSize:12}}/>
    <View style={{flexDirection:'row',flexWrap:'wrap'}}>{(['all','group','direct'] as const).map((value,i)=>button((kind===value?'✓ ':'')+(zh?['全部','群聊','单聊'][i]:['All','Groups','People'][i]),()=>{setKind(value);setSelected(undefined);setFinding(false);}))}{button(zh?'刷新最近会话':'Refresh recent chats',()=>{setSelected(undefined);void cache.resetQueries({queryKey:directoryKey});})}</View>
    {peopleUnavailable?label(zh?'人员搜索暂不可用，请稍后刷新。':'People search is unavailable. Refresh later.',true):
     finding&&!recipients.isFetching?(!query.trim()?label(zh?'请输入姓名查找人员':'Enter a name to find a person',true):rows?.length?label(zh?'请选择对应人员':'Select the matching person',true):null):null}
    {!peopleUnavailable&&search&&pages&&!rows?.length&&!recipients.isFetching&&!recipients.hasNextPage?label(zh?'未找到可发送的对象，请换个关键词。':'No available recipients. Try another search.'):null}
    {recipients.isFetching?label(zh?'读取会话中…':'Loading chats…',true):null}
    {!peopleUnavailable&&pages?.some(p=>!p.complete)?label(zh?'目录读取不完整，可搜索目标或刷新。':'Directory is incomplete; search or refresh.',true):null}
    <ScrollView style={{maxHeight:290}}>
     {rows?.map(({snapshotId,recipient})=>{
      const lookup=recipient.kind==='direct'&&!outboundIdentity(recipient);
      const checked=chosen?.snapshotId===snapshotId&&chosen.recipient.id===recipient.id;
      return <Pressable key={snapshotId+recipient.id} accessibilityRole="button" accessibilityLabel={recipient.name} accessibilityState={{selected:checked}} disabled={busy||(!lookup&&!outboundIdentity(recipient))} onPress={()=>choose(snapshotId,recipient)} style={{padding:8,borderBottomWidth:1,borderColor:c.border,backgroundColor:checked?c.surface2:undefined}}>
      <View style={{flexDirection:'row',alignItems:'center',gap:10}}>
       <OutboundRecipientAvatar recipient={recipient} project={project} revision={revision} sourceId={sourceId}/>
       <View style={{flex:1,minWidth:0}}>
        {label((checked?'✓ ':'')+recipient.name+' · '+(recipient.kind==='group'?(zh?'群聊':'Group'):(zh?'单聊':'Direct')))}
        {label(lookup?(zh?'查找人员 ›':'Find person ›'):recipient.userId||recipient.openDingTalkId||recipient.conversationId||'',true)}
        {label(recipient.lastActivityAt?new Date(recipient.lastActivityAt).toLocaleString():(zh?'最近活动时间未提供':'Recent activity unavailable'),true)}
       </View>
      </View>
     </Pressable>;})}
     {recipients.hasNextPage?button(zh?'加载更多':'Load more',()=>{void recipients.fetchNextPage();},recipients.isFetchingNextPage):null}
    </ScrollView>
    {button(zh?'准备发送':'Prepare delivery',prepare,!chosen||(!recovery&&entries.length===0))}
   </>:null}
  </>}
 </Modal.Content></Modal>;
}
