/** Actual Paseo retry handling, local app-server fixture, no model or installed-file patches. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
export async function verifyHostCodexRetry({client,root,configs,wait,report,reload}){
 const ids=[];
 const snapshot=async id=>(await client.fetchAgent({agentId:id})).agent;
 const thread=async id=>JSON.parse(readFileSync(join(root,'codex-protocol',(await snapshot(id)).runtimeInfo.sessionId+'.json'),'utf8'));
 for(const scenario of ['NATIVE_WILL_RETRY','ALWAYS_CAPACITY','QUOTA']){
  const agent=await client.createAgent({title:scenario,config:{provider:'codex',cwd:dirname(configs[0]),modeId:'auto'},initialPrompt:scenario});ids.push(agent.id);
  if(scenario==='NATIVE_WILL_RETRY'){
   await wait(async()=>{try{return (await thread(agent.id)).retryEmitted;}catch{return false;}});
   assert.equal((await snapshot(agent.id)).status,'running');
   const finished=await wait(async()=>{const t=await thread(agent.id);return t.turns[0]?.status==='completed'?t:null;});assert.equal(finished.turns.length,1);
  }else await wait(async()=>{try{return (await thread(agent.id)).turns[0]?.status==='failed';}catch{return false;}});
 }
 await reload();
 await new Promise(r=>setTimeout(r,11500));
 for(const id of ids){const t=await thread(id);assert.equal(t.turns.length,1,'no automatic continue or new turn after retry exhaustion/reload');assert.equal(t.inputs.length,1);}
 await client.sendMessage(ids[1],'MANUAL_CONTINUE');
 await wait(async()=>{const t=await thread(ids[1]);return t.turns.length===2&&t.turns[1].status==='completed';});
 report.checks.push('actual Paseo keeps willRetry in its original turn; exhausted capacity/quota failures stay at one turn past the former recovery interval and plugin reload; explicit native manual continuation still works');
 for(const id of ids)await client.archiveAgent(id);
}
