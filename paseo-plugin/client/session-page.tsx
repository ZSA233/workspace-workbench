import {isIntegrationCarrier,readWorkspaceUsage,purposeLabels} from '../shared/workspace-usage';
import {requirementScope} from '../shared/requirement-scope';
import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {ActivityIndicator,Pressable,Text,View} from 'react-native';
import type {PluginWorkspacePanelProps} from '@getpaseo/plugin/client';
import {useQueryClient} from '@tanstack/react-query';
import {ScrollView,Icon} from './native-components';
import {Button,CommunicationsTheme,Dialog,Label,Row,Toggle,useColors} from './extensions/project-communications/ui';
import {useOrganizer} from './use-organizer';
import {productionLabels,requirementState,type OrganizerJob,type OrganizerRun,type OrganizerSnapshot,type OrganizerTarget} from '../shared/organizer';
import {useRefreshOnForeground} from './foreground-refresh';
import type {WorkspaceSummary} from './model';
import {sessionWorkspaceRows,sessionRosterStamp} from './session-workspace-order';
import {organizerErrorLabel} from './organizer-errors';
import {SessionAssociationsDialog} from './session-associations-dialog';
import {SessionProgress} from './session-progress';
import {SessionProductionDialog} from './session-production-dialog';
import {currentSessionJob,sessionJobProgress} from '../shared/session-progress';
function jobLabel(job:OrganizerJob|undefined){return job?sessionJobProgress(job).label:'读取会话关联';}
function readableError(value:string){return organizerErrorLabel(value,'本次更新未完成，请查看过程或重试');}

type Props={projectConfig:string;hostWorkspaceId:string;selectedWorkspaceId:string;foreground:boolean;theme:PluginWorkspacePanelProps['theme'];workspaces:WorkspaceSummary[];refreshNonce:number;onSelect(id:string):void;onModelSettings():void;onRefreshState?(busy:boolean,failed:boolean):void};
export function SessionPage(props:Props){return <CommunicationsTheme theme={props.theme}><SessionContent key={props.projectConfig+':'+props.hostWorkspaceId} {...props}/></CommunicationsTheme>;}
function SessionContent({projectConfig,hostWorkspaceId,selectedWorkspaceId,foreground,workspaces,refreshNonce,onSelect,onModelSettings,onRefreshState}:Props){
  const c=useColors(),organizer=useOrganizer(projectConfig,foreground&&!!hostWorkspaceId,hostWorkspaceId),data=organizer.snapshot.data;
  const target=data?.targets.find(t=>t.id===hostWorkspaceId),session=target?.session,profile=organizer.settings.data?.effective.profileId;
  const [error,setError]=useState(''),[modal,setModal]=useState(false),[previewJob,setPreviewJob]=useState(''),[busy,setBusy]=useState(false),[evidence,setEvidence]=useState(false),[run,setRun]=useState<OrganizerRun|null>(),[runError,setRunError]=useState('');
  const [associationWorkspace,setAssociationWorkspace]=useState<{id:string;instanceKey?:string}|null>(null);
  const [productionOpen,setProductionOpen]=useState(false);
  const cache=useQueryClient(),[automaticChoice,setAutomaticChoice]=useState<boolean|undefined>();
  const automaticSequence=useRef(0),automaticRequests=useRef(Promise.resolve());
  const generation=useRef(0),pendingJob=useRef('');
  const start=async(preview=false,force=false)=>{setError('');try{const job=await organizer.mutate<OrganizerJob>({action:'session.refresh',targetId:hostWorkspaceId,preview,force});return job.id;}catch(e){setError(e instanceof Error?e.message:String(e));}};
  const [checking,setChecking]=useState(false),[checkFailed,setCheckFailed]=useState(false);
  const demandOwner=useRef<string|undefined>(undefined),lastDemand=useRef(0),associationStamp=useRef(''),requestGeneration=useRef(0);
  const rosterStamp=useMemo(()=>sessionRosterStamp(workspaces),[workspaces]);
  const demandInput=useRef({foreground,rosterStamp,organizer});demandInput.current={foreground,rosterStamp,organizer};
  const releaseDemand=useCallback((id:string|undefined)=>{if(id)void demandInput.current.organizer.call({action:'session.observe',targetId:hostWorkspaceId,requestId:id,active:false}).catch(()=>{});},[hostWorkspaceId]);
  const observe=useCallback(async(manual=false)=>{
    if(!demandInput.current.foreground||!hostWorkspaceId)return;
    if(!manual&&demandOwner.current&&Date.now()-lastDemand.current<1500)return;
    lastDemand.current=Date.now();const old=demandOwner.current,id='view-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2),token=++requestGeneration.current;demandOwner.current=id;setChecking(true);setCheckFailed(false);
    try{
      const input=demandInput.current;
      if(associationStamp.current!==input.rosterStamp){await input.organizer.call({action:'session.associations',targetId:hostWorkspaceId,linkedOnly:true});associationStamp.current=input.rosterStamp;}
      if(!demandInput.current.foreground||token!==requestGeneration.current)return;
      await input.organizer.call<OrganizerJob>({action:'session.observe',targetId:hostWorkspaceId,requestId:id,manual});
      if(token===requestGeneration.current)await input.organizer.invalidate();
    }catch{if(token===requestGeneration.current)setCheckFailed(true);}
    finally{releaseDemand(old);if(token===requestGeneration.current)setChecking(false);}
  },[hostWorkspaceId,releaseDemand]);
  useEffect(()=>{if(foreground&&hostWorkspaceId&&organizer.settings.isSuccess)void observe();return()=>{requestGeneration.current++;releaseDemand(demandOwner.current);demandOwner.current=undefined;};},[foreground,hostWorkspaceId,organizer.settings.isSuccess,profile,rosterStamp,observe,releaseDemand]);
  const priorRefresh=useRef(refreshNonce);useEffect(()=>{if(refreshNonce!==priorRefresh.current){priorRefresh.current=refreshNonce;if(foreground)void observe(true);}},[refreshNonce,foreground,observe]);
  useRefreshOnForeground(foreground&&!!hostWorkspaceId&&organizer.settings.isSuccess,()=>{void observe();});
  useEffect(()=>()=>{generation.current++;if(pendingJob.current)void organizer.call({action:'cancel',jobId:pendingJob.current}).catch(()=>{});},[]);
  const jobs=data?.jobs.filter(j=>j.kind==='session'&&j.hostWorkspaceId===hostWorkspaceId)||[],active=jobs.find(j=>j.state==='running'||j.state==='queued'),job=jobs.find(j=>j.id===previewJob),previewState=data?.previewStates?.[hostWorkspaceId];
  useEffect(()=>{onRefreshState?.(checking||!!active,checkFailed);},[checking,!!active,checkFailed,onRefreshState]);
  useEffect(()=>()=>onRefreshState?.(false,false),[onRefreshState]);
  const needsRefresh=['organizer_source_changed','organizer_preview_changed','organizer_settings_changed'].some(code=>error===code||error===organizerErrorLabel(code));
  const previewExpired=modal&&!!job&&job.state==='complete'&&(job.result?.previewReady!==true||!!previewState&&previewState!=='ready'||!!job.result?.previewId&&job.result.previewId!==session?.preview?.id||needsRefresh);
  const ready=modal&&!!session?.preview&&!!job&&job.state==='complete'&&!previewExpired&&!busy;
  const close=()=>{if(busy)return;generation.current++;setModal(false);setEvidence(false);if(pendingJob.current)void organizer.mutate({action:'cancel',jobId:pendingJob.current}).catch(()=>{});pendingJob.current='';};
  const preview=async()=>{if(!profile){onModelSettings();return;}const token=++generation.current;setModal(true);setPreviewJob('');setEvidence(false);setRun(undefined);setRunError('');const id=await start(true);if(token!==generation.current){if(id)void organizer.mutate({action:'cancel',jobId:id}).catch(()=>{});return;}if(id){pendingJob.current=id;setPreviewJob(id);}};
  const toggle=(enabled:boolean)=>{
    if(enabled&&!profile){onModelSettings();return;}
    const sequence=++automaticSequence.current;setAutomaticChoice(enabled);setError('');
    // Serialize only the tiny control RPCs. Neither model work nor snapshot
    // revalidation blocks a later Off, and a superseded click cannot win.
    automaticRequests.current=automaticRequests.current.catch(()=>{}).then(async()=>{
      if(sequence!==automaticSequence.current)return;
      try{
        const updated=await organizer.call<OrganizerTarget>({action:'session.automatic',targetId:hostWorkspaceId,enabled});
        if(sequence===automaticSequence.current){cache.setQueryData<OrganizerSnapshot>(['workbench-organizer',projectConfig,hostWorkspaceId],old=>old?{...old,targets:old.targets.map(t=>t.id===hostWorkspaceId?updated:t)}:old);setAutomaticChoice(undefined);}
      }catch(e){if(sequence===automaticSequence.current){setError(e instanceof Error?e.message:String(e));setAutomaticChoice(undefined);}}
      finally{if(sequence===automaticSequence.current)void Promise.allSettled([cache.invalidateQueries({queryKey:['workbench-organizer',projectConfig,hostWorkspaceId]}),cache.invalidateQueries({queryKey:['workbench-organizer-status',projectConfig]})]);}
    });
  };
  const scope=requirementScope(Object.fromEntries((data?.workspaces||[]).map(w=>[w.key,w])),target?.workspaceKeys||[]);
  const rows=useMemo(()=>sessionWorkspaceRows(target?.workspaceKeys||[],data?.workspaces||[],workspaces),[target?.workspaceKeys,data?.workspaces,workspaces]);
  const latest=currentSessionJob(jobs,session?.error);
  const failure=error||(!active?session?.error||(latest?.state!=='cancelled'?latest?.error:''):'')||organizer.snapshot.error?.message;
  // Keep the saved result visible during cheap source/head probes. A real
  // material read or generation still exposes its own progress immediately.
  const checkingCached=!session?.autoStart&&!!session?.preview&&active&&active.model?.calls===0&&!['materials','fetching','requesting','model-queued','titles'].includes(active.stage||'');
  let activity=checkingCached?jobs.find(j=>j.state==='complete'&&j.result?.previewReady):active||(failure?jobs.find(j=>j.state==='failed'&&j.error===failure):undefined)||latest;
  if(activity?.state==='complete'&&session?.preview&&previewState&&previewState!=='ready'&&!(session.enabled&&session.acceptedBody))activity={...activity,result:{...activity.result!,previewReady:false,previewStale:true}};
  const readRun=()=>{setEvidence(v=>!v);const runId=session?.preview?.runId||jobs[0]?.model?.runId;if(runId){setRunError('');void organizer.call<OrganizerRun|null>({action:'run',runId}).then(setRun).catch(e=>setRunError(e.message));}};
  const divider={borderBottomWidth:1,borderBottomColor:c.border} as const;
  if(!hostWorkspaceId)return <View style={{padding:12}}><Label muted>打开一个会话以查看关联工作区</Label></View>;
  if(!data)return <View testID="workbench-session-tab" style={{padding:12,gap:8}}>
    {organizer.snapshot.isError?<Row>
      <Label warning>未能读取关联工作区</Label>
      <Button variant="link" disabled={organizer.snapshot.isFetching} onPress={()=>{void organizer.invalidate();}}>重试</Button>
    </Row>:<Label muted>读取关联工作区…</Label>}
  </View>;
  return <View testID="workbench-session-tab" style={{flex:1,minWidth:0,minHeight:0}}>
    <ScrollView contentContainerStyle={{paddingBottom:16}}>
      <View style={{paddingHorizontal:12,paddingVertical:10,gap:7,...divider}}>
        <View style={{flexDirection:'row',alignItems:'flex-start',gap:8}}><Text numberOfLines={2} style={{flex:1,minWidth:0,color:c.foreground,fontSize:13,lineHeight:21}}>{target?.currentTitle||'当前会话'}</Text><Button variant="link" disabled={!scope.modelRows.length||busy} onPress={()=>{void preview();}}>预览标题</Button></View>
        <View style={{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:8}}><Label>按需更新标题</Label><Toggle label="按需更新标题" hideLabel checked={automaticChoice??session?.enabled===true} disabled={!scope.modelRows.length} onChange={toggle}/></View>
        {session?.paused&&session.paused!=='当前会话暂无关联工作区'?<Row><Icon name="CircleAlert" size={13} color={c.statusWarning}/><Label warning>{session.paused}</Label></Row>:null}
        {session?.preview?<View style={{gap:2}}><Label muted>{activity?.result?.previewReady?'建议标题':'上次建议'}</Label><Text numberOfLines={2} style={{color:c.accent,fontSize:13,lineHeight:20}}>{session.preview.title}</Text></View>:null}
        <SessionProgress job={activity} foreground={foreground} error={failure||undefined} call={organizer.call} onRetry={()=>{void start(false,true);}} onCancel={()=>{if(active)void organizer.mutate({action:'cancel',jobId:active.id});}}/>
      </View>
      <View style={{paddingHorizontal:12,paddingVertical:6,gap:5,...divider}}><View style={{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:7}}><Row><Label muted>关联工作区 {rows.length}</Label>{rows.length?<Button variant="link" onPress={()=>setProductionOpen(true)}>上线依据</Button>:null}</Row><Button variant="link" icon="Link" onPress={()=>setAssociationWorkspace({id:selectedWorkspaceId,instanceKey:workspaces.find(row=>row.id===selectedWorkspaceId)?.instanceKey})}>关联工作区</Button></View></View>
      {rows.map(row=>{const w=row.analysis,usage=readWorkspaceUsage(w.material.usage),carrier=isIntegrationCarrier(usage),own=w.material.evidence.some(e=>e.kind==='commit'),digest=own&&!carrier?w.digest:undefined,title=w.manual?w.title:digest?.title||w.material.name,brief=w.manual?w.brief:digest?.brief,selected=row.id===selectedWorkspaceId,state=w.material.state==='discussion'?'discussion':requirementState(w.material.state),dirty=w.material.repositories.some(r=>r.dirty),verified=!row.needsVerification,color=!verified?c.foregroundMuted:state==='deployed'?c.statusSuccess:state==='discussion'?c.foregroundMuted:c.accent;
        return <Pressable key={w.key} testID={'session-workspace-'+row.id} accessibilityRole="button" accessibilityLabel={'打开工作区：'+w.material.name} onPress={()=>onSelect(row.id)} style={({hovered,pressed}:any)=>({paddingVertical:11,paddingLeft:9,paddingRight:12,borderLeftWidth:3,borderLeftColor:selected?c.accent:'transparent',backgroundColor:selected||hovered||pressed?c.surface2:c.surface0,...divider})}>
          <View style={{flexDirection:'row',alignItems:'center',gap:9}}><View style={{flex:1,minWidth:0,gap:4}}><View style={{flexDirection:'row',gap:8,alignItems:'center',flexWrap:'wrap'}}><Text numberOfLines={1} style={{color:c.foreground,fontSize:13,fontWeight:'600',flexShrink:1}}>{title}</Text><Text style={{fontSize:11,color}}>{carrier?purposeLabels[usage!.purpose]:!verified?'尚未核对':(state==='deployed'?'✓ ':'')+productionLabels[state]}</Text>{dirty?<Text style={{fontSize:11,color:c.statusWarning}}>✎ 有未提交改动</Text>:null}</View>
            <View style={{flexDirection:'row',gap:7,alignItems:'center'}}>{digest||w.manual?<Text numberOfLines={1} ellipsizeMode="middle" style={{color:c.foregroundMuted,fontSize:11,flex:1,minWidth:0}}>{w.material.name}</Text>:null}<Text style={{color:c.foregroundMuted,fontSize:11}}>{row.changedAt?new Date(row.changedAt).toLocaleDateString(undefined,{month:'numeric',day:'numeric'}):'—'}{verified&&!own?' · 0 个提交':''}</Text></View>
            {carrier?<Text numberOfLines={2} style={{color:c.foregroundMuted,fontSize:12,lineHeight:19}}>{usage!.requirements.length?'需求来源：'+usage!.requirements.map(r=>r.displayName).join('、'):'未指定需求来源'}{w.material.contribution?.unattributed.length?' · '+w.material.contribution.unattributed.length+' 个提交待归属':''}</Text>:null}
            {brief?<Text numberOfLines={2} style={{color:c.foregroundMuted,fontSize:12,lineHeight:19}}>{brief}</Text>:null}
          </View><Icon name="ChevronRight" size={16} color={c.foregroundMuted}/></View>
        </Pressable>;})}
      {scope.issues.filter(message=>!message.endsWith('载体独立改动尚未核对')).length?<View style={{padding:12}}><Label warning>{scope.issues.filter(message=>!message.endsWith('载体独立改动尚未核对'))[0]}</Label></View>:null}
      {!rows.length&&!active?<View style={{padding:12}}><Label muted>尚未关联工作区，请选择“关联工作区”</Label></View>:null}
    </ScrollView>
    {productionOpen?<SessionProductionDialog workspaces={data?.workspaces||[]} onClose={()=>setProductionOpen(false)}/>:null}
    {associationWorkspace?<SessionAssociationsDialog targetId={hostWorkspaceId} title={target?.currentTitle||''} currentWorkspace={associationWorkspace} call={organizer.call} onClose={()=>setAssociationWorkspace(null)} onSaved={()=>{setAssociationWorkspace(null);void organizer.invalidate().then(()=>start(false,true));}}/>:null}
    {modal?<Dialog id="session-title-preview" title="会话标题预览" compact width={360} height={620} onClose={close} footer={<Row end><Button disabled={busy} onPress={close}>取消</Button><Button id="session-confirm-title" variant="primary" disabled={!ready||busy} onPress={()=>{if(!ready||!session?.preview)return;setBusy(true);setError('');void organizer.mutate({action:'session.apply',targetId:hostWorkspaceId,previewId:job.result?.previewId||session.preview.id}).then(()=>{pendingJob.current='';setModal(false);}).catch(e=>setError(e.message)).finally(()=>setBusy(false));}}>{busy?'应用中…':'应用并按需更新'}</Button></Row>}>
      <ScrollView style={{flexGrow:0,flexShrink:1}} contentContainerStyle={{padding:16,gap:13,minWidth:0}}><Label muted>当前标题</Label><Label lines={2}>{target?.currentTitle||'未命名'}</Label><View style={{height:1,backgroundColor:c.border}}/>
        <Label muted>建议标题</Label>{ready?<Text selectable style={{color:c.foreground,fontSize:17,fontWeight:'600',lineHeight:26}}>{session?.preview?.title}</Text>:previewExpired?<>{session?.preview?<Text style={{color:c.foregroundMuted,fontSize:17,lineHeight:26}}>{session.preview.title}</Text>:null}<Label warning>{needsRefresh?readableError(error):previewState==='configuration'?'命名设置已更新，请刷新预览':'资料已更新，请刷新预览'}</Label><Button id="session-refresh-preview" onPress={()=>{void preview();}}>刷新预览</Button></>:job?.state==='failed'||job?.state==='cancelled'?<><Label warning>{job.state==='cancelled'?'生成已取消':readableError(job.error||'')}</Label><Button onPress={()=>{void preview();}}>重试</Button></>:<>{session?.preview?<Text style={{color:c.foreground,fontSize:17,lineHeight:26}}>{session.preview.title}</Text>:null}<Row><ActivityIndicator color={c.accent}/><Label>{jobLabel(job||active)}</Label></Row></>}
        {target?.hasUncommittedChanges?<Label muted>✎ 有未提交改动</Label>:null}<Row><Label muted>{rows.length} 个关联工作区</Label><Button variant="link" icon={evidence?'ChevronDown':'ChevronRight'} onPress={readRun}>查看依据</Button></Row>
        {error&&!previewExpired?<Label warning>{readableError(error)}</Label>:null}
        {evidence?<View style={{gap:10,borderTopWidth:1,borderTopColor:c.border,paddingTop:10}}>{rows.map(row=>{const w=row.analysis;return <View key={w.key} style={{gap:3}}><Label strong>{w.digest?.title||w.material.name}</Label><Label muted>{w.material.evidence.filter(e=>e.kind==='commit').length} 个自身提交 · {w.digest?.partial?'材料部分覆盖':'材料已读取'}</Label>{w.digest?.brief?<Label>{w.digest.brief}</Label>:null}</View>;})}<Row><Label muted>{session?.preview?.conversationComplete?'会话历史已覆盖':'会话历史部分覆盖'}</Label><Button variant="link" disabled={!!active} onPress={()=>{void organizer.mutate<OrganizerJob>({action:'session.history',targetId:hostWorkspaceId}).catch(e=>setError(e.message));}}>补充历史</Button></Row>{runError?<Label warning>{runError}</Label>:run?<><Label muted>{run.model} · {((run.elapsedMs||0)/1000).toFixed(1)} 秒</Label><Label strong>实际输入</Label><Text selectable style={{fontSize:11,lineHeight:17,color:c.foregroundMuted}}>{run.input}</Text><Label strong>来源映射</Label><Text selectable style={{fontSize:11,lineHeight:17,color:c.foregroundMuted}}>{JSON.stringify(run.references||{},null,2)}</Text><Label strong>模型输出</Label><Text selectable style={{fontSize:11,lineHeight:17,color:c.foregroundMuted}}>{run.output}</Text><Label strong>提示词</Label><Text selectable style={{fontSize:11,lineHeight:17,color:c.foregroundMuted}}>{run.prompt}</Text></>:null}</View>:null}
      </ScrollView>
    </Dialog>:null}
  </View>;
}
