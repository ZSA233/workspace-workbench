import type { CommunicationsConnection, ServiceRequestOptions } from '../communications-connection.ts';
import type { SkillAccessDraft, SkillConfiguration } from '../../shared/workspace-skills.ts';
import { SkillMaterials } from './materials.ts';
import { hash } from './installations.ts';
import { DingTalkWrites } from './dingtalk-writes.ts';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, readdirSync } from '../io/fs.ts';
import { join } from 'node:path';
export const DINGTALK_READ_TIMEOUT_MS=75000;
const readOperations=new Set(['documents.inspect','documents.fetch','documents.elements','documents.access_info','sheets.list','sheets.read_range','tables.list','tables.describe','records.list','records.read','folders.list']);
const originalAccessFailures=new Map([
  ['document_permission_denied',{state:'permission_required',nextAction:'inspect_access'}],
  ['document_app_permission_required',{state:'app_permission_required',nextAction:'configure_app_permissions'}],
  ['document_login_required',{state:'login_required',nextAction:'authorize_source'}],
]);
export function resourceURL(value:unknown){if(typeof value!=='string'||value.length>4096)throw Error('dingtalk_url_invalid');const url=new URL(value);if(url.protocol!=='https:'||url.hostname!=='alidocs.dingtalk.com'||!/^\/i\/nodes\/[a-zA-Z0-9_-]{1,128}\/?$/.test(url.pathname)||url.username||url.password)throw Error('dingtalk_url_unsupported');return url.origin+url.pathname.replace(/\/$/,'');}
export function accessDrafts(stateRoot:string,scope:string):SkillAccessDraft[]{const root=join(stateRoot,'workspace-skills','requests',hash(scope));return existsSync(root)?readdirSync(root).filter(file=>/^[a-f0-9]{64}\.json$/.test(file)).slice(0,200).map(file=>JSON.parse(readFileSync(join(root,file),'utf8')) as SkillAccessDraft):[];}
export function saveAccessDraft(stateRoot:string,draft:SkillAccessDraft){const root=join(stateRoot,'workspace-skills','requests',hash(draft.scope));mkdirSync(root,{recursive:true,mode:0o700});const file=join(root,draft.id+'.json'),temp=file+'.tmp';writeFileSync(temp,JSON.stringify(draft),{mode:0o600});renameSync(temp,file);}
const string=(value:unknown,max=2048)=>{if(typeof value!=='string'||!value.trim()||value.length>max)throw Error('skill_input_invalid');return value;};
export class DingTalkResources {
  readonly connection:CommunicationsConnection;readonly config:SkillConfiguration;readonly materials:SkillMaterials;readonly root:string;readonly scope:string;readonly agentId:string;readonly current:()=>void;readonly beforeSubmit:()=>Promise<void>;readonly readSignal?:AbortSignal;readonly stateRoot:string;readonly cwd?:string;readonly writeArea?:string;
  constructor(connection:CommunicationsConnection,config:SkillConfiguration,stateRoot:string,scope:string,agentId:string,current:()=>void,beforeSubmit:()=>Promise<void>=async()=>{},readSignal?:AbortSignal,cwd?:string,writeArea?:string){this.writeArea=writeArea;this.connection=connection;this.config=config;this.scope=scope;this.agentId=agentId;this.current=current;this.beforeSubmit=beforeSubmit;this.readSignal=readSignal;this.stateRoot=stateRoot;this.cwd=cwd;this.materials=new SkillMaterials(stateRoot,scope);this.root=join(stateRoot,'workspace-skills','requests',hash(scope));}
  path(suffix:string){return 'libraries/'+encodeURIComponent(this.connection.config.libraryId||'default')+'/sources/'+encodeURIComponent(this.config.sourceId)+'/dingtalk/'+suffix;}
  async capabilities(){this.current();const result=await this.connection.archive<any>(this.path('capabilities'));this.current();if(result.sourceId!==this.config.sourceId||result.sourceAccountId!==this.config.sourceAccountId)throw Error('skill_source_account_changed');return result;}
  async read(url:string,operation:string,input:unknown={},options?:ServiceRequestOptions){
    if(!readOperations.has(operation))throw Error('skill_read_operation_denied');
    this.current();const result=await this.connection.archive<any>(this.path('read'),'POST',{url,sourceAccountId:this.config.sourceAccountId,operation,input},options);this.current();
    if(result.sourceAccountId!==this.config.sourceAccountId||result.sourceId!==this.config.sourceId)throw Error('skill_read_scope_changed');
    if(typeof result.state!=='string')throw Error('skill_service_contract_invalid');return result;
  }
  saveDraft(draft:SkillAccessDraft){mkdirSync(this.root,{recursive:true,mode:0o700});const file=join(this.root,draft.id+'.json'),temp=file+'.tmp';writeFileSync(temp,JSON.stringify(draft),{mode:0o600});renameSync(temp,file);}
  draft(requestId:string){const file=join(this.root,hash(requestId)+'.json');if(!existsSync(file))throw Error('skill_access_request_missing');const value=JSON.parse(readFileSync(file,'utf8')) as SkillAccessDraft;if(value.scope!==this.scope||value.agentId!==this.agentId||value.requestId!==requestId||value.id!==hash(requestId)||value.sourceAccountId!==this.config.sourceAccountId)throw Error('skill_access_scope_changed');return value;}
  drafts(){return existsSync(this.root)?readdirSync(this.root).filter(file=>/^[a-f0-9]{64}\.json$/.test(file)).slice(0,200).map(file=>JSON.parse(readFileSync(join(this.root,file),'utf8')) as SkillAccessDraft):[];}
  private assertReceipt(draft:SkillAccessDraft,receipt:any){
    const request=receipt?.request;
    if(!['id','libraryId','operation','sourceId','sourceAccountId','requestId','url'].every(key=>typeof receipt?.[key]==='string'&&receipt[key])||!request||typeof request.role!=='string'||typeof request.reason!=='string'||typeof request.notifyMode!=='string'||!Array.isArray(request.approverIds)||!request.approverIds.every((id:unknown)=>typeof id==='string'))throw Error('skill_receipt_service_upgrade_required');
    if(receipt.libraryId!==(this.connection.config.libraryId||'default')||receipt.operation!=='documents.request_access'||receipt.sourceId!==this.config.sourceId||receipt.sourceAccountId!==draft.sourceAccountId||receipt.requestId!==draft.requestId||resourceURL(receipt.url)!==draft.url||draft.operationId&&receipt.id!==draft.operationId)throw Error('skill_receipt_scope_changed');
    if(request.role!==draft.role||request.reason!==draft.reason||request.notifyMode!==(draft.notifyMode||'')||JSON.stringify(request.approverIds)!==JSON.stringify(draft.approverIds))throw Error('skill_receipt_request_changed');
  }
  async request(action:string,input:Record<string,unknown>):Promise<unknown>{
    this.current();
    if(['write','upload','write.receipt'].includes(action))return new DingTalkWrites(this).request(action,input,resourceURL);
    if(action==='access.receipt'){
      // Receipts belong to the original request, not the source's current login/account.
      const draft=this.draft(string(input.requestId));
      let receipt:any;
      if(draft.operationId){
        receipt=await this.connection.archive<any>('libraries/'+encodeURIComponent(this.connection.config.libraryId||'default')+'/capability-operations/'+encodeURIComponent(draft.operationId));
      }else{
        if(!['unknown','sending'].includes(draft.state))return {...draft,nextAction:'review_in_settings'};
        draft.state='unknown';this.saveDraft(draft);
        try{receipt=await this.connection.archive<any>(this.path('access-requests')+'?'+new URLSearchParams({requestId:draft.requestId}));}
        catch{this.current();return {...draft,nextAction:'retry_receipt_query_do_not_resubmit'};}
      }
      this.current();this.assertReceipt(draft,receipt);
      draft.operationId=receipt.id;draft.receipt=receipt;
      draft.state=['submitted','not_submitted'].includes(receipt.submissionState)?'received':'unknown';
      this.saveDraft(draft);return draft;
    }
    const capabilities=await this.capabilities();
    if(action==='material')return this.materials.read(input.materialId,input.offset,input.length);
    if(action==='capabilities')return {...capabilities,defaultFolderUrl:this.config.defaultFolderUrl,allowWrites:this.config.allowWrites===true,writeOperations:this.config.allowWrites ? capabilities.writeOperations : []};
    if(!capabilities.available)throw Error('skill_source_unavailable_authorize_source');
    if(action==='read'){
      const operation=string(input.operation);if(!capabilities.operations?.some((item:any)=>item.operation===operation&&item.readOnly===true))throw Error('skill_operation_unavailable');
      const target=operation==='folders.list'&&input.url===undefined?this.config.defaultFolderUrl:input.url;
      if (operation==='folders.list' && !target) throw Error('skill_default_folder_required');
      const url=resourceURL(target);
      const params=input.input as Record<string,unknown>||{};
      const {limit,cursor,workspaceId}=params;
      const result=await this.read(url,operation,operation==='folders.list'?{limit,cursor,workspaceId}:params,{timeoutMs:DINGTALK_READ_TIMEOUT_MS,signal:this.readSignal});
      const material=this.materials.save(Buffer.from(JSON.stringify(result)),{url,originalUrl:target,sourceId:this.config.sourceId,sourceAccountId:this.config.sourceAccountId,operation,nodeId:result.nodeId,version:result.version,updateTime:result.updateTime},'application/json');
      return {state:result.state,readable:result.readable===true,textAvailable:result.textAvailable,nextAction:result.nextAction,diagnostic:result.diagnostic,nodeId:result.nodeId,name:result.name,extension:result.extension,contentType:result.contentType,updateTime:result.updateTime,nodeType:result.nodeType,type:result.type,format:result.format,downloadAvailable:result.downloadAvailable,...material,
        // Access choices are small and actionable. Full resource content stays in frozen material.
        ...(operation==='documents.access_info'?{availableRoles:result.availableRoles,approvers:result.approvers,requestable:result.requestable}:{}),summary:result.readable===true&&typeof result.content==='string'?result.content.slice(0,1200):undefined};
    }
    if(action==='original'){
      const url=resourceURL(input.url),query=new URLSearchParams({url,sourceAccountId:this.config.sourceAccountId});
      try {
        const file=await this.connection.bytes('/v2/archive/'+this.path('original?'+query),'GET',undefined,20*1024*1024,{timeoutMs:DINGTALK_READ_TIMEOUT_MS,signal:this.readSignal,archiveBinary:true});
        this.current();
        return {state:'file_available',textAvailable:false,...this.materials.save(file.bytes,{url,originalUrl:input.url,sourceId:this.config.sourceId,sourceAccountId:this.config.sourceAccountId,operation:'original'},file.mimeType)};
      }catch(error){
        this.current();
        const code=error instanceof Error?error.message:'';
        const failure=originalAccessFailures.get(code);
        if(!failure)throw error;
        return {...failure,url,readable:false,downloadAvailable:false,diagnostic:{code}};
      }
    }
    if(action==='access.prepare'){
      if(this.config.accessPolicy==='deny')throw Error('skill_access_requests_disabled');
      const url=resourceURL(input.url),requestId=string(input.requestId,512),role=string(input.role,128),reason=string(input.reason,800);
      if(Array.from(reason).length>200)throw Error('skill_access_reason_too_long');
      if(!Array.isArray(input.approverIds)||input.approverIds.length<1||input.approverIds.length>20||new Set(input.approverIds).size!==input.approverIds.length)throw Error('skill_approvers_required');
      const approverIds=input.approverIds.map(item=>string(item,256)),notifyMode=input.notifyMode===undefined?undefined:string(input.notifyMode,64);
      if(notifyMode&&!['DEFAULT','MSG_ACCOUNT','SINGLE_CHAT'].includes(notifyMode))throw Error('skill_notify_mode_invalid');
      const existing=existsSync(join(this.root,hash(requestId)+'.json'))?this.draft(requestId):null;
      const details={url,requestId,role,approverIds,reason,...(notifyMode?{notifyMode}:{})};
      if(existing){for(const [key,value]of Object.entries(details))if(JSON.stringify((existing as any)[key])!==JSON.stringify(value))throw Error('skill_access_request_conflict');return existing;}
      if(this.drafts().some(draft=>draft.url===url&&draft.requestId!==requestId&&(['pending','approved','sending','unknown'].includes(draft.state)||draft.state==='received'&&draft.receipt?.submissionState!=='not_submitted')))throw Error('skill_access_receipt_pending_do_not_resubmit');
      const info=await this.read(url,'documents.access_info');
      if(!info.requestable||!info.availableRoles?.some((r:any)=>r.roleId===role)||!approverIds.every(id=>info.approvers?.some((a:any)=>a.userId===id&&a.canNotify===true)))throw Error('skill_platform_access_choices_invalid');
      // Platform labels are display-only; approval and submission retain the exact original IDs.
      const platformName=(item:any)=>[item?.name,item?.userName,item?.displayName,item?.roleName].find(value=>typeof value==='string'&&value.trim())?.trim().slice(0,256);
      const approverNames=Object.fromEntries(approverIds.flatMap(id=>{const name=platformName(info.approvers.find((item:any)=>item.userId===id));return name?[[id,name]]:[];}));
      const roleName=platformName(info.availableRoles.find((item:any)=>item.roleId===role));
      const draft:SkillAccessDraft={...details,...(roleName?{roleName}:{}),...(Object.keys(approverNames).length?{approverNames}:{}),id:hash(requestId),agentId:this.agentId,sourceAccountId:this.config.sourceAccountId,state:'pending',createdAt:Date.now(),scope:this.scope};
      this.current();this.saveDraft(draft);return {...draft,nextAction:'ask_user_in_workspace_settings'};
    }
    if(action==='access.submit'){
      if(this.config.accessPolicy==='deny')throw Error('skill_access_requests_disabled');
      const draft=this.draft(string(input.requestId));
      if(['sending','unknown','received'].includes(draft.state))return {...draft,nextAction:'query_receipt_do_not_resubmit'};
      if(draft.state!=='approved')throw Error('skill_user_approval_required');
      const info=await this.read(draft.url,'documents.access_info');
      if(!info.requestable||!info.availableRoles?.some((r:any)=>r.roleId===draft.role)||!draft.approverIds.every(id=>info.approvers?.some((a:any)=>a.userId===id&&a.canNotify===true)))throw Error('skill_platform_access_choices_changed');
      await this.beforeSubmit();this.current();const latest=this.draft(draft.requestId);if(latest.state!=='approved')return {...latest,nextAction:'query_receipt_do_not_resubmit'};
      // Persist uncertainty before crossing the external mutation boundary. No automatic resend after crash/lost response.
      draft.state='sending';this.saveDraft(draft);let receiptDiagnostic:string|undefined;
      try{const receipt=await this.connection.archive<any>(this.path('access-requests'),'POST',{url:draft.url,sourceAccountId:this.config.sourceAccountId,requestId:draft.requestId,role:draft.role,approverIds:draft.approverIds,reason:draft.reason,...(draft.notifyMode?{notifyMode:draft.notifyMode}:{})});this.assertReceipt(draft,receipt);draft.receipt=receipt;draft.operationId=typeof receipt.id==='string'?receipt.id:undefined;draft.state='received';}
      catch(error){draft.state='unknown';if(error instanceof Error&&error.message.startsWith('skill_receipt_'))receiptDiagnostic=error.message;}
      this.saveDraft(draft);return {...draft,...(receiptDiagnostic?{receiptDiagnostic}:{}),nextAction:draft.state==='unknown'?'query_receipt_do_not_resubmit':'query_receipt_then_reread'};
    }
    throw Error('skill_action_unavailable');
  }
}
