import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,realpathSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {Service} from '../server/backend/service.ts';
import {loadConfig} from '../server/backend/config.ts';
import {Git} from '../server/backend/git.ts';
import {workspaceInstanceKey} from '../shared/workspace-lineage.ts';

const pause=(ms:number)=>new Promise(r=>setTimeout(r,ms));
async function fixture(repositories=1){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'wb-demand-'))),repos=[];
 for(let i=0;i<repositories;i++){
  const id='repo'+i,path=join(root,id);mkdirSync(path);repos.push({id,path:id});
  const git=(...args:string[])=>execFileSync('git',['-C',path,...args],{stdio:'pipe'});
  git('init','-qb','main');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');writeFileSync(join(path,'file'),'before\n');git('add','.');git('commit','-qm','base');
 }
 const config=join(root,'project.json');writeFileSync(config,JSON.stringify({schemaVersion:1,project:{id:'demand'},sourceRoot:root,stateRoot:join(root,'state'),workspaceRoot:join(root,'workspaces'),repositories:repos,discovery:{mode:'manual'},management:{enabled:true}}));
 const service=new Service(loadConfig(config)),workspace=await service.handle('workspace.create',{name:'task',repositories:repos.map(r=>r.id)});
 const demand=(signal?:AbortSignal)=>service.handle('observer.versions',{workspaceIds:['task'],demand:true},signal);
 return{root,service,workspace,demand,path:join(workspace.treePath,'repo0'),close:async()=>{await service.close();rmSync(root,{recursive:true,force:true});}};
}
test('roster and passive version reads start no Git or project warming',async()=>{
 const f=await fixture(),original=Git.prototype.run,calls:string[][]=[];Git.prototype.run=async function(...args){calls.push(args[0]);return original.apply(this,args);};
 try{await f.service.handle('workspace.list',{});for(let i=0;i<5;i++)await f.service.handle('observer.versions',{workspaceIds:['task']});await pause(300);
  assert.deepEqual(calls,[]);assert.equal(f.service.observation.activity.health().started,0);assert.equal(f.service.observation.scheduler.health().watchedDirectories,0);
 }finally{Git.prototype.run=original;await f.close();}
});
test('a burst of focus demands and ordinary status consumers share one actual status without log, diff or fetch',async()=>{
 const f=await fixture(),original=Git.prototype.run,calls:string[][]=[];Git.prototype.run=async function(...args){calls.push(args[0]);return original.apply(this,args);};
 try{
  const context=await f.service.workspaces.observationRecords.request('context',{workspaceId:'task',repository:'repo0'});
  const values=await Promise.all([...Array.from({length:20},()=>f.demand()),f.service.observation.status.read('task',f.path,false,workspaceInstanceKey(context.workspace))]);
  assert.equal(calls.filter(a=>a[0]==='status').length,1);assert.ok(!calls.some(a=>['log','diff','fetch'].includes(a[0])));
  const count=calls.length;for(let i=0;i<5;i++)await f.demand();await f.service.observation.status.read('task',f.path,false,workspaceInstanceKey(context.workspace));assert.equal(calls.length,count);
  assert.ok((values[0] as Record<string,unknown>).tokens);assert.equal(f.service.observation.scheduler.health().watchedDirectories,0);
 }finally{Git.prototype.run=original;await f.close();}
});
test('an external edit stays idle and the next focus invalidates only working facts while status is reused',async()=>{
 const f=await fixture(),original=Git.prototype.run,calls:string[][]=[];Git.prototype.run=async function(...args){calls.push(args[0]);return original.apply(this,args);};
 try{
  const before=await f.demand(),count=calls.length;writeFileSync(join(f.path,'file'),'external edit\n');await pause(1600);
  const passive=await f.service.handle('observer.versions',{workspaceIds:['task']});assert.deepEqual(passive.tokens,before.tokens);assert.equal(calls.length,count);
  const changed=await f.demand();assert.notEqual(changed.tokens[f.path+'#working'],before.tokens[f.path+'#working']);assert.equal(changed.tokens[f.path+'#refs'],before.tokens[f.path+'#refs']);
  assert.equal(calls.slice(count).filter(a=>a[0]==='status').length,1);
  const context=await f.service.workspaces.observationRecords.request('context',{workspaceId:'task',repository:'repo0'}),after=calls.length;
  assert.equal((await f.service.observation.refresh.sourceGit(context,Date.now()+10000).status()).length,1);assert.equal(calls.length,after);
 }finally{Git.prototype.run=original;await f.close();}
});
test('leaving a demand stops subsequent repositories and does not launch a retry',async()=>{
 const f=await fixture(2),original=Git.prototype.run;let statuses=0,release!:()=>void,started!:()=>void;const gate=new Promise<void>(r=>release=r),running=new Promise<void>(r=>started=r);
 Git.prototype.run=async function(...args){if(args[0][0]==='status'){statuses++;started();await gate;}return original.apply(this,args);};
 try{const abort=new AbortController(),pending=f.demand(abort.signal);await running;abort.abort();await assert.rejects(pending,/cancelled/);release();await pause(100);assert.equal(statuses,1);}
 finally{release();Git.prototype.run=original;await f.close();}
});

test('explicit refresh bypasses recent proof and detects an immediate branch-only change',async()=>{
 const f=await fixture();try{
  const force=()=>f.service.handle('observer.versions',{workspaceIds:['task'],demand:true,forceDemand:true});const before=await force();
  execFileSync('git',['-C',f.path,'branch','new-visible-reference','HEAD'],{stdio:'pipe'});const after=await force();assert.notEqual(after.tokens[f.path+'#refs'],before.tokens[f.path+'#refs']);assert.equal(f.service.observation.scheduler.health().watchedDirectories,0);
 }finally{await f.close();}
});
