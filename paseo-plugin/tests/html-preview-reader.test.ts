import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readHtmlPreview,htmlPreviewReaderStats,clearHtmlPreviews} from '../client/html-preview-reader.ts';
import {HTML_CHUNK_BYTES,type HtmlOperation} from '../shared/html-preview.ts';
import {htmlPreviewNotices} from '../client/html-preview-notices.ts';
const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
function fixture(size=4*HTML_CHUNK_BYTES+10){
 const bytes=Buffer.alloc(size,65),operations:HtmlOperation[]=[],created:unknown[]=[],revoked:string[]=[];let active=0,peak=0;
 const snapshot={protocol:1,snapshotId:'snapshot',size,sha256:hash(bytes),version:'v1',warnings:[]};
 const platform={Blob:class{constructor(parts:unknown[],options:unknown){created.push({parts,options});}},URL:{createObjectURL:()=> 'blob:owned',revokeObjectURL:(uri:string)=>revoked.push(uri)}};
 const call=async(op:HtmlOperation)=>{operations.push(op);if(op.action==='create')return snapshot;if(op.action==='read'){active++;peak=Math.max(peak,active);await new Promise(r=>setImmediate(r));active--;const part=bytes.subarray(op.offset,op.offset+HTML_CHUNK_BYTES);return {snapshotId:'snapshot',size,offset:op.offset,data:part.toString('base64'),sha256:hash(part)};}return {valid:true};};
 return {call,platform,snapshot,operations,created,revoked,peak:()=>peak};
}
test('HTML reader verifies chunks, bounds concurrency and releases snapshot/URI on close',async()=>{
 const f=fixture(),progress:number[]=[],reader=readHtmlPreview(f.call,n=>progress.push(n),f.platform);const result=await reader.result;
 assert.equal(result.uri,'blob:owned');assert.equal(f.peak(),2);assert.equal(f.created.length,1);assert.equal(progress.at(-1),f.snapshot.size);await reader.validate();reader.release();reader.release();assert.deepEqual(f.revoked,['blob:owned']);assert.equal(f.operations.filter(o=>o.action==='release').length,1);assert.deepEqual(htmlPreviewReaderStats(),{views:0,bytes:0});
});
test('a late create after cancellation is released and cannot create an object URL',async()=>{
 const f=fixture(10);let resolve!:(v:unknown)=>void;const reader=readHtmlPreview(op=>op.action==='create'?new Promise(r=>{resolve=r;}):f.call(op),()=>{},f.platform);await new Promise(r=>setImmediate(r));reader.release();resolve(f.snapshot);await assert.rejects(reader.result,/cancelled/);assert.equal(f.created.length,0);assert.ok(f.operations.some(o=>o.action==='release'));assert.deepEqual(htmlPreviewReaderStats(),{views:0,bytes:0});
});
test('corrupt chunks and dependency changes fail closed and release their budgets',async()=>{
 const f=fixture(10);const reader=readHtmlPreview(async op=>{const result=await f.call(op);return op.action==='read'?{...result,sha256:'0'.repeat(64)}:result;},()=>{},f.platform);await assert.rejects(reader.result,/verification/);assert.equal(f.created.length,0);assert.deepEqual(htmlPreviewReaderStats(),{views:0,bytes:0});
 const next=readHtmlPreview(async op=>{if(op.action==='validate')throw Object.assign(Error('changed'),{code:'file_source_changed'});return f.call(op);},()=>{},f.platform);await next.result;await assert.rejects(next.validate(),/changed/);clearHtmlPreviews();assert.equal(f.revoked.length,1);assert.deepEqual(htmlPreviewReaderStats(),{views:0,bytes:0});
});

test('Pocket local origin receives srcdoc compatibility while ordinary browsers use Blob navigation',async()=>{
 const f=fixture(10);const reader=readHtmlPreview(f.call,()=>{},{...f.platform,location:{origin:'https://appassets.androidplatform.net'}});const result=await reader.result;assert.equal(result.srcDoc,'A'.repeat(10));reader.release();assert.deepEqual(f.revoked,['blob:owned']);
 const ordinary=readHtmlPreview(f.call,()=>{},{...f.platform,location:{origin:'https://example.invalid'}});assert.equal((await ordinary.result).srcDoc,undefined);ordinary.release();
});
test('HTML preview lists only plain sibling HTML names supplied by the snapshot',async()=>{
 const f=fixture(10);
 Object.assign(f.snapshot,{links:['index.html','x/y.html','..\\evil.htm','%2Ffoo.htm','file:untrusted.html','/outside.html','foo.js','a?b.html','a\0.html','页面.htm']});
 const reader=readHtmlPreview(f.call,()=>{},f.platform);
 try{assert.deepEqual((await reader.result).links,['index.html','页面.htm']);}finally{reader.release();}
});
test('preview limitations are localized separately from actual resource failures, including v1 snapshots',()=>{
 const old=['Omitted link resource','Page navigation is unavailable in file preview'];
 const only=htmlPreviewNotices(old,true);
 assert.equal(only.title,'预览限制');
 assert.match(only.detail,/跨页跳转/);
 assert.doesNotMatch(only.detail,/Omitted|Page navigation/);
 const mixed=htmlPreviewNotices([...old,'Unavailable resource: missing.css'],true);
 assert.equal(mixed.title,'部分资源未加载（1） · 预览限制');
 assert.match(mixed.detail,/无法读取资源：missing.css/);
 assert.equal(htmlPreviewNotices(['Blocked resource: bad.png'],false).title,'Some resources unavailable (1)');
 assert.equal(htmlPreviewNotices([],true).title,'');
});
