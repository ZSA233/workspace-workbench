import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,mkdirSync,writeFileSync,readFileSync,realpathSync,rmSync,existsSync,symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { ProjectSkills } from '../server/workspace-skills/project.ts';
import { SkillInstallations,hash } from '../server/workspace-skills/installations.ts';
import { WorkspaceSkills,skillBindingKey } from '../server/workspace-skills/service.ts';
import { discoverCodexSkill } from '../server/workspace-skills/discovery.ts';
import { DingTalkResources } from '../server/workspace-skills/dingtalk.ts';
import { skillLocalFile } from '../server/workspace-skills/dingtalk-writes.ts';
import { CommunicationsConnection } from '../server/communications-connection.ts';
import { resolveProject,withProject } from '../server/projects.ts';
import { writeState } from '../server/session-state.ts';

const folder='https://alidocs.dingtalk.com/i/nodes/folder',document='https://alidocs.dingtalk.com/i/nodes/document';
async function fixture(){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'wb-project-dingtalk-'))),cwd=join(root,'workspace');mkdirSync(cwd);
 const state={writes:0,stages:0,drop:false,available:true,account:'account',receipts:new Map<string,any>(),lastBody:null as any,original:Buffer.from([0x50,0x4b,0,1,255])};
 const server=createServer(async(req,res)=>{
  const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(Buffer.from(chunk));const bytes=Buffer.concat(chunks),url=new URL(req.url!,'http://fixture');
  const send=(data:unknown)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify({code:0,data}));};
  if(url.pathname.endsWith('/sources'))return send({items:[{id:'source',name:'项目钉钉',provider:'dingtalk',enabled:true,status:{authenticated:true,identity:{profile:state.account}}}]});
  if(url.pathname.endsWith('/capabilities'))return send({sourceId:'source',sourceAccountId:state.account,available:state.available,operations:[],writeOperations:['documents.create','documents.append','documents.update','files.upload'].map(operation=>({operation,readOnly:false}))});
  if(url.pathname.endsWith('/files')){state.stages++;assert.ok(bytes.includes(state.original));return send({id:'staged',sha256:hash(state.original),bytes:state.original.length});}
  if(url.pathname.endsWith('/write')){
   state.writes++;const body=JSON.parse(bytes.toString());state.lastBody=body;
   const receipt={id:'operation-'+state.writes,libraryId:'default',sourceId:'source',sourceAccountId:'account',requestId:body.requestId,url:body.url,operation:body.operation,request:body,state:'verified',result:{nodeId:'written',url:document,verified:true}};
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

test('project policy survives workspace disposal, respects project boundaries, and discovers inside independent Git roots',async t=>{
 const s=await fixture(),previous=process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY;
 try{
  const create=(area:string)=>{mkdirSync(join(area,'.workspace-workbench'),{recursive:true});const config=join(area,'.workspace-workbench','project.json');writeFileSync(config,JSON.stringify({sourceRoot:'..',stateRoot:'state',workspaceRoot:'../workspaces'}));return config;};
  const config=create(join(s.root,'yuva')),other=create(join(s.root,'other')),nested=create(join(s.root,'yuva','nested'));
  process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY=join(s.root,'registry.json');writeFileSync(process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY,JSON.stringify({configs:[config,other,nested]}));
  const route=resolveProject({projectConfig:config}),policy=new ProjectSkills(route),store=new SkillInstallations(route.stateRoot);
  const a=join(s.root,'yuva','a'),b=join(s.root,'yuva','b');mkdirSync(a);mkdirSync(b);execFileSync('git',['init','-q',a]);execFileSync('git',['init','-q',b]);
  const target=(cwd:string,instanceKey='instance-'+cwd)=>({cwd,workspaceId:cwd,workspaceName:'Workspace',instanceKey});
  const row=policy.save(0,true,s.config);policy.provision(target(a));assert.equal(existsSync(join(b,'.agents')),false);
  policy.provision(target(b));assert.equal(store.read(b,'dingtalk-resources')?.configuration,undefined);assert.equal(policy.effective(store.read(b,'dingtalk-resources'))?.configuration?.sourceId,'source');
  await t.test('actual Codex discovery when the CLI is installed',async probe=>{const result=await discoverCodexSkill(b,'dingtalk-resources');if(result.detail==='codex_cli_unavailable'){probe.skip('Codex CLI unavailable');return;}assert.equal(result.state,'discovered',JSON.stringify(result));});
  assert.throws(()=>policy.provision(target(join(s.root,'other'))),/scope_denied/);assert.throws(()=>policy.provision(target(join(s.root,'yuva','nested'))),/scope_denied/);
  rmSync(a,{recursive:true});assert.equal(policy.read().enabled,true);assert.equal(policy.effective(store.read(b,'dingtalk-resources'))?.enabled,true);
  mkdirSync(a);policy.provision(target(a,'new-instance'));assert.equal(store.read(a,'dingtalk-resources')?.instanceKey,'new-instance');
  writeFileSync(join(b,'.agents/skills/dingtalk-resources/SKILL.md'),'user modified');assert.throws(()=>policy.provision(target(b)),/file_conflict/);assert.equal(readFileSync(join(b,'.agents/skills/dingtalk-resources/SKILL.md'),'utf8'),'user modified');
  policy.save(row.revision,false);assert.equal(policy.effective(store.read(a,'dingtalk-resources'))?.enabled,false);assert.throws(()=>policy.save(row.revision,true,s.config),/revision_conflict/);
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
  const row=store.read(s.cwd,'dingtalk-resources')!;
  await withProject({projectConfig:config},async()=>{
   writeState('context:token',{agentId:'agent',cwd:s.cwd});writeState(skillBindingKey('agent',row.packageId),{cwd:s.cwd,revision:row.revision,projectRevision:project.read().revision,version:row.version,openedAt:1});
   const input={projectConfig:config,token:'token',packageId:row.packageId,cwd:s.cwd,action:'capabilities',input:{}};
   assert.equal((await manager.call(input,api) as any).ok,true);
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
