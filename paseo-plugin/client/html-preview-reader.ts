import { decode, newFileId } from './file-bytes.ts';
import type {DocumentAsset} from '../shared/document.ts';
import {bindPreviewImages} from './html-preview-images.ts';
import { HTML_CACHE_BYTES, HTML_CHUNK_BYTES, HTML_SNAPSHOT_BYTES, HTML_MAX_LINKS, isHtmlSibling, type HtmlChunk, type HtmlOperation, type HtmlSnapshot } from '../shared/html-preview.ts';
export type HtmlCall=(operation:HtmlOperation)=>Promise<unknown>;
const aborted=()=>Object.assign(Error('HTML preview cancelled'),{name:'AbortError'});
const active=new Set<()=>void>();let reserved=0;
/** Each view owns its snapshot and URI. Late creates are released even after cancellation. */
export function readHtmlPreview(call:HtmlCall,progress:(bytes:number)=>void,platform:any=globalThis,version?:string,images?:{frame():any;failed(url:string):void}){
  const requestId=newFileId();let closed=false,snapshot:HtmlSnapshot|undefined,uri='',bytes=0;
  let closeImages:(()=>void)|undefined;
  const check=()=>{if(closed)throw aborted();};
  const releaseSnapshot=()=>{if(snapshot){const id=snapshot.snapshotId;snapshot=undefined;void call({action:'release',snapshotId:id}).catch(()=>{});}};
  const release=()=>{if(closed)return;closed=true;closeImages?.();active.delete(release);void call({action:'cancel',requestId}).catch(()=>{});releaseSnapshot();if(uri){platform.URL.revokeObjectURL(uri);uri='';}reserved-=bytes;bytes=0;};
  active.add(release);
  const result=(async()=>{
    try{
      const {sha256}=await import('@noble/hashes/sha2.js');
      const digest=(value:Uint8Array)=>Array.from(sha256(value),n=>n.toString(16).padStart(2,'0')).join('');
      check();
      const value=await call({action:'create',requestId,version,...(images?{images:true}:{})}) as HtmlSnapshot;
      snapshot=value;
      check();
      if(value.protocol!==1||!value.snapshotId||!Number.isSafeInteger(value.size)||value.size<=0||value.size>HTML_SNAPSHOT_BYTES||!/^[a-f0-9]{64}$/.test(value.sha256)||!Array.isArray(value.warnings))throw Error('Invalid HTML snapshot');
      if(reserved+value.size>HTML_CACHE_BYTES)throw Object.assign(Error('Close another HTML preview first'),{code:'html_preview_busy'});
      reserved+=value.size;bytes=value.size;const buffer=new Uint8Array(value.size);
      for(let offset=0;offset<value.size;offset+=2*HTML_CHUNK_BYTES){check();const offsets=[offset,offset+HTML_CHUNK_BYTES].filter(n=>n<value.size);
        const parts=await Promise.all(offsets.map(async n=>{const chunk=await call({action:'read',snapshotId:value.snapshotId,offset:n}) as HtmlChunk;check();const data=decode(chunk.data);if(chunk.snapshotId!==value.snapshotId||chunk.size!==value.size||chunk.offset!==n||data.length!==Math.min(HTML_CHUNK_BYTES,value.size-n)||digest(data)!==chunk.sha256)throw Error('HTML snapshot chunk verification failed');return {offset:n,data};}));
        for(const part of parts)buffer.set(part.data,part.offset);progress(Math.min(offset+2*HTML_CHUNK_BYTES,value.size));
      }
      check();if(digest(buffer)!==value.sha256)throw Error('HTML snapshot verification failed');
      uri=platform.URL.createObjectURL(new platform.Blob([buffer],{type:'text/html;charset=utf-8'}));
      // Pocket's WebView rejects non-local subframe navigations. srcdoc has no
      // URL navigation, while the same sandbox/CSP and packaged resources still apply.
      const srcDoc=platform.location?.origin==='https://appassets.androidplatform.net'?new TextDecoder().decode(buffer):undefined;
      const links=Array.isArray(value.links)?value.links.slice(0,HTML_MAX_LINKS).filter(isHtmlSibling):[];
      if(images&&value.imageChannel)closeImages=bindPreviewImages(platform,images.frame,value.imageChannel,
        (url,offset,version)=>call({action:'image',snapshotId:value.snapshotId,url,offset,version}) as Promise<DocumentAsset>,images.failed);
      return {uri,warnings:value.warnings,srcDoc,links};
    }catch(error){releaseSnapshot();release();throw error;}
  })();
  return {result,release,async validate(){check();if(snapshot)await call({action:'validate',snapshotId:snapshot.snapshotId});}};
}
export function clearHtmlPreviews(){for(const release of [...active])release();}
export function htmlPreviewReaderStats(){return {views:active.size,bytes:reserved};}
