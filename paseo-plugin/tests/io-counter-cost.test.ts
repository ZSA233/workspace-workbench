import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {IoStore} from '../server/io/store.ts';
import {withIo, startIo, type IoEvent} from '../server/io/context.ts';
import {statSync} from '../server/io/fs.ts';
import {ioFrequency} from '../shared/io-frequency.ts';

test('ordinary file calls keep exact counts, timings and errors across flush/minute boundaries without event details',()=>{
 const root=mkdtempSync(join(tmpdir(),'wb-counter-')),file=join(root,'sample');
 let now=Math.floor(Date.now()/60000)*60000,events=0;
 class Store extends IoStore { override record(event:IoEvent){events++;super.record(event);} }
 const store=new Store(join(root,'io.sqlite'),()=>now);writeFileSync(file,'sample');
 try{
  withIo(store,{project:'fixture',source:'space',trigger:'open'},()=>{
   for(let i=0;i<1000;i++)statSync(file);
   store.flush();
   statSync(file);now+=60000;statSync(file);
   assert.throws(()=>statSync(join(root,'missing')),/ENOENT/);
   const before=store.snapshot('fixture');
   assert.equal(before.totals.actual,1003);assert.equal(before.totals.failures,1);
   assert.ok(before.totals.durationMs>0);assert.equal(events,0);assert.equal(before.details.length,1);
   assert.equal(before.details[0].aggregate,true);assert.equal(before.details[0].actual,1003);
   assert.deepEqual(before.series?.file?.filter(m=>m.actual!==null&&m.actual>0).map(m=>m.actual),[1001,2]);
   assert.ok(before.groups.every(g=>g.source==='space'&&g.trigger==='open'));
   store.update({detailUntil:now+600000});statSync(file);
   assert.equal(events,1);assert.ok(store.snapshot().details.some(d=>!d.aggregate));
   now+=600001;statSync(file);assert.equal(events,1,'expired detail capture returns to aggregation');
   store.update({enabled:false});statSync(file);assert.equal(store.snapshot().totals.actual,1005);
  });
 }finally{store.close();rmSync(root,{recursive:true,force:true});}
});

test('a file completion counts once, and recording failures never change its business result',()=>{
 const root=mkdtempSync(join(tmpdir(),'wb-counter-fail-')),blocker=join(root,'blocker');
 writeFileSync(blocker,'owned fixture');const store=new IoStore(join(blocker,'io.sqlite'));
 try{
  withIo(store,{project:'fixture'},()=>{
   const end=startIo('file','stat');end();end();store.flush();
   rmSync(blocker);const file=join(root,'sample');writeFileSync(file,'sample');
   statSync(file);const data=store.snapshot();
   assert.equal(data.totals.actual,1);assert.ok(data.storage.dropped>=1);
  });
 }finally{store.close();rmSync(root,{recursive:true,force:true});}
});

test('only pending work schedules a five-second batch; idle recording never reschedules itself',t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const root=mkdtempSync(join(tmpdir(),'wb-counter-timer-')),file=join(root,'sample'),path=join(root,'io.sqlite');
 const store=new IoStore(path);writeFileSync(file,'sample');
 try{
  withIo(store,{project:'fixture'},()=>{for(let i=0;i<100;i++)statSync(file);});
  t.mock.timers.tick(4999);assert.equal((store as any).flushes,0);
  t.mock.timers.tick(1);assert.equal((store as any).flushes,1);
  const bytes=readFileSync(path);t.mock.timers.tick(60000);
  assert.equal((store as any).timer,undefined);assert.deepEqual(readFileSync(path),bytes);
 }finally{store.close();t.mock.timers.reset();rmSync(root,{recursive:true,force:true});}
});

test('frequency distinguishes a burst from continuous minute bins and never bridges unknown recording gaps',()=>{
 const bins=(values:Array<number|null>)=>values.map((actual,i)=>({at:i*60000,actual}));
 assert.deepEqual(ioFrequency(bins([0,10000,0,0])),{peak:10000,active:1,longest:1});
 assert.deepEqual(ioFrequency(bins([5,6,null,7,8,9])),{peak:9,active:5,longest:3});
 assert.deepEqual(ioFrequency([{at:0,actual:1},{at:120000,actual:1}]),{peak:1,active:2,longest:1});
 assert.deepEqual(ioFrequency(bins([null,null])),{peak:0,active:0,longest:0});
});
