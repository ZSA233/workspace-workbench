/** Actual isolated Paseo acceptance for the operational pause. No daily-home changes. */
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createInterface} from 'node:readline';
import {mkdtempSync,readFileSync,writeFileSync,renameSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {DaemonClient} from '@getpaseo/client/internal/daemon-client';
import {createPaseoApi} from '@getpaseo/client';
import WebSocket from 'ws';

const plugin=resolve(import.meta.dirname,'..'),output=mkdtempSync('/tmp/workbench-paused-proof-');
const report={kind:'actual-isolated-paseo-background-pause',checks:[],limitations:['Native title and protocol fixture only; no daily model or Windows rendering.']};
const check=value=>{report.checks.push(value);console.log(JSON.stringify({check:value}));};
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const wait=async(fn,timeout=15000)=>{const until=Date.now()+timeout;while(Date.now()<until){const v=await fn();if(v)return v;await pause(100);}throw Error('isolated pause verification timed out');};
let host,hostExit,client,ui,logs='';
try{
 host=spawn(process.execPath,[join(plugin,'scripts/verify-live.mjs')],{env:{...process.env,WORKBENCH_LIVE_UI:'1',WORKBENCH_LIVE_TOPICS:'1',WORKBENCH_VERIFY_OUTPUT:output},stdio:['ignore','pipe','pipe']});
 hostExit=new Promise(r=>host.once('exit',r));host.stderr.on('data',b=>logs+=b);
 ui=await new Promise((yes,no)=>{const timer=setTimeout(()=>no(Error('isolated host readiness timeout')),120000);createInterface({input:host.stdout}).on('line',line=>{logs+=line+'\n';try{const v=JSON.parse(line);if(v.kind==='ui-ready'){clearTimeout(timer);yes(v);}}catch{}});void hostExit.then(code=>{clearTimeout(timer);no(Error('isolated host exited '+code));});});
 assert.match(ui.project,/^\/(?:private\/)?tmp\/wb-live-[^/]+\/a$/);
 const isolatedRoot=dirname(ui.project),home=join(isolatedRoot,'paseo'),config=join(ui.project,'project.json');
 client=new DaemonClient({url:ui.url.replace('http:','ws:')+'/ws',clientId:'background-pause-proof',clientType:'mcp',reconnect:{enabled:false},webSocketFactory:(url,options)=>new WebSocket(url,options?.protocols,{headers:options?.headers})});await client.connect();
 const api=createPaseoApi(client),rpc=(method,input)=>client.invokePluginRpc('workspace-workbench-paseo',method,{projectConfig:config,...input});
 const query=async(method,params={})=>{const r=await rpc('workspace.workbench.query',{method,params});assert.ok(r.ok,JSON.stringify(r.error));return r.result;};
 const organize=async request=>{const r=await rpc('workspace.workbench.organizer',{request});assert.ok(r.ok,r.error);return r.result;};
 const native=await client.createAgent({config:{provider:'codex',cwd:ui.project,modeId:'auto'},title:'暂停保护验证',initialPrompt:'Verify the isolated protocol fixture.'});
 const agent=await wait(async()=>{const r=await client.fetchAgent({agentId:native.id});return r.agent.status!=='running'&&r.agent.workspaceId?r.agent:false;});
 const created=await query('workspace.create',{name:'pause-target',repositories:['one'],contextAgentId:agent.id});
 await organize({action:'session.associations',targetId:agent.workspaceId});
 const project=JSON.parse(readFileSync(config,'utf8')),hostIdentity=createHash('sha256').update(join(home,'workspace-workbench','organizer')).digest('hex').slice(0,24);
 const ledgerPath=join(project.stateRoot,'organizer','hosts',hostIdentity,'ledger.json'),ledger=JSON.parse(readFileSync(ledgerPath,'utf8'));
 Object.assign(ledger.targets[agent.workspaceId].session,{enabled:true,error:'spawn EBADF',retryAt:new Date(Date.now()-1000).toISOString()});
 ledger.revision++;writeFileSync(ledgerPath+'.proof',JSON.stringify(ledger),{mode:0o600});renameSync(ledgerPath+'.proof',ledgerPath);
 const before=await organize({action:'snapshot'});assert.equal(before.targets[0].session.enabled,true);
 const count=health=>health.bridge.methods.find(row=>row.method==='organizer.versions')?.requests||0;
 const first=await query('observer.health');
 for(let i=0;i<10;i++){const job=await organize({action:'session.refresh',targetId:agent.workspaceId});assert.equal(job.state,'complete');assert.equal(job.model.reason,'automatic-paused');}
 const blocked=await rpc('workspace.workbench.organizer',{request:{action:'session.automatic',targetId:agent.workspaceId,enabled:true}});assert.equal(blocked.ok,false);assert.equal(blocked.error,'organizer_background_refresh_paused');
 await client.createAgent({config:{provider:'codex',cwd:ui.project,modeId:'auto'},title:'隔离回合结束验证',initialPrompt:'Complete the isolated protocol fixture without business work.'});
 await pause(6500);
 const after=await organize({action:'snapshot'}),health=await query('observer.health');
 assert.equal(count(health),count(first));assert.deepEqual(after.targets,before.targets);assert.equal(after.jobs.length,before.jobs.length);
 check('persisted opt-ins, due retries, ordinary page refreshes and an actual turn end start zero organizer Git source reads');
 execFileSync('paseo',['plugin','reload','workspace-workbench-paseo','--host',new URL(ui.url).host,'--json'],{stdio:'pipe',timeout:120000});
 await pause(6500);const reloaded=await organize({action:'snapshot'}),reloadedHealth=await query('observer.health');
 assert.equal(count(reloadedHealth),0);assert.deepEqual(reloaded.targets,before.targets);assert.equal(reloaded.jobs.length,before.jobs.length);
 check('actual plugin reload keeps automatic refresh paused and preserves associations, saved choices and history');
 const files=await query('files.request',{action:'list',workspaceId:created.id,path:'one'});assert.ok(files.entries.some(row=>row.name==='README'));
 const detail=await query('workspace.detail',{workspaceId:created.id});assert.ok(detail.repositories.length);assert.ok(detail.repositories.every(repo=>repo.head));
 check('actual file listing and explicit Git detail still work while background source refresh is paused');
 report.sourceCommit=execFileSync('git',['-C',plugin,'rev-parse','HEAD'],{encoding:'utf8'}).trim();report.organizerSourceRequestsAfterReload=count(reloadedHealth);report.ok=true;
}catch(error){report.ok=false;report.error=error.stack||String(error);process.exitCode=1;}
finally{
 await client?.close();if(ui)writeFileSync(ui.continueFile,'done');
 if(hostExit){let timer;const code=await Promise.race([hostExit,new Promise(r=>{timer=setTimeout(()=>r('timeout'),30000);})]);clearTimeout(timer);report.hostExit=code;if(code!==0){report.ok=false;process.exitCode=1;}}
 writeFileSync(join(output,'pause-host.log'),logs);writeFileSync(join(output,'pause-report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({...report,output},null,2));
}
