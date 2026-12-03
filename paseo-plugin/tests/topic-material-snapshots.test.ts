import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TopicMaterialSnapshots } from '../server/topic-material-snapshots.ts';
import { archiveFixture } from './helpers/archive-service.ts';

test('a later download cannot replace a copy already shown, including after restart',async()=>{
  const root=mkdtempSync(join(tmpdir(),'wb-selected-copies-'));
  try{
    const store=new TopicMaterialSnapshots(root,'project'),message=store.capture(archiveFixture().topics[0].messages[0]),asset=message.assets[0];
    let first!:(value:{bytes:Buffer;mimeType:string})=>void,second!:typeof first;
    const slow=store.original(message.materialId!,asset,()=>new Promise(resolve=>{first=resolve;}));
    const fast=store.original(message.materialId!,asset,()=>new Promise(resolve=>{second=resolve;}));
    const shown={bytes:Buffer.from('first successfully loaded file'),mimeType:'application/octet-stream'};
    second(shown);assert.deepEqual((await fast).bytes,shown.bytes);
    first({bytes:Buffer.from('a different later response'),mimeType:shown.mimeType});
    assert.deepEqual((await slow).bytes,shown.bytes);
    const restarted=new TopicMaterialSnapshots(root,'project');
    const reread=await restarted.original(message.materialId!,asset,async()=>{throw Error('must not fetch again');});
    assert.deepEqual(reread.bytes,shown.bytes);
    assert.throws(()=>new TopicMaterialSnapshots(root,'another-project').read(message.materialId!),/reference_invalid/);
  }finally{rmSync(root,{recursive:true,force:true});}
});
