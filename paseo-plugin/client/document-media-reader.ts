import { DOCUMENT_MEDIA_CACHE_BYTES, DOCUMENT_MEDIA_CHUNK_BYTES, DOCUMENT_IMAGE_BYTES, DOCUMENT_VIDEO_BYTES, type DocumentMedia } from '../shared/document-media.ts';
import type { DocumentAsset } from '../shared/document.ts';
import { decodeMedia, mediaSink, mediaURI, revokeMediaURI, type MediaSink } from './document-media-platform.ts';

type Target={owner:string;workspaceId:string;instance:string;path:string;version:string;size:number;media:DocumentMedia};
type Call=(request:Record<string,unknown>)=>Promise<DocumentAsset>;
type Entry={key:string;target:Target;controller:AbortController;clients:Map<symbol,(offset:number)=>void>;urls:Set<string>;promise:Promise<unknown>;offset:number;used:number;invalid:boolean;disposed:boolean;sink?:MediaSink;timer?:ReturnType<typeof setTimeout>};
const entries=new Map<string,Entry>();let bytes=0;
const cancelled=()=>Object.assign(Error('Preview cancelled'),{name:'AbortError'});
function retire(entry:Entry,force=false){
  if(entries.get(entry.key)===entry)entries.delete(entry.key);
  entry.invalid=true;entry.controller.abort();clearTimeout(entry.timer);
  if(entry.clients.size&&!force)return;
  if(entry.disposed)return;entry.disposed=true;bytes-=entry.target.size;
  for(const uri of entry.urls)revokeMediaURI(uri);entry.urls.clear();void entry.sink?.dispose().catch(()=>{});
}
function room(size:number){
  const idle=[...entries.values()].filter(e=>!e.clients.size).sort((a,b)=>a.used-b.used);
  while(idle.length&&(bytes+size>DOCUMENT_MEDIA_CACHE_BYTES||entries.size>=6))retire(idle.shift()!);
  if(bytes+size>DOCUMENT_MEDIA_CACHE_BYTES||entries.size>=6)throw Object.assign(Error('Close another media preview before opening this file'),{code:'media_cache_busy'});
}
export async function mediaChunk(t:Target,call:Call,offset:number,stream=false){
  const value=await call({action:'document-media',workspaceId:t.workspaceId,instance:t.instance,path:t.path,version:t.version,offset,stream});
  const data=decodeMedia(value.data),end=Math.min(offset+DOCUMENT_MEDIA_CHUNK_BYTES,t.size);
  if(value.version!==t.version||value.mime!==t.media.mime||value.size!==t.size||value.offset!==offset||
     value.nextOffset!==end||value.eof!==(end===t.size)||data.length!==end-offset)
    throw Object.assign(Error('Media response does not match the selected file version'),{code:'media_response_invalid'});
  return data;
}
async function read(entry:Entry,call:Call){
  const t=entry.target,check=()=>{if(entry.controller.signal.aborted)throw cancelled();};
  const sink=await mediaSink(t.size,t.media.mime);entry.sink=sink;
  try{
    check();
    for(let offset=0;offset<t.size;offset+=2*DOCUMENT_MEDIA_CHUNK_BYTES){
      check();const offsets=[offset,offset+DOCUMENT_MEDIA_CHUNK_BYTES].filter(n=>n<t.size);
      const parts=await Promise.all(offsets.map(async n=>{
        check();const data=await mediaChunk(t,call,n);check();return data;
      }));
      for(const part of parts){check();await sink.write(part);check();entry.offset+=part.length;for(const progress of entry.clients.values())progress(entry.offset);}
    }
    const value=await sink.finish();check();return value;
  }catch(error){await sink.dispose();throw error;}
}
/** Versioned shared cache with per-view leases. Unmount cancels unneeded reads;
 * neither a late chunk nor an old Workspace instance can publish a new URI. */
export function acquireDocumentMedia(target:Target,call:Call,progress:(offset:number)=>void){
  const limit=target.media.kind==='image'?DOCUMENT_IMAGE_BYTES:DOCUMENT_VIDEO_BYTES;
  if(!Number.isSafeInteger(target.size)||target.size<=0||target.size>limit)throw Object.assign(Error(`Preview exceeds ${limit/1024/1024} MiB; use Download`),{code:'media_preview_limit'});
  const key=JSON.stringify([target.owner,target.workspaceId,target.instance,target.path,target.version,target.media.mime]);let entry=entries.get(key);
  if(!entry){
    room(target.size);bytes+=target.size;
    entry={key,target,controller:new AbortController(),clients:new Map(),urls:new Set(),promise:null as any,offset:0,used:Date.now(),invalid:false,disposed:false};
    entries.set(key,entry);const current=entry;
    current.promise=read(current,call).catch(error=>{retire(current);throw error;});
  }
  const e=entry,token=Symbol();clearTimeout(e.timer);e.used=Date.now();e.clients.set(token,progress);progress(e.offset);let uri='';
  const release=()=>{
    if(!e.clients.delete(token))return;
    if(uri){e.urls.delete(uri);revokeMediaURI(uri);uri='';}
    if(!e.clients.size){if(e.invalid||e.offset<e.target.size)retire(e);else {e.timer=setTimeout(()=>retire(e),120000);(e.timer as any)?.unref?.();}}
  };
  const result=e.promise.then(value=>{if(!e.clients.has(token)||e.invalid)throw cancelled();uri=mediaURI(value);e.urls.add(uri);return uri;}).catch(error=>{release();throw error;});
  return {result,release};
}
export function evictDocumentMedia(owner:string){for(const entry of [...entries.values()])if(entry.target.owner===owner)retire(entry);}
export function clearDocumentMedia(){for(const entry of [...entries.values()])retire(entry,true);}
export function documentMediaCacheStats(){return {entries:entries.size,bytes};}
// This cache owns only browser-private preview files. Page restoration reloads its view.
if(typeof (globalThis as any).addEventListener==='function')(globalThis as any).addEventListener('pagehide',clearDocumentMedia);
