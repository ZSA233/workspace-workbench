import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useRpc } from '@getpaseo/plugin/client';
import { ScrollView } from './native-components';
import { Badge, Button, Card, Choice, Dialog, Label, Row, Section } from './extensions/project-communications/ui';
import { workspaceSkillsRpc, type SkillStatus, type SkillTarget, type SkillAccessDraft } from '../shared/workspace-skills';
import type { TopicsClient } from './use-topics';

const states:Record<string,string>={discovered:'已找到技能',missing:'未找到技能',unverified:'尚未检查',failed:'检查未完成',reported:'会话已找到技能',reopen_required:'需重新打开会话',available:'账号可用',source_unavailable:'账号暂不可用',unavailable:'服务暂不可用',pending:'待确认申请',approved:'已允许本次申请',denied:'已拒绝',sending:'正在确认提交结果',unknown:'提交结果待确认',received:'已收到提交结果'};
const roles:Record<string,string>={READER:'阅读',DOWNLOADER:'下载',EDITOR:'编辑'};
function failureText(detail?:string){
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
export function WorkspaceSkillsDialog({projectConfig,initialWorkspaceId,client,onClose,onConnection}:{projectConfig:string;initialWorkspaceId?:string;client:TopicsClient;onClose():void;onConnection():void}){
  const call=useRpc(workspaceSkillsRpc),[targets,setTargets]=useState<SkillTarget[]>([]),[target,setTarget]=useState<SkillTarget>(),[status,setStatus]=useState<SkillStatus>(),[page,setPage]=useState<'package'|'connection'|'requests'>('package');
  const [picker,setPicker]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[sourceId,setSourceId]=useState(''),[policy,setPolicy]=useState<'ask'|'deny'>('ask');
  const generation=useRef(0),alive=useRef(true);
  useEffect(()=>{alive.current=true;return ()=>{alive.current=false;};},[]);
  const run=async(action:Parameters<typeof call>[0]['action'],selected=target,extra:Partial<Parameters<typeof call>[0]>={})=>{
    const request=++generation.current;setBusy(true);setError('');
    try{const result=await call({projectConfig,action,...(selected?{workspaceId:selected.workspaceId,cwd:selected.cwd}:{}),revision:status?.installation?.revision,...extra});if(!alive.current||generation.current!==request)return;
      if(result.targets){setTargets(result.targets);const next=result.targets.find(t=>t.workspaceId===initialWorkspaceId)||result.targets[0];setTarget(next);}
      if(result.status){setStatus(result.status);if(!sourceId)setSourceId(result.status.installation?.configuration?.sourceId||'');setPolicy(result.status.installation?.configuration?.accessPolicy||'ask');}
    }catch(cause){if(alive.current&&generation.current===request)setError(cause instanceof Error?cause.message:String(cause));}finally{if(alive.current&&generation.current===request)setBusy(false);}
  };
  useEffect(()=>{void run('targets');},[projectConfig]);
  useEffect(()=>{setStatus(undefined);setSourceId('');if(target)void run('status',target);},[target?.workspaceId,target?.cwd]);
  const installation=status?.installation,configuration=installation?.configuration;
  const select=(next:SkillTarget)=>{setPicker(false);setTarget(next);};
  const loading=busy||!status;
  return <Dialog title="工作区技能" id="workspace-skills-dialog" width={900} height={690} onClose={onClose}
    footer={<><Label muted>仅在选定工作目录启用，使用已配置的档案服务账号。</Label><View style={{flex:1}}/><Button onPress={onClose}>完成</Button></>}>
    <View style={{paddingHorizontal:18,paddingVertical:12,gap:10}}>
      <Choice id="skills-target" icon="Folder" label={target?target.workspaceName+' · '+target.cwd.split('/').pop():'选择目标工作区'} disabled={busy} onPress={()=>setPicker(true)}/>
      {target?<Label muted>{target.cwd}</Label>:<Label warning>暂无可选工作目录。请先创建工作区，再选择需要使用技能的目录。</Label>}
      <Row><Button variant="ghost" active={page==='package'} icon="Package" onPress={()=>setPage('package')}>能力包</Button><Button variant="ghost" active={page==='connection'} icon="Link" onPress={()=>setPage('connection')}>服务与授权</Button><Button variant="ghost" active={page==='requests'} icon="ShieldCheck" onPress={()=>setPage('requests')}>权限申请</Button><View style={{flex:1}}/>{busy?<ActivityIndicator size="small"/>:null}<Button icon="RefreshCw" label="刷新技能状态" disabled={busy||!target} onPress={()=>void run('status')}/></Row>
    </View>
    <ScrollView style={{flex:1}} contentContainerStyle={{padding:18,paddingTop:0,gap:14}}>
      {error?<Card><Label warning>{failureText(error)}</Label><Section title="查看错误详情" collapsible initiallyOpen={false}><Label muted>{error}</Label></Section><Row><Button disabled={busy} onPress={()=>void run('status')}>重新读取状态</Button><Button variant="link" onPress={onConnection}>打开连接设置</Button></Row></Card>:null}
      {page==='package'?<>
        <Card><Row><Label large>钉钉资料读取</Label><View style={{flex:1}}/><Badge tone={installation?.enabled?'success':'neutral'}>{installation?.enabled?'已安装 · 已启用':'未启用'}</Badge></Row>
          <Label>采集或分析中发现钉钉链接时，按资源类型读取正文、元素、表格、记录和原件，保留来源与权限缺口。</Label>
          <Label muted>随 Workbench 分发 · 包版本 {status?.version||'1.0.0'}{installation?' · 已安装 '+installation.version:''}</Label>
          <Row><Button id="skills-install" variant="primary" icon="Download" disabled={loading} onPress={()=>void run('install')}>{!installation?.enabled?'安装并启用':installation.version!==status?.version?'更新能力包':'重新安装 / 更新'}</Button>
            <Button id="skills-verify" icon="Check" disabled={loading||!installation?.enabled} onPress={()=>void run('verify')}>检查技能与会话</Button>
            {installation?<><Button disabled={busy||!installation.enabled} onPress={()=>void run('disable')}>停用</Button><Button disabled={busy} onPress={()=>void run('remove')}>移除</Button></>:null}</Row>
          {installation?.retained?.length?<Label warning>{installation.enabled?'保留用户修改或未能清理的旧文件：':'已停用，保留你修改的文件：'}{installation.retained.join('、')}</Label>:null}
        </Card>
        <Section title="安装与发现"><Label muted>{status?.location||'选择工作目录后显示安装位置'}</Label>
          <Row><Badge>{status?.integrity==='intact'?'安装文件完整':status?.integrity==='modified'?'文件已修改或缺失':'尚未安装'}</Badge><Badge tone={status?.discovery.state==='discovered'?'success':'neutral'}>{states[status?.discovery.state||'unverified']}</Badge></Row>
          {status?.discovery.state==='missing'?<Label warning>此工作目录尚未找到技能，请检查安装位置后重试。</Label>:status?.discovery.state==='failed'?<Label warning>暂时无法确认是否已找到技能，请重试检查。</Label>:null}
          {status?.discovery.detail?<Section title="查看检查详情" collapsible initiallyOpen={false}><Label muted>{status.discovery.detail}</Label></Section>:null}
          <Label muted>已安装不代表当前会话可以使用。请检查下方的会话状态；需要时重新打开会话。</Label>
        </Section>
        <Section title="当前工作目录的会话">
          {status?.sessions.map(session=><Card key={session.agentId}><Row><Label strong>{session.title===session.agentId?'未命名会话':session.title}</Label><View style={{flex:1}}/><Badge tone={session.binding?'info':'warning'}>{session.state==='unverified'?'可用性待确认':states[session.state]}</Badge></Row>
            <Label muted>{!session.binding?'安装或配置已改变，请重新打开这个会话后再使用。':session.state==='reported'?'这个会话已找到技能，请在会话中试用以确认可以读取资料。':session.provider!=='codex'?'尚未验证此类会话能否使用技能，请在会话中试用确认。':'尚未确认这个会话能否使用技能，请先检查，再在会话中试用；仍不可用时请重新打开会话。'}</Label>
            <Section title="查看会话详情" collapsible initiallyOpen={false}><Label muted>会话 ID：{session.agentId}</Label><Label muted>会话类型：{session.provider}</Label>{session.detail?<Label muted>{session.detail}</Label>:null}</Section>
          </Card>)}
          {!status?.sessions.length?<Label muted>此目录暂无会话。安装并配置后，从该工作目录打开新会话。</Label>:null}
        </Section>
      </>:page==='connection'?<>
        <Card><Row><Label strong>档案服务连接</Label><View style={{flex:1}}/><Badge>{client.connection?.hasToken?'已配置连接':'尚未配置连接'}</Badge></Row><Label muted>{client.connection?.connection.endpoint||'尚未配置'} · 资料库 {client.connection?.connection.libraryId||'default'}</Label><Row><Button icon="Settings" onPress={onConnection}>打开连接设置</Button><Button disabled={busy||!target} onPress={()=>void run('sources')}>选择钉钉账号</Button></Row></Card>
        <Section title="此工作目录的读取授权">
          <Label muted>选择一个来源及其当前账号。登录与应用权限在档案服务管理；更换账号、连接或配置后，已有会话需重新打开。</Label>
          {configuration?<><Label>当前账号：{configuration.sourceAccountId}</Label><Section title="查看来源详情" collapsible initiallyOpen={false}><Label muted>来源 ID：{configuration.sourceId}</Label></Section></>:<Label warning>请先选择钉钉账号并保存，才能读取资料。</Label>}
          {status?.sources?.map(source=><Button key={source.id} align="start" active={sourceId===source.id} disabled={busy||!source.sourceAccountId} onPress={()=>setSourceId(source.id)}>{source.name+' · '+(source.sourceAccountId||'未登录，请在档案服务授权')}</Button>)}
          {status?.sources&&!status.sources.length?<Label muted>没有已启用的钉钉来源，请先在档案服务配置账号。</Label>:null}
          <Row><Button active={policy==='ask'} onPress={()=>setPolicy('ask')}>申请前逐项确认</Button><Button active={policy==='deny'} onPress={()=>setPolicy('deny')}>禁止权限申请</Button></Row>
          <Label muted>每次申请都需要确认文档、权限、审批人和理由。提交申请不代表已经获批。</Label>
          <Row><Button variant="primary" disabled={busy||!installation||!status?.sources?.some(s=>s.id===sourceId&&s.sourceAccountId)||!client.connection} onPress={()=>{const source=status?.sources?.find(s=>s.id===sourceId);if(source?.sourceAccountId&&client.connection)void run('configure',target,{configuration:{sourceId,sourceAccountId:source.sourceAccountId,accessPolicy:policy,connectionRevision:client.connection.revision}});}}>保存授权范围</Button><Button disabled={busy||!configuration} onPress={()=>void run('verify')}>检测账号与接口</Button></Row>
          {status?.service?<Card><Label strong>{states[status.service.state]||'服务状态待确认'}</Label><Label muted>{status.service.state==='available'?'账号可用，可以在会话中尝试读取资料。':failureText(status.service.detail)}</Label><Section title="查看服务检查详情" collapsible initiallyOpen={false}><Label muted>{status.service.detail}</Label><Label muted>{status.service.sourceAccountId}</Label></Section></Card>:null}
          <Label muted>服务连接正常后，还需确认账号能否打开具体文档。需要登录、补充应用权限或申请文档权限时，会提示下一步。</Label>
        </Section>
      </>:<Section title="逐项权限申请" action={<Button disabled={busy} onPress={()=>void run('status')}>刷新申请</Button>}>
        <Label muted>确认申请的权限、审批人和理由后，由原会话提交；提交不代表已获批准，批准后可继续读取资料。</Label>
        {status?.drafts.map(draft=><AccessRequestCard key={draft.scope+draft.id} draft={draft} sessionTitle={status.sessions.find(session=>session.agentId===draft.agentId)?.title} busy={busy} onAllow={()=>void run('approve',target,{draftId:draft.id,draftAgentId:draft.agentId})} onDeny={()=>void run('deny',target,{draftId:draft.id,draftAgentId:draft.agentId})}/>)}
        {!status?.drafts.length?<Label muted>暂无待确认申请。遇到无法打开的文档，可在原会话中查询可申请的权限和审批人。</Label>:null}
      </Section>}
    </ScrollView>
    {picker?<Dialog title="选择目标工作目录" id="skills-target-picker" width={740} height={540} onClose={()=>setPicker(false)}><ScrollView contentContainerStyle={{padding:18,gap:12}}><Label muted>选择会话实际使用的工作目录。使用多个仓库时，请分别选择需要启用技能的目录。</Label>{targets.map(item=><Card key={item.workspaceId+item.cwd}><Button align="start" active={target?.cwd===item.cwd} onPress={()=>select(item)}>{item.workspaceName}</Button><Label muted>{item.cwd}</Label></Card>)}</ScrollView></Dialog>:null}
  </Dialog>;
}
