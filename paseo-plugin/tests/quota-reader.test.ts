import assert from 'node:assert/strict';
import test from 'node:test';
import { createQuotaReader, summarizeReports, summaryMetrics } from '../client/resources/quota-reader.ts';
import { openUsage, watchUsage } from '../client/resources/usage-range.ts';

test('distinct accounts and pools survive redaction, zeroes, resets and usage-only balances', () => {
  const at = '2026-12-30T12:00:00Z';
  const report = {status:'available',windows:[
    {id:'weekly',remainingPct:20,label:'secret'}, {id:'secret',durationSeconds:604800,remainingPct:45},
    {id:'five_hour',remainingPct:0,resetsAt:at}, {id:'unknown',usedPct:40},
  ],balances:[{id:'secret',unit:'credits',remaining:0},{unit:'usd',used:1,limit:4},{unit:'requests',used:4}]};
  const a = {id:'secret-a',sourceId:'codex',account:{label:'secret'},report};
  const state = summarizeReports([a,{...a,id:'secret-b'},{...a,sourceId:'secret-source'}]);
  assert.doesNotMatch(JSON.stringify(state), /secret/);
  assert.deepEqual(state.accounts.map(a=>a.number),[1,2,3]);
  const m = state.accounts[0].metrics;
  assert.deepEqual(m.map(v=>v.value),[0,20,45,60,0,3,4]);
  assert.deepEqual(m.map(v=>v.unit),['%','%','%','%','credits','usd','requests']);
  assert.ok(m[6].usedOnly);
  assert.deepEqual(m.slice(1,3).map(v=>v.suffix),[' · 1/2',' · 2/2']);
  assert.equal(summaryMetrics(m.slice(1),Date.now()).five,undefined);
  assert.equal(summaryMetrics(m.slice(4),Date.now()).other?.value,0);
  assert.equal(summaryMetrics(m,Date.now()).five?.reset,Date.parse(at));
});

test('permission, disabled, offline and old clients never silently widen the query',async()=>{
  let legacy=0;
  const providers={listUsage:async()=>{legacy++;return {providers:[]};}};
  for(const [message,expected] of [['permission denied secret','denied'],['Usage is off on this host.','disabled'],
    ['transport closed','offline'],['Update the host','unsupported'],['secret','error']]) {
    const read=createQuotaReader({usage:{list:async options=>{assert.deepEqual(options,{agentId:'a'});throw Error(message);}},providers});
    const result=await read('host','work','a');
    assert.deepEqual(result,{accounts:[],issue:expected});
  }
  const old=createQuotaReader({providers});
  assert.equal((await old('host','work','a')).issue,'unsupported');
  assert.equal(legacy,0);
  assert.equal((await old('host','work')).issue,'empty');
  assert.equal(legacy,1);
});

test('only in-flight reads in the same scope coalesce, no refresh or retained results',async()=>{
  const requests: unknown[]=[];
  const read=createQuotaReader({usage:{list:async input=>{requests.push(input);return {reports:[]};}}});
  const first=read('h','w','a');
  assert.equal(first,read('h','w','a'));
  await Promise.all([first,read('h','w','b'),read('x','w','a'),read('h','z','a'),read('h','w')]);
  await read('h','w','a');
  assert.deepEqual(requests,[{agentId:'a'},{agentId:'b'},{agentId:'a'},{agentId:'a'},{},{agentId:'a'}]);
});
test('manual, deferred, rejected and expired reports stay separate and never reuse denied balances',()=>{
  const state=summarizeReports([
    {sourceId:'codex',report:{status:'not_fetched'},refresh:'manual'},
    {sourceId:'codex',report:{status:'available',windows:[{remainingPct:3}]},refreshDeferred:{retryAt:'2027-01-01T00:00:00Z'}},
    {sourceId:'codex',report:{status:'unavailable',problem:{kind:'rejected'},windows:[{remainingPct:5}]}},
    {sourceId:'codex',report:{status:'unavailable',problem:{kind:'expired'}}},
  ]);
  assert.deepEqual(state.accounts.map(a=>a.issue),['manual','deferred','denied','expired']);
  assert.equal(state.accounts[2].metrics.length,0);
});
test('only the originating agent may consume an explicit session usage link',()=>{
  const got:string[]=[];
  const off=[undefined,'b','a'].map(agent=>watchUsage('h','p','w',agent,()=>got.push(agent||'home')));
  openUsage({host:'h',project:'p',native:'w',agent:'a',kind:'session',key:'key',label:'Usage'});
  assert.deepEqual(got,['a']);
  for(const stop of off)stop();
});
