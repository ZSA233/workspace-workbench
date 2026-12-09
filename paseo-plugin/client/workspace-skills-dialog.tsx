import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useRpc } from '@getpaseo/plugin/client';
import { ScrollView } from './native-components';
import { Badge, Button, Card, Choice, Dialog, Label, Row, Section, Toggle, Field } from './extensions/project-communications/ui';
import { workspaceSkillsRpc, type ProjectSkillStatus, type SkillAccessDraft } from '../shared/workspace-skills';
import type { TopicsClient } from './use-topics';

const states:Record<string,string>={discovered:'已找到技能',missing:'未找到技能',unverified:'尚未检查',failed:'检查未完成',reported:'会话已找到技能',reopen_required:'需重新打开会话',available:'账号可用',source_unavailable:'账号暂不可用',unavailable:'服务暂不可用',pending:'待确认申请',approved:'已允许本次申请',denied:'已拒绝',sending:'正在确认提交结果',unknown:'提交结果待确认',received:'已收到提交结果'};
const roles:Record<string,string>={READER:'阅读',DOWNLOADER:'下载',EDITOR:'编辑'};
function failureText(detail?:string){
  if(detail?.includes('write_service_upgrade'))return '请更新 Communications 后启用编辑与上传。';
  if(detail?.includes('revision_conflict'))return '设置已更新，请刷新后重试。';
  if(detail?.includes('service_http_404'))return '档案服务尚未提供资料读取功能，请更新服务后重试。';
  if(detail?.includes('account_changed'))return '来源账号已变化，请重新选择账号并保存。';
  if(detail?.includes('file_conflict'))return '技能文件已有修改，请查看详情后处理，或选择其他工作目录。';
  return '暂时无法完成检查或操作，请重试或检查连接。';
}
function AccessRequestCard({draft,sessionTitle,busy,onAllow,onDeny}:{draft:SkillAccessDraft;sessionTitle?:string;busy:boolean;onAllow():void;onDeny():void}){
  const roleName=roles[draft.role]||draft.roleName;
  return <View testID="skill-access-request"><Card>
    <Row><Label strong>{roleName?roleName+'（'+draft.role+'）':draft.role}</Label><View style={{flex:1}}/><Badge tone={draft.state==='pending'?'warning':'neutral'}>{states[draft.state]}</Badge></Row>
    <Label>{draft.url}</Label><Label muted>发起会话：{sessionTitle&&sessionTitle!==draft.agentId?sessionTitle:'原会话'}</Label>
    <Label>审批人：{draft.approverIds.map(id=>draft.approverNames?.[id]||id).join('、')}</Label><Label>理由：{draft.reason}</Label>
    {draft.state==='pending'?<Row><Button disabled={busy} variant="primary" onPress={onAllow}>允许本次申请</Button><Button disabled={busy} onPress={onDeny}>拒绝</Button></Row>:null}
    {draft.state==='unknown'||draft.state==='sending'?<Label warning>还不能确认申请是否已提交。请先到档案服务查看处理结果，其他资料可继续读取。</Label>:null}
    {draft.state==='received'?<Label muted>{draft.receipt?.submissionState==='submitted'?'申请已提交，尚未确认获批。获批后可继续读取资料。':'请先查看申请处理结果，再决定下一步。'}</Label>:null}
    <Section title="查看申请详情" collapsible initiallyOpen={false}>
      <Label muted>申请 ID：{draft.requestId}</Label><Label muted>会话 ID：{draft.agentId}</Label><Label muted>账号 ID：{draft.sourceAccountId}</Label>
      <Label muted>权限原值：{draft.role}</Label>{draft.approverIds.map(id=><Label key={id} muted>审批人 ID：{id}{draft.approverNames?.[id]?'（'+draft.approverNames[id]+'）':''}</Label>)}
      {draft.notifyMode?<Label muted>通知方式原值：{draft.notifyMode}</Label>:null}{draft.operationId?<Label muted>处理记录 ID：{draft.operationId}</Label>:null}{draft.receipt?<Label muted>服务回执：{JSON.stringify(draft.receipt,null,2)}</Label>:null}
    </Section>
  </Card></View>;
}
type Props={projectConfig:string;initialWorkspaceId?:string;client:TopicsClient;onClose():void;onConnection():void};
function workspaceRows(items:ProjectSkillStatus['workspaces']){
  const grouped=new Map<string,ProjectSkillStatus['workspaces']>();
  for(const item of items)grouped.set(item.target.workspaceId,[...(grouped.get(item.target.workspaceId)||[]),item]);
  const priority=['modified','reopen_required','ready','legacy_enabled','on_next_session','disabled'];
  return [...grouped.values()].map(rows=>{
    const item=[...rows].sort((a,b)=>priority.indexOf(a.state)-priority.indexOf(b.state))[0];
    return {...item,sessions:rows.flatMap(row=>row.sessions)};
  });
}
export function WorkspaceSkillsDialog({projectConfig,initialWorkspaceId,onClose,onConnection}:Props){
  const call=useRpc(workspaceSkillsRpc),[project,setProject]=useState<ProjectSkillStatus>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [sourceId,setSourceId]=useState(''),[writes,setWrites]=useState(false),[folder,setFolder]=useState(''),[policy,setPolicy]=useState<'ask'|'deny'>('ask'),[picker,setPicker]=useState(false);
  const generation=useRef(0),alive=useRef(true);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;generation.current++;};},[]);
  const apply=(next:ProjectSkillStatus)=>{setProject(next);setSourceId(next.configuration?.sourceId||(next.sources.length===1?next.sources[0].id:''));setWrites(next.configuration?.allowWrites===true);setFolder(next.configuration?.defaultFolderUrl||'');setPolicy(next.configuration?.accessPolicy||'ask');};
  const run=async(action:Parameters<typeof call>[0]['action'],extra:Partial<Parameters<typeof call>[0]>={})=>{
    const request=++generation.current;setBusy(true);setError('');
    try{const result=await call({projectConfig,action,projectRevision:project?.revision,...extra});if(alive.current&&generation.current===request&&result.project)apply(result.project);}
    catch(cause){if(alive.current&&generation.current===request)setError(cause instanceof Error?cause.message:String(cause));}
    finally{if(alive.current&&generation.current===request)setBusy(false);}
  };
  useEffect(()=>{setProject(undefined);void run('project.status');},[projectConfig]);
  const selected=project?.sources.find(source=>source.id===sourceId),config=project?.configuration;
  const dirty=sourceId!==(config?.sourceId||'')||writes!==(config?.allowWrites===true)||folder!==(config?.defaultFolderUrl||'')||policy!==(config?.accessPolicy||'ask');
  const save=()=>{if(selected?.sourceAccountId&&project?.connectionRevision!==undefined)void run('project.save',{configuration:{sourceId:selected.id,sourceAccountId:selected.sourceAccountId,connectionRevision:project.connectionRevision,accessPolicy:policy,allowWrites:writes,defaultFolderUrl:folder.trim()}});};
  const approve=async(draft:SkillAccessDraft,action:'approve'|'deny')=>{
    const owner=project?.workspaces.find(item=>item.sessions.some(session=>session.agentId===draft.agentId));if(!owner)return;
    setBusy(true);setError('');try{
      const detail=await call({projectConfig,action:'status',...owner.target});
      await call({projectConfig,action,...owner.target,revision:detail.status?.installation?.revision,projectRevision:project?.revision,draftId:draft.id,draftAgentId:draft.agentId});
      const next=await call({projectConfig,action:'project.status'});if(alive.current&&next.project)apply(next.project);
    }catch(cause){if(alive.current)setError(cause instanceof Error?cause.message:String(cause));}finally{if(alive.current)setBusy(false);}
  };
  const workspaces=workspaceRows(project?.workspaces||[]).sort((a,b)=>Number(b.target.workspaceId===initialWorkspaceId)-Number(a.target.workspaceId===initialWorkspaceId));
  const ready=workspaces.filter(item=>item.state==='ready').length,reopen=workspaces.reduce((sum,item)=>sum+item.sessions.filter(session=>!session.binding).length,0);
  const sourceLabel=selected?.name||config?.sourceAccountId||'选择已授权账号';
  return <Dialog title="钉钉文档与文件" id="workspace-skills-dialog" width={760} height={680} onClose={onClose}
    footer={<><View style={{flex:1}}/>{project?.enabled&&dirty?<Button id="skills-save" variant="primary" disabled={busy||!selected} onPress={save}>保存设置</Button>:null}<Button onPress={onClose}>完成</Button></>}>
    <ScrollView style={{flex:1}} contentContainerStyle={{padding:20,gap:18}}>
      <Row><View style={{flex:1,gap:3}}><Label large>{project?.name||'项目区域'}</Label><Label muted>区域内所有 Workspace 共用</Label></View>{busy?<ActivityIndicator size="small"/>:null}<Button icon="RefreshCw" label="刷新状态" disabled={busy} onPress={()=>void run('project.status')}/></Row>
      {error?<Card><Label warning>{failureText(error)}</Label><Section title="错误详情" collapsible initiallyOpen={false}><Label muted>{error}</Label></Section></Card>:null}
      <Card>
        <Row><Label strong>钉钉能力</Label><View style={{flex:1}}/><Badge tone={project?.enabled?'success':'neutral'}>{project?.enabled?'已启用':'未启用'}</Badge><Toggle label="启用钉钉能力" hideLabel checked={project?.enabled===true} disabled={busy||!project||(!project.enabled&&!selected)} onChange={enabled=>{if(enabled)save();else void run('project.disable');}}/></Row>
        <Row><Label muted>账号</Label><View style={{flex:1}}/>{project?.sources.length&&project.sources.length>1?<Choice id="skills-source" icon="User" label={sourceLabel} disabled={busy} onPress={()=>setPicker(true)}/>:<Label>{sourceLabel}</Label>}</Row>
        <Row><Badge tone={project?.connectionState==='available'?'success':'warning'}>{project?.connectionState==='available'?'Communications 已连接':'连接待检查'}</Badge><View style={{flex:1}}/><Button variant="link" onPress={onConnection}>连接设置</Button></Row>
        {!project?.sources.length&&!busy?<Label warning>暂无已授权钉钉账号，请在 Communications 中授权。</Label>:null}
        {project?.error?<Label warning>{failureText(project.error)}</Label>:null}
      </Card>
      <Section title="操作范围">
        <Row><Label>读取文档与文件</Label><View style={{flex:1}}/><Badge>默认开启</Badge></Row>
        <Row><Label>编辑与上传</Label><View style={{flex:1}}/><Toggle label="允许编辑与上传" hideLabel checked={writes} disabled={busy} onChange={setWrites}/></Row>
        {writes?<Field id="skills-folder" label="默认上传位置" value={folder} onChange={setFolder} placeholder="粘贴钉钉文件夹链接（可选）"/>:null}
        {project?.enabled&&writes&&project.writeAvailable===false?<Label warning>请更新 Communications 后使用编辑与上传。</Label>:null}
        <Section title="文档权限申请" collapsible initiallyOpen={false}><Toggle label="申请前逐项确认" checked={policy==='ask'} disabled={busy} onChange={value=>setPolicy(value?'ask':'deny')}/></Section>
      </Section>
      <Section title="Workspace" action={<Badge>{ready} 已就绪 · {reopen} 个会话需重开</Badge>}>
        {workspaces.map(item=><View key={item.target.workspaceId+item.target.cwd} style={{gap:5,paddingVertical:7}}><Row><Label strong>{item.target.workspaceName}</Label><View style={{flex:1}}/><Badge tone={item.state==='ready'?'success':item.state==='modified'?'warning':'neutral'}>{({ready:'已就绪',legacy_enabled:'此工作区已单独启用',on_next_session:'新会话自动安装',reopen_required:'重新打开会话后生效',modified:'技能文件有修改',disabled:'已停用',missing:'未找到技能',failed:'检查未完成'} as Record<string,string>)[item.state]||item.state}</Badge><Button icon="Check" label={'检查 '+item.target.workspaceName} disabled={busy||!project?.enabled} onPress={()=>void run('project.verify',{cwd:item.target.cwd})}/></Row></View>)}
        {!workspaces.length?<Label muted>新建 Workspace 后自动生效。</Label>:null}
      </Section>
      {project?.drafts.length?<Section title={'权限申请 · '+project.drafts.length} collapsible initiallyOpen={false}>{project.drafts.map(draft=><AccessRequestCard key={draft.scope+draft.id} draft={draft} sessionTitle={workspaces.flatMap(item=>item.sessions).find(session=>session.agentId===draft.agentId)?.title} busy={busy} onAllow={()=>void approve(draft,'approve')} onDeny={()=>void approve(draft,'deny')}/>)}</Section>:null}
    </ScrollView>
    {picker?<Dialog title="选择钉钉账号" id="skills-source-picker" width={560} height={400} onClose={()=>setPicker(false)}><ScrollView contentContainerStyle={{padding:18,gap:10}}>{project?.sources.map(source=><Button key={source.id} align="start" active={source.id===sourceId} onPress={()=>{setSourceId(source.id);setPicker(false);}}>{source.name+' · '+source.sourceAccountId}</Button>)}</ScrollView></Dialog>:null}
  </Dialog>;
}
