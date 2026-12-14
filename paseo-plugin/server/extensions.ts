import {ProjectResources} from './project-resources.ts';
import { waitForStatus } from './status-wait.ts';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, lstatSync } from './io/fs.ts';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { builtinExtensionRegistry } from './backend/extensions/registry.ts';
import { serviceConnectionSchema, type ServiceConnection, type ServiceConnectionStatus, type ExtensionState } from '../shared/extensions.ts';
import type { CommunicationsAction, Delivery } from '../shared/extensions/project-communications/shared.ts';
import { resolveProject, withProject, type ProjectRoute } from './projects.ts';
import { legacyMaterialReceipt } from './legacy-material-delivery.ts';
import { allAgentBindings } from './legacy-session-links.ts';
import { createExtensionHost } from './extension-host.ts';
import type { AgentContext } from './session-context.ts';
import { CommunicationsConnection, defaultServiceConnection, localServiceToken } from './communications-connection.ts';
import { ArchiveTopics } from './archive-topics.ts';
import { ArchiveRequirements } from './archive-requirements.ts';
import { RequirementUpdates } from './requirement-updates.ts';
import type { RequirementRef } from '../shared/extensions/project-communications/requirements.ts';
import { ArchiveIssues } from './archive-issues.ts';
import { ArchiveOutbound } from './archive-outbound.ts';
import type { NativeOutboundEntry, OutboundRequest } from '../shared/outbound.ts';
import { queryObserver } from './observer.ts';
import { TopicMaterials } from './topic-materials.ts';
import { TopicMaterialSnapshots } from './topic-material-snapshots.ts';
import { assertTopicSession, deliverTopicSession, topicSessionReceipt, topicTargets } from './topic-targets.ts';
import { assertTopicModel, createTopicSession, newTopicSessionReceipt, topicModels } from './topic-sessions.ts';
import { appendTopicImages } from './topic-chat-media.ts';
import { topicSessionPreferences } from './topic-session-preferences.ts';
import type { TopicAction, TopicMaterialPreview } from '../shared/extensions/project-communications/topics.ts';
import { reserveTopicChatMedia } from './backend/chat-media.ts';
import { digest } from './session-state.ts';
import type { IssueVersion } from '../shared/extensions/project-communications/issues.ts';

type ProjectConnection={revision:number;config:ServiceConnection;materialsRevision?:number;skillRevision?:number;requirementsScope?:string};
type Settings={version:number;enabled:Record<string,boolean>;connections?:Record<string,ProjectConnection>;[key:string]:unknown};
type OwnedConnection={connection:CommunicationsConnection;revision:number;ready:Promise<unknown>};
const archiveApiConfig = ({ publicUrl, ...config }: ServiceConnection) => config;
// Watching a group and changing a browser URL never change the account used by skills.
function skillRevision(settings: ProjectConnection) { return settings.skillRevision ?? settings.revision; }
function skillAuthority(settings: ServiceConnection) {
  return [settings.endpoint, settings.projectId, settings.libraryId || 'default'];
}
/** A UI connector only. It never starts, owns or stops the independent service. */
export class WorkbenchExtensions {
  readonly registry=builtinExtensionRegistry();
  private clients=new Map<string,OwnedConnection>();private closed=false;
  private archives=new Map<string,OwnedConnection>();
  private key(route:ProjectRoute,id:string){return route.configPath+'\0'+id;}
  private settingsPath(route:ProjectRoute){return join(route.stateRoot,'extensions','enabled.json');}
  private settings(route:ProjectRoute):Settings {const path=this.settingsPath(route);if(!existsSync(path))return {version:1,enabled:{}};const raw=JSON.parse(readFileSync(path,'utf8'));if(raw.version!==1||!raw.enabled||typeof raw.enabled!=='object')throw Error('extension_settings_invalid');return raw;}
  private write(route:ProjectRoute,value:Settings){const path=this.settingsPath(route);mkdirSync(dirname(path),{recursive:true,mode:0o700});const temp=path+'.'+randomUUID();writeFileSync(temp,JSON.stringify(value),{mode:0o600});renameSync(temp,path);}
  private credentialFile(route:ProjectRoute){const home=process.env.PASEO_HOME?.replace(/^~(?=\/|$)/,homedir())||join(homedir(),'.paseo');return join(home,'secrets','workspace-workbench',createHash('sha256').update(route.configPath).digest('hex'),'communications-service-token');}
  private token(route:ProjectRoute,config:ServiceConnection){const file=this.credentialFile(route);if(!existsSync(file))return localServiceToken(config);const stat=lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||(stat.mode&0o077)!==0)throw Error('service_token_storage_invalid');return readFileSync(file,'utf8').trim()||localServiceToken(config);}
  private connectionSettings(route:ProjectRoute,id:string):ProjectConnection{return this.settings(route).connections?.[id]||{revision:1,config:defaultServiceConnection(route.configPath)};}
  restore(){/* Collection is owned by the service; visible status requests reconnect. */}
  async connection(projectConfig:string,id:string,action:'read'|'configure'|'check',input?:{revision?:number;connection?:ServiceConnection;token?:string}):Promise<ServiceConnectionStatus>{
    this.registry.get(id);const route=resolveProject({projectConfig});
    if(action==='configure'){
      const old=this.settings(route),current=this.connectionSettings(route,id);if(input?.revision!==current.revision)throw Error('settings_revision_conflict');
      const config=serviceConnectionSchema.parse(input?.connection),file=this.credentialFile(route);
      if(input?.token!==undefined||current.config.endpoint!==config.endpoint){mkdirSync(dirname(file),{recursive:true,mode:0o700});const temporary=file+'.'+randomUUID();writeFileSync(temporary,input?.token||'',{mode:0o600});renameSync(temporary,file);}
      const revision = current.revision + 1;
      // A browser-only address change keeps prepared materials and delivery receipts in scope.
      const browserOnly = input?.token === undefined && current.config.publicUrl !== config.publicUrl &&
        isDeepStrictEqual(archiveApiConfig(current.config), archiveApiConfig(config));
      const next: ProjectConnection = { revision, config };
      if (input?.token === undefined && isDeepStrictEqual(skillAuthority(current.config), skillAuthority(config))) {
        next.skillRevision = skillRevision(current);
        next.requirementsScope=current.requirementsScope||createHash('sha256').update(JSON.stringify([
          route.configPath,current.materialsRevision??current.revision,archiveApiConfig(current.config),
        ])).digest('hex');
      } else {
        const key = this.key(route,id) + '\0skills';
        this.archives.get(key)?.connection.close();
        this.archives.delete(key);
      }
      if (browserOnly) next.materialsRevision = current.materialsRevision ?? current.revision;
      this.write(route,{...old,connections:{...old.connections,[id]:next}});this.clients.get(this.key(route,id))?.connection.close();this.clients.delete(this.key(route,id));this.archives.get(this.key(route,id))?.connection.close();this.archives.delete(this.key(route,id));
    }
    const current=this.connectionSettings(route,id),file=this.credentialFile(route),hasStored=existsSync(file)&&Boolean(readFileSync(file,'utf8').trim());
    const result:ServiceConnectionStatus={revision:current.revision,skillRevision:skillRevision(current),connection:current.config,hasToken:Boolean(this.token(route,current.config)),localToken:!hasStored&&Boolean(localServiceToken(current.config))};
    if(action==='check'){const client=new CommunicationsConnection(current.config,()=>this.token(route,current.config));try{const health=await client.check();result.connected=true;result.serviceVersion=health.version;result.detail='AI 助手已连接';}catch(error){result.connected=false;result.detail=error instanceof Error?error.message:'service_connection_failed';}finally{client.close();}}
    return result;
  }
  private async client(route:ProjectRoute,id:string){
    if(this.closed)throw Error('extension_host_unloaded');if(!this.settings(route).enabled[id])throw Error('extension_disabled');
    const settings=this.connectionSettings(route,id),key=this.key(route,id);let owned=this.clients.get(key);
    if(!owned||owned.revision!==settings.revision){owned?.connection.close();const connection=new CommunicationsConnection(settings.config,()=>this.token(route,settings.config));owned={connection,revision:settings.revision,ready:connection.register(route.displayName)};this.clients.set(key,owned);
      const captured=owned;void owned.ready.catch(()=>{if(this.clients.get(key)===captured)this.clients.delete(key);connection.close();});}
    await owned.ready;return owned.connection;
  }
  async state(projectConfig:string,id:string):Promise<ExtensionState>{
    const route=resolveProject({projectConfig}),manifest=this.registry.get(id),enabled=Boolean(this.settings(route).enabled[id]);if(!enabled)return {manifest,enabled:false,state:'disabled',unread:0};
    try{await this.archiveClient(route,id);return {manifest,enabled:true,state:'ready',unread:0};}
    catch(error){return {manifest,enabled:true,state:'failed',unread:0,error:error instanceof Error?error.message:'service_unavailable'};}
  }
  async setEnabled(projectConfig:string,id:string,enabled:boolean){const route=resolveProject({projectConfig});this.registry.get(id);const old=this.settings(route);this.write(route,{...old,enabled:{...old.enabled,[id]:enabled}});if(!enabled){this.clients.get(this.key(route,id))?.connection.close();this.clients.delete(this.key(route,id));this.archives.get(this.key(route,id))?.connection.close();this.archives.delete(this.key(route,id));}return this.state(projectConfig,id);}
  private async archiveClient(route:ProjectRoute,id:string,skills=false){
    if(this.closed)throw Error('extension_host_unloaded');
    const settings=this.connectionSettings(route,id),key=this.key(route,id)+(skills?'\0skills':'');
    const revision=skills?skillRevision(settings):settings.revision;let owned=this.archives.get(key);
    if(!owned||owned.revision!==revision){owned?.connection.close();const connection=new CommunicationsConnection(settings.config,()=>this.token(route,settings.config));owned={connection,revision,ready:connection.check()};this.archives.set(key,owned);
      const captured=owned;void owned.ready.catch(()=>{if(this.archives.get(key)===captured)this.archives.delete(key);connection.close();});}
    await owned.ready;return owned.connection;
  }
  async topics(projectConfig:string,id:string,revision:number,request:TopicAction,context?:AgentContext,allowStatusWait=false):Promise<unknown>{
    this.registry.get(id);const route=resolveProject({projectConfig}),settings=this.connectionSettings(route,id);
    if(settings.revision!==revision)throw Error('project_connection_changed');
    if(request.action!=='directory'&&!this.settings(route).enabled[id])throw Error('extension_disabled');
    if(request.action==='preferences')return topicSessionPreferences(route,request.value);
    const connection=await this.archiveClient(route,id);
    const materialScope = [route.configPath, settings.materialsRevision ?? settings.revision, archiveApiConfig(settings.config)];
    const scope=createHash('sha256').update(JSON.stringify(materialScope)).digest('hex');
    const archive=new ArchiveTopics(connection,new TopicMaterialSnapshots(route.stateRoot,scope)), issues=new ArchiveIssues(connection);
    const requirements=new ArchiveRequirements(connection,route.stateRoot,settings.requirementsScope||scope,route.configPath);
    const materials=new TopicMaterials(route.stateRoot,scope,requirements);
    const currentRequirements=()=>{if(this.closed||this.connectionSettings(route,id).revision!==revision||!this.settings(route).enabled[id])throw Error('project_connection_changed');};
    const updates=new RequirementUpdates(requirements,currentRequirements);
    const statusRequest = (work: () => Promise<unknown>) => allowStatusWait ? waitForStatus(connection, work) : work();
    const targets=()=>topicTargets(route,context);
    switch(request.action){
      case 'directory':return archive.directory(request.libraryId);
      case 'list':return archive.list(request);
      case 'read':return archive.read(request.topicId);
      case 'messages':return archive.messages(request.topicId,request.offset);
      case 'context':return archive.context(request.topicId,request.messageId);
      case 'group.messages':return archive.groupMessages(request.group,request.query,request.cursor);
      case 'group.context':return archive.groupContext(request.group,request.messageId);
      case 'asset':return archive.asset(request.topicId,request.messageId,request.assetId,request.contextOf,request.part||request.view,request.materialId);
      case 'requirements.access':case 'requirements.noticeGroups':
      case 'requirements.accounts':case 'requirements.discover':case 'requirements.provision':case 'requirements.publish':
      case 'resources.pending':
        return new ProjectResources(requirements,currentRequirements).run(request);
      case 'requirements.noticeOptions':case 'requirements.previewNotice':case 'requirements.notify':
      case 'issues.transitions':case 'issues.transition':case 'resources.receipt':case 'requirements.save':
        return statusRequest(() => new ProjectResources(requirements,currentRequirements).run(request));
      case 'resources.wait':return waitForStatus(connection,request.ticket);
      case 'requirements.operations':return updates.pending();
      case 'requirements.sources':return requirements.sourceOptions();
      case 'requirements.bind':if(updates.pending().length)throw Error('capability_receipt_pending');return requirements.bind(request.source,request.revision);
      case 'requirements.list':return statusRequest(() => requirements.list(request));
      case 'requirements.read':return statusRequest(() => request.contexts && request.tableMaterialId
        ? requirements.withContexts(request, request.tableMaterialId)
        : requirements.read(request,request.contexts));
      case 'requirements.capture':return requirements.capture(request);
      case 'requirements.asset':return statusRequest(() => requirements.asset(request,request.assetId,request.part));
      case 'requirements.history':{
        const source=await requirements.assertReadable(request);
        const history=materials.history(request,request.cursor,requirements.aliases(source));
        await requirements.historyContexts(request,source,history.items.map(item=>item.selected.requirement));
        currentRequirements();
        return history;
      }
      case 'requirements.update':return statusRequest(() => updates.update(request.records,request.status,request.requestId));
      case 'requirements.operation':return statusRequest(() => updates.reconcile(request.requestId));
      case 'issues.status':return issues.status();
      case 'issues.list':return issues.list(request);
      case 'issues.read':return issues.read(request.issueId,request.version);
      case 'issues.asset':return issues.asset(request.issueId,request.version,request.attachmentId,request.part);
      case 'group.configure':throw Error('请在 Communications 管理群设置，原权限未变更。');
      case 'targets':return targets();
      case 'models':{
        if(!context)throw Error('extension_host_delivery_unavailable');
        return topicModels(route,context);
      }
      case 'preview':{
        const options={note:request.note,content:request.content,issueSelections:request.issueSelections,requirementSelections:request.requirementSelections};
        if(request.newSession){
          if(request.targetId||request.workspaceId)throw Error('topic_target_conflict');
          if(!context)throw Error('extension_host_delivery_unavailable');
          await assertTopicModel(route,context,request.newSession);
          return withProject({projectConfig},()=>materials.preview(archive,'','',request.selections,undefined,{...options,newSession:request.newSession}));
        }
        const candidates=request.targetId?.startsWith('session:') ? await targets() : await topicTargets(route);
        const target=candidates.find(item=>request.targetId ? item.id===request.targetId : item.kind==='workspace'&&item.workspaceId===request.workspaceId);
        if(!target)throw Error('topic_target_unavailable');
        return withProject({projectConfig},()=>materials.preview(archive,target.workspaceId,target.agentId,request.selections,target,options));
      }
      case 'send':case 'receipt':{
        if(!context)throw Error('extension_host_delivery_unavailable');
        const preview=materials.read(request.id);
        const display = async (operation: Promise<unknown>) => {
          const result = await operation as TopicMaterialPreview;
          if (result.state === 'accepted') {
            const saved = materials.read(result.id);
            try { await appendTopicImages(route, context, saved.targetAgentId || saved.agentId, saved); }
            catch { throw Error('topic_media_display_unavailable'); }
          }
          return result;
        };
        const current=()=>{if(this.closed||this.connectionSettings(route,id).revision!==revision||!this.settings(route).enabled[id])throw Error('project_connection_changed');};
        const checkIssues=async (refs:IssueVersion[])=>{
          // Recheck access, not freshness: the dispatch uses frozen materials.
          for(let offset=0;offset<refs.length;offset+=4) await Promise.all(refs.slice(offset,offset+4).map(ref=>issues.assertReadable(ref.issueId)));
          current();
        };
        const checkRequirements=async (refs:RequirementRef[])=>{
          await requirements.assertMany(refs);
          current();
        };
        if(preview.newSession){
          if(request.action==='send'&&preview.state==='preview')await assertTopicModel(route,context,preview.newSession);
          current();
          if(request.action==='receipt'&&preview.state==='accepted'&&preview.session) await assertTopicSession(route,context,preview.session);
          return display(request.action==='receipt'
            ? materials.receipt(request.id,preview.agentId,value=>newTopicSessionReceipt(route,context,value))
            : materials.send(request.id,preview.agentId,value=>createTopicSession(route,context,{...value,newSession:preview.newSession!},current,(session,messageId)=>{
              materials.recordSession(value.id,session,messageId);
              Object.assign(value,{session,messageId,targetAgentId:session.agentId,workspaceId:session.hostWorkspaceId});
            }),checkIssues,checkRequirements));
        }
        if(preview.session){
          await assertTopicSession(route,context,preview.session);
          current();
          return display(request.action==='receipt'
            ? materials.receipt(request.id,preview.session.agentId,value=>topicSessionReceipt(route,context,preview.session!,value.id))
            : materials.send(request.id,preview.session.agentId,value=>deliverTopicSession(route,context,preview.session!,value,current),checkIssues,checkRequirements));
        }
        const target=(await topicTargets(route)).find(item=>item.workspaceId===preview.workspaceId);
        if(!target)throw Error('topic_target_unavailable');
        if(request.action==='receipt')return display(materials.receipt(request.id,target.agentId,value=>withProject({projectConfig},()=>legacyMaterialReceipt({workspaceId:value.workspaceId,requestId:'archive-topic:'+value.id},context)) as Promise<{delivery:string;messageId?:string}>));
        const host=createExtensionHost(route,context,current);
        if(this.closed||this.connectionSettings(route,id).revision!==revision||!this.settings(route).enabled[id])throw Error('project_connection_changed');
        return display(materials.send(request.id,target.agentId,async value=>{
          await reserveTopicChatMedia(target.agentId, digest({agentId:target.agentId,requestId:'archive-topic:'+value.id})); current();
          return host.deliver({workspaceId:value.workspaceId,requestId:'archive-topic:'+value.id,text:value.dispatchText||value.text||'请查看图片。',attachments:value.references});
        },checkIssues,checkRequirements));
      }
    }
  }
  async request(projectConfig:string,id:string,request:CommunicationsAction,context?:AgentContext):Promise<any>{
    const route=resolveProject({projectConfig});this.registry.get(id);const client=await this.client(route,id);
    if(request.action==='delivery.targets')return withProject({projectConfig},()=>allAgentBindings().map(item=>({workspaceId:item.workspaceId,agentId:item.agentId})));
    if(request.action==='delivery.send'||request.action==='delivery.status'){
      if(!context)throw Error('extension_host_delivery_unavailable');const status=await client.action({action:'delivery.status',id:request.id}) as Delivery;
      if(request.action==='delivery.status'&&['uncertain','sending'].includes(status.state)){
        const receipt:any=await withProject({projectConfig},()=>legacyMaterialReceipt({workspaceId:status.workspaceId,requestId:'communications:'+status.id},context));
        return receipt.delivery==='accepted'?client.delivery(status.id,'finish',receipt):status;
      }
      if(request.action==='delivery.status')return status;
      const claim=await client.delivery(request.id,'claim');if(!claim.claimed)return claim.delivery;
      try{
        const revision=this.connectionSettings(route,id).revision;
        const host=createExtensionHost(route,context,()=>{if(this.closed||this.connectionSettings(route,id).revision!==revision||!this.settings(route).enabled[id])throw Error('project_connection_changed');});
        const references=await host.registerMaterials(claim.attachments.map((item:{id:string;title:string;mimeType:string;base64:string})=>({...item,id:item.id+'-'+createHash('sha256').update(item.base64).digest('hex').slice(0,16),bytes:Buffer.from(item.base64,'base64')})));
        const receipt=await host.deliver({workspaceId:claim.delivery.workspaceId,requestId:'communications:'+request.id,text:claim.delivery.text,attachments:references});
        return client.delivery(request.id,'finish',receipt);
      }catch{return client.delivery(request.id,'finish',{delivery:'uncertain'});}
    }
    return client.action(request);
  }
  async outbound(projectConfig:string,revision:number|undefined,request:OutboundRequest,readNative?:(entry:NativeOutboundEntry,offset:number)=>Promise<{data:string;sha256:string;size:number;offset:number}>):Promise<unknown>{
    const route=resolveProject({projectConfig}),id='project-communications',settings=this.connectionSettings(route,id);
    if(revision!==undefined&&revision!==settings.revision)throw Error('project_connection_changed');
    const current=()=>{
      if(this.closed||this.connectionSettings(route,id).revision!==settings.revision)throw Error('project_connection_changed');
      if(request.action!=='sources'&&!this.settings(route).enabled[id])throw Error('请先在设置中启用档案话题扩展');
    };
    current();
    const connection=await this.archiveClient(route,id);
    const scope=JSON.stringify([route.configPath,settings.revision,archiveApiConfig(settings.config)]);
    const outbound=new ArchiveOutbound(connection,route.stateRoot,scope,async(entry,offset)=>{
      current();
      if(entry.source==='native'){
        if(!readNative)throw Error('native_file_unavailable');
        const result=await readNative(entry,offset);current();return result;
      }
      const result=await withProject({projectConfig},()=>queryObserver({method:'files.request',params:{action:'outbound-read',...entry,offset}}));
      if(!result.ok)throw Error(result.error?.message||'outbound_file_unavailable');
      return result.result as {data:string;sha256:string;size:number;offset:number};
    },current);
    return outbound.request(request);
  }
  async skillConnection(projectConfig:string,revision?:number){
    const route=resolveProject({projectConfig}),id='project-communications';
    const at=skillRevision(this.connectionSettings(route,id));
    const current=()=>{
      if(this.closed||skillRevision(this.connectionSettings(route,id))!==at)throw Error('project_connection_changed');
    };
    if(revision!==undefined&&revision!==at)throw Error('project_connection_changed');
    const connection=await this.archiveClient(route,id,true);
    current();
    return {connection,revision:at,current};
  }
  async close(){this.closed=true;for(const owned of [...this.clients.values(),...this.archives.values()])owned.connection.close();this.clients.clear();this.archives.clear();}
}
