import test from 'node:test';
import assert from 'node:assert/strict';
import {acquireDocumentMedia,clearDocumentMedia,documentMediaCacheStats,evictDocumentMedia} from '../client/document-media-reader.ts';
import {DOCUMENT_MEDIA_CHUNK_BYTES} from '../shared/document-media.ts';

const data=Buffer.alloc(DOCUMENT_MEDIA_CHUNK_BYTES*2+19,37);
const target=(owner='view',version='v1',instance='one')=>({owner,version,instance,workspaceId:'w',path:'image.png',size:data.length,media:{kind:'image' as const,mime:'image/png'}});
function response(r:Record<string,any>){const bytes=data.subarray(r.offset,Math.min(r.offset+DOCUMENT_MEDIA_CHUNK_BYTES,data.length));return {version:r.version,mime:'image/png',size:data.length,data:bytes.toString('base64'),offset:r.offset,nextOffset:r.offset+bytes.length,eof:r.offset+bytes.length===data.length};}
test('shared version cache avoids rereads and releasing one viewer keeps the other viewer usable',async()=>{
 clearDocumentMedia();let calls=0,active=0,peak=0;const read=async(r:Record<string,any>)=>{calls++;active++;peak=Math.max(peak,active);await new Promise(resolve=>setTimeout(resolve,1));active--;return response(r);};
 const first=acquireDocumentMedia(target(),read,()=>{}),second=acquireDocumentMedia(target(),read,()=>{});
 try{const [a,b]=await Promise.all([first.result,second.result]);assert.equal(calls,3);assert.equal(peak,2);assert.notEqual(a,b);assert.deepEqual(Buffer.from(await (await fetch(a)).arrayBuffer()),data);first.release();await assert.rejects(fetch(a));assert.deepEqual(Buffer.from(await (await fetch(b)).arrayBuffer()),data);second.release();
  const cached=acquireDocumentMedia(target(),read,()=>{});await cached.result;assert.equal(calls,3);cached.release();evictDocumentMedia('view');assert.deepEqual(documentMediaCacheStats(),{entries:0,bytes:0});
 }finally{first.release();second.release();clearDocumentMedia();}
});
test('cancelling an obsolete read cannot publish a URI or evict a later read for the same file',async()=>{
 clearDocumentMedia();let resolve!:()=>void;const gate=new Promise<void>(r=>resolve=r);const old=acquireDocumentMedia(target(),async r=>{await gate;return response(r);},()=>{}),failure=assert.rejects(old.result,e=>(e as any).name==='AbortError');
 await new Promise(r=>setTimeout(r,0));old.release();const latest=acquireDocumentMedia(target(),async r=>response(r),()=>{});
 try{const uri=await latest.result;resolve();await failure;assert.deepEqual(Buffer.from(await (await fetch(uri)).arrayBuffer()),data);assert.equal(documentMediaCacheStats().entries,1);}finally{resolve();latest.release();clearDocumentMedia();}
});
test('a version mismatch rejects all subscribers and releases the reserved bytes',async()=>{
 clearDocumentMedia();const handle=acquireDocumentMedia(target(),async r=>({...response(r),version:'changed'}),()=>{});
 await assert.rejects(handle.result,e=>(e as any).code==='media_response_invalid');assert.deepEqual(documentMediaCacheStats(),{entries:0,bytes:0});
 const next=acquireDocumentMedia(target('view','v2','two'),async r=>response(r),()=>{});try{await next.result;assert.equal(documentMediaCacheStats().entries,1);}finally{next.release();clearDocumentMedia();}
});
