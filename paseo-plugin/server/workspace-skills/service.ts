import { WorkspaceSkillReads } from './reads.ts';
import { ProjectSkills,prepareProjectSkill,projectSkillTarget } from './project.ts';
import { actualPlanningState } from '../session-planning.ts';
import { realpathSync } from '../io/fs.ts';
import type { PaseoApi, PaseoAgent } from '@getpaseo/client';
import type { SkillCall, SkillInstallation, SkillSession, SkillStatus, SkillTarget,ProjectSkillStatus } from '../../shared/workspace-skills.ts';
import { skillConfigurationSchema } from '../../shared/workspace-skills.ts';
import type { WorkbenchExtensions } from '../extensions.ts';
import { resolveProject, withProject, type ProjectRoute } from '../projects.ts';
import { queryObserver } from '../observer.ts';
import { readState, writeState, digest } from '../session-state.ts';
import { liveAgentIdentity } from '../agent-identity.ts';
import { skillPackage } from './packages.ts';
import { SkillInstallations, within } from './installations.ts';
import { discoverCodexSkill } from './discovery.ts';
import { DingTalkResources, accessDrafts, saveAccessDraft,resourceURL } from './dingtalk.ts';
import type { z } from 'zod';
import { workspaceSkillsRpc } from '../../shared/workspace-skills.ts';
export type SkillBinding={cwd:string;revision:number;version:string;openedAt:number;projectRevision?:number;packageCwd?:string;instanceKey?:string};
export function skillBindingKey(agentId:string,packageId:string){return `workspace-skill-binding:${agentId}:${packageId}`;}
export async function bindWorkspaceSkills(route:ProjectRoute,cwd:string,agentId:string){
  // Called only at the host session-open boundary, never retroactively after install.
  const prepared=await prepareProjectSkill(route,cwd);
  return withProject({projectConfig:route.configPath},()=>{
    const store=new SkillInstallations(route.stateRoot),row=prepared||new ProjectSkills(route).effective(store.read(cwd,'dingtalk-resources'));
    if(!row?.enabled||store.integrity(row)!=='intact')return false;
    writeState(skillBindingKey(agentId,row.packageId),{cwd,instanceKey:row.instanceKey,packageCwd:row.packageCwd,revision:row.revision,version:row.version,projectRevision:row.projectRevision,openedAt:Date.now()} satisfies SkillBinding);return true;
  });
}
async function activeAgents(api:PaseoApi):Promise<PaseoAgent[]>{
  const agents:PaseoAgent[]=[],seen=new Set<string>();let cursor:string|undefined;
  for(;;){
    const result=await api.agents.list({filter:{includeArchived:false},page:{limit:200,...(cursor?{cursor}:{})}});
    agents.push(...result.entries.map(({agent})=>agent));if(!result.pageInfo.hasMore)return agents;
    cursor=result.pageInfo.nextCursor||undefined;if(!cursor||seen.has(cursor))break;seen.add(cursor);
  }
  throw Error('skill_sessions_incomplete');
}
export class WorkspaceSkills {
  readonly extensions:WorkbenchExtensions;
  readonly reads=new WorkspaceSkillReads();
  close(){this.reads.close();}
  constructor(extensions:WorkbenchExtensions){this.extensions=extensions;}
  async targets(route:ProjectRoute,api:PaseoApi,verifiedCwd?:string):Promise<SkillTarget[]>{
    // The session was just authenticated. Resolve its owner without enumerating
    // unrelated sessions for each write, receipt check or polling tick.
    if(verifiedCwd){
      const target=await projectSkillTarget(route,verifiedCwd);
      return target?[target]:[];
    }
    const response=await withProject({projectConfig:route.configPath},()=>queryObserver({method:'workspace.skill-targets',params:{}}));
    if(!response.ok)throw Error(response.error?.message||'skill_targets_unavailable');
    const rows=(response.result as {items:Array<{workspaceId:string;workspaceName:string;instanceKey:string;roots:string[]}>}).items;
    if(!Array.isArray(rows))throw Error('skill_targets_contract_invalid');
    const roots=rows.flatMap(row=>row.roots.flatMap(cwd=>{try{return [{...row,cwd:realpathSync(cwd)}];}catch{return [];}}));
    const agents=await activeAgents(api);
    const extra=agents.flatMap(agent=>{
      if(agent.archivedAt)return [];let cwd:string;try{cwd=realpathSync(agent.cwd);}catch{return [];}
      const owner=roots.filter(root=>within(root.cwd,cwd)).sort((a,b)=>b.cwd.length-a.cwd.length)[0];
      return owner?[{...owner,cwd}]:[];
    });
    const targets=[...new Map([...roots,...extra].map(root=>[root.workspaceId+'\0'+root.cwd,root])).values()];
    return targets.filter(root=>new ProjectSkills(route).belongs(root.cwd)).map(({roots:_roots,...target})=>target);
  }
  scope(route:ProjectRoute,row:SkillInstallation,agentId:string){return digest({project:route.configPath,workspace:row.instanceKey,cwd:row.cwd,packageId:row.packageId,configuration:row.configuration,agentId});}
  async resource(route:ProjectRoute,row:SkillInstallation,agentId:string,current:()=>void,beforeSubmit?:()=>Promise<void>,signal?:AbortSignal){
    if(!row.configuration)throw Error('skill_source_not_configured');
    const source=await this.extensions.skillConnection(route.configPath,row.configuration.connectionRevision);
    // Only the receipt journal follows a shared installation. Materials and
    // permission requests remain bound to the original workspace and agent.
    const config = row.configuration;
    const writeArea = row.packageCwd && row.inheritedFrom === route.configPath ? digest([
      route.configPath,row.packageId,source.connection.config.endpoint,source.connection.config.libraryId||'default',
      config.connectionRevision,config.sourceId,config.sourceAccountId,
    ]) : undefined;
    return new DingTalkResources(source.connection,config,route.stateRoot,this.scope(route,row,agentId),agentId,
      ()=>{source.current();current();},beforeSubmit,signal,row.cwd,writeArea);
  }
  async status(route:ProjectRoute,target:SkillTarget,id:string,api:PaseoApi,verify=false,agents?:PaseoAgent[]):Promise<SkillStatus>{
    const store=new SkillInstallations(route.stateRoot),row=new ProjectSkills(route).resolve(target,id),bundle=skillPackage(id);
    if(row&&row.instanceKey!==target.instanceKey)throw Error('skill_workspace_replaced');
    const result:SkillStatus={target,packageId:id,name:bundle.name,version:bundle.version,location:store.location(row?.packageCwd||target.cwd,id),installation:row,integrity:store.integrity(row),discovery:{state:'unverified',detail:'点击核验共享技能文件'},sessions:[],drafts:[]};
    if(verify&&row?.enabled){result.discovery=await discoverCodexSkill(row.packageCwd||target.cwd,id);if(row.packageCwd)result.discovery.detail='区域根目录的技能目录核验；子仓会话通过宿主指令引用这一位置';}
    const listed=agents||await activeAgents(api);
    for(const agent of listed.filter(agent=>agent.cwd===target.cwd&&!agent.archivedAt)){
      const binding=withProject({projectConfig:route.configPath},()=>readState<SkillBinding>(skillBindingKey(agent.id,id)));
      const bound=Boolean(row?.enabled&&binding?.cwd===target.cwd&&binding?.revision===row.revision&&binding.projectRevision===row.projectRevision&&binding.packageCwd===row.packageCwd&&(!row.packageCwd||binding.instanceKey===target.instanceKey));
      const session:SkillSession={agentId:agent.id,title:agent.title||agent.id,provider:agent.provider,binding:bound,state:bound?'unverified':'reopen_required'};
      if(row?.packageCwd&&bound)session.detail='会话已绑定区域根目录的共享技能';
      else if(verify&&bound&&agent.provider==='codex'){
        try{let timer:ReturnType<typeof setTimeout>|undefined;const commands=await Promise.race([api.agents.ref(agent.id).commands(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('skill_session_probe_timeout')),5000);})]).finally(()=>clearTimeout(timer));session.state=!commands.error&&commands.commands.some(command=>command.kind==='skill'&&command.name===id)?'reported':'unverified';session.detail=commands.error||'宿主仅报告技能名称；不能证明相同名称的内容版本已热加载';}catch{session.detail='宿主命令查询不可用';}
      }else if(agent.provider!=='codex')session.detail='此引擎的技能发现与加载尚未验证';
      result.sessions.push(session);
      if(row?.configuration)result.drafts.push(...accessDrafts(route.stateRoot,this.scope(route,row,agent.id)));
    }
    if(row?.configuration&&verify){
      try{const resource=await this.resource(route,row,'settings',()=>{}),cap=await resource.capabilities();result.service={state:cap.available?'available':'source_unavailable',sourceAccountId:cap.sourceAccountId,detail:cap.available?'来源账号可用；具体文档权限在读取时核验':'请在档案服务重新授权或检查来源能力'};}
      catch(error){result.service={state:'unavailable',detail:error instanceof Error?error.message:String(error)};}
    }
    return result;
  }
  async manageProject(input:z.infer<typeof workspaceSkillsRpc.input>,route:ProjectRoute,targets:SkillTarget[],api:PaseoApi){
    const project=new ProjectSkills(route),store=new SkillInstallations(route.stateRoot);
    let policy=project.read(),source:Awaited<ReturnType<WorkbenchExtensions['skillConnection']>>|undefined;
    const result:ProjectSkillStatus={name:route.displayName,area:project.area,revision:policy.revision,enabled:policy.enabled,configuration:policy.configuration,sources:[],connectionState:'unavailable',workspaces:[],drafts:[]};
    try{
      source=await this.extensions.skillConnection(route.configPath);
      const directory=await source.connection.archive<any>('libraries/'+encodeURIComponent(source.connection.config.libraryId||'default')+'/sources');source.current();
      result.sources=directory.items.filter((item:any)=>item.provider==='dingtalk'&&item.enabled&&item.status?.authenticated).map((item:any)=>({id:item.id,name:item.name||item.id,sourceAccountId:item.status?.identity?.profile})).filter((item:any)=>item.sourceAccountId);
      result.connectionRevision=source.revision;result.connectionState='available';
    }catch(error){result.error=error instanceof Error?error.message:String(error);}
    if(input.action==='project.save'){
      if(!source)throw Error('skill_connection_unavailable');
      const chosen=input.configuration?.sourceId?result.sources.find(item=>item.id===input.configuration?.sourceId):result.sources.length===1?result.sources[0]:undefined;
      if(!chosen?.sourceAccountId)throw Error('skill_select_source');
      const configuration=skillConfigurationSchema.parse({...input.configuration,sourceId:chosen.id,sourceAccountId:chosen.sourceAccountId,connectionRevision:source.revision});
      if(input.configuration&&input.configuration.connectionRevision!==source.revision)throw Error('project_connection_changed');
      if(input.configuration&&input.configuration.sourceAccountId!==chosen.sourceAccountId)throw Error('skill_source_account_changed');
      if(configuration.defaultFolderUrl)configuration.defaultFolderUrl=resourceURL(configuration.defaultFolderUrl);
      const cap=await source.connection.archive<any>('libraries/'+encodeURIComponent(source.connection.config.libraryId||'default')+'/sources/'+encodeURIComponent(chosen.id)+'/dingtalk/capabilities');source.current();
      if(!cap.available||cap.sourceAccountId!==configuration.sourceAccountId||cap.sourceId!==chosen.id)throw Error('skill_source_account_changed');
      if(configuration.allowWrites&&!['documents.create','documents.append','documents.update','files.upload'].every(op=>cap.writeOperations?.some((item:any)=>item.operation===op)))throw Error('skill_write_service_upgrade_required');
      policy=project.save(input.projectRevision,true,configuration);
      // Existing sessions keep their old binding; future sessions bind centrally.
      project.prepare();
    }
    if(input.action==='project.disable')policy=project.save(input.projectRevision,false);
    Object.assign(result,{revision:policy.revision,enabled:policy.enabled,configuration:policy.configuration});
    if(source&&policy.configuration){
      try{
        const config=policy.configuration,cap=await source.connection.archive<any>('libraries/'+encodeURIComponent(source.connection.config.libraryId||'default')+'/sources/'+encodeURIComponent(config.sourceId)+'/dingtalk/capabilities');source.current();
        if(source.revision!==config.connectionRevision)throw Error('project_connection_changed');
        if(cap.sourceAccountId!==config.sourceAccountId||cap.sourceId!==config.sourceId)throw Error('skill_source_account_changed');
        result.connectionState=cap.available?'available':'source_unavailable';
        result.writeAvailable=['documents.create','documents.append','documents.update','files.upload'].every(op=>cap.writeOperations?.some((item:any)=>item.operation===op));
      }catch(error){result.connectionState='unavailable';result.error=error instanceof Error?error.message:String(error);}
    }
    const agents=await activeAgents(api);
    for(const target of targets){
      const row=project.resolve(target,input.packageId);
      const status=await this.status(route,target,input.packageId,api,false,agents);
      let state=!policy.enabled?'disabled':!row?'on_next_session':store.integrity(row)==='modified'?'modified':!row.enabled||status.sessions.some(s=>!s.binding)?'reopen_required':'ready';
      if(!policy.revision&&row?.enabled&&!row.inheritedFrom)state='legacy_enabled';
      if(input.action==='project.verify'&&input.cwd===target.cwd&&row?.enabled){const discovery=await discoverCodexSkill(row.packageCwd||target.cwd,input.packageId);state=discovery.state==='discovered'?state:discovery.state;}
      result.workspaces.push({target,state,sessions:status.sessions});result.drafts.push(...status.drafts);
    }
    return {project:result};
  }
  async manage(input:z.infer<typeof workspaceSkillsRpc.input>,api:PaseoApi):Promise<{targets?:SkillTarget[];status?:SkillStatus;project?:ProjectSkillStatus}>{
    const route=resolveProject(input),targets=await this.targets(route,api);
    if(input.action.startsWith('project.'))return this.manageProject(input,route,targets,api);
    if(input.action==='targets')return {targets};
    const target=targets.find(target=>target.workspaceId===input.workspaceId&&target.cwd===input.cwd);if(!target)throw Error('skill_target_unavailable_or_shared_parent');
    if(input.action==='install'&&(within(target.cwd,route.treesRoot)||targets.some(other=>other.workspaceId!==target.workspaceId&&within(target.cwd,other.cwd))))throw Error('skill_target_unavailable_or_shared_parent');
    const store=new SkillInstallations(route.stateRoot),id=input.packageId;
    const prior=new ProjectSkills(route).resolve(target,id);if(prior&&prior.instanceKey!==target.instanceKey)throw Error('skill_workspace_replaced');
    if(new ProjectSkills(route).read().revision>0&&['install','disable','remove','configure'].includes(input.action))throw Error('skill_use_project_settings');
    if(prior?.inheritedFrom&&['approve','deny'].includes(input.action)&&input.projectRevision!==prior.projectRevision)throw Error('skill_project_revision_conflict');
    if(['disable','remove','configure','approve','deny'].includes(input.action)&&(!prior||prior.revision!==input.revision))throw Error('skill_revision_conflict');
    if(input.action==='install')store.install(target,id,input.revision);
    if(input.action==='disable')store.disable(target.cwd,id,input.revision);
    if(input.action==='remove')store.remove(target.cwd,id,input.revision);
    if(input.action==='configure'){
      const configuration=skillConfigurationSchema.parse(input.configuration),source=await this.extensions.skillConnection(route.configPath,configuration.connectionRevision);
      const cap=await source.connection.archive<any>('libraries/'+encodeURIComponent(source.connection.config.libraryId||'default')+'/sources/'+encodeURIComponent(configuration.sourceId)+'/dingtalk/capabilities');source.current();
      if(cap.sourceId!==configuration.sourceId||cap.sourceAccountId!==configuration.sourceAccountId)throw Error('skill_source_account_changed');
      if(store.read(target.cwd,id)?.revision!==input.revision)throw Error('skill_revision_conflict');
      store.configure(target.cwd,id,input.revision,configuration);
    }
    if(input.action==='approve'||input.action==='deny'){
      if(!prior?.enabled||prior.configuration?.accessPolicy==='deny')throw Error('skill_access_requests_disabled');
      let found=false;const status=await this.status(route,target,id,api);
      for(const session of status.sessions.filter(s=>s.agentId===input.draftAgentId)){const draft=accessDrafts(route.stateRoot,this.scope(route,prior,session.agentId)).find(draft=>draft.id===input.draftId);if(!draft)continue;if(draft.state!=='pending')throw Error('skill_access_not_pending');const current=new ProjectSkills(route).resolve(target,id);if(!current||current.revision!==input.revision||current.projectRevision!==prior.projectRevision)throw Error('skill_revision_conflict');draft.state=input.action==='approve'?'approved':'denied';saveAccessDraft(route.stateRoot,draft);found=true;break;}
      if(!found)throw Error('skill_access_request_missing');
    }
    const status=await this.status(route,target,id,api,input.action==='verify');
    if(input.action==='sources'){
      const source=await this.extensions.skillConnection(route.configPath),lib=encodeURIComponent(source.connection.config.libraryId||'default');
      const directory=await source.connection.archive<any>('libraries/'+lib+'/sources');source.current();
      status.sources=directory.items.filter((item:any)=>item.provider==='dingtalk'&&item.enabled).map((item:any)=>({id:item.id,name:item.name||item.id,sourceAccountId:item.status?.identity?.profile}));
    }
    return {status};
  }
  async call(input:SkillCall,api:PaseoApi){
    const route=resolveProject(input);
    return withProject(input,async()=>{
      const identity=await liveAgentIdentity(input.token,api);
      if(!identity||identity.cwd!==input.cwd||resolveProject({directory:identity.cwd}).configPath!==route.configPath)throw Error('skill_session_access_denied');
      const target=(await this.targets(route,api,identity.cwd)).find(target=>target.cwd===identity.cwd);if(!target)throw Error('skill_target_unavailable');
      const store=new SkillInstallations(route.stateRoot),project=new ProjectSkills(route),row=project.resolve(target,input.packageId);
      if(!row?.enabled||row.instanceKey!==target.instanceKey||store.integrity(row)!=='intact')throw Error('skill_disabled_or_modified');
      const binding=readState<SkillBinding>(skillBindingKey(identity.agentId,input.packageId));
      if(binding?.cwd!==row.cwd||binding.revision!==row.revision||binding.projectRevision!==row.projectRevision||binding.packageCwd!==row.packageCwd||row.packageCwd&&binding.instanceKey!==target.instanceKey)throw Error('skill_session_reopen_required');
      const current=()=>{const live=readState<{agentId:string;cwd:string;revoked?:boolean}>(`context:${input.token}`);if(!live||live.revoked||live.agentId!==identity.agentId||live.cwd!==identity.cwd)throw Error('skill_session_revoked');const now=project.resolve(target,row.packageId);if(!now?.enabled||now.revision!==row.revision||now.projectRevision!==row.projectRevision||store.integrity(now)!=='intact')throw Error('skill_authorization_changed');};
      const owner=digest({project:route.configPath,packageId:row.packageId,token:input.token,agentId:identity.agentId,cwd:row.cwd,instance:row.instanceKey,revision:row.revision});
      if(input.action==='read.result'||input.action==='read.cancel')return this.reads.poll(owner,input.input.id,input.action==='read.cancel');
      const beforeSubmit=async()=>{const agent=(await api.agents.ref(identity.agentId).refresh())?.agent;if(!agent||agent.archivedAt||agent.cwd!==identity.cwd)throw Error('skill_session_revoked');if(actualPlanningState(agent)!=='execute')throw Error('skill_access_requires_execution_mode');};
      let resourceCurrent=current;
      const read=async(signal?:AbortSignal)=>{current();const resource=await this.resource(route,row,identity.agentId,current,beforeSubmit,signal);resourceCurrent=resource.current;return resource.request(input.action,input.input);};
      if(['read','original','write','upload'].includes(input.action)){if(input.input._workbenchReadProtocol!==1)throw Error('skill_package_update_required');return this.reads.start(owner,read,()=>resourceCurrent());}
      return {ok:true,result:await read()};
    });
  }
}
