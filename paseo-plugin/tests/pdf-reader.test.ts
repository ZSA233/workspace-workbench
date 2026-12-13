import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {previewBytes} from '../shared/preview-registry.ts';
import {pdfRange} from '../client/pdf-reader.ts';
import {readPdfAsset} from '../server/pdf-assets.ts';
import {pdfAssetRequest} from '../shared/pdf-assets.ts';

test('PDF ranges handle coalesced requests, truncation, short final chunks and cancellation',async()=>{
  const n=previewBytes.chunk,size=3*n+50;
  const bytes=Uint8Array.from({length:size},(_,index)=>index%251);
  const read=async(offset:number)=>bytes.slice(offset,offset+n);
  for(const [begin,end] of [[0,42],[n,2*n+55],[2*n,size],[size-30,size]]){
    assert.deepEqual(await pdfRange(begin,end,size,read,()=>true),bytes.slice(begin,end));
  }
  for(const [begin,end] of [[-1,42],[4,2],[1,size+1],[.1,2]]){
    await assert.rejects(pdfRange(begin,end,size,read,()=>true),/Invalid PDF range/);
  }
  await assert.rejects(pdfRange(0,n,size,async()=>bytes.slice(0,7),()=>true),/Incomplete PDF range/);
  let calls=0;
  assert.equal(await pdfRange(0,size,size,async offset=>{calls++;return read(offset);},()=>calls===0),undefined);
  assert.equal(calls,1);
});

test('PDF font, Chinese CMap and decoder resources are confined to the installed distribution',async()=>{
  const root=fileURLToPath(new URL('../',import.meta.url));
  for(const [kind,filename] of [['standardFontDataUrl','FoxitFixed.pfb'],['cMapUrl','UniGB-UCS2-H.bcmap'],['wasmUrl','openjpeg.wasm']]){
    const data=await readPdfAsset(root,pdfAssetRequest.parse({kind,filename}));
    assert.ok(Buffer.from(data,'base64').length>100);
  }
  for(const filename of ['../password.bcmap','file:///tmp/a.bcmap','a\\b.bcmap','https://foo/a.bcmap','foo.js']){
    assert.equal(pdfAssetRequest.safeParse({kind:'cMapUrl',filename}).success,false);
  }
  assert.equal(pdfAssetRequest.safeParse({kind:'wasmUrl',filename:'quickjs-eval.wasm'}).success,false);
});
