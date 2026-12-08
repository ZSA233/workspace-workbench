import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useRpc } from '@getpaseo/plugin/client';
import { ScrollView } from './native-components';
import { Badge, Button, Card, Choice, Dialog, Label, Row, Section } from './extensions/project-communications/ui';
import { workspaceSkillsRpc, type SkillStatus, type SkillTarget } from '../shared/workspace-skills';
import type { TopicsClient } from './use-topics';

const states:Record<string,string>={discovered:'已发现',missing:'未发现',unverified:'尚未核验',failed:'核验失败',reported:'宿主已报告技能',reopen_required:'需重新打开会话',available:'账号可用',source_unavailable:'来源账号不可用',unavailable:'服务不可用',pending:'待用户确认',approved:'已允许本次申请',denied:'已拒绝',sending:'提交结果待核对',unknown:'回执未知，禁止重发',received:'已收到服务回执'};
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
    footer={<><Label muted>仅在选定工作目录启用，凭据由宿主和档案服务保管。</Label><View style={{flex:1}}/><Button onPress={onClose}>完成</Button></>}>
    <View style={{paddingHorizontal:18,paddingVertical:12,gap:10}}>
      <Choice id="skills-target" icon="Folder" label={target?target.workspaceName+' · '+target.cwd.split('/').pop():'选择目标工作区'} disabled={busy} onPress={()=>setPicker(true)}/>
      {target?<Label muted>{target.cwd}</Label>:<Label warning>暂无可安全隔离的工作目录。请先创建受管工作区；共享上级目录不能安装技能。</Label>}
      <Row><Button variant="ghost" active={page==='package'} icon="Package" onPress={()=>setPage('package')}>能力包</Button><Button variant="ghost" active={page==='connection'} icon="Link" onPress={()=>setPage('connection')}>服务与授权</Button><Button variant="ghost" active={page==='requests'} icon="ShieldCheck" onPress={()=>setPage('requests')}>权限申请</Button><View style={{flex:1}}/>{busy?<ActivityIndicator size="small"/>:null}<Button icon="RefreshCw" label="刷新技能状态" disabled={busy||!target} onPress={()=>void run('status')}/></Row>
    </View>
    <ScrollView style={{flex:1}} contentContainerStyle={{padding:18,paddingTop:0,gap:14}}>
      {error?<Card><Label warning>{error}</Label><Row><Button disabled={busy} onPress={()=>void run('status')}>重新读取状态</Button><Button variant="link" onPress={onConnection}>打开连接设置</Button></Row></Card>:null}
      {page==='package'?<>
        <Card><Row><Label large>钉钉资料读取</Label><View style={{flex:1}}/><Badge tone={installation?.enabled?'success':'neutral'}>{installation?.enabled?'已安装 · 已启用':'未启用'}</Badge></Row>
          <Label>采集或分析中发现钉钉链接时，按资源类型读取正文、元素、表格、记录和原件，保留来源与权限缺口。</Label>
          <Label muted>随 Workbench 分发 · 包版本 {status?.version||'1.0.0'}{installation?' · 已安装 '+installation.version:''}</Label>
          <Row><Button id="skills-install" variant="primary" icon="Download" disabled={loading} onPress={()=>void run('install')}>{!installation?.enabled?'安装并启用':installation.version!==status?.version?'更新能力包':'重新安装 / 更新'}</Button>
            <Button id="skills-verify" icon="Check" disabled={loading||!installation?.enabled} onPress={()=>void run('verify')}>核验发现与生效</Button>
            {installation?<><Button disabled={busy||!installation.enabled} onPress={()=>void run('disable')}>停用</Button><Button disabled={busy} onPress={()=>void run('remove')}>移除</Button></>:null}</Row>
          {installation?.retained?.length?<Label warning>{installation.enabled?'保留用户修改或未能清理的旧文件：':'保留用户修改，调用授权已撤销：'}{installation.retained.join('、')}</Label>:null}
        </Card>
        <Section title="安装与发现"><Label muted>{status?.location||'选择工作目录后显示安装位置'}</Label>
          <Row><Badge>{status?.integrity==='intact'?'自有文件完整':status?.integrity==='modified'?'文件已修改或缺失':'尚未安装'}</Badge><Badge tone={status?.discovery.state==='discovered'?'success':'neutral'}>{states[status?.discovery.state||'unverified']}</Badge></Row>
          {status?.discovery.detail?<Label muted>{status.discovery.detail}</Label>:null}
          <Label muted>核验按此 cwd 刷新 Codex 技能列表。刷新发现不代表现有运行中会话已热加载。</Label>
        </Section>
        <Section title="当前工作目录的会话">
          {status?.sessions.map(session=><Card key={session.agentId}><Row><Label strong>{session.title}</Label><View style={{flex:1}}/><Badge tone={session.binding?'info':'warning'}>{states[session.state]}</Badge></Row><Label muted>{session.provider} · {session.binding?'调用器已绑定本次配置':'安装或配置已改变，请通过宿主原生入口重新打开会话'}</Label>{session.detail?<Label muted>{session.detail}</Label>:null}</Card>)}
          {!status?.sessions.length?<Label muted>此目录暂无会话。安装并配置后，从该工作目录打开新会话。</Label>:null}
        </Section>
      </>:page==='connection'?<>
        <Card><Row><Label strong>档案服务连接</Label><View style={{flex:1}}/><Badge>{client.connection?.hasToken?'已配置凭据':'未配置凭据'}</Badge></Row><Label muted>{client.connection?.connection.endpoint||'尚未配置'} · 资料库 {client.connection?.connection.libraryId||'default'}</Label><Row><Button icon="Settings" onPress={onConnection}>打开连接设置</Button><Button disabled={busy||!target} onPress={()=>void run('sources')}>读取钉钉来源与账号</Button></Row></Card>
        <Section title="此工作目录的读取授权">
          <Label muted>选择一个来源及其当前账号。登录与应用权限在档案服务管理；更换账号、连接或配置后，已有会话需重新打开。</Label>
          {configuration?<Label>当前绑定：{configuration.sourceId} · {configuration.sourceAccountId}</Label>:<Label warning>尚未绑定来源账号，安装文件后仍不可读取。</Label>}
          {status?.sources?.map(source=><Button key={source.id} align="start" active={sourceId===source.id} disabled={busy||!source.sourceAccountId} onPress={()=>setSourceId(source.id)}>{source.name+' · '+(source.sourceAccountId||'未登录，请在档案服务授权')}</Button>)}
          {status?.sources&&!status.sources.length?<Label muted>没有已启用的钉钉来源，请先在档案服务配置账号。</Label>:null}
          <Row><Button active={policy==='ask'} onPress={()=>setPolicy('ask')}>申请前逐项确认</Button><Button active={policy==='deny'} onPress={()=>setPolicy('deny')}>禁止权限申请</Button></Row>
          <Label muted>确认仅授权展示的链接、角色、审批人、理由和账号；不会自动提高角色，也不会把已提交解释为已批准。</Label>
          <Row><Button variant="primary" disabled={busy||!installation||!status?.sources?.some(s=>s.id===sourceId&&s.sourceAccountId)||!client.connection} onPress={()=>{const source=status?.sources?.find(s=>s.id===sourceId);if(source?.sourceAccountId&&client.connection)void run('configure',target,{configuration:{sourceId,sourceAccountId:source.sourceAccountId,accessPolicy:policy,connectionRevision:client.connection.revision}});}}>保存授权范围</Button><Button disabled={busy||!configuration} onPress={()=>void run('verify')}>检测账号与接口</Button></Row>
          {status?.service?<Card><Label strong>{states[status.service.state]||status.service.state}</Label><Label muted>{status.service.detail}</Label><Label muted>{status.service.sourceAccountId}</Label></Card>:null}
          <Label muted>读取接口尚未部署会显示实际失败原因。连接可用不代表文档可读；未登录、应用缺权及文档权限在读取时分别报告。</Label>
        </Section>
      </>:<Section title="逐项权限申请" action={<Button disabled={busy} onPress={()=>void run('status')}>刷新申请</Button>}>
        <Label muted>Agent 先查询平台真实角色与审批人并生成待确认项。允许后由原会话提交；submitted 只表示提交。未知回执禁止重发，且不影响只读调用。</Label>
        {status?.drafts.map(draft=><Card key={draft.scope+draft.id}><Row><Label strong>{draft.role}</Label><View style={{flex:1}}/><Badge tone={draft.state==='pending'?'warning':'neutral'}>{states[draft.state]}</Badge></Row><Label>{draft.url}</Label><Label muted>账号：{draft.sourceAccountId} · 会话：{draft.agentId}</Label><Label>审批人：{draft.approverIds.join('、')}</Label><Label>理由：{draft.reason}</Label>{draft.notifyMode?<Label muted>通知方式：{draft.notifyMode}</Label>:null}<Label muted>requestId：{draft.requestId}</Label>{draft.receipt?<Label muted>{JSON.stringify(draft.receipt)}</Label>:null}{draft.state==='pending'?<Row><Button disabled={busy} variant="primary" onPress={()=>void run('approve',target,{draftId:draft.id,draftAgentId:draft.agentId})}>允许本次申请</Button><Button disabled={busy} onPress={()=>void run('deny',target,{draftId:draft.id,draftAgentId:draft.agentId})}>拒绝</Button></Row>:null}{draft.state==='unknown'||draft.state==='sending'?<Label warning>提交结果未知。请在档案服务核查原回执，不要创建新申请。</Label>:null}</Card>)}
        {!status?.drafts.length?<Label muted>暂无待确认申请。读取无权限的文档时，可先让 Agent 查询申请信息并保留资料缺口。</Label>:null}
      </Section>}
    </ScrollView>
    {picker?<Dialog title="选择目标工作目录" id="skills-target-picker" width={740} height={540} onClose={()=>setPicker(false)}><ScrollView contentContainerStyle={{padding:18,gap:12}}><Label muted>每个实际 Agent cwd 单独安装。共享上级目录已排除；多仓库请逐个选择实际使用的目录。</Label>{targets.map(item=><Card key={item.workspaceId+item.cwd}><Button align="start" active={target?.cwd===item.cwd} onPress={()=>select(item)}>{item.workspaceName}</Button><Label muted>{item.cwd}</Label></Card>)}</ScrollView></Dialog>:null}
  </Dialog>;
}
