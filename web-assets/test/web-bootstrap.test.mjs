import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const src = await readFile(new URL('../recipes/paseo/web/web-bootstrap.ts',import.meta.url),'utf8');
const {outputText} = ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}});
const {connectWebEntry,matchesPage,subscribeToBootstrap,isBootstrapRetrying,describeFailure,chooseManualSetup}=await import('data:text/javascript,'+encodeURIComponent(outputText));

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
test('manual setup interrupts a pending backoff without another probe',async()=>{
  let attempts=0;
  await connectWebEntry(()=>false,async()=>{attempts++;throw Error('offline')},()=>false,
    ()=>new Promise(()=>{chooseManualSetup()}));
  assert.equal(attempts,1);
  assert.equal(isBootstrapRetrying(),false);
});
test('local diagnostics distinguish access, storage, timeout and transport faults',async t=>{
  const fetch=t.mock.method(globalThis,'fetch',async()=>({status:401}));
  assert.match(await describeFailure(Error('private')),/登录/);
  fetch.mock.mockImplementation(async()=>({ok:true,status:200}));
  assert.match(await describeFailure(Error('Connection timed out')),/超时/);
  assert.match(await describeFailure(Error('private')),/实时连接/);
  assert.match(await describeFailure(Object.assign(Error('private'),{name:'QuotaExceededError'})),/存储/);
  assert.match(await describeFailure(Error('Invalid host connection.')),/解析/);
  assert.equal(fetch.mock.calls.length,3);
  for(const {arguments:[path,options]} of fetch.mock.calls){
    assert.equal(path,'/api/status');
    assert.equal(options.redirect,'manual');
    assert.equal(options.credentials,'same-origin');
  }
});

test('a replacement startup retires only the previous retry loop and keeps manual setup available', { timeout: 2000 }, async () => {
  const calls = [0, 0];
  function start(index) {
    let entered;
    const waiting = new Promise(resolve => { entered = resolve; });
    const boot = connectWebEntry(() => false, async () => {
      calls[index]++;
      throw Error('offline');
    }, () => false, () => new Promise(() => entered()));
    return { boot, waiting };
  }
  const first = start(0);
  await first.waiting;
  const second = start(1);
  await second.waiting;
  await first.boot;
  assert.equal(isBootstrapRetrying(), true);
  chooseManualSetup();
  await second.boot;
  assert.equal(isBootstrapRetrying(), false);
  assert.deepEqual(calls, [1, 1]);
});

test('manual setup interrupts a pending same-origin diagnostic without another delay or probe', async t => {
  const previous = globalThis.window;
  globalThis.window = {};
  t.after(() => {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  });
  let requests = 0, attempts = 0;
  const waits = [];
  t.mock.method(globalThis, 'fetch', async (_path, options) => {
    requests++;
    return new Promise((_, reject) => {
      options.signal.addEventListener('abort', () => reject(Error('aborted')), { once: true });
      chooseManualSetup();
    });
  });
  await connectWebEntry(() => false, async () => { attempts++; throw Error('offline'); }, () => false,
    async ms => { waits.push(ms); });
  assert.equal(isBootstrapRetrying(), false);
  assert.deepEqual(waits, [1000]);
  assert.equal(attempts, 2);
  assert.equal(requests, 1);
  assert.ok(globalThis.fetch.mock.calls[0].arguments[1].signal.aborted);
});
