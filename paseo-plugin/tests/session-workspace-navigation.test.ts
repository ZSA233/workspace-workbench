import assert from 'node:assert/strict';
import test from 'node:test';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { observationQueryOptions } from '../client/observation-content.ts';
import { loadLinkedWorkspace } from '../client/session-workspace-navigation.ts';

const target = {id:'new',instanceKey:'new:1',state:'active'};
const list = (...workspaces: typeof target[]) => ({
  ok:true, result:{workspaces,observation:{state:'ready',validationKey:'roster',refreshing:true}},
});

function fixture(t: test.TestContext, read: () => Promise<ReturnType<typeof list>>) {
  const client = new QueryClient();
  const queryKey = ['workspace-workbench','project','workspace-list'];
  client.setQueryData(queryKey, list());
  let calls=0;
  const observer = new QueryObserver(client, {
    queryKey, ...observationQueryOptions, queryFn: () => { calls++; return read(); },
  });
  const stop=observer.subscribe(()=>{});
  t.after(()=>{ stop(); client.clear(); });
  return {
    calls:()=>calls,
    refetch:()=>observer.refetch(),
    open:()=>loadLinkedWorkspace(client,'project',target.id,target.instanceKey),
  };
}

test('an early click joins the existing list request and a warm click does not fetch', async t => {
  let release!: (value: ReturnType<typeof list>) => void;
  const response = new Promise<ReturnType<typeof list>>(resolve => { release = resolve; });
  const f=fixture(t,()=>response);
  const pending=f.refetch();
  const first=f.open();
  const second=f.open();
  release(list(target));
  await pending;
  assert.ok(await first);
  assert.ok(await second);
  assert.ok(await f.open());
  assert.equal(f.calls(),1);
});

test('a read started before creation can be followed by one fresh read',async t=>{
  const f=fixture(t,async()=>f.calls()===1?list():list(target));
  const pending=f.refetch();
  const clicked=f.open();
  await pending;
  assert.ok(await clicked);
  assert.equal(f.calls(),2);
});

test('never jump to a removed workspace, a same-name replacement or an absent record',async t=>{
  for(const result of [list({...target,state:'removed'}),list({...target,instanceKey:'new:2'}),list()]){
    const f=fixture(t,async()=>result);
    assert.equal(await f.open(),false);
    assert.equal(f.calls(),1);
  }
});
