import { WorkspaceSkillReads } from './reads.ts';
import { actualPlanningState } from '../session-planning.ts';
import { realpathSync } from '../io/fs.ts';
import type { PaseoApi, PaseoAgent } from '@getpaseo/client';
import type { SkillCall, SkillInstallation, SkillSession, SkillStatus, SkillTarget } from '../../shared/workspace-skills.ts';
import { skillConfigurationSchema } from '../../shared/workspace-skills.ts';
import type { WorkbenchExtensions } from '../extensions.ts';
import { resolveProject, withProject, type ProjectRoute } from '../projects.ts';
import { queryObserver } from '../observer.ts';
import { readState, writeState, digest } from '../session-state.ts';
import { liveAgentIdentity } from '../agent-identity.ts';
import { skillPackage } from './packages.ts';
import { SkillInstallations, within } from './installations.ts';
import { discoverCodexSkill } from './discovery.ts';
import { DingTalkResources, accessDrafts, saveAccessDraft } from './dingtalk.ts';
import type { z } from 'zod';
import { workspaceSkillsRpc } from '../../shared/workspace-skills.ts';
export type SkillBinding={cwd:string;revision:number;version:string;openedAt:number};
export function skillBindingKey(agentId:string,packageId:string){return `workspace-skill-binding:${agentId}:${packageId}`;}
export function bindWorkspaceSkills(route:ProjectRoute,cwd:string,agentId:string){
  // Called only at the host session-open boundary, never retroactively after install.
  return withProject({projectConfig:route.configPath},()=>{
    const store=new SkillInstallations(route.stateRoot),row=store.read(cwd,'dingtalk-resources');
    if(!row?.enabled||store.integrity(row)!=='intact')return false;
    writeState(skillBindingKey(agentId,row.packageId),{cwd,revision:row.revision,version:row.version,openedAt:Date.now()} satisfies SkillBinding);return true;
  });
}
async function activeAgents(api:PaseoApi):Promise<PaseoAgent[]>{
  const agents:PaseoAgent[]=[],seen=new Set<string>();let cursor:string|undefined;
  for(let page=0;page<5;page++){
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
  async targets(route:ProjectRoute,api:PaseoApi):Promise<SkillTarget[]>{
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
    // Never put a discoverable skill above another Workspace. This also excludes a source root containing managed worktrees.
    return targets.filter(root=>!within(root.cwd,route.treesRoot)&&!roots.some(other=>other.workspaceId!==root.workspaceId&&within(root.cwd,other.cwd))).map(({roots:_roots,...target})=>target);
  }
  scope(route:ProjectRoute,row:SkillInstallation,agentId:string){return digest({project:route.configPath,workspace:row.instanceKey,cwd:row.cwd,packageId:row.packageId,configuration:row.configuration,agentId});}
  async resource(route:ProjectRoute,row:SkillInstallation,agentId:string,current:()=>void,beforeSubmit?:()=>Promise<void>,signal?:AbortSignal){
    if(!row.configuration)throw Error('skill_source_not_configured');
    const source=await this.extensions.skillConnection(route.configPath,row.configuration.connectionRevision);
    return new DingTalkResources(source.connection,row.configuration,route.stateRoot,this.scope(route,row,agentId),agentId,()=>{source.current();current();},beforeSubmit,signal);
  }
  async status(route:ProjectRoute,target:SkillTarget,id:string,api:PaseoApi,verify=false):Promise<SkillStatus>{
    const store=new SkillInstallations(route.stateRoot),row=store.read(target.cwd,id),bundle=skillPackage(id);
    if(row&&row.instanceKey!==target.instanceKey)throw Error('skill_workspace_replaced');
    const result:SkillStatus={target,packageId:id,name:bundle.name,version:bundle.version,location:store.location(target.cwd,id),installation:row,integrity:store.integrity(row),discovery:{state:'unverified',detail:'点击核验，按实际工作目录查询 Codex'},sessions:[],drafts:[]};
    if(verify&&row?.enabled)result.discovery=await discoverCodexSkill(target.cwd,id);
    const listed=await activeAgents(api);
    for(const agent of listed.filter(agent=>agent.cwd===target.cwd&&!agent.archivedAt)){
      const binding=withProject({projectConfig:route.configPath},()=>readState<SkillBinding>(skillBindingKey(agent.id,id)));
      const bound=Boolean(row?.enabled&&binding?.cwd===target.cwd&&binding?.revision===row.revision);
      const session:SkillSession={agentId:agent.id,title:agent.title||agent.id,provider:agent.provider,binding:bound,state:bound?'unverified':'reopen_required'};
      if(verify&&bound&&agent.provider==='codex'){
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
  async manage(input:z.infer<typeof workspaceSkillsRpc.input>,api:PaseoApi){
    const route=resolveProject(input),targets=await this.targets(route,api);
    if(input.action==='targets')return {targets};
    const target=targets.find(target=>target.workspaceId===input.workspaceId&&target.cwd===input.cwd);if(!target)throw Error('skill_target_unavailable_or_shared_parent');
    const store=new SkillInstallations(route.stateRoot),id=input.packageId;
    const prior=store.read(target.cwd,id);if(prior&&prior.instanceKey!==target.instanceKey)throw Error('skill_workspace_replaced');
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
      for(const session of status.sessions.filter(s=>s.agentId===input.draftAgentId)){const draft=accessDrafts(route.stateRoot,this.scope(route,prior,session.agentId)).find(draft=>draft.id===input.draftId);if(!draft)continue;if(draft.state!=='pending')throw Error('skill_access_not_pending');if(store.read(target.cwd,id)?.revision!==input.revision)throw Error('skill_revision_conflict');draft.state=input.action==='approve'?'approved':'denied';saveAccessDraft(route.stateRoot,draft);found=true;break;}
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
      const target=(await this.targets(route,api)).find(target=>target.cwd===identity.cwd);if(!target)throw Error('skill_target_unavailable');
      const store=new SkillInstallations(route.stateRoot),row=store.read(identity.cwd,input.packageId);
      if(!row?.enabled||row.instanceKey!==target.instanceKey||store.integrity(row)!=='intact')throw Error('skill_disabled_or_modified');
      const binding=readState<SkillBinding>(skillBindingKey(identity.agentId,input.packageId));
      if(binding?.cwd!==row.cwd||binding.revision!==row.revision)throw Error('skill_session_reopen_required');
      const current=()=>{const live=readState<{agentId:string;cwd:string;revoked?:boolean}>(`context:${input.token}`);if(!live||live.revoked||live.agentId!==identity.agentId||live.cwd!==identity.cwd)throw Error('skill_session_revoked');const now=store.read(row.cwd,row.packageId);if(!now?.enabled||now.revision!==row.revision||store.integrity(now)!=='intact')throw Error('skill_authorization_changed');};
      const owner=digest({project:route.configPath,packageId:row.packageId,token:input.token,agentId:identity.agentId,cwd:row.cwd,instance:row.instanceKey,revision:row.revision});
      if(input.action==='read.result'||input.action==='read.cancel')return this.reads.poll(owner,input.input.id,input.action==='read.cancel');
      const beforeSubmit=async()=>{const agent=(await api.agents.ref(identity.agentId).refresh())?.agent;if(!agent||agent.archivedAt||agent.cwd!==identity.cwd)throw Error('skill_session_revoked');if(actualPlanningState(agent)!=='execute')throw Error('skill_access_requires_execution_mode');};
      let resourceCurrent=current;
      const read=async(signal?:AbortSignal)=>{current();const resource=await this.resource(route,row,identity.agentId,current,beforeSubmit,signal);resourceCurrent=resource.current;return resource.request(input.action,input.input);};
      if(input.action==='read'||input.action==='original'){if(input.input._workbenchReadProtocol!==1)throw Error('skill_package_update_required');return this.reads.start(owner,read,()=>resourceCurrent());}
      return {ok:true,result:await read()};
    });
  }
}
