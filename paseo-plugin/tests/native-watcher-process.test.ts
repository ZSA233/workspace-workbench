import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,writeFile,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {isolatedKqueueSubscribe,nativeWatcherProcessHealth} from '../server/backend/native-watcher-process.ts';
import {command} from '../server/backend/process.ts';

test('native descriptors stay outside the Git owner and the idle read-only helper exits', {skip:process.platform!=='darwin'},async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'wb-watch-process-')));let subscription:{unsubscribe():Promise<void>}|undefined;
  try{
    for(let i=0;i<1000;i+=100)await Promise.all(Array.from({length:100},(_,j)=>writeFile(join(root,'file-'+(i+j)),'source')));
    const before=(await readdir('/dev/fd')).length;
    subscription=await isolatedKqueueSubscribe(root,()=>{});
    for(let i=0;i<100&&(nativeWatcherProcessHealth().openDescriptors||0)<1000;i++)await new Promise(r=>setTimeout(r,10));
    const active=nativeWatcherProcessHealth();assert.ok(active.pid&&active.pid!==process.pid);assert.ok(active.openDescriptors!>=1000);
    assert.ok((await readdir('/dev/fd')).length<=before+10);assert.match((await command('git',['--version'],{cwd:root})).stdout,/git version/);
    await subscription.unsubscribe();for(let i=0;i<300&&nativeWatcherProcessHealth().pid;i++)await new Promise(r=>setTimeout(r,10));
    assert.equal(nativeWatcherProcessHealth().pid,null);
  }finally{await subscription?.unsubscribe();await rm(root,{recursive:true,force:true});}
});

test('descriptor pressure retires the isolated helper and a fresh subscription still works', {skip:process.platform!=='darwin'},async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'wb-watch-pressure-'))),small=await realpath(await mkdtemp(join(tmpdir(),'wb-watch-recovery-')));let first:{unsubscribe():Promise<void>}|undefined,second:{unsubscribe():Promise<void>}|undefined;const errors:Error[]=[],events:string[]=[];
  try{
    for(let i=0;i<6500;i+=100)await Promise.all(Array.from({length:100},(_,j)=>writeFile(join(root,'file-'+(i+j)),'source')));
    first=await isolatedKqueueSubscribe(root,error=>{if(error)errors.push(error);});
    for(let i=0;i<500&&!errors.length;i++)await new Promise(r=>setTimeout(r,10));assert.equal((errors[0] as any)?.code,'watcher_resource_budget');
    await first.unsubscribe();await writeFile(join(small,'source'),'initial');
    second=await isolatedKqueueSubscribe(small,(error,changes)=>{assert.ifError(error);events.push(...changes.map(e=>e.path));});
    await writeFile(join(small,'source'),'updated');for(let i=0;i<300&&!events.length;i++)await new Promise(r=>setTimeout(r,10));assert.ok(events.includes(join(small,'source')));
    assert.match((await command('git',['--version'],{cwd:small})).stdout,/git version/);assert.equal(errors.length,1);
  }finally{await first?.unsubscribe();await second?.unsubscribe();await rm(root,{recursive:true,force:true});await rm(small,{recursive:true,force:true});}
});
