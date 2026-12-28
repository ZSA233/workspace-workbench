import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { CommunicationsConnection } from '../server/communications-connection.ts';
import { DingTalkResources } from '../server/workspace-skills/dingtalk.ts';
import { WorkspaceSkillReads } from '../server/workspace-skills/reads.ts';

const flush=()=>new Promise<void>(resolve=>queueMicrotask(resolve));
const config={sourceId:'fixture-source',sourceAccountId:'fixture-account',connectionRevision:1,accessPolicy:'ask' as const};
const url='https://alidocs.dingtalk.com/i/nodes/fixture';
const cap={sourceId:config.sourceId,sourceAccountId:config.sourceAccountId,available:true,operations:[{operation:'documents.fetch',readOnly:true}]};

test('only direct DingTalk read/original HTTP requests receive 75 seconds, including cancellation',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const root=mkdtempSync(join(tmpdir(),'wb-read-budget-')),connection=new CommunicationsConnection({endpoint:'http://127.0.0.1',projectId:'fixture'},()=> 'fixture-token');
 let activeSignal:AbortSignal|undefined,complete:((value:Response)=>void)|undefined;
 t.mock.method(globalThis,'fetch',async(_url:unknown,init:RequestInit)=>{
  if(String(_url).endsWith('/capabilities'))return new Response(JSON.stringify({code:0,data:cap}),{headers:{'Content-Type':'application/json'}});
  activeSignal=init.signal!;
  return new Promise<Response>((resolve,reject)=>{complete=resolve;activeSignal!.addEventListener('abort',()=>reject(Error('fixture_http_aborted')),{once:true});});
 });
 try{
  const resource=new DingTalkResources(connection,config,root,'scope','agent',()=>{});
  for(const action of ['read','original']){
   activeSignal=undefined;const result=resource.request(action,{url,operation:'documents.fetch'});
   for(let n=0;n<30&&!activeSignal;n++)await flush();assert.ok(activeSignal);
   const signal=activeSignal as AbortSignal;
   t.mock.timers.tick(60001);assert.equal(signal.aborted,false,action+' must survive old HTTP/RPC limits');
   if(action==='read'){
    complete!(new Response(JSON.stringify({code:0,data:{...cap,state:'readable',readable:true,content:'after old deadline',diagnostic:{retryAfterMs:16000}}}),{headers:{'Content-Type':'application/json'}}));
    const value=await result as any;assert.equal(value.summary,'after old deadline');assert.equal(value.diagnostic.retryAfterMs,16000);
   }else{
    t.mock.timers.tick(14998);assert.equal(signal.aborted,false);t.mock.timers.tick(1);await assert.rejects(result,/fixture_http_aborted/);
   }
  }
  const controller=new AbortController(),cancelled=new DingTalkResources(connection,config,root,'cancel','agent',()=>{},undefined,controller.signal);
  activeSignal=undefined;const pending=cancelled.request('original',{url});for(let n=0;n<30&&!activeSignal;n++)await flush();controller.abort();await assert.rejects(pending,/fixture_http_aborted/);
 }finally{connection.close();rmSync(root,{recursive:true,force:true});}
});

test('capability/receipt/application HTTP requests retain the original 40-second default',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const connection=new CommunicationsConnection({endpoint:'http://127.0.0.1',projectId:'fixture'},()=> 'fixture-token');let signal:AbortSignal|undefined;
 t.mock.method(globalThis,'fetch',async(_url:unknown,init:RequestInit)=>{signal=init.signal!;return new Promise<Response>((_,reject)=>signal!.addEventListener('abort',()=>reject(Error('fixture_http_aborted')),{once:true}));});
 try{
  for(const [path,method]of [['sources/fixture/dingtalk/capabilities','GET'],['sources/fixture/dingtalk/access-requests?requestId=fixture','GET'],['sources/fixture/dingtalk/access-requests','POST']]){
   const response=connection.archive(path,method,method==='POST'?{requestId:'fixture'}:undefined);t.mock.timers.tick(39999);assert.equal(signal!.aborted,false);t.mock.timers.tick(1);await assert.rejects(response,/fixture_http_aborted/);
  }
 }finally{connection.close();}
});

test('slow reads complete through short owned result calls; other sessions cannot poll or cancel them',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});const reads=new WorkspaceSkillReads();let finish!:(value:unknown)=>void;
 try{
  const started=reads.start('session-a',signal=>new Promise(resolve=>{assert.equal(signal.aborted,false);finish=resolve;}));await flush();
  assert.equal(reads.poll('session-a',started.pending.id).ok,true);t.mock.timers.tick(65000);assert.ok((reads.poll('session-a',started.pending.id) as any).pending);
  assert.throws(()=>reads.poll('session-b',started.pending.id),/outside_session/);assert.throws(()=>reads.poll('session-b',started.pending.id,true),/outside_session/);
  finish({state:'readable',materialId:'fixture-material'});for(let n=0;n<5;n++)await flush();assert.deepEqual(reads.poll('session-a',started.pending.id),{ok:true,result:{state:'readable',materialId:'fixture-material'}});
  reads.poll('session-a',started.pending.id,true);assert.throws(()=>reads.poll('session-a',started.pending.id),/outside_session/);
 }finally{reads.close();}
});

test('read jobs have bounded concurrency, cancellation and expiry and are retired on plugin close',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});const reads=new WorkspaceSkillReads(),signals:AbortSignal[]=[];
 const pending=(signal:AbortSignal)=>new Promise<void>((_,reject)=>{signals.push(signal);signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true});});
 try{
  const jobs=Array.from({length:4},()=>reads.start('owner',pending));for(let n=0;n<3;n++)await flush();assert.throws(()=>reads.start('owner',pending),/busy/);
  reads.poll('owner',jobs[0].pending.id,true);assert.equal(signals[0].aborted,true);
  t.mock.timers.tick(180000);for(const signal of signals)assert.equal(signal.aborted,true);assert.throws(()=>reads.poll('owner',jobs[1].pending.id),/outside_session/);
  for(let n=0;n<5;n++)await flush();const next=reads.start('owner',pending);await flush();reads.close();assert.equal(signals.at(-1)!.aborted,true);assert.throws(()=>reads.poll('owner',next.pending.id),/outside_session/);assert.throws(()=>reads.start('owner',pending),/closed/);
 }finally{reads.close();}
});

test('bundled caller waits past one SDK deadline by polling and keeps application submission single-call',()=>{
 const helper=new URL('../skill-packages/host-call.mjs',import.meta.url).href;
 // Node can also write startup warnings to stderr, e.g. for the environment proxy.
 const marker='workbench-fixture-trace=';
 for(const action of ['read','original','write.receipt','access.submit']){
  const fixture=`
   const calls=[];let now=0,polls=0;Date.now=()=>now;
   globalThis.setTimeout=(callback,ms)=>{now+=ms===1000?35000:ms;queueMicrotask(callback);return 1;};
   globalThis.fetch=async(url,options)=>{
    if(String(url)!=='http://127.0.0.1:1234/mcp'||options.redirect!=='error')throw Error('fixture_gateway_changed');
    const call=JSON.parse(options.body).params;calls.push(call);
    const value=call.action==='access.submit'?{ok:true,result:{submissionState:'submitted',approvalState:'unknown'}}:
     call.action==='read.cancel'?{ok:true,cancelled:true}:
     call.action==='read.result'&&++polls===2?{ok:true,result:{state:'readable',materialId:'fixture-material'}}:{ok:true,pending:{id:'fixture-job'}};
    return new Response(JSON.stringify({result:{content:[{type:'text',text:JSON.stringify(value)}]}}));
   };
   process.argv[2]=process.argv[1];await import(${JSON.stringify(helper)});process.stderr.write('\\n'+${JSON.stringify(marker)}+JSON.stringify({calls,elapsed:now})+'\\n');
  `;
  const child=spawnSync(process.execPath,['--input-type=module','-e',fixture,JSON.stringify({action,input:{url,requestId:'fixture-request'}})],{encoding:'utf8',timeout:10000,env:{...process.env,WORKBENCH_SKILL_GATEWAY:JSON.stringify({url:'http://127.0.0.1:1234/mcp',headers:{Authorization:'Bearer fixture-gateway'}})}});
  assert.equal(child.status,0,child.stderr);
  const traces=child.stderr.split(/\r?\n/).filter(line=>line.startsWith(marker));
  assert.equal(traces.length,1,child.stderr);
  const result=JSON.parse(child.stdout),trace=JSON.parse(traces[0].slice(marker.length));
  if(action==='access.submit'){
   assert.equal(result.result.approvalState,'unknown');assert.deepEqual(trace.calls.map((call:any)=>call.action),['access.submit']);assert.equal(trace.calls[0].input._workbenchReadProtocol,undefined);
  }else{
   assert.equal(result.result.materialId,'fixture-material');assert.equal(trace.elapsed,70000);assert.deepEqual(trace.calls.map((call:any)=>call.action),[action,'read.result','read.result','read.cancel']);assert.equal(trace.calls[0].input._workbenchReadProtocol,1);
  }
 }
});
