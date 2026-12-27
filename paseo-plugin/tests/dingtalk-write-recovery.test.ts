import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DingTalkResources } from '../server/workspace-skills/dingtalk.ts';
import { hash } from '../server/workspace-skills/installations.ts';
import type { CommunicationsConnection } from '../server/communications-connection.ts';

const folder='https://alidocs.dingtalk.com/i/nodes/folder';
const doc='https://alidocs.dingtalk.com/i/nodes/doc';
const sync={operation:'documents.sync',url:doc,requestId:'first',input:{content:'old'}};
const create={operation:'documents.create',url:folder,requestId:'create',input:{name:'Report',content:'old'}};
const next={...sync,requestId:'second',input:{content:'new'}};

function fixture(t:test.TestContext){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'wb-reconcile-')));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const config={connectionRevision:1,sourceAccountId:'account',sourceId:'source',allowWrites:true,defaultFolderUrl:folder,accessPolicy:'ask' as const};
 const calls:string[]=[];
 const state={
  writes:0,staged:0,reads:0,drop:false,execute:true,independent:true,
  lookup:async(row:any)=>row,
  reconcile:async(row:any)=>({...row,state:'verified',result:{verification:{observedOnly:true}}}),
 };
 const receipts=new Map<string,any>();
 const connection={
  config:{libraryId:'default'},
  async archive(path:string,method='GET',body?:any){
   const url=new URL(path,'http://fixture');
   if(path.endsWith('/capabilities'))return {...config,available:true,independentFolderChildren:state.independent,writeOperations:['documents.create','documents.sync','files.upload','folders.create'].map(operation=>({operation,readOnly:false}))};
   if(path.endsWith('/files')){
    state.staged++;
    return {id:'stage',sha256:hash(Buffer.from('data')),bytes:4};
   }
   if(path.endsWith('/write')){
    assert.equal(method,'POST');
    const row={id:'op-'+(++state.writes),state:'uncertain',request:structuredClone(body),libraryId:'default',sourceId:'source',
      sourceAccountId:'account',requestId:body.requestId,operation:body.operation,url:body.url,error:'capability_interrupted_receipt'};
    receipts.set(row.requestId,row);
    if(state.drop)throw Error('deadline');
    return row;
   }
   if(url.pathname.endsWith('/writes')){
    assert.equal(method,'GET');state.reads++;
    return state.lookup(receipts.get(url.searchParams.get('requestId')!));
   }
   assert.equal(method,'POST');
   assert.deepEqual(body,{});
   calls.push(path);
   const row=[...receipts.values()].find(row=>url.pathname.endsWith('/'+row.id+'/reconcile'));
   assert.ok(row);
   return state.reconcile(row);
  },
 } as unknown as CommunicationsConnection;
 const open=(agent='a')=>new DingTalkResources(connection,config,root,'private-'+agent,agent,()=>{},async()=>{
  if(!state.execute)throw Error('not_executing');
 },undefined,root,'shared');
 const request=(action:string,input:Record<string,unknown>)=>open().request(action,input) as Promise<any>;
 return {state,calls,request,open,root};
}

test('a different sync recovers the interrupted revision before the single new write',async t=>{
 const {request,state,calls}=fixture(t);
 state.drop=true;
 assert.equal((await request('write',sync)).state,'unknown');
 state.drop=false;
 await assert.rejects(request('write',{...sync,requestId:'replacement'}),/pending.*first/);
 assert.equal(state.reads,0);
 await request('write',next);
 assert.deepEqual(calls,['libraries/default/capability-operations/op-1/reconcile']);
 assert.equal(state.writes,2);
 const result=await request('write.receipt',{requestId:'first'});
 assert.equal(result.state,'verified');
 assert.equal(result.result.verification.observedOnly,true);
 assert.equal(state.reads,1);
 await request('write',sync);
 assert.equal(state.writes,2);
});

test('unverified scope and changed content never unlock or replay the old request',async t=>{
 const {request,state,calls}=fixture(t);
 await request('write',sync);
 for(const bad of [{id:'../unsafe'},{id:'different'},{sourceAccountId:'other'},{libraryId:'other'},{url:folder},{request:{}}]){
  state.lookup=async row=>({...row,...bad});
  const r=await request('write.receipt',{requestId:'first'});
  assert.equal(r.diagnostic,'skill_write_receipt_scope_changed');
 }
 assert.equal(calls.length,0);
 state.lookup=async row=>row;
 state.execute=false;
 assert.equal((await request('write.receipt',{requestId:'first'})).diagnostic,'not_executing');
 assert.equal(calls.length,0);
 state.execute=true;
 for(const reconcile of [async(row:any)=>row,async(row:any)=>({...row,state:'verified',sourceId:'other'}),async()=>{throw Error('timeout');}]){
  state.reconcile=reconcile;
  await assert.rejects(request('write',next),/pending.*first/);
 }
 assert.equal(state.writes,1);
 assert.equal(calls.length,3);
});

test('concurrent late GET cannot revive an archived receipt in a shared project',async t=>{
 const {open,state,calls}=fixture(t);
 const a=open(),b=open('b');
 await a.request('write',sync);
 let notify!:()=>void, resume!:()=>void;
 const entered=new Promise<void>(resolve=>{notify=resolve;});
 const release=new Promise<void>(resolve=>{resume=resolve;});
 state.lookup=async row=>{
  if(state.reads===1){notify();await release;return {...row,state:'dispatching'};}
  return row;
 };
 const slow=a.request('write.receipt',{requestId:'first'});
 await entered;
 const done=await b.request('write.receipt',{requestId:'first'}) as any;
 resume();
 assert.equal(done.state,'verified');
 assert.equal((await slow as any).state,'verified');
 assert.equal(calls.length,1);
 await a.request('write',next);
 assert.equal(state.writes,2);
});

test('folder uncertainty only blocks the same child, including staged uploads',async t=>{
 const {request,state,calls,root}=fixture(t);
 await request('write',create);
 await assert.rejects(request('write',{...create,requestId:'again',input:{name:' report ',content:'different'}}),/pending.*create/);
 writeFileSync(join(root,'Report'),'data');
 writeFileSync(join(root,'Other.md'),'data');
 await assert.rejects(request('upload',{requestId:'same',filePath:'Report'}),/pending.*create/);
 state.independent=false;
 await assert.rejects(request('upload',{requestId:'old-service',filePath:'Other.md'}),/pending.*create/);
 state.independent=true;
 assert.equal(state.staged,0);
 await request('upload',{requestId:'upload',filePath:'Other.md'});
 await assert.rejects(request('upload',{requestId:'again',filePath:'Other.md'}),/pending.*upload/);
 await request('write',{...create,requestId:'new',input:{name:'Notes',content:'new'}});
 assert.equal(state.writes,3);
 assert.equal(state.staged,1);
 await assert.rejects(request('write.receipt',{requestId:'upload',observedUrl:doc}),/requires_create/);
 await assert.rejects(request('write.receipt',{requestId:'create',observedUrl:'https://example.org/doc'}),/url_unsupported/);
 await request('write.receipt',{requestId:'create',observedUrl:doc});
 assert.deepEqual(calls,['libraries/default/capability-operations/op-1/reconcile?observedUrl='+encodeURIComponent(doc)]);
});

test('missing receipts and an in-flight operation never trigger reconciliation',async t=>{
 const {request,state,calls}=fixture(t);
 await request('write',sync);
 state.lookup=async()=>{throw Error('not_found');};
 assert.equal((await request('write.receipt',{requestId:'first'})).diagnostic,'not_found');
 state.lookup=async row=>({...row,state:'dispatching'});
 const old=await request('write.receipt',{requestId:'first'});
 assert.equal(old.state,'uncertain');
 assert.equal(calls.length,0);
 assert.equal(state.writes,1);
});
