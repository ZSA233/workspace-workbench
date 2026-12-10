import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { SkillInstallations, hash } from '../server/workspace-skills/installations.ts';
import { skillPackage } from '../server/workspace-skills/packages.ts';
import { discoverCodexSkill } from '../server/workspace-skills/discovery.ts';
import { DingTalkResources, resourceURL, saveAccessDraft } from '../server/workspace-skills/dingtalk.ts';
import { CommunicationsConnection } from '../server/communications-connection.ts';
import { WorkspaceSkills, bindWorkspaceSkills, skillBindingKey } from '../server/workspace-skills/service.ts';
import { withProject, resolveProject } from '../server/projects.ts';
import { writeState } from '../server/session-state.ts';

function directories(){const root=realpathSync(mkdtempSync(join(tmpdir(),'wb-skills-'))),a=join(root,'a'),b=join(root,'b');mkdirSync(a);mkdirSync(b);return {root,a,b,store:new SkillInstallations(join(root,'state')),target:{cwd:a,workspaceId:'a',workspaceName:'A',instanceKey:'a-instance'}};}
test('bundled package installs only into A; upgrades and removal preserve user skills and edits',()=>{
 const s=directories();try{
  const bundle=skillPackage('dingtalk-resources');assert.ok(bundle.files['scripts/call.mjs']);
  const row=s.store.install(s.target,bundle.id);assert.equal(s.store.integrity(row),'intact');assert.equal(s.store.read(s.b,bundle.id),null);assert.equal(existsSync(join(s.b,'.agents')),false);
  const user=join(s.a,'.agents','skills','user-skill');mkdirSync(user);writeFileSync(join(user,'SKILL.md'),'user-owned');
  const next={...bundle,version:'2.0.0',files:{...bundle.files,'references/resources.md':Buffer.from('updated')}};
  const update=s.store.install(s.target,bundle.id,row.revision,next);assert.equal(update.version,'2.0.0');assert.equal(s.store.integrity(update),'intact');
  writeFileSync(join(s.store.location(s.a,bundle.id),'SKILL.md'),'user edited skill');
  assert.throws(()=>s.store.install(s.target,bundle.id,update.revision),/skill_user_file_conflict/);
  const disabled=s.store.disable(s.a,bundle.id,update.revision);assert.equal(disabled.enabled,false);assert.deepEqual(disabled.retained,['SKILL.md']);
  assert.equal(readFileSync(join(user,'SKILL.md'),'utf8'),'user-owned');assert.equal(readFileSync(join(s.store.location(s.a,bundle.id),'SKILL.md'),'utf8'),'user edited skill');
  assert.ok(s.store.remove(s.a,bundle.id,disabled.revision)?.retained?.length);
 }finally{rmSync(s.root,{recursive:true,force:true});}
});
test('unowned same-name files and symlink paths are never adopted, replaced or removed',()=>{
 const s=directories();try{
  const root=s.store.location(s.a,'dingtalk-resources');mkdirSync(root,{recursive:true});writeFileSync(join(root,'SKILL.md'),'unowned');
  assert.throws(()=>s.store.install(s.target,'dingtalk-resources'),/user_file_conflict/);assert.equal(s.store.read(s.a,'dingtalk-resources'),null);
  symlinkSync(s.b,join(s.a,'alias'));assert.throws(()=>s.store.install({...s.target,cwd:join(s.a,'alias')},'dingtalk-resources'),/cwd_changed/);
  rmSync(join(s.a,'.agents'),{recursive:true});symlinkSync(s.b,join(s.a,'.agents'));assert.throws(()=>s.store.install(s.target,'dingtalk-resources'),/path_unowned/);assert.equal(existsSync(join(s.b,'skills')),false);
 }finally{rmSync(s.root,{recursive:true,force:true});}
});
test('clean disable revokes then removes only owned files; re-enable and uninstall work',()=>{
 const s=directories();try{const row=s.store.install(s.target,'dingtalk-resources');const directory=s.store.location(s.a,row.packageId);writeFileSync(join(directory,'custom.txt'),'mine');
 const disabled=s.store.disable(s.a,row.packageId,row.revision);assert.equal(existsSync(join(directory,'SKILL.md')),false);assert.equal(s.store.integrity(disabled),'absent');
 const enabled=s.store.install(s.target,row.packageId,disabled.revision);assert.equal(enabled.enabled,true);assert.equal(s.store.remove(s.a,row.packageId,enabled.revision),null);assert.equal(readFileSync(join(directory,'custom.txt'),'utf8'),'mine');
 }finally{rmSync(s.root,{recursive:true,force:true});}
});

test('updating a package removes retired owned files and preserves edited retired references',()=>{
 const s=directories();try{
  const bundle=skillPackage('dingtalk-resources'),row=s.store.install(s.target,bundle.id),root=s.store.location(s.a,bundle.id);
  writeFileSync(join(root,'references/resources.md'),'my reference');
  const next={...bundle,version:'2.0.0',files:{'SKILL.md':bundle.files['SKILL.md']}};
  const updated=s.store.install(s.target,bundle.id,row.revision,next);
  assert.equal(existsSync(join(root,'scripts/call.mjs')),false);assert.equal(readFileSync(join(root,'references/resources.md'),'utf8'),'my reference');
  assert.deepEqual(updated.retained,['references/resources.md']);assert.equal(s.store.integrity(updated),'intact');
  s.store.remove(s.a,bundle.id,updated.revision);assert.equal(readFileSync(join(root,'references/resources.md'),'utf8'),'my reference');
 }finally{rmSync(s.root,{recursive:true,force:true});}
});

test('actual local Codex discovery sees A as repo scope and does not expose skill in B',{timeout:25000},async t=>{
 const s=directories();try{s.store.install(s.target,'dingtalk-resources');const a=await discoverCodexSkill(s.a,'dingtalk-resources');if(a.detail==='codex_cli_unavailable'){t.skip('Codex CLI unavailable');return;}assert.equal(a.state,'discovered',JSON.stringify(a));const b=await discoverCodexSkill(s.b,'dingtalk-resources');assert.equal(b.state,'missing',JSON.stringify(b));}finally{rmSync(s.root,{recursive:true,force:true});}
});

async function service(){
 const state={account:'fixture-account',available:true,business:'readable',submits:0,drop:false,oldApi:false,revision:1,infoCalls:0,readCalls:0,namedApprover:false,lookupAvailable:false,lookupMissing:false,lookupBusinessMissing:false,lookupDrops:false,capabilityCalls:0,lookups:[] as string[],receiptOverride:{} as Record<string,unknown>,persistedReceipt:undefined as Record<string,unknown>|undefined,originalDeniedStatus:undefined as number|undefined};
 const server=createServer(async(req,res)=>{
  assert.equal(req.headers.authorization,'Bearer fixture-token');assert.ok(req.url?.startsWith('/gateway/v2/archive/'));
  let data='';for await(const chunk of req)data+=chunk;const input=data?JSON.parse(data):{};
  const send=(value:unknown)=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({code:0,data:value}));};
  if(state.oldApi){res.statusCode=404;res.end('not deployed');return;}
  const base={sourceId:'fixture-source',sourceAccountId:state.account,nodeId:'fixture-node',url:'https://alidocs.dingtalk.com/i/nodes/fixture-node',observedAt:123};
  if(req.url?.endsWith('/capabilities')){state.capabilityCalls++;send({...base,available:state.available,operations:['documents.inspect','documents.fetch','documents.elements','documents.access_info','sheets.list','sheets.read_range','tables.list','tables.describe','records.list','records.read'].map(operation=>({operation,readOnly:true,inputSchema:{type:'object'}}))});return;}
  if(req.url?.endsWith('/read')){assert.equal(input.sourceAccountId,'fixture-account');state.readCalls++;if(input.operation==='documents.access_info'){state.infoCalls++;send({...base,state:'access_info',requestable:true,availableRoles:[{roleId:'READER'},{roleId:'DOWNLOADER'}],approvers:[{userId:'fixture-owner',...(state.namedApprover?{name:'示例审批人'}:{}),canNotify:true},{userId:'disabled',canNotify:false}]});return;}
   send({...base,state:state.business,readable:state.business==='readable',textAvailable:state.business==='readable',content:'fixture evidence '+ 'x'.repeat(50000),nodeType:'FILE',version:'fixture-version',diagnostic:state.business==='permission_required'?{code:'document_permission_denied'}:undefined,nextAction:state.business==='permission_required'?'inspect_access':undefined});return;}
  if(req.url?.includes('/original?')){
   const query=new URL(req.url,'http://fixture').searchParams;
   assert.equal(query.get('sourceAccountId'),'fixture-account');assert.equal(query.get('url'),base.url);
   if(state.originalDeniedStatus!==undefined){
    res.statusCode=state.originalDeniedStatus;
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify(state.originalDeniedStatus===403
     ?{error:'document_permission_denied'}
     :{code:403,message:'document_permission_denied',error:{id:'communications.status_403'}}));
    return;
   }
   res.setHeader('Content-Type','application/octet-stream');res.end(Buffer.from([0,1,2,3]));return;
  }
  if(req.method==='POST'&&req.url?.endsWith('/access-requests')){state.submits++;state.persistedReceipt={...base,libraryId:'fixture-lib',operation:'documents.request_access',id:'fixture-operation',requestId:input.requestId,request:{role:input.role,approverIds:input.approverIds,reason:input.reason,notifyMode:input.notifyMode||''},submissionState:'submitted',approvalState:'unknown'};if(state.drop){req.socket.destroy();return;}send({...state.persistedReceipt,...state.receiptOverride});return;}
  if(req.method==='GET'&&new URL(req.url!,'http://fixture').pathname.endsWith('/dingtalk/access-requests')){
   const lookup=new URL(req.url!,'http://fixture');assert.equal(lookup.searchParams.get('requestId'),state.persistedReceipt?.requestId);assert.equal(lookup.searchParams.size,1);state.lookups.push(req.url!);
   if(state.lookupBusinessMissing){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({code:404,message:'document_access_request_missing'}));return;}
   if(state.lookupDrops){req.socket.destroy();return;}
   if(!state.lookupAvailable||state.lookupMissing||!state.persistedReceipt){res.statusCode=404;send({error:state.lookupAvailable?'document_access_request_missing':'route_missing'});return;}
   send({...state.persistedReceipt,...state.receiptOverride});return;
  }
  if(req.url?.endsWith('/capability-operations/fixture-operation')){assert.equal(req.method,'GET');state.lookups.push(req.url);send({...state.persistedReceipt,...state.receiptOverride});return;}
  res.statusCode=404;res.end();
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address() as {port:number};
 const s=directories(),connection=new CommunicationsConnection({endpoint:`http://127.0.0.1:${address.port}/gateway`,projectId:'fixture',libraryId:'fixture-lib'},()=> 'fixture-token');
 const config={sourceId:'fixture-source',sourceAccountId:'fixture-account',connectionRevision:1,accessPolicy:'ask' as const};
 const resource=(scope='scope',agentId='agent-a')=>new DingTalkResources(connection,config,s.root,scope,agentId,()=>{if(state.revision!==1)throw Error('project_connection_changed');});
 return {...s,state,connection,config,resource,close:async()=>{connection.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));rmSync(s.root,{recursive:true,force:true});}};
}
const url='https://alidocs.dingtalk.com/i/nodes/fixture-node?track=fixture';
const request={url,requestId:'request-one',role:'READER',approverIds:['fixture-owner'],reason:'核对测试材料'};
test('read-only contract preserves gateway prefix, business gaps, frozen provenance and session/account isolation',async()=>{
 const s=await service();try{
  const r=s.resource();const cap=await r.request('capabilities',{}) as any;assert.equal(cap.operations.length,10);assert.equal(s.state.readCalls,0);
  for(const state of ['permission_required','login_required','app_permission_required','unsupported_type','file_available']){s.state.business=state;const value=await r.request('read',{url,operation:'documents.fetch'}) as any;assert.equal(value.state,state);assert.equal(value.readable,false);assert.ok(value.materialId);}
  s.state.business='readable';const value=await r.request('read',{url,operation:'documents.fetch'}) as any;assert.equal(value.readable,true);assert.equal(value.summary.length,1200);assert.equal(value.source.version,'fixture-version');
  const material=await r.request('material',{materialId:value.materialId,length:24576}) as any;assert.ok(material.next);assert.match(Buffer.from(material.data,'base64').toString(),/fixture evidence/);
  await assert.rejects(s.resource('other-session','agent-b').request('material',{materialId:value.materialId}),/outside_session/);
  const original=await r.request('original',{url}) as any;const bytes=await r.request('material',{materialId:original.materialId}) as any;assert.deepEqual(Buffer.from(bytes.data,'base64'),Buffer.from([0,1,2,3]));
  await assert.rejects(r.request('read',{url,operation:'documents.request_access'}),/operation_unavailable/);assert.equal(s.state.submits,0);
  s.state.account='account-b';await assert.rejects(r.request('read',{url,operation:'documents.fetch'}),/account_changed/);await assert.rejects(r.request('material',{materialId:value.materialId}),/account_changed/);
  s.state.account='fixture-account';s.state.revision++;await assert.rejects(r.request('capabilities',{}),/connection_changed/);
  assert.throws(()=>resourceURL('https://attacker.invalid/i/nodes/fixture'),/unsupported/);
 }finally{await s.close();}
});
test('explicit platform choices and user grant gate submission; submitted never means approved',async()=>{
 const s=await service();try{
  const r=s.resource();await assert.rejects(r.request('access.prepare',{...request,role:'EDITOR'}),/choices_invalid/);await assert.rejects(r.request('access.prepare',{...request,approverIds:['disabled']}),/choices_invalid/);
  s.state.namedApprover=true;const draft=await r.request('access.prepare',request) as any;assert.equal(draft.state,'pending');assert.equal(draft.approverNames['fixture-owner'],'示例审批人');assert.deepEqual(draft.approverIds,['fixture-owner']);assert.equal(s.state.submits,0);assert.equal((await r.request('access.receipt',{requestId:'request-one'}) as any).state,'pending');assert.equal(s.state.lookups.length,0);await assert.rejects(r.request('access.submit',{requestId:'request-one'}),/approval_required/);
  saveAccessDraft(s.root,{...draft,state:'approved'});
  const receipt=await r.request('access.submit',{requestId:'request-one'}) as any;assert.equal(receipt.receipt.submissionState,'submitted');assert.equal(receipt.receipt.approvalState,'unknown');assert.equal(s.state.submits,1);
  await r.request('access.submit',{requestId:'request-one'});assert.equal(s.state.submits,1);await r.request('access.receipt',{requestId:'request-one'});assert.equal(s.state.submits,1);
  await assert.rejects(r.request('access.prepare',{...request,reason:'changed'}),/request_conflict/);
 }finally{await s.close();}
});
test('download denial for a shared link can be reviewed and requested without treating submission as access',async()=>{
 const s=await service();
 try{
  const config={...s.config,defaultFolderUrl:'https://alidocs.dingtalk.com/i/nodes/another-folder'};
  const resource=new DingTalkResources(s.connection,config,s.root,'shared-scope','agent-a',()=>{});
  for(const status of [200,403,500]){
   s.state.originalDeniedStatus=status;
   const denied=await resource.request('original',{url}) as any;
   assert.equal(denied.state,'permission_required');
   assert.equal(denied.nextAction,'inspect_access');
   assert.equal(denied.materialId,undefined);
  }
  const info=await resource.request('read',{url,operation:'documents.access_info'}) as any;
  assert.equal(info.requestable,true);
  assert.ok(info.availableRoles.some((role:any)=>role.roleId==='DOWNLOADER'));
  assert.equal(s.state.submits,0);
  const draft=await resource.request('access.prepare',{...request,role:'DOWNLOADER'}) as any;
  await assert.rejects(resource.request('access.submit',{requestId:draft.requestId}),/approval_required/);
  assert.equal(s.state.submits,0);
  saveAccessDraft(s.root,{...draft,state:'approved'});
  const submitted=await resource.request('access.submit',{requestId:draft.requestId}) as any;
  assert.equal(submitted.receipt.submissionState,'submitted');
  assert.equal(submitted.receipt.approvalState,'unknown');
  assert.equal((await resource.request('original',{url}) as any).state,'permission_required');
  s.state.originalDeniedStatus=undefined;
  const downloaded=await resource.request('original',{url}) as any;
  assert.equal(downloaded.state,'file_available');
  const material=await resource.request('material',{materialId:downloaded.materialId}) as any;
  assert.deepEqual(Buffer.from(material.data,'base64'),Buffer.from([0,1,2,3]));
  assert.equal(s.state.submits,1);
 }finally{await s.close();}
});
test('disconnect and restart retain unknown receipt, block resubmission/new identity, and leave reads usable',async()=>{
 const s=await service();try{
  let r=s.resource();const draft=await r.request('access.prepare',request) as any;assert.equal(draft.approverNames,undefined);saveAccessDraft(s.root,{...draft,state:'approved'});s.state.drop=true;
  const receipt=await r.request('access.submit',{requestId:'request-one'}) as any;assert.equal(receipt.state,'unknown');assert.equal(s.state.submits,1);
  r=s.resource();await r.request('access.submit',{requestId:'request-one'});await assert.rejects(r.request('access.prepare',{...request,requestId:'replacement'}),/receipt_pending/);assert.equal(s.state.submits,1);
  assert.equal((await r.request('access.receipt',{requestId:'request-one'}) as any).state,'unknown');assert.equal((await r.request('read',{url,operation:'documents.fetch'}) as any).readable,true);
  s.state.oldApi=true;await assert.rejects(r.request('capabilities',{}),/service_http_404/);
 }finally{await s.close();}
});
test('lost response recovers by original requestId GET after restart, even when current source account is unavailable',async()=>{
 const s=await service();try{
  let r=s.resource();const input={...request,requestId:'../节点/./申请+one ?#&=%'};
  const draft=await r.request('access.prepare',input) as any;saveAccessDraft(s.root,{...draft,state:'approved'});s.state.drop=true;
  assert.equal((await r.request('access.submit',{requestId:input.requestId}) as any).state,'unknown');
  s.state.lookupAvailable=true;s.state.available=false;s.state.account='different-account';r=s.resource();const capabilitiesBefore=s.state.capabilityCalls;
  const recovered=await r.request('access.receipt',{requestId:input.requestId}) as any;
  assert.equal(recovered.operationId,'fixture-operation');assert.equal(recovered.receipt.submissionState,'submitted');assert.equal(recovered.receipt.approvalState,'unknown');assert.equal(recovered.sourceAccountId,'fixture-account');
  const lookup=new URL(s.state.lookups[0],'http://fixture');assert.equal(lookup.pathname,'/gateway/v2/archive/libraries/fixture-lib/sources/fixture-source/dingtalk/access-requests');assert.equal(lookup.searchParams.get('requestId'),input.requestId);assert.equal(lookup.hash,'');
  assert.equal(s.state.capabilityCalls,capabilitiesBefore);assert.equal(s.state.submits,1);
  r=s.resource();await r.request('access.receipt',{requestId:input.requestId});assert.match(s.state.lookups[1],/\/capability-operations\/fixture-operation$/);assert.equal(s.state.capabilityCalls,capabilitiesBefore);assert.equal(s.state.submits,1);
  await assert.rejects(s.resource('scope','agent-b').request('access.receipt',{requestId:input.requestId}),/scope_changed/);
  await assert.rejects(s.resource('other-scope','agent-b').request('access.receipt',{requestId:input.requestId}),/request_missing/);assert.equal(s.state.lookups.length,2);s.state.receiptOverride={id:'another-operation'};await assert.rejects(r.request('access.receipt',{requestId:input.requestId}),/scope_changed/);assert.equal(r.draft(input.requestId).operationId,'fixture-operation');assert.equal(s.state.submits,1);
 }finally{await s.close();}
});
test('requestId receipt 404, unsupported service and query disconnect preserve unknown and never POST',async()=>{
 const s=await service();try{
  const r=s.resource(),draft=await r.request('access.prepare',request) as any;saveAccessDraft(s.root,{...draft,state:'approved'});s.state.drop=true;await r.request('access.submit',{requestId:request.requestId});
  for(const variant of ['missing','business-missing','unsupported','disconnect','old-service']){
   s.state.lookupAvailable=variant!=='unsupported';s.state.lookupMissing=variant==='missing';s.state.lookupBusinessMissing=variant==='business-missing';s.state.lookupDrops=variant==='disconnect';s.state.oldApi=variant==='old-service';
   const result=await s.resource().request('access.receipt',{requestId:request.requestId}) as any;
   assert.equal(result.state,'unknown',variant);assert.equal(result.operationId,undefined);assert.equal(result.receipt,undefined);assert.equal(result.nextAction,'retry_receipt_query_do_not_resubmit');assert.equal(s.state.submits,1);
   if(variant==='business-missing')await assert.rejects(s.connection.archive('libraries/fixture-lib/sources/fixture-source/dingtalk/access-requests?'+new URLSearchParams({requestId:request.requestId})),/document_access_request_missing/);
  }
  s.state.oldApi=false;s.state.lookupMissing=false;s.state.lookupBusinessMissing=false;s.state.lookupDrops=false;s.state.lookupAvailable=true;s.state.receiptOverride={submissionState:'unknown'};saveAccessDraft(s.root,{...r.draft(request.requestId),state:'sending'});
  const recovered=await s.resource().request('access.receipt',{requestId:request.requestId}) as any;assert.equal(recovered.operationId,'fixture-operation');assert.equal(recovered.state,'unknown');assert.equal(recovered.receipt.approvalState,'unknown');
  await r.request('access.submit',{requestId:request.requestId});assert.equal(s.state.submits,1);
  assert.equal((await r.request('read',{url,operation:'documents.fetch'}) as any).readable,true);
 }finally{await s.close();}
});
test('receipt recovery rejects another library, source, account, URL, operation or request identity without adopting its receipt',async()=>{
 const s=await service();try{
  const r=s.resource(),draft=await r.request('access.prepare',request) as any;saveAccessDraft(s.root,{...draft,state:'approved'});s.state.drop=true;await r.request('access.submit',{requestId:request.requestId});s.state.lookupAvailable=true;
  for(const override of [{libraryId:'another-lib'},{sourceId:'another-source'},{sourceAccountId:'another-account'},{url:'https://alidocs.dingtalk.com/i/nodes/other'},{requestId:'another-request'},{operation:'records.update'}]){
   s.state.receiptOverride=override;await assert.rejects(r.request('access.receipt',{requestId:request.requestId}),/scope_changed/);assert.equal(r.draft(request.requestId).operationId,undefined);assert.equal(r.draft(request.requestId).state,'unknown');assert.equal(s.state.submits,1);
  }
  for(const changed of [{role:'EDITOR'},{approverIds:['different-owner']},{reason:'another application'},{notifyMode:'SINGLE_CHAT'}]){
   s.state.receiptOverride={request:{role:request.role,approverIds:request.approverIds,reason:request.reason,notifyMode:'',...changed}};
   await assert.rejects(r.request('access.receipt',{requestId:request.requestId}),/request_changed/);assert.equal(r.draft(request.requestId).operationId,undefined);assert.equal(s.state.submits,1);
  }
  for(const missing of [{request:undefined},{id:''},{sourceAccountId:undefined},{request:{role:'READER',approverIds:['fixture-owner'],reason:request.reason}}]){s.state.receiptOverride=missing;await assert.rejects(r.request('access.receipt',{requestId:request.requestId}),/service_upgrade_required/);assert.equal(r.draft(request.requestId).state,'unknown');assert.equal(s.state.submits,1);}
 }finally{await s.close();}
});
test('legacy POST and operationId receipts without request fields stay uncertain and require the new service',async()=>{
 const s=await service();try{
  const r=s.resource(),draft=await r.request('access.prepare',request) as any;saveAccessDraft(s.root,{...draft,state:'approved'});s.state.receiptOverride={request:undefined};
  const submitted=await r.request('access.submit',{requestId:request.requestId}) as any;assert.equal(submitted.state,'unknown');assert.equal(submitted.receiptDiagnostic,'skill_receipt_service_upgrade_required');assert.equal(submitted.operationId,undefined);assert.equal(s.state.submits,1);
  s.state.lookupAvailable=true;await assert.rejects(r.request('access.receipt',{requestId:request.requestId}),/service_upgrade_required/);assert.equal(r.draft(request.requestId).state,'unknown');
  saveAccessDraft(s.root,{...r.draft(request.requestId),operationId:'fixture-operation'});
  await assert.rejects(r.request('access.receipt',{requestId:request.requestId}),/service_upgrade_required/);assert.match(s.state.lookups.at(-1)!,/capability-operations/);assert.equal(r.draft(request.requestId).state,'unknown');
  s.state.receiptOverride={request:{role:'EDITOR',approverIds:request.approverIds,reason:request.reason,notifyMode:''}};await assert.rejects(r.request('access.receipt',{requestId:request.requestId}),/request_changed/);
  await r.request('access.submit',{requestId:request.requestId});assert.equal(s.state.submits,1);assert.equal((await r.request('read',{url,operation:'documents.fetch'}) as any).readable,true);
 }finally{await s.close();}
});
test('session token, actual cwd, workspace instance and opened configuration are all required',async()=>{
 const s=directories();const registry=process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY;
 try{
  const config=join(s.root,'.workspace-workbench','project.json');mkdirSync(join(s.root,'.workspace-workbench'));writeFileSync(config,JSON.stringify({sourceRoot:'..',stateRoot:'state',workspaceRoot:'..'}));process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY=join(s.root,'registry.json');writeFileSync(process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY,JSON.stringify({configs:[config]}));
  const route=resolveProject({projectConfig:config}),store=new SkillInstallations(route.stateRoot),row=store.install(s.target,'dingtalk-resources');
  const api={agents:{ref:()=>({refresh:async()=>({agent:{id:'agent-a',cwd:s.a,archivedAt:null}})})}} as any;
  const service=new WorkspaceSkills({} as any);service.targets=async()=>[s.target];
  await withProject({projectConfig:config},async()=>{
    writeState('context:token',{agentId:'agent-a',cwd:s.a});const input={projectConfig:config,token:'token',cwd:s.a,packageId:row.packageId,action:'capabilities',input:{}};
    await assert.rejects(service.call(input,api),/reopen_required/);assert.equal(await bindWorkspaceSkills(route,s.a,'agent-a'),true);
    await assert.rejects(service.call({...input,cwd:s.b},api),/access_denied/);await assert.rejects(service.call({...input,token:'wrong'},api),/access_denied/);
    await assert.rejects(service.call(input,api),/source_not_configured/);
    assert.ok(await withProject({projectConfig:config},()=>bindWorkspaceSkills(route,s.a,'agent-a')));
    store.configure(s.a,row.packageId,row.revision,{sourceId:'s',sourceAccountId:'a',connectionRevision:1,accessPolicy:'deny'});await assert.rejects(service.call(input,api),/reopen_required/);
    await bindWorkspaceSkills(route,s.a,'agent-a');let complete!:(value:unknown)=>void,calls=0,connected=true;
    service.resource=async(_route,_row,_agent,current)=>({current:()=>{current();if(!connected)throw Error('project_connection_changed');},request:async()=>{calls++;return new Promise(resolve=>{complete=resolve;});}} as any);
    const read={...input,action:'read',input:{url,operation:'documents.fetch',_workbenchReadProtocol:1}};
    await assert.rejects(service.call({...read,input:{url,operation:'documents.fetch'}},api),/package_update_required/);assert.equal(calls,0);
    const started=await service.call(read,api) as any;assert.ok(started.pending.id);
    const poll={...input,action:'read.result',input:{id:started.pending.id}};
    assert.ok((await service.call(poll,api) as any).pending);assert.equal(calls,1);
    writeState('context:second-token',{agentId:'agent-a',cwd:s.a});await assert.rejects(service.call({...poll,token:'second-token'},api),/outside_session/);
    complete({state:'readable',materialId:'fixture-material'});for(let n=0;n<5;n++)await Promise.resolve();
    connected=false;await assert.rejects(service.call(poll,api),/connection_changed/);connected=true;
    assert.deepEqual(await service.call(poll,api),{ok:true,result:{state:'readable',materialId:'fixture-material'}});assert.equal(calls,1);
    store.disable(s.a,row.packageId);await assert.rejects(service.call(poll,api),/disabled_or_modified/);service.close();
  });
 }finally{if(registry===undefined)delete process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY;else process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY=registry;rmSync(s.root,{recursive:true,force:true});}
});

test('host execution boundary rejects permission mutations while independent reads remain available',async()=>{
 const s=await service();try{
  const resource=new DingTalkResources(s.connection,s.config,s.root,'mode-scope','agent-a',()=>{},async()=>{throw Error('skill_access_requires_execution_mode');});
  const draft=await resource.request('access.prepare',request) as any;saveAccessDraft(s.root,{...draft,state:'approved'});
  await assert.rejects(resource.request('access.submit',{requestId:'request-one'}),/execution_mode/);assert.equal(s.state.submits,0);assert.equal(resource.draft('request-one').state,'approved');
  assert.equal((await resource.request('read',{url,operation:'documents.fetch'}) as any).readable,true);
 }finally{await s.close();}
});
test('settings approval binds an exact agent and request even when two sessions reuse a requestId',async()=>{
 const s=directories(),previous=process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY;
 try{
  const config=join(s.root,'.workspace-workbench','project.json');mkdirSync(join(s.root,'.workspace-workbench'));writeFileSync(config,JSON.stringify({sourceRoot:'..',stateRoot:'state',workspaceRoot:'..'}));process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY=join(s.root,'registry.json');writeFileSync(process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY,JSON.stringify({configs:[config]}));
  const route=resolveProject({projectConfig:config}),store=new SkillInstallations(route.stateRoot),installed=store.install(s.target,'dingtalk-resources');
  const row=store.configure(s.a,installed.packageId,installed.revision,{sourceId:'fixture-source',sourceAccountId:'fixture-account',connectionRevision:1,accessPolicy:'ask'});
  const manager=new WorkspaceSkills({} as any);manager.targets=async()=>[s.target];
  const api={agents:{list:async()=>({entries:['agent-a','agent-b'].map(id=>({agent:{id,cwd:s.a,provider:'codex'}})),pageInfo:{hasMore:false}})}} as any;
  for(const agentId of ['agent-a','agent-b'])saveAccessDraft(route.stateRoot,{...request,url:resourceURL(url),id:hash(request.requestId),agentId,sourceAccountId:'fixture-account',scope:manager.scope(route,row,agentId),state:'pending',createdAt:1});
  const input={projectConfig:config,packageId:row.packageId,workspaceId:'a',cwd:s.a,revision:row.revision,draftId:hash(request.requestId)};
  await assert.rejects(manager.manage({...input,action:'approve'},api),/request_missing/);
  const result=await manager.manage({...input,action:'approve',draftAgentId:'agent-b'},api);
  assert.equal(result.status?.drafts.find(d=>d.agentId==='agent-a')?.state,'pending');assert.equal(result.status?.drafts.find(d=>d.agentId==='agent-b')?.state,'approved');
  await assert.rejects(manager.manage({...input,action:'approve',draftAgentId:'agent-b'},api),/not_pending/);
 }finally{if(previous===undefined)delete process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY;else process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY=previous;rmSync(s.root,{recursive:true,force:true});}
});
