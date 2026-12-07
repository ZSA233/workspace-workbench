import test from 'node:test';
import assert from 'node:assert/strict';
import {organizerVersions} from '../server/backend/organizer-versions.ts';
import {productionRefreshDue} from '../server/organizer/material-cache.ts';
import {organizerPolicySchema,type WorkspaceAnalysis} from '../shared/organizer.ts';

test('large background rosters stay below metadata admission limits and isolate a missing Workspace',async()=>{
  let active=0,maximum=0;const requested:string[]=[];
  const observation={workspaces:{workflow:{scopeKey:async()=> 'scope'},observationRecords:{request:async(_operation:string,{workspaceId}:{workspaceId:string})=>{
    requested.push(workspaceId);maximum=Math.max(maximum,++active);
    try{if(active>32)throw Error('Metadata read queue is full');await new Promise(r=>setTimeout(r,1));if(workspaceId==='missing')throw Error('Workspace missing');return{id:workspaceId,repositories:[]};}finally{active--;}
  }}}};
  const ids=[...Array.from({length:84},(_,i)=>'w'+i),'missing'];
  const result=await organizerVersions(observation as any,{workspaceIds:ids,factsOnly:true});
  assert.equal(requested.length,ids.length);assert.ok(maximum<=4);
  assert.equal(Object.keys(result.facts).length,ids.length);
  assert.equal(result.issues.length,1);assert.equal(result.issues[0].workspaceId,'missing');
  assert.equal(result.facts.missing.ready,false);assert.ok('w83' in result.facts);
});

test('remote check age is independent from frequently refreshed material caches',()=>{
  const now=Date.now(),policy=organizerPolicySchema.parse({fetchIntervalSeconds:900});
  const row={material:{repositories:[]},productionCheckedAt:new Date(now-901000).toISOString(),materialCache:{at:new Date(now).toISOString()}} as unknown as WorkspaceAnalysis;
  assert.equal(productionRefreshDue(row,policy,now),true);
  row.productionCheckedAt=new Date(now).toISOString();assert.equal(productionRefreshDue(row,policy,now),false);
  row.productionCheckedAt='invalid';assert.equal(productionRefreshDue(row,policy,now),true);
  row.productionCheckedAt=new Date(now-61000).toISOString();row.material.repositories=[{refreshError:'temporary'} as any];assert.equal(productionRefreshDue(row,policy,now),true);
});
