import {requirementScope} from '../shared/requirement-scope';
import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {Text,View} from 'react-native';
import type {PluginWorkspacePanelProps} from '@getpaseo/plugin/client';
import {useQueryClient} from '@tanstack/react-query';
import { EmptyState } from './components/empty-state';
import {ScrollView,Icon} from './native-components';
import {Button,CommunicationsTheme,Label,Row,Toggle,useColors} from './extensions/project-communications/ui';
import {useOrganizer} from './use-organizer';
import type {OrganizerJob,OrganizerSnapshot,OrganizerTarget,SessionAssociations} from '../shared/organizer';
import {useRefreshOnForeground} from './foreground-refresh';
import type {WorkspaceSummary} from './model';
import {associationRosterChanged,sessionWorkspaceRows,sessionRosterStamp} from './session-workspace-order';
import {SessionAssociationsDialog} from './session-associations-dialog';
import {SessionProgress} from './session-progress';
import {loadLinkedWorkspace} from './session-workspace-navigation';
import {SessionWorkspaceList} from './session-workspace-list';
import {currentSessionJob} from '../shared/session-progress';
import {SessionTitlePreview} from './session-title-preview';

type Props={projectConfig:string;hostWorkspaceId:string;selectedWorkspaceId:string;foreground:boolean;theme:PluginWorkspacePanelProps['theme'];workspaces:WorkspaceSummary[];refreshNonce:number;onSelect(id:string):void;onModelSettings():void;onRefreshState?(busy:boolean,failed:boolean):void};
export function SessionPage(props:Props){return <CommunicationsTheme theme={props.theme}><SessionContent key={props.projectConfig+':'+props.hostWorkspaceId} {...props}/></CommunicationsTheme>;}
function SessionContent({projectConfig,hostWorkspaceId,selectedWorkspaceId,foreground,workspaces,refreshNonce,onSelect,onModelSettings,onRefreshState}:Props){
  const c=useColors(),organizer=useOrganizer(projectConfig,foreground&&!!hostWorkspaceId,hostWorkspaceId),data=organizer.snapshot.data;
  const target=data?.targets.find(t=>t.id===hostWorkspaceId),session=target?.session,profile=organizer.settings.data?.effective.profileId;
  const [error,setError]=useState(''),[modal,setModal]=useState(false),[previewJob,setPreviewJob]=useState(''),[busy,setBusy]=useState(false);
  const [associationWorkspace,setAssociationWorkspace]=useState<{id:string;instanceKey?:string}|null>(null);
  const cache=useQueryClient(),[automaticChoice,setAutomaticChoice]=useState<boolean|undefined>();
  const automaticSequence=useRef(0),automaticRequests=useRef(Promise.resolve());
  const generation=useRef(0),pendingJob=useRef('');
  const start=async(preview=false,force=false)=>{setError('');try{const job=await organizer.mutate<OrganizerJob>({action:'session.refresh',targetId:hostWorkspaceId,preview,force});return job.id;}catch(e){setError(e instanceof Error?e.message:String(e));}};
  const [checking,setChecking]=useState(false),[checkFailed,setCheckFailed]=useState(false);
  const demandOwner=useRef<string|undefined>(undefined),lastDemand=useRef(0),associationStamp=useRef(''),requestGeneration=useRef(0);
  const rosterStamp=useMemo(()=>sessionRosterStamp(workspaces),[workspaces]);
  const demandInput=useRef({foreground,rosterStamp,organizer,workspaces});demandInput.current={foreground,rosterStamp,organizer,workspaces};
  const syncRoster=useCallback(async(view:SessionAssociations)=>{
    if(!associationRosterChanged(view,demandInput.current.workspaces))return;
    await cache.invalidateQueries({queryKey:['workspace-workbench',projectConfig,'workspace-list'],exact:true},{cancelRefetch:false});
  },[cache,projectConfig]);
  const releaseDemand=useCallback((id:string|undefined)=>{if(id)void demandInput.current.organizer.call({action:'session.observe',targetId:hostWorkspaceId,requestId:id,active:false}).catch(()=>{});},[hostWorkspaceId]);
  const observe=useCallback(async(manual=false)=>{
    if(!demandInput.current.foreground||!hostWorkspaceId)return;
    if(!manual&&demandOwner.current&&Date.now()-lastDemand.current<1500)return;
    lastDemand.current=Date.now();const old=demandOwner.current,id='view-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2),token=++requestGeneration.current;demandOwner.current=id;setChecking(true);setCheckFailed(false);
    try{
      const input=demandInput.current;
      if(manual||associationStamp.current!==input.rosterStamp){
        const view=await input.organizer.call<SessionAssociations>({action:'session.associations',targetId:hostWorkspaceId,linkedOnly:true});
        if(token!==requestGeneration.current)return;
        associationStamp.current=input.rosterStamp;
        await syncRoster(view);
      }
      if(!demandInput.current.foreground||token!==requestGeneration.current)return;
      await input.organizer.call<OrganizerJob>({action:'session.observe',targetId:hostWorkspaceId,requestId:id,manual});
      if(token===requestGeneration.current)await input.organizer.invalidate();
    }catch{if(token===requestGeneration.current)setCheckFailed(true);}
    finally{releaseDemand(old);if(token===requestGeneration.current)setChecking(false);}
  },[hostWorkspaceId,releaseDemand,syncRoster]);
  useEffect(()=>{if(foreground&&hostWorkspaceId&&organizer.settings.isSuccess)void observe();return()=>{requestGeneration.current++;releaseDemand(demandOwner.current);demandOwner.current=undefined;};},[foreground,hostWorkspaceId,organizer.settings.isSuccess,profile,rosterStamp,observe,releaseDemand]);
  const priorRefresh=useRef(refreshNonce);useEffect(()=>{if(refreshNonce!==priorRefresh.current){priorRefresh.current=refreshNonce;if(foreground)void observe(true);}},[refreshNonce,foreground,observe]);
  useRefreshOnForeground(foreground&&!!hostWorkspaceId&&organizer.settings.isSuccess,()=>{void observe();});
  useEffect(()=>()=>{generation.current++;if(pendingJob.current)void organizer.call({action:'cancel',jobId:pendingJob.current}).catch(()=>{});},[]);
  const jobs=data?.jobs.filter(j=>j.kind==='session'&&j.hostWorkspaceId===hostWorkspaceId)||[],active=jobs.find(j=>j.state==='running'||j.state==='queued'),job=jobs.find(j=>j.id===previewJob),previewState=data?.previewStates?.[hostWorkspaceId];
  useEffect(()=>{onRefreshState?.(checking||!!active,checkFailed);},[checking,!!active,checkFailed,onRefreshState]);
  useEffect(()=>()=>onRefreshState?.(false,false),[onRefreshState]);
  useEffect(()=>{
    if(job&&job.state!=='queued'&&job.state!=='running'&&pendingJob.current===job.id)pendingJob.current='';
  },[job?.id,job?.state]);
  const close=()=>{
    if(busy)return;
    generation.current++;
    setModal(false);
    if(pendingJob.current)void organizer.mutate({action:'cancel',jobId:pendingJob.current}).catch(()=>{});
    pendingJob.current='';
  };
  const preview=async()=>{
    if(!profile){onModelSettings();return;}
    const token=++generation.current;
    setModal(true);
    setPreviewJob('');
    const id=await start(true);
    if(token!==generation.current){
      if(id)void organizer.mutate({action:'cancel',jobId:id}).catch(()=>{});
      return;
    }
    if(id){pendingJob.current=id;setPreviewJob(id);}
  };
  const apply=(previewId:string)=>{
    setBusy(true);setError('');
    void organizer.mutate({action:'session.apply',targetId:hostWorkspaceId,previewId})
      .then(()=>{pendingJob.current='';setModal(false);})
      .catch(e=>setError(e.message))
      .finally(()=>setBusy(false));
  };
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
  const activity=checkingCached?jobs.find(j=>j.state==='complete'&&j.result?.previewReady):active||(failure?jobs.find(j=>j.state==='failed'&&j.error===failure):undefined)||latest;
  // A completed job is history, independent of whether its preview is still applicable.
  const current=target?.currentTitle,body=session?.acceptedBody;
  const managed=body&&current&&target?.lastWritten===current;
  const title=managed&&current.endsWith(body)?body:current||'当前会话';
  const lastWrite=managed?target.history.at(-1)?.at:undefined;
  const suggestion=previewState==='ready'&&session?.preview?.title!==target?.currentTitle?session?.preview?.title:undefined;
  const divider={borderBottomWidth:1,borderBottomColor:c.border} as const;
  if(!hostWorkspaceId)return <EmptyState colors={c} icon="MessageSquare" title="当前未打开会话"
    detail="打开一个会话以查看关联工作区"/>;
  if(!data)return <View testID="workbench-session-tab" style={{padding:12,gap:8}}>
    {organizer.snapshot.isError?<Row>
      <Label warning>未能读取关联工作区</Label>
      <Button variant="link" disabled={organizer.snapshot.isFetching} onPress={()=>{void organizer.invalidate();}}>重试</Button>
    </Row>:<Label muted>读取关联工作区…</Label>}
  </View>;
  return <View testID="workbench-session-tab" style={{flex:1,minWidth:0,minHeight:0}}>
    <ScrollView contentContainerStyle={{paddingBottom:16,paddingHorizontal:16}}>
      <View style={{paddingTop:14,paddingBottom:10,gap:6,...divider}}>
        <View style={{flexDirection:'row',alignItems:'center',gap:12}}>
          <Text selectable numberOfLines={3} style={{flex:1,minWidth:0,color:c.foreground,fontSize:18,fontWeight:'600',lineHeight:25}}>{title}</Text>
          {rows.length?<Button variant="outline" icon="Eye" disabled={!scope.modelRows.length||busy} onPress={()=>{void preview();}}>预览标题</Button>:null}
        </View>
        {suggestion?<View style={{flexDirection:'row',alignItems:'baseline',gap:9}}>
          <Label muted>建议标题</Label><Text numberOfLines={2} style={{flex:1,color:c.foreground,fontSize:13,lineHeight:20}}>{suggestion}</Text>
        </View>:null}
        <SessionProgress job={activity} lastWrite={lastWrite} foreground={foreground} error={failure||undefined} call={organizer.call}
          onRetry={()=>{void start(false,true);}} onCancel={()=>{if(active)void organizer.mutate({action:'cancel',jobId:active.id});}}/>
        {rows.length?<Toggle label="按需更新标题" labelFirst checked={automaticChoice??session?.enabled===true} disabled={!scope.modelRows.length} onChange={toggle}/>:null}
        {session?.paused&&session.paused!=='当前会话暂无关联工作区'?<Row><Icon name="CircleAlert" size={13} color={c.statusWarning}/><Label warning>{session.paused}</Label></Row>:null}
      </View>
      <SessionWorkspaceList rows={rows} workspaces={data.workspaces} selectedId={selectedWorkspaceId}
        foreground={foreground} onLoad={(id,key)=>loadLinkedWorkspace(cache,projectConfig,id,key)}
        onVerify={async workspaceKey=>{await organizer.mutate({action:'session.coverage',targetId:hostWorkspaceId,workspaceKey});}}
        pending={!!active||checking} onSelect={onSelect} issue={scope.issues.find(message=>!message.endsWith('载体独立改动尚未核对'))}
        onManage={()=>setAssociationWorkspace({id:selectedWorkspaceId,instanceKey:workspaces.find(row=>row.id===selectedWorkspaceId)?.instanceKey})}/>
    </ScrollView>
    {associationWorkspace?<SessionAssociationsDialog targetId={hostWorkspaceId} title={target?.currentTitle||''} currentWorkspace={associationWorkspace} call={organizer.call} onClose={()=>setAssociationWorkspace(null)} onSaved={async view=>{await syncRoster(view);setAssociationWorkspace(null);await organizer.invalidate();}}/>:null}
    {modal&&target?<SessionTitlePreview target={target} rows={rows} organizer={organizer}
      job={job} active={active} state={previewState} error={error} busy={busy}
      onClose={close} onRefresh={()=>{void preview();}} onApply={apply}/>:null}
  </View>;
}
