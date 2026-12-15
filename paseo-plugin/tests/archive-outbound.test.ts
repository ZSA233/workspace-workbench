import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { ArchiveOutbound } from '../server/archive-outbound.ts';
import { CommunicationsConnection } from '../server/communications-connection.ts';
import type { OutboundPreparation } from '../shared/outbound.ts';

const hash=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
const directory={action:'recipients' as const,sourceId:'dingtalk:fixture',query:'',kind:'all' as const};
const prepare={action:'prepare' as const,requestId:'initial',sourceId:directory.sourceId,snapshotId:hash('snapshot'),recipientId:hash('peer'),sender:'bot-first' as const,entries:[{workspaceId:'workspace',instance:'instance',path:'report.xlsx',version:'selected-version'}]};
async function fixture(options:{loseUpload?:boolean;loseSubmission?:boolean;unresolved?:boolean;expiredUpload?:boolean;wrongPeer?:boolean}={}){
 const root=await mkdtemp(join(tmpdir(),'wb-outbound-'));
 const uploads=new Map<string,any>(),submissions=new Map<string,any>(),requests:Array<{url:string;body:any}>=[];
 let loseSubmission=options.loseSubmission!==false,loseUpload=options.loseUpload||false,created=0,changedFile=false;
 const server=createServer(async(req,res)=>{
  try{
   assert.equal(req.headers.authorization,'Bearer fixture');
   const bytes=[];for await(const b of req)bytes.push(b);const raw=Buffer.concat(bytes);
   const input=req.headers['content-type']?.startsWith('multipart/form-data')?
    await new Request('http://fixture',{method:'POST',headers:{'Content-Type':req.headers['content-type']},body:raw} as any).formData():
    raw.length?JSON.parse(raw.toString()):undefined;
   requests.push({url:req.url!,body:input});
   let data:any;
   if(req.url==='/gateway/v2/archive/libraries/default/sources')data={items:[{id:'dingtalk:fixture',name:'DingTalk',provider:'dingtalk',enabled:true,credential:'private'}]};
   else if(req.url?.includes('/recipients?')){
    const query=new URL(req.url,'http://fixture').searchParams.get('query');
    data={snapshotId:hash(query||'snapshot'),expiresAt:Date.now()+(query==='expired'?-100:600000),complete:true,nextCursor:'',items:[
     {id:hash('peer'),kind:'direct',name:'Peer',userId:'staff-1'},
     {id:hash('chat'),kind:'direct',name:'Peer',conversationId:'conversation'},
     {id:hash('bad'),kind:'direct',name:'Peer',userId:'a,b',openDingTalkId:'open-2'},
     {id:hash('other'),kind:'direct',name:'Peer',openDingTalkId:'open-2'},
    ]};
   }
   else if(req.url?.endsWith('/files')){
    const form=input as FormData,file=(form as any).get('file'),content=Buffer.from(await file.arrayBuffer());
    assert.equal(content.length,Number((form as any).get('bytes')));
    assert.equal(hash(content),(form as any).get('sha256'));
    const id=hash((form as any).get('requestId'));
    data={id,name:(form as any).get('name'),bytes:content.length,sha256:hash(content),expiresAt:Date.now()+(options.expiredUpload&&uploads.size===0?-1:3600000)};
    uploads.set(id,data);
    if(loseUpload){loseUpload=false;res.destroy();return;}
   }else if(req.url?.endsWith('/previews')){
    if(options.unresolved){options.unresolved=false;res.setHeader('Content-Type','application/json');res.end(JSON.stringify({code:400,message:'outbound_person_unresolved'}));return;}
    const target=input.recipientId===hash('other')?{id:hash('other'),name:'Peer',kind:'direct',openDingTalkId:'open-2'}:{id:hash('peer'),name:'Peer',kind:'direct',userId:options.wrongPeer?'staff-3':'staff-1'};
    data={id:hash('preview'),accountId:'corp:user',sender:input.sender==='user'?'user':'bot',target,files:input.fileIds.map((id:string)=>uploads.get(id)),expiresAt:Date.now()+600000};
   }else if(req.url?.endsWith('/deliveries')&&req.method==='POST'){
    if(!submissions.has(input.requestId)){created++;submissions.set(input.requestId,{id:hash('delivery'),previewId:input.previewId,accountId:'corp:user',sender:'bot',target:{id:hash('peer'),name:'Peer',kind:'direct'},state:'complete',revision:1,files:[...uploads.values()].map(f=>({...f,state:'accepted',attempt:1})),execution:{state:'complete'}});}
    data=submissions.get(input.requestId);
    if(loseSubmission){loseSubmission=false;res.destroy();return;}
   }else if(req.url?.includes('/deliveries/'))data=[...submissions.values()][0];
   else throw Error('unexpected request '+req.url);
   res.setHeader('Content-Type','application/json');res.end(JSON.stringify({code:0,message:'ok',data}));
  }catch(error){res.statusCode=500;res.end(JSON.stringify({error:String(error)}));}
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const address=server.address();assert.ok(address&&typeof address==='object');
 const connection=new CommunicationsConnection({endpoint:`http://127.0.0.1:${address.port}/gateway`,projectId:'fixture'},()=> 'fixture');
 const bytes=Buffer.alloc(512*1024+37,17),reads:number[]=[];
 let valid=true;
 const connector=()=>new ArchiveOutbound(connection,root,'scope',async(entry,offset)=>{
  if(changedFile)throw Error('file_source_changed');
  assert.equal(entry.version,'selected-version');reads.push(offset);
  const chunk=bytes.subarray(offset,offset+512*1024);
  return {data:chunk.toString('base64'),size:bytes.length,offset,sha256:hash(chunk)};
 },()=>{if(!valid)throw Error('project_connection_changed');});
 return {connector,root,requests,reads,bytes,get created(){return created;},invalidate(){valid=false;},changeFile(){changedFile=true;},
  partial(){for(const job of submissions.values()){job.revision++;job.state='uncertain';job.files.forEach((file:any,i:number)=>{file.state=['failed','uncertain','accepted'][i];});}},
  async close(){connection.close();await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));await rm(root,{recursive:true,force:true});}};
}
async function prepared(client:ArchiveOutbound,id:string){
 for(let i=0;i<200;i++){
  const value=await client.request({action:'preparation',id}) as OutboundPreparation;
  if(value.state==='ready'||value.state==='failed')return value;
  await new Promise(resolve=>setTimeout(resolve,5));
 }
 throw Error('preparation did not settle');
}
test('recipient avatars use the current source account and bounded image bytes',async()=>{
 let account='corp:user',kind='avatar',mime='image/png',downloads=0;
 const root=await mkdtemp(join(tmpdir(),'wb-outbound-avatar-'));
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');
 let image=png;
 const server=createServer((req,res)=>{
  assert.equal(req.headers.authorization,'Bearer private-server-token');
  let data:unknown;
  if(req.url?.endsWith('/sources'))data={items:[{id:'dingtalk:fixture',provider:'dingtalk',enabled:true,status:{identity:{profile:'corp:user'}}}]};
  else if(req.url?.endsWith('/info'))data={sourceId:'dingtalk:fixture',sourceAccountId:account,state:'ready',kind};
  else {downloads++;res.setHeader('Content-Type',mime);res.end(image);return;}
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify({code:0,message:'ok',data}));
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();assert.ok(address&&typeof address==='object');
 const connection=new CommunicationsConnection({endpoint:`http://127.0.0.1:${address.port}`,projectId:'fixture'},()=> 'private-server-token');
 try{
  const client=new ArchiveOutbound(connection,root,'scope',async()=>{throw Error('avatars never read workspace files');},()=>{});
  const request={action:'avatar' as const,sourceId:'dingtalk:fixture',assetId:'photo'};
  assert.deepEqual(await client.request(request),{mimeType:'image/png',base64:png.toString('base64')});
  account='foreign:user';await assert.rejects(client.request(request),/avatar_scope/);assert.equal(downloads,1);
  account='corp:user';kind='file';await assert.rejects(client.request(request),/avatar_scope/);assert.equal(downloads,1);
  kind='avatar';mime='text/html';await assert.rejects(client.request(request),/avatar_content/);
  mime='image/png';image=Buffer.concat([png,Buffer.alloc(300*1024)]);
  assert.deepEqual(await client.request(request),{mimeType:'image/png',base64:image.toString('base64')});
  image=Buffer.alloc(1024*1024+1);await assert.rejects(client.request(request),/response_too_large/);
 }finally{connection.close();await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));await rm(root,{recursive:true,force:true});}
});
test('server connector uploads bounded workspace reads and retries a lost submit with its original identity',async()=>{
 const f=await fixture();try{
  const client=f.connector(),sources=await client.request({action:'sources'});
  assert.deepEqual(sources,[{id:'dingtalk:fixture',name:'DingTalk'}]);
  const request={action:'prepare' as const,requestId:'prepare',sourceId:'dingtalk:fixture',snapshotId:hash('snapshot'),recipientId:hash('peer'),sender:'bot-first' as const,entries:[{workspaceId:'workspace',instance:'instance',path:'报告.pdf',version:'selected-version'}]};
  await client.request(directory);
  const started=await client.request(request) as OutboundPreparation;
  const ready=await prepared(client,started.id);
  assert.equal(ready.state,'ready');assert.equal(ready.preview?.sender,'bot');
  assert.deepEqual(f.reads,[0,512*1024]);
  assert.equal(JSON.stringify(ready).includes('selected-version'),false);
  assert.equal(JSON.stringify(ready).includes('scope'),false);
  await assert.rejects(client.request({...request,entries:[{...request.entries[0],version:'new-version'}]}),/conflict/);
  await assert.rejects(client.request({action:'send',id:ready.id}));
  const recovered=await f.connector().request({action:'preparation',id:ready.id}) as OutboundPreparation;
  assert.equal(recovered.state,'sending');assert.equal(f.created,1);
  await assert.rejects(client.request({action:'retarget',id:ready.id,requestId:'uncertain',sourceId:request.sourceId,snapshotId:request.snapshotId,recipientId:hash('other')}),/not_retryable/);
  const delivered=await f.connector().request({action:'send',id:ready.id}) as OutboundPreparation;
  assert.equal(delivered.delivery?.state,'complete');assert.equal(f.created,1);
  const sends=f.requests.filter(r=>r.url.endsWith('/deliveries'));
  assert.equal(sends.length,2);assert.deepEqual(sends[0].body,sends[1].body);
  assert.deepEqual((await client.request({action:'history'}) as OutboundPreparation[]).map(j=>j.id),[ready.id]);
  assert.ok(f.requests.some(r=>r.url.includes('/sources/dingtalk%3Afixture/outbound/')));
 }finally{await f.close();}
});
test('connection changes stop preparation before a messaging request',async()=>{
 const f=await fixture();try{
  f.invalidate();
  await assert.rejects(f.connector().request({action:'sources'}),/connection_changed/);
  assert.equal(f.requests.length,0);
 }finally{await f.close();}
});
test('lost upload resumes with the same request and changed preview files cannot be submitted',async()=>{
 const f=await fixture({loseUpload:true});try{
  const client=f.connector();
  const request={action:'prepare' as const,requestId:'lost-upload',sourceId:'dingtalk:fixture',snapshotId:hash('snapshot'),recipientId:hash('peer'),sender:'bot-first' as const,entries:[{workspaceId:'workspace',instance:'instance',path:'report.pdf',version:'selected-version'}]};
  await client.request(directory);
  const started=await client.request(request) as OutboundPreparation;
  assert.equal((await prepared(client,started.id)).state,'failed');
  await client.request({action:'resume',id:started.id});
  const ready=await prepared(client,started.id);assert.equal(ready.state,'ready');
  const uploads=f.requests.filter(r=>r.url.endsWith('/files'));
  assert.equal(uploads.length,2);
  assert.equal(uploads[0].body.get('requestId'),uploads[1].body.get('requestId'));
  f.changeFile();
  await assert.rejects(client.request({action:'send',id:ready.id}),/file_source_changed/);
  assert.equal(f.created,0);
 }finally{await f.close();}
});
test('switching to user creates a new preview containing only definitely failed files',async()=>{
 const f=await fixture({loseSubmission:false});try{
  const client=f.connector(),entry={workspaceId:'workspace',instance:'instance',version:'selected-version'};
  await client.request(directory);
  const started=await client.request({action:'prepare',requestId:'partial',sourceId:'dingtalk:fixture',snapshotId:hash('snapshot'),recipientId:hash('peer'),sender:'bot-first',entries:['failed.pdf','unknown.png','accepted.docx'].map(path=>({...entry,path}))}) as OutboundPreparation;
  const ready=await prepared(client,started.id);
  const original=await client.request({action:'send',id:ready.id}) as OutboundPreparation;
  f.partial();
  const next=await client.request({action:'fallback-user',id:ready.id,requestId:'new-user-preview'}) as OutboundPreparation;
  const preview=await prepared(client,next.id);
  assert.equal(preview.preview?.sender,'user');
  assert.deepEqual(preview.preview?.files.map(file=>file.name),['failed.pdf']);
  const request=f.requests.filter(r=>r.url.endsWith('/previews')).at(-1)!.body;
  assert.equal(request.deliveryId,original.delivery?.id);
  assert.equal(request.snapshotId,undefined);
  assert.equal(f.created,1,'preview must never submit a replacement automatically');
 }finally{await f.close();}
});
test('chat-only, invalid, unseen, expired and cross-source identities fail before any file access',async()=>{
 const f=await fixture();try{
  const client=f.connector();
  await assert.rejects(client.request(prepare),/directory_conflict/);
  await client.request(directory);
  await client.request({...directory,query:'expired'});
  await assert.rejects(client.request({...prepare,snapshotId:hash('expired')}),/directory_conflict/);
  await assert.rejects(client.request({...prepare,sourceId:'other'}),/directory_conflict/);
  for(const id of ['chat','bad'])await assert.rejects(f.connector().request({...prepare,recipientId:hash(id)}),/person_unresolved/);
  assert.deepEqual(f.reads,[]);
  assert.ok(f.requests.every(r=>r.url.includes('/recipients?')));
  assert.deepEqual(await client.request({action:'history'}),[]);
 }finally{await f.close();}
});
for(const expiredUpload of [false,true])test('reselect after unresolved peer, expired upload = '+expiredUpload,async()=>{
 const f=await fixture({unresolved:true,expiredUpload});try{
  const client=f.connector();
  await client.request(directory);
  const first=await client.request(prepare) as OutboundPreparation;
  const failed=await prepared(client,first.id);
  assert.equal(failed.needsRecipient,true);
  await assert.rejects(client.request({action:'resume',id:first.id}),/directory_conflict/);
  const next=f.connector();
  await next.request({...directory,kind:'direct',query:'Peer'});
  const change={action:'retarget' as const,id:first.id,requestId:'reselect',sourceId:prepare.sourceId,snapshotId:hash('Peer'),recipientId:hash('other')};
  await assert.rejects(next.request({...change,sourceId:'other'}),/not_retryable/);
  const second=await next.request(change) as OutboundPreparation;
  const ready=await prepared(next,second.id);
  assert.equal(ready.preview?.target.openDingTalkId,'open-2');
  assert.equal(ready.preview?.files[0].name,'report.xlsx');
  assert.deepEqual(await next.request(change),ready);
  await assert.rejects(next.request({...change,recipientId:prepare.recipientId}),/request_conflict/);
  await assert.rejects(next.request({...change,id:second.id,requestId:'third'}),/not_retryable/);
  assert.equal(f.requests.filter(r=>r.url.endsWith('/files')).length,expiredUpload?2:1);
  assert.equal(f.created,0);
  assert.deepEqual(await next.request({action:'preparation',id:first.id}),failed);
 }finally{await f.close();}
});
test('changed file blocks reselect and same-name identity mismatch blocks preview',async()=>{
 const f=await fixture({wrongPeer:true});try{
  const client=f.connector();await client.request(directory);
  const first=await client.request(prepare) as OutboundPreparation;
  const failed=await prepared(client,first.id);
  assert.equal(failed.error,'outbound_directory_conflict');assert.equal(failed.preview,undefined);
  f.changeFile();
  const second=await client.request({action:'retarget',id:first.id,requestId:'retry',sourceId:prepare.sourceId,snapshotId:prepare.snapshotId,recipientId:hash('other')}) as OutboundPreparation;
  assert.equal((await prepared(client,second.id)).error,'file_source_changed');
  assert.equal(f.requests.filter(r=>r.url.endsWith('/previews')).length,1);
  assert.equal(f.created,0);
 }finally{await f.close();}
});
