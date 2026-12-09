import test from 'node:test';
import assert from 'node:assert/strict';
import {updateWorkingActivity} from '../server/organizer/working-activity.ts';
import {sessionWorkspaceRows} from '../client/session-workspace-order.ts';
import type {WorkspaceAnalysis} from '../shared/organizer.ts';
const analysis=(id:string):WorkspaceAnalysis=>({key:id,title:id,brief:'',items:[],material:{
  workspaceId:id,instance:id,name:id,createdAt:'2026-01-01T00:00:00Z',activityAt:'2026-01-01T00:00:00Z',
  taskBrief:'',fingerprint:'committed-proof',evidence:[],repositories:[],state:'pending',complete:true,
}});
const facts=(mtime:number)=>({ready:true,repositories:[{dirty:true,working:[[' M','file',12,mtime,mtime+1]]}]});

test('known working mtimes move a session row without changing committed title material or using check time',()=>{
 const old=analysis('old'),recent=analysis('recent');recent.material.activityAt='2026-12-08T00:00:00Z';
 old.material.repositories=[{repositoryId:'repo',repoPath:'.',productionRef:'main',state:'pending',covered:0,pending:1,uncertain:0,dirty:true,observedAt:'2027-01-01T00:00:00Z'}];
 const material=structuredClone(old.material),mtime=Date.parse('2026-12-09T10:00:00Z');
 updateWorkingActivity(old,{...facts(mtime),observedAt:'2027-01-01T00:00:00Z'});
 assert.deepEqual(old.material,material);
 assert.equal(old.workingActivityAt,'2026-12-09T10:00:00.000Z');
 assert.deepEqual(sessionWorkspaceRows(['old','recent'],[old,recent],[]).map(w=>w.id),['old','recent']);
 updateWorkingActivity(old,{...facts(mtime),observedAt:'2028-01-01T00:00:00Z'});
 assert.equal(old.workingActivityAt,'2026-12-09T10:00:00.000Z');
});

test('clean facts clear only the working hint; partial or older facts never invent freshness',()=>{
 const row=analysis('one');(row as any).historyField={keep:true};row.workingActivityAt='2026-12-09T10:00:00Z';
 updateWorkingActivity(row,{ready:false,repositories:[]});assert.ok(row.workingActivityAt);
 updateWorkingActivity(row,{ready:true,repositories:[{dirty:true}]});assert.ok(row.workingActivityAt);
 updateWorkingActivity(row,{ready:true,repositories:[{dirty:false,working:[]}]});assert.equal(row.workingActivityAt,undefined);
 assert.deepEqual((row as any).historyField,{keep:true});
 updateWorkingActivity(row,facts(NaN));assert.equal(row.workingActivityAt,undefined);
 updateWorkingActivity(row,{ready:true,repositories:[{dirty:true,working:[[' D','gone','missing']]}]});assert.equal(row.workingActivityAt,undefined);
});
