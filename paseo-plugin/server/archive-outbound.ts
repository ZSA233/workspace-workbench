import { createHash } from 'node:crypto';
import { File as NodeFile } from 'node:buffer';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from './io/fs.ts';
import { join } from 'node:path';
import type { CommunicationsConnection } from './communications-connection.ts';
import { outboundFileName, outboundIdentity, recipientError } from '../shared/outbound.ts';
import type { OutboundDelivery, OutboundFile, OutboundPage, OutboundPreparation, OutboundPreview, OutboundRequest, OutboundSource } from '../shared/outbound.ts';

type Prepare=Extract<OutboundRequest,{action:'prepare'}>;
type Job=OutboundPreparation & {scope:string;request:Prepare;uploaded:OutboundFile[];retryOf?:string;originId?:string;selection?:Selection};
type ReadFile=(entry:Prepare['entries'][number],offset:number)=>Promise<{data:string;sha256:string;size:number;offset:number}>;
const digest=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
const flights=new Map<string,Promise<void>>();
const active=new Set<string>();

// RPC handlers are short-lived. Keep only bounded, scoped fingerprints of
// directory results across calls, never a local address book or name mapping.
type Selection={expiresAt:number;fingerprint:string};
const directory=new Map<string,Selection>();
const directoryKey=(root:string,source:string,snapshot:string,id:string)=>digest(JSON.stringify([root,source,snapshot,id]));
function rememberPage(root:string,source:string,page:OutboundPage){
 if(!Number.isFinite(page.expiresAt)||page.expiresAt<=Date.now())return;
 for(const row of page.items){
  const identity=outboundIdentity(row);
  const key=directoryKey(root,source,page.snapshotId,row.id);
  directory.set(key,{expiresAt:page.expiresAt,fingerprint:identity?digest(identity):''});
  if(directory.size>10000)directory.delete(directory.keys().next().value!);
 }
}
function needsRecipient(job:Job){
 return !job.retryOf&&!job.delivery&&!job.preview&&job.state==='failed'&&
  (!job.selection||job.selection.expiresAt<=Date.now()||recipientError(job.error||''));
}

/** Only this connector transfers bytes to the independent messaging service. */
export class ArchiveOutbound {
 private root:string;
 private connection:CommunicationsConnection;
 private scope:string;
 private readFile:ReadFile;
 private current:()=>void;
 constructor(connection:CommunicationsConnection,root:string,scope:string,readFile:ReadFile,current:()=>void){
  this.connection=connection;this.scope=scope;this.readFile=readFile;this.current=current;
  this.root=join(root,'extensions','outbound',digest(scope));
 }
 private path(sourceId:string,suffix:string){return 'libraries/'+encodeURIComponent(this.connection.config.libraryId||'default')+'/sources/'+encodeURIComponent(sourceId)+'/outbound/'+suffix;}
 private file(id:string){if(!/^[a-f0-9]{64}$/.test(id))throw Error('invalid_outbound_id');return join(this.root,id+'.json');}
 private save(job:Job){
  mkdirSync(this.root,{recursive:true,mode:0o700});
  const path=this.file(job.id),temp=path+'.tmp';
  if(existsSync(path)){
   const current=this.load(job.id);
   if(current.delivery&&job.delivery&&current.delivery.id===job.delivery.id&&current.delivery.revision>job.delivery.revision)job.delivery=current.delivery;
  }
  job.updatedAt=Date.now();writeFileSync(temp,JSON.stringify(job),{mode:0o600});renameSync(temp,path);
  const indexPath=join(this.root,'index.json');
  const prior=existsSync(indexPath)?JSON.parse(readFileSync(indexPath,'utf8')):{version:1,items:[]};
  if(prior.version!==1||!Array.isArray(prior.items))throw Error('outbound_history_invalid');
  const items=[{id:job.id,updatedAt:job.updatedAt},...prior.items.filter((r:{id:string})=>r.id!==job.id)].slice(0,1000);
  writeFileSync(indexPath+'.tmp',JSON.stringify({...prior,items}),{mode:0o600});renameSync(indexPath+'.tmp',indexPath);
 }
 private load(id:string):Job{const path=this.file(id);if(!existsSync(path))throw Error('outbound_preparation_missing');const job=JSON.parse(readFileSync(path,'utf8')) as Job;if(job.scope!==this.scope||job.id!==id)throw Error('outbound_connection_changed');return job;}
 private view(job:Job):OutboundPreparation{
  const {scope,request,uploaded,retryOf,originId,selection,...view}=job;
  if(view.state==='preparing'&&!flights.has(this.file(job.id)))return this.view({...job,state:'failed',error:'准备已中断，可继续准备原文件'});
  if(needsRecipient(job))return {...view,needsRecipient:true};
  return view;
 }
 async sources():Promise<OutboundSource[]>{
  const result=await this.connection.archive<{items:Array<{id:string;name?:string;provider:string;enabled:boolean}>}>('libraries/'+encodeURIComponent(this.connection.config.libraryId||'default')+'/sources');
  return result.items.filter(s=>s.provider==='dingtalk'&&s.enabled).map(s=>({id:s.id,name:s.name||s.id}));
 }
 async request(input:OutboundRequest):Promise<unknown>{
  this.current();
  switch(input.action){
   case 'sources':return this.sources();
   case 'capabilities':return this.connection.archive(this.path(input.sourceId,'capabilities'));
   case 'avatar':{
    const library='libraries/'+encodeURIComponent(this.connection.config.libraryId||'default');
    const sources=await this.connection.archive<{items:Array<{id:string;provider:string;enabled:boolean;status?:{identity?:{profile?:string}}}>}>(library+'/sources');
    const source=sources.items.find(s=>s.id===input.sourceId&&s.provider==='dingtalk'&&s.enabled);
    if(!source?.status?.identity?.profile)throw Error('outbound_avatar_scope');
    const assetPath=library+'/assets/'+encodeURIComponent(input.assetId);
    const asset=await this.connection.archive<{kind:string;state:string;sourceId:string;sourceAccountId:string}>(assetPath+'/info');
    if(asset.kind!=='avatar'||asset.state!=='ready'||asset.sourceId!==source.id||asset.sourceAccountId!==source.status.identity.profile)throw Error('outbound_avatar_scope');
    const data=await this.connection.bytes('/v2/archive/'+assetPath,'GET',undefined,1024*1024);
    if(!['image/png','image/jpeg','image/gif','image/webp'].includes(data.mimeType)||!data.bytes.length)throw Error('outbound_avatar_content');
    return {mimeType:data.mimeType,base64:data.bytes.toString('base64')};
   }
   case 'recipients':{
    const query=new URLSearchParams({query:input.query,kind:input.kind,limit:'50'});
    if(input.cursor)query.set('cursor',input.cursor);
    const page=await this.connection.archive<OutboundPage>(this.path(input.sourceId,'recipients?'+query));
    this.current();rememberPage(this.root,input.sourceId,page);
    return page;
   }
   case 'prepare':return this.begin(input);
   case 'retarget':{
    const original=this.load(input.id);
    if(original.state==='preparing'&&!flights.has(this.file(original.id)))original.state='failed';
    if(original.sourceId!==input.sourceId||!needsRecipient(original))throw Error('outbound_preparation_not_retryable');
    return this.begin({...original.request,requestId:input.requestId,snapshotId:input.snapshotId,recipientId:input.recipientId},original);
   }
   case 'resume':{
    const job=this.load(input.id);
    if(!['preparing','failed'].includes(job.state))throw Error('outbound_preparation_not_retryable');
    this.start(job);return this.view(job);
   }
   case 'preparation':{
    const job=this.load(input.id);
    if(job.delivery){job.delivery=await this.connection.archive<OutboundDelivery>(this.path(job.sourceId,'deliveries/'+encodeURIComponent(job.delivery.id)));this.save(job);}
    return this.view(job);
   }
   case 'fallback-user':{
    const original=this.load(input.id);
    if(!original.delivery||original.delivery.sender!=='bot')throw Error('outbound_fallback_unavailable');
    const id=digest(input.requestId);
    if(existsSync(this.file(id))){
     const prior=this.load(id);
     if(prior.retryOf!==original.delivery.id||prior.sourceId!==original.sourceId)throw Error('outbound_request_conflict');
     return this.view(prior);
    }
    const latest=await this.connection.archive<OutboundDelivery>(this.path(original.sourceId,'deliveries/'+encodeURIComponent(original.delivery.id)));
    const failed=new Set(latest.files.filter(f=>f.state==='failed').map(f=>f.id));
    if(!failed.size)throw Error('outbound_no_failed_files');
    const uploaded=original.uploaded.filter(f=>failed.has(f.id));
    const job:Job={id,scope:this.scope,sourceId:original.sourceId,state:'preparing',retryOf:latest.id,
     request:{...original.request,requestId:input.requestId,sender:'user',entries:original.request.entries.filter((_,i)=>failed.has(original.uploaded[i]?.id))},
     uploaded,files:uploaded.map(f=>({name:f.name,bytes:f.bytes})),updatedAt:Date.now()};
    this.save(job);this.start(job);return this.view(job);
   }
   case 'send':{
    const job=this.load(input.id);
    if(job.delivery)return this.view(job);
    if(!job.preview||!['ready','sending'].includes(job.state))throw Error('outbound_preview_unavailable');
    if(job.state==='ready'){
     for(const entry of job.request.entries){await this.readFile(entry,0);this.current();}
    }
    // Persist this exact submit identity before the network request. A lost
    // response can only retry the same idempotent request, never a new preview.
    job.state='sending';this.save(job);this.current();
    job.delivery=await this.connection.archive<OutboundDelivery>(this.path(job.sourceId,'deliveries'),'POST',{requestId:'workbench-send:'+job.id,previewId:job.preview.id});
    job.state='submitted';this.save(job);return this.view(job);
   }
   case 'control':{
    const job=this.load(input.id);if(!job.delivery)throw Error('outbound_delivery_unavailable');
    job.delivery=await this.connection.archive<OutboundDelivery>(this.path(job.sourceId,'deliveries/'+encodeURIComponent(job.delivery.id)+'/actions'),'POST',{requestId:input.requestId,revision:input.revision,action:input.command});
    this.save(job);return this.view(job);
   }
   case 'history':{
    const indexPath=join(this.root,'index.json');if(!existsSync(indexPath))return [];
    const index=JSON.parse(readFileSync(indexPath,'utf8'));
    if(index.version!==1||!Array.isArray(index.items))throw Error('outbound_history_invalid');
    return index.items.slice(0,30).map((r:{id:string})=>this.view(this.load(r.id)));
   }
  }
 }
 private begin(request:Prepare,original?:Job){
  const id=digest(request.requestId);
  if(existsSync(this.file(id))){
   const prior=this.load(id);
   if(prior.originId!==original?.id||JSON.stringify(prior.request)!==JSON.stringify(request))throw Error('outbound_request_conflict');
   return this.view(prior);
  }
  const selection=directory.get(directoryKey(this.root,request.sourceId,request.snapshotId,request.recipientId));
  if(!selection||selection.expiresAt<=Date.now())throw Error('outbound_directory_conflict');
  if(!selection.fingerprint)throw Error('outbound_person_unresolved');
  const uploaded:OutboundFile[]=[];
  for(const file of original?.uploaded||[]){
   if(!(file.expiresAt>Date.now()))break;
   uploaded.push(file);
  }
  const job:Job={id,scope:this.scope,sourceId:request.sourceId,state:'preparing',request,selection,originId:original?.id,uploaded,
   files:request.entries.map((e,i)=>({name:outboundFileName(e.path),bytes:uploaded[i]?.bytes||0})),updatedAt:Date.now()};
  this.start(job);return this.view(job);
 }
 private start(job:Job){
  const key=this.file(job.id);if(flights.has(key))return;
  if(needsRecipient(job)||(!job.retryOf&&(!job.selection||job.selection.expiresAt<=Date.now())))throw Error('outbound_directory_conflict');
  if(active.has(this.root))throw Error('outbound_preparation_busy');
  active.add(this.root);job.state='preparing';delete job.error;this.save(job);
  const promise=this.prepare(job).catch(error=>{job.state='failed';job.error=error instanceof Error?error.message:String(error);this.save(job);}).finally(()=>{flights.delete(key);active.delete(this.root);});
  flights.set(key,promise);
 }
 private async prepare(job:Job){
  const request=job.request;
  if(job.originId){
   for(const entry of request.entries.slice(0,job.uploaded.length)){await this.readFile(entry,0);this.current();}
  }
  for(let i=job.uploaded.length;i<request.entries.length;i++){
   this.current();if(this.connection.signal.aborted)throw Error('outbound_connection_changed');
   const entry=request.entries[i],parts:Uint8Array[]=[],hash=createHash('sha256');
   let offset=0,size=-1;
   do {
    const chunk=await this.readFile(entry,offset);this.current();
    const bytes=Buffer.from(chunk.data,'base64');
    if(chunk.offset!==offset||digest(bytes)!==chunk.sha256||!bytes.length||chunk.size<=0||chunk.size>20*1024*1024||size>=0&&chunk.size!==size||offset+bytes.length>chunk.size)throw Error('outbound_file_conflict');
    size=chunk.size;parts.push(bytes);hash.update(bytes);offset+=bytes.length;
   } while(offset<size);
   const name=outboundFileName(entry.path);
   const form=new FormData(),sha256=hash.digest('hex');
   form.append('requestId','workbench-upload:'+job.id+':'+i);
   form.append('name',name);form.append('sha256',sha256);form.append('bytes',String(size));
   form.append('file',new NodeFile([Buffer.concat(parts)],name,{type:'application/octet-stream'}));
   this.current();
   const uploaded=await this.connection.archive<OutboundFile>(this.path(job.sourceId,'files'),'POST',form);
   if(uploaded.bytes!==size||uploaded.name!==name||uploaded.sha256!==sha256)throw Error('outbound_upload_conflict');
   job.uploaded.push(uploaded);job.files[i]={name,bytes:size};this.save(job);
  }
  this.current();
  const preview=await this.connection.archive<OutboundPreview>(this.path(job.sourceId,'previews'),'POST',{
   requestId:'workbench-preview:'+job.id,...(job.retryOf?{deliveryId:job.retryOf}:{snapshotId:request.snapshotId,recipientId:request.recipientId}),sender:request.sender,fileIds:job.uploaded.map(f=>f.id),
  });
  if(!job.retryOf&&(preview.target.id!==request.recipientId||digest(outboundIdentity(preview.target)||'')!==job.selection?.fingerprint))throw Error('outbound_directory_conflict');
  job.preview=preview;
  job.state='ready';this.save(job);
 }
}
