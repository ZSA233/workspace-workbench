import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,mkdirSync,writeFileSync,readFileSync,realpathSync,rmSync,existsSync,symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { buffer } from 'node:stream/consumers';
import yazl from 'yazl';
import { skillPackage } from '../server/workspace-skills/packages.ts';
import { ProjectSkills } from '../server/workspace-skills/project.ts';
import { SkillInstallations,hash } from '../server/workspace-skills/installations.ts';
import { WorkspaceSkills,skillBindingKey } from '../server/workspace-skills/service.ts';
import { discoverCodexSkill } from '../server/workspace-skills/discovery.ts';
import { DingTalkResources } from '../server/workspace-skills/dingtalk.ts';
import { skillLocalFile } from '../server/workspace-skills/dingtalk-writes.ts';
import { CommunicationsConnection } from '../server/communications-connection.ts';
import { resolveProject,withProject } from '../server/projects.ts';
import { writeState } from '../server/session-state.ts';

const plant=join(import.meta.dirname,'fixtures','dingtalk-doc-attachments');
const folder='https://alidocs.dingtalk.com/i/nodes/folder',document='https://alidocs.dingtalk.com/i/nodes/document';
async function fixture(){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'wb-project-dingtalk-'))),cwd=join(root,'workspace');mkdirSync(cwd);
 const state={writes:0,stages:0,drop:false,available:true,account:'account',folderWrites:false,fileManagement:false,documentSync:false,attachmentName:'',receipts:new Map<string,any>(),lastBody:null as any,lastRead:null as any,original:Buffer.from([0x50,0x4b,0,1,255])};
 const server=createServer(async(req,res)=>{
  const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(Buffer.from(chunk));const bytes=Buffer.concat(chunks),url=new URL(req.url!,'http://fixture');
  const send=(data:unknown)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify({code:0,data}));};
  if(url.pathname.endsWith('/sources'))return send({items:[{id:'source',name:'项目钉钉',provider:'dingtalk',enabled:true,status:{authenticated:true,identity:{profile:state.account}}}]});
  if(url.pathname.endsWith('/capabilities'))return send({sourceId:'source',sourceAccountId:state.account,available:state.available,operations:state.folderWrites?[{operation:'folders.list',readOnly:true}]:[],writeOperations:['documents.create','documents.append','documents.update','files.upload',...(state.folderWrites?['folders.create']:[]),...(state.fileManagement?['files.move','files.rename']:[]),...(state.documentSync?['documents.sync']:[]),...(state.attachmentName?['documents.attach']:[])].map(operation=>({operation,readOnly:false}))});
  if(url.pathname.endsWith('/read')){
   state.lastRead=JSON.parse(bytes.toString());
   return send({sourceId:'source',sourceAccountId:'account',state:'readable',readable:true,nodeId:'folder',items:[{name:'交付',type:'folder'}],cursor:'next-page'});
  }
  if(url.pathname.endsWith('/files')){state.stages++;assert.ok(bytes.includes(state.original));return send({id:'staged',name:state.attachmentName,sha256:hash(state.original),bytes:state.original.length});}
  if(url.pathname.endsWith('/write')){
   state.writes++;const body=JSON.parse(bytes.toString());state.lastBody=body;
   const receipt={id:'operation-'+state.writes,libraryId:'default',sourceId:'source',sourceAccountId:'account',requestId:body.requestId,url:body.url,operation:body.operation,request:body,state:'verified',result:{nodeId:'written',url:document,verified:true}};
   if(body.operation==='documents.attach')Object.assign(receipt.result,{
    nodeId:'document',blockId:'block',resourceId:'resource',fileName:state.attachmentName,clientVisibility:'unknown',
    verification:{verified:true,source:'dws_media_download',sha256:hash(state.original),bytes:state.original.length},
   });
   state.receipts.set(body.requestId,receipt);if(state.drop){req.socket.destroy();return;}return send(receipt);
  }
  if(url.pathname.endsWith('/writes')){const receipt=state.receipts.get(url.searchParams.get('requestId')!);if(receipt)return send(receipt);res.statusCode=404;return send({});}
  res.statusCode=404;send({});
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const connection=new CommunicationsConnection({endpoint:'http://127.0.0.1:'+(server.address() as any).port+'/gateway',projectId:'fixture',libraryId:'default'},()=> 'fixture-token');
 const config={sourceId:'source',sourceAccountId:'account',connectionRevision:1,accessPolicy:'ask' as const,allowWrites:true,defaultFolderUrl:folder};
 const resource=(scope='scope',before=async()=>{})=>new DingTalkResources(connection,config,root,scope,'agent',()=>{},before,undefined,cwd);
 return {root,cwd,state,connection,config,resource,close:async()=>{connection.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));rmSync(root,{recursive:true,force:true});}};
}

test('one Skill in a non-Git project area serves independent repositories and survives Workspace recreation',async t=>{
 const s=await fixture(),previous=process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY;
 try{
  const create=(area:string)=>{mkdirSync(join(area,'.workspace-workbench'),{recursive:true});const config=join(area,'.workspace-workbench','project.json');writeFileSync(config,JSON.stringify({sourceRoot:'..',stateRoot:'state',workspaceRoot:'../workspaces'}));return config;};
  const config=create(join(s.root,'yuva')),other=create(join(s.root,'other')),nested=create(join(s.root,'yuva','nested'));
  process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY=join(s.root,'registry.json');writeFileSync(process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY,JSON.stringify({configs:[config,other,nested]}));
  const route=resolveProject({projectConfig:config}),policy=new ProjectSkills(route),store=new SkillInstallations(route.stateRoot);
  const a=join(s.root,'yuva','a'),b=join(s.root,'yuva','b');mkdirSync(a);mkdirSync(b);execFileSync('git',['init','-q',a]);execFileSync('git',['init','-q',b]);
  const target=(cwd:string,instanceKey='instance-'+cwd)=>({cwd,workspaceId:cwd,workspaceName:'Workspace',instanceKey});
  const row=policy.save(0,true,s.config);policy.provision(target(a));policy.provision(target(b));
  assert.equal(existsSync(join(policy.area,'.git')),false);assert.equal(existsSync(join(a,'.agents')),false);assert.equal(existsSync(join(b,'.agents')),false);
  assert.equal(store.read(b,'dingtalk-resources'),null);assert.equal(policy.resolve(target(b))?.configuration?.sourceId,'source');assert.equal(policy.resolve(target(b))?.packageCwd,policy.area);
  await t.test('actual Codex discovers the canonical Skill',async probe=>{const result=await discoverCodexSkill(policy.area,'dingtalk-resources');if(result.detail==='codex_cli_unavailable'){probe.skip('Codex CLI unavailable');return;}assert.equal(result.state,'discovered',JSON.stringify(result));});
  assert.throws(()=>policy.provision(target(join(s.root,'other'))),/scope_denied/);assert.throws(()=>policy.provision(target(join(s.root,'yuva','nested'))),/scope_denied/);
  rmSync(a,{recursive:true});assert.equal(policy.read().enabled,true);assert.equal(policy.resolve(target(b))?.enabled,true);
  mkdirSync(a);policy.provision(target(a,'new-instance'));assert.equal(policy.resolve(target(a,'new-instance'))?.instanceKey,'new-instance');assert.equal(existsSync(join(a,'.agents')),false);
  const path=join(policy.area,'.agents/skills/dingtalk-resources/SKILL.md');writeFileSync(path,'user modified');assert.throws(()=>policy.provision(target(b)),/file_conflict/);assert.equal(readFileSync(path,'utf8'),'user modified');
  policy.save(row.revision,false);assert.equal(policy.resolve(target(a))?.enabled,false);assert.throws(()=>policy.save(row.revision,true,s.config),/revision_conflict/);
 }finally{if(previous===undefined)delete process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY;else process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY=previous;await s.close();}
});

test('migration removes only owned unchanged child copies, preserving edits, extra skills and symlink targets',async()=>{
 const s=await fixture(),previous=process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY;
 try{
  const area=join(s.root,'region');mkdirSync(join(area,'.workspace-workbench'),{recursive:true});const config=join(area,'.workspace-workbench/project.json');writeFileSync(config,JSON.stringify({sourceRoot:'..',stateRoot:'state',workspaceRoot:'..'}));
  process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY=join(s.root,'registry.json');writeFileSync(process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY,JSON.stringify({configs:[config]}));
  const route=resolveProject({projectConfig:config}),project=new ProjectSkills(route),store=new SkillInstallations(route.stateRoot);project.save(0,true,s.config);
  const targets=['clean','extras','edited','linked','foreign'].map(name=>{const cwd=join(area,name);mkdirSync(cwd);return {cwd,workspaceId:name,workspaceName:name,instanceKey:name};});
  for(const target of targets){const row=store.install(target,'dingtalk-resources');store.save({...row,inheritedFrom:target.workspaceId==='foreign'?'other-project':config});}
  const [clean,extras,edited,linked,foreign]=targets,base=(cwd:string)=>store.location(cwd,'dingtalk-resources');
  const userSkill=join(extras.cwd,'.agents/skills/my-skill');mkdirSync(userSkill);writeFileSync(join(userSkill,'SKILL.md'),'mine');writeFileSync(join(base(extras.cwd),'custom.md'),'extra');
  writeFileSync(join(base(edited.cwd),'SKILL.md'),'my edit');
  const outside=join(s.root,'outside');mkdirSync(outside);rmSync(join(linked.cwd,'.agents'),{recursive:true});symlinkSync(outside,join(linked.cwd,'.agents'));writeFileSync(join(outside,'sentinel'),'outside');
  project.provision();const migrated=project.retireCopies();assert.deepEqual(new Set(migrated.removed),new Set([clean.cwd,extras.cwd]));assert.deepEqual(new Set(migrated.retained),new Set([edited.cwd,linked.cwd]));
  assert.equal(existsSync(join(clean.cwd,'.agents')),false);assert.equal(readFileSync(join(userSkill,'SKILL.md'),'utf8'),'mine');assert.equal(readFileSync(join(base(extras.cwd),'custom.md'),'utf8'),'extra');
  assert.equal(readFileSync(join(base(edited.cwd),'SKILL.md'),'utf8'),'my edit');assert.equal(project.resolve(edited)?.enabled,false);assert.equal(readFileSync(join(outside,'sentinel'),'utf8'),'outside');assert.equal(store.integrity(store.read(foreign.cwd,'dingtalk-resources')),'intact');
  assert.equal(project.resolve(clean)?.configuration?.defaultFolderUrl,folder);assert.equal(store.integrity(store.read(project.area,'dingtalk-resources')),'intact');assert.deepEqual(project.retireCopies().removed,[]);
 }finally{if(previous===undefined)delete process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY;else process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY=previous;await s.close();}
});

test('project preparation upgrades the shared DingTalk Skill once and preserves account and write policy',async()=>{
 const s=await fixture(),previous=process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY;
 try{
  const config=join(s.root,'.workspace-workbench/project.json');
  mkdirSync(join(s.root,'.workspace-workbench'));
  writeFileSync(config,JSON.stringify({sourceRoot:'..',stateRoot:'state',workspaceRoot:'..'}));
  process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY=join(s.root,'registry.json');
  writeFileSync(process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY,JSON.stringify({configs:[config]}));
  const route=resolveProject({projectConfig:config}),project=new ProjectSkills(route);
  const store=new SkillInstallations(route.stateRoot),bundle=skillPackage('dingtalk-resources');
  const legacy={...bundle,version:'1.3.0',files:{
   'SKILL.md':Buffer.from('legacy instructions'),
   'references/resources.md':Buffer.from('legacy reference'),
   'scripts/call.mjs':Buffer.from('// legacy caller'),
  }};
  const old=store.install(project.owner,bundle.id,undefined,legacy);
  assert.equal(project.prepare(),null);
  const policy=project.save(0,true,{...s.config,allowWrites:false});
  const updated=project.prepare()!;
  assert.equal(updated.version,bundle.version);
  assert.equal(updated.revision,old.revision+1);
  assert.equal(project.prepare()?.revision,updated.revision);
  assert.deepEqual(project.read(),policy);
  assert.deepEqual(updated.configuration,policy.configuration);
  const root=store.location(project.area,bundle.id);
  for(const [name,data] of Object.entries(bundle.files))assert.deepEqual(readFileSync(join(root,name)),data);
  assert.match(project.instructions(),/documents\.attach/);
  assert.match(readFileSync(join(root,'SKILL.md'),'utf8'),/documents\.attach/);
  assert.match(readFileSync(join(root,'references/resources.md'),'utf8'),/dws_media_download/);
  assert.equal(existsSync(join(s.cwd,'.agents')),false);
  assert.equal(s.state.writes,0);
 }finally{if(previous===undefined)delete process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY;else process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY=previous;await s.close();}
});

test('single existing account configures once; revision changes revoke inherited session and disabled writes never POST',async()=>{
 const s=await fixture(),previous=process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY;
 try{
  const config=join(s.root,'.workspace-workbench/project.json');mkdirSync(join(s.root,'.workspace-workbench'));writeFileSync(config,JSON.stringify({sourceRoot:'..',stateRoot:'state',workspaceRoot:'..'}));process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY=join(s.root,'registry.json');writeFileSync(process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY,JSON.stringify({configs:[config]}));
  const route=resolveProject({projectConfig:config}),project=new ProjectSkills(route),store=new SkillInstallations(route.stateRoot),target={cwd:s.cwd,workspaceId:'one',workspaceName:'One',instanceKey:'instance'};
  const manager=new WorkspaceSkills({skillConnection:async()=>({connection:s.connection,revision:1,current:()=>{}})} as any);manager.targets=async()=>[target];
  const api={agents:{list:async()=>({entries:[{agent:{id:'agent',cwd:s.cwd,provider:'codex'}}],pageInfo:{hasMore:false}}),ref:()=>({refresh:async()=>({agent:{id:'agent',cwd:s.cwd,archivedAt:null}})})}} as any;
  const enabled=await manager.manage({projectConfig:config,packageId:'dingtalk-resources',action:'project.save',projectRevision:0},api);assert.equal(enabled.project?.enabled,true);assert.equal(enabled.project?.configuration?.sourceAccountId,'account');assert.equal(enabled.project?.configuration?.connectionRevision,1);
  const row=project.resolve(target)!;assert.equal(store.read(s.cwd,'dingtalk-resources'),null);
  await withProject({projectConfig:config},async()=>{
   writeState('context:token',{agentId:'agent',cwd:s.cwd});writeState(skillBindingKey('agent',row.packageId),{cwd:s.cwd,instanceKey:target.instanceKey,packageCwd:project.area,revision:row.revision,projectRevision:project.read().revision,version:row.version,openedAt:1});
   const input={projectConfig:config,token:'token',packageId:row.packageId,cwd:s.cwd,action:'capabilities',input:{}};
   assert.equal((await manager.call(input,api) as any).ok,true);
   target.instanceKey='replacement-instance';await assert.rejects(manager.call(input,api),/reopen_required/);target.instanceKey='instance';
   project.save(project.read().revision,true,{...s.config,allowWrites:false});await assert.rejects(manager.call(input,api),/reopen_required/);
   project.save(project.read().revision,false);await assert.rejects(manager.call(input,api),/disabled_or_modified/);
  });
  await assert.rejects(new DingTalkResources(s.connection,{...s.config,allowWrites:false},s.root,'disabled','agent',()=>{}).request('write',{requestId:'one',operation:'documents.append',url:document,input:{content:'content'}}),/writes_disabled/);assert.equal(s.state.writes,0);manager.close();
 }finally{if(previous===undefined)delete process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY;else process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY=previous;await s.close();}
});

test('lost writes recover by GET only, reject identity replacement, and keep planning sessions from submitting',async()=>{
 const s=await fixture();try{
  const input={requestId:'../编辑+one',operation:'documents.append',url:document,input:{content:'更新'}};
  await assert.rejects(s.resource('planning',async()=>{throw Error('execution_mode');}).request('write',input),/execution_mode/);assert.equal(s.state.writes,0);
  s.state.drop=true;const unknown=await s.resource().request('write',input) as any;assert.equal(unknown.state,'unknown');assert.equal(s.state.writes,1);
  await s.resource().request('write',input);assert.equal(s.state.writes,1);
  await assert.rejects(s.resource().request('write',{...input,input:{content:'changed'}}),/request_conflict/);
  await assert.rejects(s.resource().request('write',{...input,requestId:'replacement'}),/receipt_pending/);
  s.state.available=false;s.state.account='other';const recovered=await s.resource().request('write.receipt',{requestId:input.requestId}) as any;assert.equal(recovered.state,'verified');assert.equal(s.state.writes,1);
  await assert.rejects(s.resource('other-scope').request('write.receipt',{requestId:input.requestId}),/request_missing/);
 }finally{await s.close();}
});

test('invalid content and missing revisions are rejected before any write journal or POST',async()=>{
 const s=await fixture();try{
  for(const input of [{operation:'documents.append',input:{content:''}},{operation:'documents.create',input:{name:'report',content:''}},{operation:'documents.update',input:{jsonml:['root',{}]}},{operation:'documents.update',input:{jsonml:['root',{}],expectedRevision:1.5}}])await assert.rejects(s.resource().request('write',{requestId:'invalid',url:document,...input}),/invalid/);
  assert.equal(s.state.writes,0);assert.equal(existsSync(join(s.root,'workspace-skills/writes',hash('scope'))),false);
 }finally{await s.close();}
});

test('uploads preserve Excel bytes, use default folder, and reject symlinks, escapes and oversized files',async()=>{
 const s=await fixture();try{
  writeFileSync(join(s.cwd,'data.xlsx'),s.state.original);
  const result=await s.resource().request('upload',{requestId:'upload',filePath:'data.xlsx'}) as any;assert.equal(result.state,'verified');assert.equal(s.state.stages,1);assert.equal(s.state.writes,1);assert.equal(s.state.lastBody.url,folder);assert.deepEqual(s.state.lastBody.input,{fileId:'staged'});
  await s.resource().request('upload',{requestId:'upload',filePath:'data.xlsx'});assert.equal(s.state.stages,1);assert.equal(s.state.writes,1);
  symlinkSync(join(s.cwd,'data.xlsx'),join(s.cwd,'alias.xlsx'));assert.throws(()=>skillLocalFile(s.cwd,'alias.xlsx'),/symlink/);assert.throws(()=>skillLocalFile(s.cwd,'../outside'),/outside_session/);
  writeFileSync(join(s.cwd,'large'),Buffer.alloc(1025));assert.throws(()=>skillLocalFile(s.cwd,'large',1024),/limit/);
  writeFileSync(join(s.cwd,'edit.json'),JSON.stringify({jsonml:['root',{sectPr:{}}]}));
  const edit=await s.resource('edit').request('write',{requestId:'edit',operation:'documents.update',url:document,input:{expectedRevision:42},contentFile:'edit.json'}) as any;assert.equal(edit.state,'verified');assert.equal(s.state.lastBody.input.expectedRevision,42);assert.deepEqual(s.state.lastBody.input.jsonml,['root',{sectPr:{}}]);
 }finally{await s.close();}
});


test('folder operations are optional, preserve receipts and list through frozen materials', async () => {
 const s=await fixture();try {
  const input={requestId:'folder-write',operation:'folders.create',url:folder,input:{name:'交付',workspaceId:'workspace_1',displayLabel:'ignored'}};
  await assert.rejects(s.resource().request('write',input),/skill_write_operation_unavailable/);
  s.state.folderWrites=true;
  for(const name of ['  ','长'.repeat(51)])await assert.rejects(s.resource().request('write',{...input,input:{name}}),/skill_write_name_invalid/);
  await assert.rejects(s.resource().request('write',{...input,input:{name:'交付',workspaceId:'../outside'}}),/skill_write_workspace_invalid/);
  await assert.rejects(s.resource('planning',async()=>{throw Error('execution_mode');}).request('write',input),/execution_mode/);
  assert.equal(s.state.writes,0);

  s.state.drop=true;
  const lost=await s.resource().request('write',{...input,url:undefined}) as any;
  assert.equal(lost.state,'unknown');
  assert.equal(s.state.lastBody.url,folder);
  assert.deepEqual(s.state.lastBody.input,{name:'交付',workspaceId:'workspace_1'});
  await s.resource().request('write',{...input,input:{...input.input,displayLabel:'changed'}});
  await assert.rejects(s.resource().request('write',{...input,requestId:'new-id'}),/receipt_pending/);
  assert.equal((await s.resource().request('write.receipt',{requestId:input.requestId}) as any).state,'verified');
  assert.equal(s.state.writes,1);
  const listInput={limit:5,cursor:'page-1',workspaceId:'workspace_1'};
  const reader=s.resource('planning',async()=>{throw Error('execution_mode');});
  assert.equal((await reader.request('capabilities',{}) as any).defaultFolderUrl,folder);
  const listed=await reader.request('read',{operation:'folders.list',input:{...listInput,displayLabel:'ignored'}}) as any;
  assert.equal(listed.readable,true);
  assert.deepEqual(s.state.lastRead,{url:folder,sourceAccountId:'account',operation:'folders.list',input:listInput});
  assert.equal(listed.items,undefined);
  const material=await reader.request('material',{materialId:listed.materialId}) as any;
  const page=JSON.parse(Buffer.from(material.data,'base64').toString('utf8'));
  assert.deepEqual(page.items,[{name:'交付',type:'folder'}]);
  assert.equal(page.cursor,'next-page');
  await reader.request('read',{url:document,operation:'folders.list'});
  assert.equal(s.state.lastRead.url,document);
 }finally{await s.close();}
});

test('document sync reads local Markdown for an explicit target and recovers a lost write without another POST',async()=>{
 const s=await fixture();
 try {
  const content='# Local edit\n\nNew body.\n';
  writeFileSync(join(s.cwd,'report.md'),content);
  const sync={requestId:'sync',operation:'documents.sync',url:document,contentFile:'report.md'};
  const resource=s.resource();
  await assert.rejects(resource.request('write',sync),/skill_write_operation_unavailable/);
  s.state.documentSync=true;
  await assert.rejects(resource.request('write',{...sync,url:undefined}),/skill_write_source_url_required/);
  await assert.rejects(resource.request('write',{...sync,input:{expectedRevision:5}}),/skill_sync_overwrite_parameters_invalid/);
  await assert.rejects(resource.request('write',{...sync,contentFile:undefined,input:{content:'   '}}),/skill_write_content_invalid/);
  assert.equal(s.state.writes,0);

  s.state.drop=true;
  const submitted=await resource.request('write',{...sync,input:{displayLabel:'ignored'}}) as any;
  assert.equal(submitted.state,'unknown');
  assert.equal(s.state.lastBody.url,document);
  assert.equal(s.state.lastBody.operation,'documents.sync');
  assert.deepEqual(s.state.lastBody.input,{content});
  assert.equal((await resource.request('write',sync) as any).state,'unknown');
  await assert.rejects(resource.request('write',{...sync,requestId:'sync-replacement'}),/skill_write_receipt_pending_do_not_resubmit/);
  assert.equal((await resource.request('write.receipt',{requestId:sync.requestId}) as any).state,'verified');
  assert.equal(s.state.writes,1);
 }finally{await s.close();}
});


test('move and rename require explicit sources and keep the original write identity', async () => {
 const s=await fixture();try {
  const move={requestId:'move',operation:'files.move',url:document,input:{destinationUrl:folder,workspaceId:'workspace_1',displayLabel:'ignored'}};
  const rename={requestId:'rename',operation:'files.rename',url:document,input:{name:'新名称',displayLabel:'ignored'}};
  await assert.rejects(s.resource().request('write',move),/skill_write_operation_unavailable/);
  s.state.fileManagement=true;
  for(const request of [move,rename])await assert.rejects(s.resource().request('write',{...request,url:undefined}),/skill_write_source_url_required/);
  await assert.rejects(s.resource().request('write',{...move,input:{destinationUrl:'https://example.invalid/'}}),/dingtalk_url_unsupported/);
  await assert.rejects(s.resource().request('write',{...rename,input:{name:'长'.repeat(201)}}),/skill_write_name_invalid/);
  assert.equal(s.state.writes,0);
  assert.equal(existsSync(join(s.root,'workspace-skills/writes',hash('scope'))),false);

  s.state.drop=true;
  assert.equal((await s.resource().request('write',move) as any).state,'unknown');
  assert.equal(s.state.lastBody.url,document);
  assert.deepEqual(s.state.lastBody.input,{destinationUrl:folder,workspaceId:'workspace_1'});
  assert.equal((await s.resource().request('write',move) as any).state,'unknown');
  await assert.rejects(s.resource().request('write',{...move,input:{destinationUrl:document}}),/skill_write_request_conflict/);
  await assert.rejects(s.resource().request('write',rename),/skill_write_receipt_pending_do_not_resubmit/);
  assert.equal((await s.resource().request('write.receipt',{requestId:move.requestId}) as any).state,'verified');
  assert.equal(s.state.writes,1);

  s.state.drop=false;
  assert.equal((await s.resource().request('write',rename) as any).state,'verified');
  assert.equal(s.state.lastBody.url,document);
  assert.deepEqual(s.state.lastBody.input,{name:'新名称'});
  assert.equal(s.state.writes,2);
 }finally{await s.close();}
});

test('area write receipts survive native session and default folder changes, without sharing original materials',async()=>{
 const s=await fixture();
 try{
  const area=(agent:string,defaultFolderUrl:string,key='area')=>new DingTalkResources(s.connection,
    {...s.config,defaultFolderUrl},s.root,'private-'+agent,agent,()=>{},undefined,undefined,s.cwd,key);
  const input={requestId:'area-write',operation:'documents.append',url:document,input:{content:'fixture'}};
  s.state.drop=true;
  const a=area('a',folder),b=area('b',folder+'-new');
  assert.equal((await a.request('write',input) as any).state,'unknown');
  await assert.rejects(b.request('write',{...input,requestId:'replacement'}),/receipt_pending.*area-write/);
  await assert.rejects(b.request('write',{...input,input:{content:'different'}}),/request_conflict/);
  await assert.rejects(area('c',folder,'another-area').request('write.receipt',input),/request_missing/);
  assert.equal((await b.request('write.receipt',{requestId:input.requestId}) as any).state,'verified');
  assert.equal((await a.request('write',input) as any).state,'verified');
  assert.equal(s.state.writes,1);
 }finally{await s.close();}
});

test('skill settings paginate past 1000 sessions and reject a repeated cursor',async()=>{
 const s=await fixture();const manager=new WorkspaceSkills({} as any);
 try{
  const base=join(s.root,'.workspace-workbench');mkdirSync(base);
  const config=join(base,'project.json');
  writeFileSync(config,JSON.stringify({sourceRoot:'..',stateRoot:'state',workspaceRoot:'..'}));
  const route=resolveProject({projectConfig:config});
  const target={cwd:s.cwd,workspaceId:'test',workspaceName:'Test',instanceKey:'test'};
  let pages=0,cycle=false;
  const api={agents:{list:async()=>{
   pages++;
   const last=pages===6;
   const entries=last?[{agent:{id:'last',cwd:s.cwd}}]:Array.from({length:200},()=>({agent:{cwd:'elsewhere'}}));
   return {entries,pageInfo:{hasMore:!last,nextCursor:cycle?'same':String(pages)}};
  }}} as any;
  const status=await manager.status(route,target,'dingtalk-resources',api);
  assert.equal(pages,6);assert.equal(status.sessions[0].agentId,'last');
  cycle=true;pages=0;
  await assert.rejects(manager.status(route,target,'dingtalk-resources',api),/skill_sessions_incomplete/);
 }finally{manager.close();await s.close();}
});

test('Markdown delivery attaches the exact local file to the verified online node and recovers a lost response',async()=>{
 const s=await fixture();
 try{
  const name='plant_sample.py',report=readFileSync(join(plant,'plant.md'),'utf8');
  s.state.original=readFileSync(join(plant,name));
  writeFileSync(join(s.cwd,name),s.state.original);
  writeFileSync(join(s.cwd,'plant.md'),report);
  const resource=s.resource(),create={operation:'documents.create',requestId:'report',contentFile:'plant.md',input:{name:'Plant'}};
  await assert.rejects(resource.request('write',{...create,filePath:name}),/attachment_requires_separate_write/);
  const created=await resource.request('write',create) as any;
  assert.equal(created.state,'verified');
  assert.deepEqual(s.state.lastBody.input,{name:'Plant',content:report});
  const attach={operation:'documents.attach',requestId:'script',url:created.url,filePath:name};
  await assert.rejects(resource.request('write',attach),/operation_unavailable/);
  await assert.rejects(resource.request('upload',attach),/attachment_requires_separate_write/);
  s.state.attachmentName=name;
  await assert.rejects(resource.request('write',{...attach,url:undefined}),/source_url_required/);
  await assert.rejects(resource.request('write',{...attach,input:{fileId:'foreign'}}),/attachment_input_invalid/);
  await assert.rejects(resource.request('write',{...attach,filePath:'../outside'}),/outside_session/);
  symlinkSync(join(s.cwd,name),join(s.cwd,'link'));
  await assert.rejects(resource.request('write',{...attach,filePath:'link'}),/symlink/);
  assert.equal(s.state.stages,0);
  s.state.drop=true;
  assert.equal((await resource.request('write',attach) as any).state,'unknown');
  assert.equal(s.state.lastBody.url,document);
  assert.equal(s.state.lastBody.operation,'documents.attach');
  assert.deepEqual(s.state.lastBody.input,{fileId:'staged'});
  assert.equal((await s.resource().request('write',attach) as any).state,'unknown');
  await assert.rejects(resource.request('write',{...attach,requestId:'replacement'}),/pending_do_not_resubmit/);
  await assert.rejects(resource.request('write',{operation:'documents.append',requestId:'append',url:document,input:{content:'More'}}),/pending_do_not_resubmit/);
  const receipt=s.state.receipts.get(s.state.lastBody.requestId),proof=receipt.result.verification;
  for(const change of [{verification:undefined},{verification:{...proof,sha256:hash('tampered')}},{blockId:''},{url:folder,nodeId:'folder'}]){
   const original=receipt.result;
   receipt.result={...original,...change};
   const pending=await resource.request('write.receipt',{requestId:'script'}) as any;
   assert.equal(pending.state,'unknown');
   assert.equal(pending.diagnostic,'skill_attachment_readback_invalid');
   receipt.result=original;
  }
  const done=await resource.request('write.receipt',{requestId:'script'}) as any;
  assert.equal(done.state,'verified');
  assert.equal(done.url,document);
  assert.equal(done.result.clientVisibility,'unknown');
  assert.equal(done.result.verification.sha256,hash(s.state.original));
  writeFileSync(join(s.cwd,name),'changed');
  await assert.rejects(resource.request('write',attach),/request_conflict/);
  assert.equal(s.state.stages,1);
  assert.equal(s.state.writes,2);
 }finally{await s.close();}
});

test('attachment staging and insertion require project permission and current execution mode',async()=>{
 const s=await fixture();
 try{
  const filePath='plant_sample.zip';
  const zip=new yazl.ZipFile();
  zip.addBuffer(readFileSync(join(plant,'plant_sample.py')),'plant_sample.py');
  zip.end();
  s.state.original=await buffer(zip.outputStream);
  s.state.attachmentName=filePath;
  writeFileSync(join(s.cwd,filePath),s.state.original);
  const attach={operation:'documents.attach',requestId:'existing',url:document,filePath};
  s.config.allowWrites=false;
  await assert.rejects(s.resource().request('write',attach),/writes_disabled/);
  s.config.allowWrites=true;
  let checks=0;
  const resource=s.resource('scope',async()=>{if(++checks===2)throw Error('planning');});
  await assert.rejects(resource.request('write',attach),/planning/);
  assert.equal(s.state.writes,0);
  s.state.attachmentName='different.zip';
  await assert.rejects(s.resource().request('write',attach),/staging_changed/);
  assert.equal(s.state.writes,0);
  s.state.attachmentName=filePath;
  const completed=await s.resource().request('write',attach) as any;
  assert.equal(completed.state,'verified');
  assert.equal(completed.result.fileName,filePath);
  assert.equal(s.state.writes,1);
 }finally{await s.close();}
});
