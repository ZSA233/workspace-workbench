import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp,realpath,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createNativeWatcher} from '../server/backend/native-watcher.ts';
const pause=(ms=5)=>new Promise(r=>setTimeout(r,ms));
const until=async(check:()=>boolean)=>{for(let i=0;i<100;i++){if(check())return;await pause();}assert.fail('owned probe did not retire');};

test('silent macOS subscriptions select the working backend and release the owned probe and budget',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'wb-native-watch-')));await writeFile(join(root,'file'),'source');
  const probes:string[]=[],backends:unknown[]=[],closed:string[]=[];
  const factory=createNativeWatcher({platform:'darwin',probeMs:20,entryBudget:10,subscribe:async(path,_callback,options)=>{
    if(path!==root)probes.push(path);else backends.push(options?.backend);
    return{unsubscribe:async()=>{closed.push(path);}};
  }});
  try{const owner=await factory.subscribe(root,()=>{});assert.deepEqual(backends,['kqueue']);assert.equal(factory.health().fallback,true);assert.equal(factory.health().reservedEntries,2);await until(()=>probes.every(p=>!existsSync(p)));await owner.unsubscribe();assert.equal(factory.health().reservedEntries,0);assert.equal(closed.filter(p=>p===root).length,1);}
  finally{await rm(root,{recursive:true,force:true});}
});

test('a healthy native event stream is kept and non-macOS subscriptions need no probe',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'wb-native-watch-')));let probes=0;
  try{const mac=createNativeWatcher({platform:'darwin',probeMs:200,subscribe:async(path,callback,options)=>{if(path!==root){probes++;setTimeout(()=>callback(null,[{path:join(path,'event'),type:'create'}]),5);}else assert.equal(options?.backend,undefined);return{unsubscribe:async()=>{}};}});
    await(await mac.subscribe(root,()=>{})).unsubscribe();assert.equal(mac.health().fallback,false);assert.equal(probes,1);
    const linux=createNativeWatcher({platform:'linux',subscribe:async path=>{assert.equal(path,root);return{unsubscribe:async()=>{}};}});await(await linux.subscribe(root,()=>{})).unsubscribe();assert.equal(linux.health().backend,'default');
  }finally{await rm(root,{recursive:true,force:true});}
});

test('late probes retire only their own watch and an over-budget fallback never opens a repository watch',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'wb-native-watch-')));await writeFile(join(root,'file'),'source');let release!:(value:{unsubscribe():Promise<void>})=>void,probe='',retired=0,opened=0;
  const factory=createNativeWatcher({platform:'darwin',probeMs:20,entryBudget:1,subscribe:async(path)=>{if(path===root){opened++;return{unsubscribe:async()=>{}};}probe=path;return new Promise(resolve=>{release=resolve;});}});
  try{await assert.rejects(factory.subscribe(root,()=>{}),/resource budget/);assert.equal(opened,0);assert.equal(factory.health().reservedEntries,0);assert.ok(existsSync(probe));release({unsubscribe:async()=>{retired++;}});await until(()=>retired===1&&!existsSync(probe));}
  finally{await rm(root,{recursive:true,force:true});}
});

test('a high inherited file limit cannot admit a large recursive fallback that crowds out Git',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'wb-native-budget-')));let opened=0;
  try{
    for(let i=0;i<5000;i+=100)await Promise.all(Array.from({length:100},(_,j)=>writeFile(join(root,'file-'+(i+j)),'')));
    const factory=createNativeWatcher({platform:'darwin',probeMs:20,subscribe:async path=>{if(path===root)opened++;return{unsubscribe:async()=>{}};}});
    await assert.rejects(factory.subscribe(root,()=>{}),/resource budget/);
    assert.equal(opened,0);assert.equal(factory.health().reservedEntries,0);assert.ok(factory.health().entryBudget!<=4096);
  }finally{await rm(root,{recursive:true,force:true});}
});

test('a growing admitted tree retires only its own native subscription and reservation',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'wb-native-growth-'))),other=await realpath(await mkdtemp(join(tmpdir(),'wb-native-other-')));
  const callbacks=new Map<string,Function>(),closed:string[]=[],errors:Error[]=[];
  const factory=createNativeWatcher({platform:'darwin',probeMs:20,entryBudget:10,subscribe:async(path,callback)=>{callbacks.set(path,callback);return{unsubscribe:async()=>{closed.push(path);}};}});
  try{
    const first=await factory.subscribe(root,error=>{if(error)errors.push(error);}),second=await factory.subscribe(other,()=>{});
    await Promise.all(Array.from({length:12},(_,i)=>writeFile(join(root,'new-'+i),'source')));
    callbacks.get(root)!(null,[{path:join(root,'new-0'),type:'create'}]);
    await until(()=>closed.includes(root));assert.equal(errors.length,1);assert.equal((errors[0] as any).code,'watcher_resource_budget');assert.ok(!closed.includes(other));assert.equal(factory.health().reservedEntries,1);
    await first.unsubscribe();await second.unsubscribe();assert.equal(factory.health().reservedEntries,0);assert.equal(closed.filter(p=>p===root).length,1);
  }finally{await rm(root,{recursive:true,force:true});await rm(other,{recursive:true,force:true});}
});

test('the verified macOS event backend remains subscribed through the first real registration', async (ctx) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'wb-native-probe-handoff-')));
  ctx.after(() => rm(root, { recursive: true, force: true }));
  let probe = false, retired = 0, opened = 0;
  const factory = createNativeWatcher({
    platform: 'darwin', probeMs: 250,
    subscribe: async (path, callback) => {
      if (path !== root) {
        probe = true;
        setImmediate(() => callback(null, [{ type: 'create', path: join(path, 'event') }]));
        return { unsubscribe: async () => { probe = false; retired++; } };
      }
      await new Promise(resolve => setImmediate(resolve));
      assert.ok(probe || opened, 'last native subscription disappeared before replacement was ready');
      opened++;
      return { unsubscribe: async () => { opened--; } };
    },
  });
  const first = await factory.subscribe(root, () => {});
  await until(() => retired === 1);
  assert.equal(opened, 1);
  await first.unsubscribe();
  assert.equal(opened, 0);
});

test('a verified watch probe retires once if opening the first real watch fails', async (ctx) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'wb-native-probe-failure-')));
  ctx.after(() => rm(root, { recursive: true, force: true }));
  let probe = '', retired = 0;
  const factory = createNativeWatcher({
    platform: 'darwin', probeMs: 100,
    subscribe: async (path, callback) => {
      if (path === root) throw new Error('watch failed');
      probe = path;
      setImmediate(() => callback(null, [{ type: 'create', path: join(path, 'event') }]));
      return { unsubscribe: async () => { retired++; } };
    },
  });
  await assert.rejects(factory.subscribe(root, () => {}), /watch failed/);
  assert.equal(factory.health().fallback, false);
  assert.ok(probe);
  await until(() => retired === 1 && !existsSync(probe));
  await assert.rejects(factory.subscribe(root, () => {}), /watch failed/);
  assert.equal(retired, 1);
});
