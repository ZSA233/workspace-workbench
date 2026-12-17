import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const src = await readFile(new URL('../recipes/paseo/web/web-bootstrap.ts',import.meta.url),'utf8');
const {outputText} = ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}});
const {connectWebEntry,matchesPage,subscribeToBootstrap,isBootstrapRetrying}=await import('data:text/javascript,'+encodeURIComponent(outputText));

test('only the serving origin qualifies, including effective default ports',()=>{
  assert.ok(matchesPage('example.org:443',true,'https://example.org'));
  assert.ok(matchesPage('localhost:8080',false,'http://localhost:8080'));
  for(const address of ['example.org:8443','other.example.org','user@example.org','example.org/ws','[']){
    assert.equal(matchesPage(address,true,'https://example.org'),false);
  }
  assert.equal(matchesPage('example.org:443',false,'https://example.org'),false);
});
test('cold boot retries in series, caps backoff and clears progress on recovery',async()=>{
  const waits=[],changes=[];
  const unsubscribe=subscribeToBootstrap(()=>changes.push(isBootstrapRetrying()));
  let calls=0;
  await connectWebEntry(()=>false,async timeout=>{
    assert.equal(timeout,10000);
    if(++calls<8) throw Error('transport unavailable');
  },()=>false,async ms=>{ waits.push(ms); });
  unsubscribe();
  assert.deepEqual(waits,[1000,2000,4000,8000,15000,15000,15000]);
  assert.deepEqual(changes,[true,false]);
});
test('saved hosts, registration during backoff and explicit refusals stop retries',async()=>{
  let saved=true,calls=0;
  const probe=async()=>{calls++;throw Error('failure')};
  await connectWebEntry(()=>saved,probe,()=>false,assert.fail);
  assert.equal(calls,0);
  saved=false;
  await connectWebEntry(()=>saved,probe,()=>false,async()=>{saved=true});
  assert.equal(calls,1);
  await connectWebEntry(()=>false,probe,()=>true,assert.fail);
  assert.equal(calls,2);
  assert.equal(isBootstrapRetrying(),false);
});
