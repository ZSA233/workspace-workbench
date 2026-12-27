import test from 'node:test';
import assert from 'node:assert/strict';
import { QueryClient } from '@tanstack/react-query';
import { displayedObservation, observationQueryOptions } from '../client/observation-content.ts';
import type { ObserverResponse } from '../shared/observer.ts';
const ready=(time:number)=>({ok:true,result:{observation:{state:'ready',readStartedAt:time},commits:[{sha:String(time)}]}});
test('one query cache retains visible content and current failed task status independently',async()=>{
 const client=new QueryClient(),key=['test','graph'];let value:ObserverResponse=ready(10);
 const read=()=>client.fetchQuery({queryKey:key,queryFn:async()=>value,...observationQueryOptions,staleTime:0});
 await read();value={ok:false,error:{code:'observer_timeout',message:'timeout'},result:{observation:{readTask:{id:'task-a',state:'failed'}}}};await read();
 const cached=client.getQueryData<ObserverResponse>(key)!;
 assert.equal(cached.ok,false);assert.equal((cached.result as any).observation.readTask.id,'task-a');assert.deepEqual(displayedObservation(cached),ready(10));
 value=ready(20);await read();assert.deepEqual(client.getQueryData(key),value);client.clear();
});
test('older observations cannot replace a newer successful query result',async()=>{
 const client=new QueryClient(),key=['test','graph'];let value=ready(20);
 const read=()=>client.fetchQuery({queryKey:key,queryFn:async()=>value,...observationQueryOptions,staleTime:0});
 await read();value=ready(10);await read();assert.deepEqual(client.getQueryData(key),ready(20));client.clear();
});
test('query removal discards retained data; another query cannot inherit it',async()=>{
 const client=new QueryClient(),key=['test','a'];
 await client.fetchQuery({queryKey:key,queryFn:async()=>ready(1),...observationQueryOptions});
 client.removeQueries({queryKey:key});
 await client.fetchQuery({queryKey:key,queryFn:async()=>({ok:false}),...observationQueryOptions});
 assert.equal(displayedObservation(client.getQueryData(key)),undefined);client.clear();
});
test('aggregate completion replaces pending protocol state even without a leaf read timestamp',async()=>{
 const client=new QueryClient(),key=['test','refresh'];
 let value:ObserverResponse={ok:true,result:{regions:{graph:{state:'ready',result:{commits:['old']}}},observation:{state:'ready',readStartedAt:20}}};
 const read=()=>client.fetchQuery({queryKey:key,queryFn:async()=>value,...observationQueryOptions,staleTime:0});
 await read();value={ok:true,result:{observation:{state:'ready',refreshing:true,readTask:{id:'new',state:'running'}}}};await read();
 value={ok:true,result:{regions:{graph:{state:'ready',result:{commits:['new']}}},observation:{state:'ready'}}};await read();
 assert.deepEqual(client.getQueryData(key),value);assert.equal((client.getQueryData<ObserverResponse>(key)!.result as any).observation.readTask,undefined);client.clear();
});
test('confirmed removal updates retained roster rows even while the last list request failed',async()=>{
 const {publishLifecycle}=await import('../client/observation-publication.ts');
 const client=new QueryClient(),key=['workspace-workbench','p','workspace-list'];
 let value:ObserverResponse={ok:true,result:{workspaces:[{id:'a',state:'active'},{id:'b',state:'active'}],observation:{state:'ready'}}};
 const read=()=>client.fetchQuery({queryKey:key,queryFn:async()=>value,...observationQueryOptions,staleTime:0});
 await read();value={ok:false,error:{code:'observer_timeout',message:'timeout'}};await read();
 await publishLifecycle(client,'p',{ok:true,workspaceId:'a',action:'remove',state:'removed',activeTasks:[]});
 const data=client.getQueryData<ObserverResponse>(key)!;
 assert.equal(data.ok,false);assert.equal((displayedObservation(data)!.result as any).workspaces[0].state,'removed');assert.equal((displayedObservation(data)!.result as any).workspaces[1].state,'active');client.clear();
});

test('a ready roster publishes creates and removals while supplementary scans refresh', async () => {
  const client = new QueryClient(), queryKey = ['workspace-workbench','p','workspace-list'];
  const read = (ids: string[], meta: Record<string, unknown>) => client.fetchQuery({
    queryKey, ...observationQueryOptions, staleTime: 0,
    queryFn: async () => ({ok:true, result:{
      workspaces:ids.map(id=>({id})),
      observation:{state:'ready', validationKey:'roster', ...meta},
    }}),
  });
  try {
    await read(['main','old'], {});
    const changed = await read(['main','new'], {refreshing:true});
    assert.deepEqual(displayedObservation(changed)?.result, {
      workspaces:[{id:'main'},{id:'new'}],
      observation:{state:'ready',validationKey:'roster',refreshing:true},
    });
    for (const meta of [{cacheState:'refreshing'}, {refreshing:true, readTask:{state:'running'}}]) {
      await read([], meta);
      assert.deepEqual(displayedObservation(client.getQueryData<ObserverResponse>(queryKey)), changed);
    }
  } finally { client.clear(); }
});
