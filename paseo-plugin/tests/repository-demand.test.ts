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
 assert.equal(workspace.id, 'task');
 const instance = workspaceInstanceKey({ ...workspace, id: 'task' });
 const demand=(signal?:AbortSignal)=>service.handle('observer.versions',{workspaceIds:['task'],demand:true},signal);
 return{root,service,workspace,instance,demand,path:join(workspace.treePath,'repo0'),close:async()=>{await service.close();rmSync(root,{recursive:true,force:true});}};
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

test('frequent facts requests cannot keep an old status fresh by republishing its rows', async (ctx) => {
  const f = await fixture();
  ctx.after(() => f.close());
  let now = Date.now();
  ctx.mock.method(f.service.observation.status, 'clock', () => now);
  const calls = ctx.mock.method(Git.prototype, 'run');
  const read = async () => (await f.service.handle('organizer.versions', {
    workspaceIds: ['task'], factsOnly: true, demand: true,
  })).facts.task.repositories[0];
  const first = await read();
  assert.equal(first.dirty, false);
  assert.equal(first.rawStatus, undefined);
  writeFileSync(join(f.path, 'file'), 'external change without a watcher\n');
  now += 800;
  assert.equal((await read()).dirty, false);
  now += 800;
  assert.equal((await read()).dirty, true);
  assert.equal(calls.mock.calls.filter(c => c.arguments[0][0] === 'status').length, 2);
});

test('a newer change between a status read and a ref read cannot be consumed by stale demand publication', async (ctx) => {
  const f = await fixture();
  ctx.after(() => f.close());
  const o = f.service.observation;
  await o.scheduler.track('task', f.path);
  const original = Git.prototype.run;
  let changed = false;
  ctx.mock.method(Git.prototype, 'run', async function (this: Git, ...args: Parameters<Git['run']>) {
    const response = await original.apply(this, args);
    if (!changed && this.path === f.path && args[0][0] === 'for-each-ref') {
      changed = true;
      writeFileSync(join(f.path, 'file'), 'changed while ref read was in flight\n');
      o.scheduler.filesChanged('task', [join(f.path, 'file')]);
    }
    return response;
  });
  const stale = await f.demand();
  assert.ok(changed);
  assert.equal(stale.observation.state, 'partial');
  assert.equal(stale.observation.issues[0].code, 'observation_superseded');
  const fresh = await f.demand();
  assert.equal(fresh.observation.state, 'ready');
  const status = await o.status.read('task', f.path, false, f.instance);
  assert.equal(status.rows.length, 1);
});

test('a new file event invalidates recent focus reuse without refreshing unrelated repositories', async (ctx) => {
  const f = await fixture(2);
  ctx.after(() => f.close());
  const o = f.service.observation;
  const calls = ctx.mock.method(Git.prototype, 'run');
  await f.demand();
  writeFileSync(join(f.path, 'file'), 'changed right after focus\n');
  o.scheduler.filesChanged('task', [join(f.path, 'file')]);
  const after = await f.demand();
  assert.equal(after.observation.state, 'ready');
  const statuses = calls.mock.calls.filter(c => c.arguments[0][0] === 'status');
  assert.equal(statuses.length, 3);
  assert.equal(statuses.filter(c => (c.this as Git).path === f.path).length, 2);
});

test('a cancelled read launches no Git and an event during status prevents a stale direct response', async (ctx) => {
  const f = await fixture();
  ctx.after(() => f.close());
  const { status, scheduler } = f.service.observation;
  await scheduler.track('task', f.path);
  let calls = 0;
  const original = Git.prototype.run;
  const run = ctx.mock.method(Git.prototype, 'run', async function (this: Git, ...args: Parameters<Git['run']>) {
    const result = await original.apply(this, args);
    if (this.path === f.path && args[0][0] === 'status' && ++calls === 1) {
      writeFileSync(join(f.path, 'file'), 'changed while status was in flight\n');
      scheduler.filesChanged('task', [join(f.path, 'file')]);
    }
    return result;
  });
  const read = (signal?: AbortSignal) =>
    status.read('task', f.path, false, f.instance, signal);
  const cancelled = new AbortController();
  cancelled.abort();
  await assert.rejects(read(cancelled.signal), { code: 'observer_cancelled' });
  assert.equal(run.mock.callCount(), 0);
  await assert.rejects(read(), { code: 'observation_superseded' });
  assert.equal((await read()).rows.length, 1);
  assert.equal(calls, 2);
});

test('fresh facts reuse the current status without a second cache read or a redundant publication', async (ctx) => {
  const f = await fixture();
  ctx.after(() => f.close());
  const o = f.service.observation;
  ctx.mock.method(o.status, 'clock', () => 100000);
  await f.demand();
  const read = ctx.mock.method(o.cache, 'read');
  const publish = ctx.mock.method(o.cache, 'publish');
  const facts = () => f.service.handle('organizer.versions', {
    workspaceIds: ['task'], factsOnly: true, demand: true,
  });
  const first = await facts(), next = await facts();
  assert.equal(first.facts.task.ready, true);
  assert.equal(first.facts.task.commitKey, next.facts.task.commitKey);
  assert.equal(publish.mock.calls.filter(c => c.arguments[0].startsWith('raw-status:')).length, 0);
  assert.equal(read.mock.calls.filter(c => c.arguments[0].startsWith('raw-status:')).length, 0);
});

test('switching existing branches at the same commit refreshes the checkout without changing title materials', async (ctx) => {
  const f = await fixture();
  ctx.after(() => f.close());
  const git = (...args: string[]) => execFileSync('git', ['-C', f.path, ...args], { encoding: 'utf8' }).trim();
  const original = git('branch', '--show-current');
  const other = original + '-review';
  git('branch', other, 'HEAD');
  const calls = ctx.mock.method(Git.prototype, 'run');
  const read = async () => (await f.service.handle('observer.versions', {
    workspaceIds: ['task'], demand: true, forceDemand: true,
  })).tokens;
  const facts = async () => (await f.service.handle('organizer.versions', {
    workspaceIds: ['task'], factsOnly: true, demand: true,
  })).facts.task;
  const current = await read(), before = await facts();
  git('switch', '-q', other);
  const switched = await read(), after = await facts();
  const assertChanged = (a: Record<string, string>, b: Record<string, string>) => {
    for (const key of ['#refs', '#working']) assert.notEqual(a[f.path + key], b[f.path + key], key);
  };
  assertChanged(current, switched);
  assert.equal(current[f.path + '#source'], switched[f.path + '#source']);
  assert.equal(before.commitKey, after.commitKey);
  assert.equal(before.workingKey, after.workingKey);
  assert.equal(before.productionKey, after.productionKey);
  assert.equal(after.repositories[0].headToken, undefined);
  assert.equal(after.repositories[0].rawStatus, undefined);
  assert.deepEqual(await read(), switched);
  git('switch', '--detach', '-q', 'HEAD');
  const detached = await read();
  assertChanged(switched, detached);
  git('switch', '-q', original);
  assertChanged(detached, await read());
  assert.equal(calls.mock.calls.filter(c => c.arguments[0][0] === 'symbolic-ref').length, 0);
  assert.equal(f.service.observation.scheduler.health().watchedDirectories, 0);
});
