/** Real isolated Paseo + Git + loopback model fixture. No frontend page entry. */
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {createInterface} from 'node:readline';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {mkdtempSync,writeFileSync,readFileSync,renameSync,unlinkSync,mkdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {DaemonClient} from '@getpaseo/client/internal/daemon-client';
import {createPaseoApi} from '@getpaseo/client';
import WebSocket from 'ws';

const plugin=resolve(import.meta.dirname,'..'),output=mkdtempSync('/tmp/workbench-background-proof-');
const report={kind:'actual-isolated-paseo-background-observation',checks:[],measurements:{},limitations:['Model replies are from a loopback fixture, not the configured daily model.','Native title API verified without opening the conversation; Windows client rendering is not exercised.']};
const check=text=>{report.checks.push(text);console.log(JSON.stringify({check:text}));};
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const wait=async(fn,timeout=45000)=>{const until=Date.now()+timeout;while(Date.now()<until){const v=await fn();if(v)return v;await pause(200);}throw Error('background verification timed out');};
const git=(path,...args)=>execFileSync('git',['-C',path,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
report.sourceCommit=git(plugin,'rev-parse','HEAD');
let calls=0,ui,client,host,logs='',hostExit;
const model=createServer(async(req,res)=>{
  res.setHeader('content-type','application/json');if(req.method==='GET'){res.end(JSON.stringify({data:[{id:'fixture'}]}));return;}
  const chunks=[];for await(const part of req)chunks.push(part);const input=JSON.parse(JSON.parse(Buffer.concat(chunks).toString()).messages[1].content);calls++;
  const result={workspaces:input.changedWorkspaces.map(w=>({key:w.key,title:'后台更新验证',brief:'按照提交和生产引用维护会话状态。',evidenceIds:[w.evidence[0].id]})),conversations:input.conversations.filter(c=>c.evidence.length).map(c=>({agentId:c.agentId,brief:'核对后台更新行为。',evidenceIds:[c.evidence[0].id]})),...(input.wantTitle?{title:{text:'后台自动更新验证 '+calls,evidenceIds:['summary:'+(input.changedWorkspaces[0]?.key||input.workspaces.find(w=>w.summary)?.key)]}}:{})};
  res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(result)}}]}));
});
try{
  await new Promise(r=>model.listen(0,'127.0.0.1',r));
  host=spawn(process.execPath,[join(plugin,'scripts/verify-live.mjs')],{env:{...process.env,WORKBENCH_LIVE_UI:'1',WORKBENCH_LIVE_TOPICS:'1',WORKBENCH_VERIFY_OUTPUT:output},stdio:['ignore','pipe','pipe']});hostExit=new Promise(r=>host.once('exit',r));host.stderr.on('data',b=>logs+=b);
  ui=await new Promise((yes,no)=>{const timer=setTimeout(()=>no(Error('isolated host readiness timeout')),120000);createInterface({input:host.stdout}).on('line',line=>{logs+=line+'\n';try{const r=JSON.parse(line);if(r.kind==='ui-ready'){clearTimeout(timer);yes(r);}}catch{}});void hostExit.then(code=>{clearTimeout(timer);no(Error('isolated host exited '+code));});});
  assert.match(ui.project,/^\/(?:private\/)?tmp\/wb-live-[^/]+\/a$/);
  client=new DaemonClient({url:ui.url.replace('http:','ws:')+'/ws',clientId:'background-observation-proof',clientType:'mcp',reconnect:{enabled:false},webSocketFactory:(url,options)=>new WebSocket(url,options?.protocols,{headers:options?.headers})});await client.connect();
  const api=createPaseoApi(client),projectConfig=join(ui.project,'project.json');
  const rpc=async(method,input)=>client.invokePluginRpc('workspace-workbench-paseo',method,{projectConfig,...input});
  const query=async(method,params={})=>{const r=await rpc('workspace.workbench.query',{method,params});assert.ok(r.ok,JSON.stringify(r.error));return r.result;};
  const organize=async request=>{const r=await rpc('workspace.workbench.organizer',{request});assert.ok(r.ok,r.error);return r.result;};
  const native=await client.createAgent({config:{provider:'codex',cwd:ui.project,modeId:'auto'},title:'后台验证会话',initialPrompt:'Discuss the isolated verification without changing files.'});
  const agent=await wait(async()=>{const r=await client.fetchAgent({agentId:native.id});return r.agent.status!=='running'&&r.agent.workspaceId?r.agent:false;});
  const targetId=agent.workspaceId;
  let settings=await organize({action:'settings.get'});const profile={id:'background-fixture',name:'Isolated fixture',baseUrl:'http://127.0.0.1:'+model.address().port+'/v1',model:'fixture',contextTokens:16384,outputTokens:2048,timeoutMs:20000};
  settings=await organize({action:'profile.save',revision:settings.revision,profile});
  await organize({action:'settings.save',scope:'project',revision:settings.revision,patch:{profileId:profile.id,analysisIntervalSeconds:0,debounceSeconds:0,fetchIntervalSeconds:60,productionBranches:{one:'validation/main'}}});
  const source=join(ui.project,'one'),remote=join(ui.project,'..','validation-remote.git');execFileSync('git',['init','--bare','-q',remote]);git(source,'remote','add','validation',remote);git(source,'push','-q','validation','HEAD:refs/heads/main');
  const created=await query('workspace.create',{name:'background-target',repositories:['one'],contextAgentId:agent.id,taskBrief:'验证未打开会话时的后台标题和生产标记'}),path=join(created.treePath,'one');
  const commit=text=>{writeFileSync(join(path,'README'),text+'\n');git(path,'add','README');git(path,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','fix: '+text);};
  commit('initial background behavior');await organize({action:'session.associations',targetId});await organize({action:'session.automatic',targetId,enabled:true});
  const title=async()=>(await api.workspaces.ref(targetId).refresh()).title||'';
  await wait(async()=>/后台自动更新验证/.test(await title()));const initialCalls=calls,initialTitle=await title();assert.ok(initialTitle.startsWith('○'));
  commit('updated background boundary');let started=Date.now();
  await wait(async()=>calls>initialCalls&&(await title())!==initialTitle);report.measurements.commitUpdateMs=Date.now()-started;
  check('a new real Git commit updates an opted-in native title without opening a conversation or invoking session.refresh');
  const stableCalls=calls,cleanBytes=readFileSync(join(path,'README'));
  writeFileSync(join(path,'README'),'uncommitted local change\n');started=Date.now();await wait(async()=>(await title()).includes('✎'));report.measurements.workingMarkerMs=Date.now()-started;assert.equal(calls,stableCalls);
  writeFileSync(join(path,'README'),cleanBytes);await wait(async()=>!(await title()).includes('✎'));assert.equal(calls,stableCalls);
  check('working changes add and remove the native ✎ marker in the background with zero model requests');
  const oldLocal=git(path,'rev-parse','validation/main');execFileSync('git',['--git-dir',remote,'fetch','-q',path,'HEAD:refs/heads/main']);assert.equal(git(path,'rev-parse','validation/main'),oldLocal);
  started=Date.now();await wait(async()=>(await title()).startsWith('✓'),80000);report.measurements.remoteMarkerMs=Date.now()-started;assert.equal(calls,stableCalls);
  check('a remote-only production update is fetched on the configured interval and updates ✓ without page entry or model regeneration');
  execFileSync('paseo',['plugin','reload','workspace-workbench-paseo','--host',new URL(ui.url).host,'--json'],{stdio:'pipe',timeout:120000});
  const beforeReloadCommit=calls,previous=await title();commit('commit after plugin reload');await wait(async()=>calls>beforeReloadCommit&&(await title())!==previous);
  check('saved opt-in maintenance resumes after an actual plugin reload, without reopening the conversation');
  await organize({action:'session.automatic',targetId,enabled:false});const offCalls=calls,offTitle=await title();commit('opted out change');await pause(6500);assert.equal(calls,offCalls);assert.equal(await title(),offTitle);
  check('an opted-out native session receives neither automatic title writes nor model requests');
  const files=operation=>query('files.request',operation),page=await files({action:'list',workspaceId:'background-target',path:'one'}),uploadBytes=Buffer.from('durable upload receipt'),uploadId='background-upload-receipt';
  await files({action:'upload',id:uploadId,workspaceId:'background-target',instance:page.instance,path:'one',name:'upload-receipt.txt',size:uploadBytes.length,modifiedAt:1});
  await files({action:'chunk',id:uploadId,offset:0,data:uploadBytes.toString('base64'),sha256:createHash('sha256').update(uploadBytes).digest('hex')});await files({action:'finish',id:uploadId});
  const terminal=async id=>wait(async()=>{const t=await files({action:'task',id});if(t.state==='failed')throw Error(t.error);return t.state==='complete'?t:false;});
  const uploaded=await terminal(uploadId);assert.deepEqual(uploaded.changes,[{workspaceId:'background-target',instance:page.instance,paths:['one/upload-receipt.txt']}]);assert.deepEqual(readFileSync(join(path,'upload-receipt.txt')),uploadBytes);
  assert.ok((await files({action:'list',workspaceId:'background-target',path:'one',fresh:true})).entries.some(e=>e.name==='upload-receipt.txt'));
  await files({action:'mutate',id:'background-delete-receipt',operation:'delete',entries:[{workspaceId:'background-target',instance:page.instance,path:'one/upload-receipt.txt'}],confirm:true});
  assert.ok((await terminal('background-delete-receipt')).changes.some(c=>c.removed?.includes('one/upload-receipt.txt')));assert.equal(calls,offCalls);
  check('actual uploaded bytes, completion change receipts and authoritative directory pages agree before and after deletion');
  const ids=['background-target'];for(let i=0;i<34;i++)ids.push((await query('workspace.create',{name:'background-batch-'+i,repositories:['one']})).id);
  const facts=await query('organizer.versions',{workspaceIds:ids,factsOnly:true});assert.equal(Object.keys(facts.facts).length,ids.length);assert.ok(Object.values(facts.facts).every(f=>f.ready));
  check('35 actual Git Workspaces return complete background facts without exceeding the 32-flight metadata admission limit');
  await query('workspace.detail',{workspaceId:'background-target'});const versions=()=>query('observer.versions',{workspaceIds:['background-target']});const before=await versions(),token=v=>JSON.stringify(v.tokens);
  const probe=join(path,'watcher-proof.txt');writeFileSync(probe,'probe');await wait(async()=>token(await versions())!==token(before),3000);const after=await versions();const atomic=probe+'.tmp';writeFileSync(atomic,'atomic');renameSync(atomic,probe);await wait(async()=>token(await versions())!==token(after),3000);unlinkSync(probe);
  const health=await query('observer.health');assert.deepEqual(health.observationScheduler.issues,[]);report.nativeWatcher=health.observationScheduler.nativeWatcher;
  check('the installed isolated plugin observes real external file and atomic-save changes and reports its selected native watcher');
  if(process.platform==='darwin'&&report.nativeWatcher?.fallback){
    const large=await query('workspace.create',{name:'background-large',repositories:['one']}),largePath=join(large.treePath,'one'),directory=join(largePath,'large-source-tree');mkdirSync(directory);
    for(let i=0;i<5000;i++)writeFileSync(join(directory,'file-'+i+'.txt'),'source');
    await query('workspace.detail',{workspaceId:large.id});const largeVersions=()=>query('observer.versions',{workspaceIds:[large.id]});
    await wait(async()=>{const v=await largeVersions();return v.repositories.some(r=>r.path===largePath&&r.issue==='watcher_resource_budget');},10000);
    const largeHealth=await query('observer.health'),fact=await query('organizer.versions',{workspaceIds:[large.id],factsOnly:true});
    assert.equal(fact.facts[large.id].ready,true);assert.ok(largeHealth.observationScheduler.nativeWatcher.entryBudget<=4096);assert.ok(largeHealth.observationScheduler.nativeWatcher.reservedEntries<=4096);
    const initial=(await largeVersions()).tokens[largePath+'#source'];writeFileSync(join(directory,'file-0.txt'),'changed source');const started=Date.now();
    await wait(async()=>(await largeVersions()).tokens[largePath+'#source']!==initial,35000);
    report.largeTree={files:5000,gitFactsReady:true,reconcileMs:Date.now()-started,budget:largeHealth.observationScheduler.nativeWatcher.entryBudget};
    check('a real 5000-file tree retains Git reads and existing automatic reconciliation without exhausting native watcher descriptors');
    await query('workspace.detail',{workspaceId:'background-target'});
    await wait(async()=>(await versions()).repositories.some(r=>r.path===path&&r.sourceReady&&!r.issue));
    const growth=join(path,'growing-source-tree');mkdirSync(growth);for(let i=0;i<5000;i++)writeFileSync(join(growth,'file-'+i+'.txt'),'source');
    await wait(async()=>(await versions()).repositories.some(r=>r.path===path&&r.issue==='watcher_resource_budget'),10000);
    const afterGrowth=await query('observer.health'),growthFacts=await query('organizer.versions',{workspaceIds:['background-target'],factsOnly:true});
    assert.equal(growthFacts.facts['background-target'].ready,true);assert.ok(afterGrowth.observationScheduler.nativeWatcher.reservedEntries<=4096);assert.equal(calls,offCalls);
    const descriptors=execFileSync('/usr/sbin/lsof',['-nP','-p',String(afterGrowth.process.pid),'-Ff'],{encoding:'utf8',timeout:5000}).split('\n').filter(s=>/^f\d+$/.test(s)).length;
    assert.ok(descriptors<1024);const helper=afterGrowth.observationScheduler.nativeWatcher.watcherProcess;if(helper.pid)assert.notEqual(helper.pid,afterGrowth.process.pid);
    report.growingTree={files:5000,gitFactsReady:true,reservedEntries:afterGrowth.observationScheduler.nativeWatcher.reservedEntries,backendDescriptors:descriptors,watcherProcess:helper};
    check('growing an admitted native tree past its budget retires that watcher and keeps actual Git reads available');
  }
  report.modelCalls=calls;report.ok=true;
}catch(error){report.ok=false;report.error=error.stack||String(error);process.exitCode=1;}
finally{
  await client?.close();await new Promise(r=>model.close(()=>r()));
  if(ui)writeFileSync(ui.continueFile,'done');
  if(hostExit){let timer;const code=await Promise.race([hostExit,new Promise(r=>{timer=setTimeout(()=>r('timeout'),30000);})]);clearTimeout(timer);report.hostExit=code;if(code!==0){report.ok=false;process.exitCode=1;}}
  writeFileSync(join(output,'background-host.log'),logs);writeFileSync(join(output,'background-report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({...report,output},null,2));
}
