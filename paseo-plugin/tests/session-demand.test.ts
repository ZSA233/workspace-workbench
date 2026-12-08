import test from 'node:test';
import assert from 'node:assert/strict';
import {SessionDemand} from '../server/organizer/session-demand.ts';
import type {OrganizerJob} from '../shared/organizer.ts';
const job={id:'accepted',kind:'session',state:'queued'} as OrganizerJob;
test('focus owners share one check and leaving one preserves the other consumer',async()=>{
 const demand=new SessionDemand();let checks=0,signal!:AbortSignal,release!:()=>void,finish!:()=>void,cancelled=0;
 const gate=new Promise<void>(r=>release=r),done=new Promise<void>(r=>finish=r),work=async(s:AbortSignal)=>{checks++;signal=s;await gate;return job;},completion=()=>done,cancel=()=>cancelled++;
 const first=demand.request('project:session','one',true,work,completion,cancel),second=demand.request('project:session','two',true,work,completion,cancel);await Promise.resolve();
 await demand.request('project:session','one',false,work,completion,cancel);assert.equal(signal.aborted,false);release();assert.equal((await first)?.id,(await second)?.id);assert.equal(checks,1);assert.equal(cancelled,0);
 await demand.request('project:session','two',false,work,completion,cancel);assert.equal(signal.aborted,true);assert.equal(cancelled,1);finish();await demand.close();
});
test('leaving before acceptance still cancels a late focus-owned job',async()=>{
 const demand=new SessionDemand();let release!:()=>void;const gate=new Promise<void>(r=>release=r),cancelled:string[]=[];
 const work=async()=>{await gate;return job;},completion=()=>undefined,cancel=(id:string)=>cancelled.push(id);
 const pending=demand.request('scope','view',true,work,completion,cancel);await Promise.resolve();await demand.request('scope','view',false,work,completion,cancel);release();await pending;assert.deepEqual(cancelled,['accepted']);await demand.close();
});
test('completed demand results do not install timers or persist a source subscription',async()=>{
 const demand=new SessionDemand();let checks=0;const work=async()=>{checks++;return {...job,state:'complete' as const};};
 await demand.request('scope','view',true,work,()=>undefined,()=>{});assert.equal(checks,1);await demand.request('scope','return',true,work,()=>undefined,()=>{});assert.equal(checks,2);await demand.close();
});
