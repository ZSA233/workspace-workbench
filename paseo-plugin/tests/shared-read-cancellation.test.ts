import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {ObservationCache} from '../server/backend/cache.ts';
import {loadConfig} from '../server/backend/config.ts';

function fixture(){
  const root=mkdtempSync(join(tmpdir(),'wb-shared-read-')),path=join(root,'project.json');
  writeFileSync(path,JSON.stringify({schemaVersion:1,sourceRoot:root,stateRoot:join(root,'state'),repositories:[]}));
  const cache=new ObservationCache(loadConfig(path));
  return{cache,close:async()=>{await cache.close();rmSync(root,{recursive:true,force:true});}};
}
const turn=()=>new Promise<void>(resolve=>setImmediate(resolve));

test('a cancelled old-version waiter cannot start another producer after the current source settles',async()=>{
  const f=fixture(),controller=new AbortController();let release!:(v:any)=>void,obsolete=0;
  const current=f.cache.read('status','current',()=>new Promise(resolve=>{release=resolve;}),true,true);
  try{
    const retired=f.cache.read('status','old',async()=>{obsolete++;return{value:'old'};},true,true,undefined,controller.signal);
    await turn();controller.abort();await assert.rejects(retired,{code:'observer_cancelled'});
    release({value:'current'});assert.equal((await current).value,'current');await turn();assert.equal(obsolete,0);
    assert.equal((await f.cache.read('status','current',async()=>{throw Error('unnecessary refresh');},true,true)).value,'current');
  }finally{release({value:'current'});await current;await f.close();}
});

test('cancelling one shared status reader leaves its producer available to another current reader',async()=>{
  const f=fixture(),controller=new AbortController();let release!:(v:any)=>void,calls=0;
  const first=f.cache.read('status','current',()=>{calls++;return new Promise(resolve=>{release=resolve;});},true,true,undefined,controller.signal);
  try{
    await turn();const other=f.cache.read('status','current',async()=>{calls++;return{value:'duplicate'};},true,true);
    controller.abort();await assert.rejects(first,{code:'observer_cancelled'});release({value:'shared'});
    assert.equal((await other).value,'shared');assert.equal(calls,1);
  }finally{release?.({value:'shared'});await f.close();}
});
