import { basename,join,relative,resolve } from 'node:path';
import { File as NodeFile } from 'node:buffer';
import { constants,existsSync,lstatSync,openSync,closeSync,fstatSync,readSync,readFileSync,writeFileSync,renameSync,mkdirSync,readdirSync,realpathSync } from '../io/fs.ts';
import { randomUUID } from 'node:crypto';
import { hash,within } from './installations.ts';
import type { DingTalkResources } from './dingtalk.ts';
const MAX_FILE=20*1024*1024;
const MAX_CONTENT=256*1024;
type Attempt={requestId:string;serviceRequestId:string;scope:string;agentId:string;sourceAccountId:string;body:Record<string,any>;identity:string;state:'sending'|'unknown'|'received';receipt?:any;diagnostic?:string};
const canonical=(value:any):any=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
const identity=(value:unknown)=>hash(JSON.stringify(canonical(value)));
const text=(value:unknown)=>{if(typeof value!=='string'||!value.trim()||value.length>512||value.includes('\0'))throw Error('skill_write_input_invalid');return value;};
function validateName(value:unknown,max:number){
 if(typeof value!=='string'||!value.trim()||Array.from(value).length>max||/[\0\r\n]/.test(value))throw Error('skill_write_name_invalid');
}
function validateWrite(operation:string,args:Record<string,unknown>,upload:boolean){
 if(args.workspaceId!==undefined&&(typeof args.workspaceId!=='string'||!/^[-A-Za-z0-9_]{1,128}$/.test(args.workspaceId)))throw Error('skill_write_workspace_invalid');
 if(operation==='files.upload'){if(!upload&&(typeof args.fileId!=='string'||!args.fileId))throw Error('skill_write_file_required');return;}
 if(operation==='folders.create'){validateName(args.name,50);return;}
 if(operation==='files.rename'){validateName(args.name,200);return;}
 if(operation==='files.move')return;
 if(operation==='documents.create'||operation==='documents.append'||operation==='documents.sync'){
  if(typeof args.content!=='string'||!args.content.trim()||Buffer.byteLength(args.content)>MAX_CONTENT)throw Error('skill_write_content_invalid');
  if(operation==='documents.create')validateName(args.name,200);
  return;
 }
 if(operation==='documents.update'){
  const root=args.jsonml,encoded=JSON.stringify(root)?.replace(/[<>&\u2028\u2029]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
  if(!Number.isSafeInteger(args.expectedRevision)||Number(args.expectedRevision)<1||!Array.isArray(root)||root[0]!=='root'||!root[1]||typeof root[1]!=='object'||Array.isArray(root[1])||!encoded||Buffer.byteLength(encoded)>24000)throw Error('skill_write_revision_or_jsonml_invalid');
  return;
 }
 throw Error('skill_write_operation_unavailable');
}

/** A bounded snapshot in the exact session directory, without following symlinks. */
export function skillLocalFile(cwd:string|undefined,value:unknown,max=MAX_FILE){
 if(!cwd||typeof value!=='string'||!value||value.length>4096)throw Error('skill_local_file_required');
 const file=resolve(cwd,value);if(!within(cwd,file)||file===cwd||realpathSync(cwd)!==cwd)throw Error('skill_local_file_outside_session');
 let cursor=cwd;for(const part of relative(cwd,file).split('/')){cursor=join(cursor,part);const stat=lstatSync(cursor);if(stat.isSymbolicLink())throw Error('skill_local_file_symlink');}
 const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW);
 try{
  const stat=fstatSync(fd);if(!stat.isFile()||stat.size<1||stat.size>max)throw Error('skill_local_file_limit');
  const buffer=Buffer.alloc(max+1);let size=0;
  while(size<buffer.length){const n=readSync(fd,buffer,size,buffer.length-size,null);if(!n)break;size+=n;}
  if(size>max||size!==stat.size)throw Error('skill_local_file_changed');
  return {bytes:buffer.subarray(0,size),name:basename(file)};
 }finally{closeSync(fd);}
}

export class DingTalkWrites{
 readonly r:DingTalkResources;readonly root:string;
 constructor(resource:DingTalkResources){this.r=resource;this.root=join(resource.stateRoot,'workspace-skills','writes',hash(resource.scope));}
 file(id:string){return join(this.root,hash(id)+'.json');}
 load(id:string):Attempt|null{
  if(!existsSync(this.file(id)))return null;const row=JSON.parse(readFileSync(this.file(id),'utf8')) as Attempt;
  if(row.scope!==this.r.scope||row.agentId!==this.r.agentId||row.sourceAccountId!==this.r.config.sourceAccountId||row.requestId!==id)throw Error('skill_write_scope_changed');return row;
 }
 save(row:Attempt){mkdirSync(this.root,{recursive:true,mode:0o700});const file=this.file(row.requestId),temp=file+'.'+randomUUID();writeFileSync(temp,JSON.stringify(row),{mode:0o600});renameSync(temp,file);}
 view(row:Attempt){return {requestId:row.requestId,state:row.receipt?.state||row.state,operationId:row.receipt?.id,operation:row.body.operation,url:row.receipt?.result?.url||row.body.url,result:row.receipt?.result,diagnostic:row.diagnostic||row.receipt?.diagnostic||row.receipt?.error,nextAction:row.receipt?.state==='verified'?'complete':row.receipt?.state==='failed'?'review_failure':'query_receipt_do_not_resubmit'};}
 accept(row:Attempt,receipt:any){
  const r=this.r;
  if(typeof receipt?.id!=='string'||!['dispatching','uncertain','failed','verified'].includes(receipt.state)||receipt.sourceId!==r.config.sourceId||receipt.sourceAccountId!==row.sourceAccountId||receipt.libraryId!==(r.connection.config.libraryId||'default')||receipt.requestId!==row.serviceRequestId||receipt.operation!==row.body.operation||receipt.url!==row.body.url||identity(receipt.request)!==identity(row.body)||row.receipt?.id&&row.receipt.id!==receipt.id)throw Error('skill_write_receipt_scope_changed');
  row.receipt=receipt;row.state='received';delete row.diagnostic;
 }
 async request(action:string,input:Record<string,unknown>,url:(value:unknown)=>string){
  const r=this.r,id=text(input.requestId);
  if(action==='write.receipt'){
   const row=this.load(id);if(!row)throw Error('skill_write_request_missing');
   try{const receipt=await r.connection.archive<any>(r.path('writes')+'?'+new URLSearchParams({requestId:row.serviceRequestId}));r.current();this.accept(row,receipt);}
   catch(error){row.state='unknown';row.diagnostic=error instanceof Error?error.message:'skill_write_receipt_pending';}
   this.save(row);r.current();return this.view(row);
  }
  if(r.config.allowWrites!==true)throw Error('skill_writes_disabled');
  await r.beforeSubmit();r.current();
  const cap=await r.capabilities();if(!cap.available)throw Error('skill_source_unavailable_authorize_source');
  const operation=action==='upload'?'files.upload':text(input.operation);
  if(!cap.writeOperations?.some((item:any)=>item.operation===operation&&item.readOnly===false))throw Error('skill_write_operation_unavailable');
  const explicitSource=operation==='files.move'||operation==='files.rename';
  const requiresUrl=explicitSource||operation==='documents.sync';
  if(requiresUrl&&(typeof input.url!=='string'||!input.url.trim()))throw Error('skill_write_source_url_required');
  const target=url(requiresUrl?input.url:input.url||r.config.defaultFolderUrl);
  const supplied=(input.input||{}) as Record<string,unknown>;
  if(operation==='documents.sync'&&(supplied.expectedRevision!==undefined||supplied.force!==undefined))throw Error('skill_sync_overwrite_parameters_invalid');
  // Send only the fields supported by these operations.
  const args:Record<string,unknown>=operation==='folders.create'?{name:supplied.name,workspaceId:supplied.workspaceId}
   :operation==='files.rename'?{name:supplied.name}
   :operation==='files.move'?{destinationUrl:url(supplied.destinationUrl),workspaceId:supplied.workspaceId}
   :operation==='documents.sync'?{content:supplied.content}
   :{...supplied};
  let local:ReturnType<typeof skillLocalFile>|undefined;
  if(action==='upload'){
   local=skillLocalFile(r.cwd,input.filePath);args.fileSHA256=hash(local.bytes);args.fileName=local.name;args.fileBytes=local.bytes.length;
  }else if(!explicitSource&&operation!=='folders.create'&&input.contentFile!==undefined){
   local=skillLocalFile(r.cwd,input.contentFile,MAX_CONTENT);
   const content=new TextDecoder('utf-8',{fatal:true}).decode(local.bytes);
   if(operation==='documents.update'){const doc=JSON.parse(content);args.jsonml=doc.jsonml;}else args.content=content;
  }
  validateWrite(operation,args,action==='upload');
  const serviceRequestId='workbench-'+hash(JSON.stringify([r.scope,id]));
  const body={url:target,sourceAccountId:r.config.sourceAccountId,requestId:serviceRequestId,operation,input:args};
  // Local identity covers the immutable bytes before staging; service identity includes fileId.
  const localIdentity=identity(body),prior=this.load(id);
  if(prior){if(prior.identity!==localIdentity)throw Error('skill_write_request_conflict');return this.view(prior);}
  const attempts=existsSync(this.root)?readdirSync(this.root).filter(file=>/^[a-f0-9]{64}\.json$/.test(file)):[];if(attempts.length>=200)throw Error('skill_write_journal_limit');
  for(const file of attempts){const old=JSON.parse(readFileSync(join(this.root,file),'utf8')) as Attempt;if(old.body.url===target&&old.receipt?.state!=='verified'&&old.receipt?.state!=='failed')throw Error('skill_write_receipt_pending_do_not_resubmit');}
  if(action==='upload'&&local){
   const form=new FormData();for(const [key,value]of Object.entries({sourceAccountId:r.config.sourceAccountId,requestId:serviceRequestId,name:local.name,sha256:hash(local.bytes),bytes:local.bytes.length}))form.append(key,String(value));
   form.append('file',new NodeFile([local.bytes],local.name,{type:'application/octet-stream'}));
   const staged=await r.connection.archive<any>(r.path('files'),'POST',form,{timeoutMs:75000,signal:r.readSignal});r.current();
   if(typeof staged.id!=='string'||staged.sha256!==args.fileSHA256||staged.bytes!==args.fileBytes)throw Error('skill_upload_staging_changed');
   delete args.fileSHA256;delete args.fileName;delete args.fileBytes;args.fileId=staged.id;
  }
  await r.beforeSubmit();r.current();
  // Recheck after awaits: two concurrent calls with the same identity dispatch once.
  const concurrent=this.load(id);if(concurrent){if(concurrent.identity!==localIdentity)throw Error('skill_write_request_conflict');return this.view(concurrent);}
  for(const file of existsSync(this.root)?readdirSync(this.root).filter(file=>/^[a-f0-9]{64}\.json$/.test(file)):[]){const old=JSON.parse(readFileSync(join(this.root,file),'utf8')) as Attempt;if(old.body.url===target&&old.receipt?.state!=='verified'&&old.receipt?.state!=='failed')throw Error('skill_write_receipt_pending_do_not_resubmit');}
  const row:Attempt={requestId:id,serviceRequestId,scope:r.scope,agentId:r.agentId,sourceAccountId:r.config.sourceAccountId,body,identity:localIdentity,state:'sending'};
  this.save(row);
  try{const receipt=await r.connection.archive<any>(r.path('write'),'POST',body,{timeoutMs:75000,signal:r.readSignal});this.accept(row,receipt);}
  catch(error){row.state='unknown';row.diagnostic=error instanceof Error?error.message:'skill_write_receipt_pending';}
  this.save(row);r.current();return this.view(row);
 }
}
