/** Actual isolated Paseo + browser + Git; meaningful demands, no idle scans. */
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {existsSync,readdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {openIsolatedWorkbench} from './ui-project-selection.mjs';
import {spawn,execFileSync} from 'node:child_process';
import {createInterface} from 'node:readline';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {mkdtempSync,writeFileSync,readFileSync,renameSync,unlinkSync,mkdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {DaemonClient} from '@getpaseo/client/internal/daemon-client';
import {createPaseoApi} from '@getpaseo/client';
import WebSocket from 'ws';

const plugin=resolve(import.meta.dirname,'..'),output=process.env.WORKBENCH_VERIFY_OUTPUT || mkdtempSync('/tmp/workbench-demand-proof-');
mkdirSync(output, {recursive: true});
const report={browser:'Playwright; Browser plugin not available',pageErrors:[],console:[],screenshots:[],kind:'actual-isolated-paseo-on-demand-observation',checks:[],measurements:{},limitations:['Model replies are from a loopback fixture, not the configured daily model.','Native title API verified without opening the conversation; Windows client rendering is not exercised.']};
const check=text=>{report.checks.push(text);console.log(JSON.stringify({check:text}));};
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const wait=async(fn,timeout=45000)=>{const until=Date.now()+timeout;while(Date.now()<until){const v=await fn();if(v)return v;await pause(200);}throw Error('background verification timed out');};
const git=(path,...args)=>execFileSync('git',['-C',path,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
report.sourceCommit=git(plugin,'rev-parse','HEAD');
let calls=0,ui,client,host,browser,page,logs='',hostExit;
const model=createServer(async(req,res)=>{
  res.setHeader('content-type','application/json');if(req.method==='GET'){res.end(JSON.stringify({data:[{id:'fixture'}]}));return;}
  const chunks=[];for await(const part of req)chunks.push(part);const input=JSON.parse(JSON.parse(Buffer.concat(chunks).toString()).messages[1].content);calls++;
  const result={workspaces:input.changedWorkspaces.map(w=>({key:w.key,title:'按需更新验证',brief:'按照提交和生产引用维护会话状态。',evidenceIds:[w.evidence[0].id]})),conversations:input.conversations.filter(c=>c.evidence.length).map(c=>({agentId:c.agentId,brief:'核对后台更新行为。',evidenceIds:[c.evidence[0].id]})),...(input.wantTitle?{title:{text:'按需更新验证 '+calls,evidenceIds:['summary:'+(input.changedWorkspaces[0]?.key||input.workspaces.find(w=>w.summary)?.key)]}}:{})};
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
  let healthSequence=0;
  const query=async(method,params={})=>{if(method==='observer.health')params={...params,verificationRead:++healthSequence};const r=await rpc('workspace.workbench.query',{method,params});assert.ok(r.ok,JSON.stringify(r.error));return r.result;};
  const organize=async request=>{const r=await rpc('workspace.workbench.organizer',{request});assert.ok(r.ok,r.error);return r.result;};
  const native=await client.createAgent({config:{provider:'codex',cwd:ui.project,modeId:'auto'},title:'后台验证会话',initialPrompt:'Discuss the isolated verification without changing files.'});
  const agent=await wait(async()=>{const r=await client.fetchAgent({agentId:native.id});return r.agent.status!=='running'&&r.agent.workspaceId?r.agent:false;});
  const targetId=agent.workspaceId;
  let settings=await organize({action:'settings.get'});const profile={id:'background-fixture',name:'Isolated fixture',baseUrl:'http://127.0.0.1:'+model.address().port+'/v1',model:'fixture',contextTokens:16384,outputTokens:2048,timeoutMs:20000};
  settings=await organize({action:'profile.save',revision:settings.revision,profile});
  await organize({action:'settings.save',scope:'project',revision:settings.revision,patch:{profileId:profile.id,analysisIntervalSeconds:0,debounceSeconds:0,fetchIntervalSeconds:60,productionBranches:{one:'validation/main'}}});
  const source=join(ui.project,'one'),remote=join(ui.project,'..','validation-remote.git');execFileSync('git',['init','--bare','-q',remote]);git(source,'remote','add','validation',remote);git(source,'push','-q','validation','HEAD:refs/heads/main');
  const created=await query('workspace.create',{name:'demand-target',repositories:['one'],contextAgentId:agent.id,taskBrief:'验证只在使用时核对 Git 和会话标记'}),path=join(created.treePath,'one');
  const commit=text=>{writeFileSync(join(path,'README'),text+'\n');git(path,'add','README');git(path,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','fix: '+text);};
  const finish=async job=>{if(!['queued','running'].includes(job.state))return job;return wait(async()=>{const j=await organize({action:'job',jobId:job.id});if(j.state==='failed')throw Error(j.error);return !['queued','running'].includes(j.state)?j:false;});};
  const sourceReads=h=>h.bridge.methods.find(r=>r.method==='organizer.versions')?.requests||0;
  commit('initial demand behavior');await organize({action:'session.associations',targetId});await organize({action:'session.automatic',targetId,enabled:true});await wait(async()=>!(await organize({action:'snapshot'})).jobs.some(j=>['queued','running'].includes(j.state)));
  const title=async()=>(await api.workspaces.ref(targetId).refresh()).title||'';
  const initialTitle=await title();assert.match(initialTitle,/按需更新验证/);const initialCalls=calls,initialHealth=await query('observer.health');commit('next meaningful demand');await pause(6500);
  const idle=await query('observer.health');assert.equal(calls,initialCalls);assert.equal(await title(),initialTitle);assert.equal(sourceReads(idle),sourceReads(initialHealth));assert.equal(idle.git.commands,initialHealth.git.commands);assert.equal(idle.observationScheduler.watchedDirectories,0);
  check('an opted-in session and real external commit remain idle: zero Git, source checks or model calls until use');
  await finish(await organize({action:'session.observe',targetId,requestId:'native-focus'}));assert.ok(calls>initialCalls);assert.notEqual(await title(),initialTitle);const stableCalls=calls;
  check('an explicit focus demand updates the actual native title and committed state');
  const clean=readFileSync(join(path,'README'));writeFileSync(join(path,'README'),'uncommitted edit\n');await pause(1600);assert.ok(!(await title()).includes('✎'));await finish(await organize({action:'session.observe',targetId,requestId:'working-focus'}));assert.ok((await title()).includes('✎'));assert.equal(calls,stableCalls);
  writeFileSync(join(path,'README'),clean);await pause(1600);await finish(await organize({action:'session.observe',targetId,requestId:'clean-focus'}));assert.ok(!(await title()).includes('✎'));assert.equal(calls,stableCalls);
  check('working markers update on demand without regenerating the model title');
  await pause(1600);const beforeBurst=await query('observer.health');await Promise.all(Array.from({length:20},()=>query('observer.versions',{workspaceIds:['demand-target'],demand:true,forceDemand:true})));const afterBurst=await query('observer.health');report.measurements.focusBurstGitCommands=afterBurst.git.commands-beforeBurst.git.commands;assert.equal(afterBurst.process.instanceId,beforeBurst.process.instanceId);assert.ok(report.measurements.focusBurstGitCommands>0&&report.measurements.focusBurstGitCommands<=4);assert.equal(afterBurst.observationScheduler.watchedDirectories,0);
  check('20 actual concurrent focus requests share bounded Git work and open no recursive watchers');
  const cached=await query('observer.versions',{workspaceIds:['demand-target']});await pause(1600);git(path,'branch','demand-ref-proof','HEAD');const changed=await query('observer.versions',{workspaceIds:['demand-target'],demand:true});assert.notEqual(changed.tokens[path+'#refs'],cached.tokens[path+'#refs']);
  check('next-use reference checks detect branch-only changes without a directory watcher');
  const savedCalls=calls;execFileSync('paseo',['plugin','reload','workspace-workbench-paseo','--host',new URL(ui.url).host,'--json'],{stdio:'pipe',timeout:120000});
  assert.equal((await organize({action:'snapshot',hostWorkspaceId:targetId})).targets[0].session.enabled,true);const reloadHealth=await query('observer.health');await pause(6500);const reloadIdle=await query('observer.health');assert.equal(calls,savedCalls);assert.equal(reloadIdle.git.commands,reloadHealth.git.commands);assert.equal(sourceReads(reloadIdle),sourceReads(reloadHealth));
  check('actual plugin reload preserves the opt-in but installs no source scan or retry timer');
  let executablePath=chromium.executablePath();if(!existsSync(executablePath)){const cache=join(homedir(),process.platform==='darwin'?'Library/Caches/ms-playwright':'.cache/ms-playwright');for(const name of readdirSync(cache).filter(n=>n.startsWith('chromium_headless_shell-')).sort().reverse()){const file=join(cache,name,process.platform==='darwin'?'chrome-headless-shell-mac-arm64/chrome-headless-shell':'chrome-headless-shell-linux64/chrome-headless-shell');if(existsSync(file)){executablePath=file;break;}}}
  browser=await chromium.launch({headless:true,executablePath});page=await browser.newPage({viewport:{width:1440,height:1000},colorScheme:'dark'});page.on('pageerror',e=>report.pageErrors.push(e.message));page.on('console',m=>{if(['warning','error'].includes(m.type()))report.console.push(m.text());});await openIsolatedWorkbench(page,ui.url,'a');
  report.pageIdentity={url:new URL(page.url()).origin+new URL(page.url()).pathname,title:await page.title(),viewport:page.viewportSize()};assert.equal(new URL(page.url()).origin,new URL(ui.url).origin);assert.ok((await page.locator('body').innerText()).trim().length>100);assert.equal(await page.locator('vite-error-overlay,#webpack-dev-server-client-overlay,[data-nextjs-dialog-overlay]').count(),0);
  const panel=page.getByTestId('workbench-project-panel').filter({visible:true}).last(),refresh=panel.getByTestId('workbench-refresh');await refresh.waitFor();await page.getByText(/^(No file changes in this scope\.|当前范围没有文件变化。)$/).filter({visible:true}).first().waitFor({timeout:30000});await pause(2500);
  const box=await refresh.boundingBox(),beforeIdle=await query('observer.health');await pause(16500);const afterIdle=await query('observer.health');report.measurements.visibleIdleGitCommands=afterIdle.git.commands-beforeIdle.git.commands;assert.equal(report.measurements.visibleIdleGitCommands,0);
  check('a rendered foreground Workbench stays idle beyond the retired 15-second polling interval');
  writeFileSync(join(ui.project,'one','focus-proof.txt'),'focused content\n');await pause(1600);await page.evaluate(()=>{window.dispatchEvent(new Event('blur'));window.dispatchEvent(new Event('focus'));window.dispatchEvent(new Event('focus'));});await panel.getByText('focus-proof.txt',{exact:true}).filter({visible:true}).first().waitFor({timeout:15000});await pause(1500);
  const afterFocus=await query('observer.health');report.measurements.returnFocusGitCommands=afterFocus.git.commands-afterIdle.git.commands;const laterBox=await refresh.boundingBox();assert.equal(laterBox.width,box.width);assert.equal(laterBox.height,box.height);assert.equal(laterBox.y,box.y);
  check('returning focus refreshes changed content without adding a row or moving the refresh control');
  const selector = panel.getByTestId('workbench-workspace-selector-toggle');
  const dirtyLabel = /^(dirty|有变更)$/;
  assert.match(await selector.innerText(), /dirty|有变更/);
  // Long names may truncate, but the short status must keep its own width.
  const originalWidth = await panel.evaluate(el => el.style.maxWidth);
  try {
    await panel.evaluate(el => { el.style.maxWidth = '246px'; });
    const badge = selector.getByText(dirtyLabel);
    await badge.waitFor();
    assert.ok(await badge.evaluate(el => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1));
    assert.ok((await selector.boundingBox()).width <= 160);
    assert.ok((await selector.getAttribute('title')).includes('Main workspace'));
  } finally {
    await panel.evaluate((el, width) => { el.style.maxWidth = width; }, originalWidth);
  }
  await selector.click();
  const main = panel.getByTestId('workspace-option-main');
  await main.getByText(dirtyLabel).waitFor({timeout:5000});
  const dirtyFilter = panel.getByTestId('workspace-filter-dirty');
  assert.match(await dirtyFilter.innerText(), /\b1\b/);
  await dirtyFilter.click();
  await main.getByText(dirtyLabel).waitFor({timeout:5000});
  assert.equal(await panel.locator('[data-testid^="workspace-option-"]').count(), 1);
  await panel.getByTestId('workspace-filter-all').click();
  await selector.click();
  check('the main checkout row, picker count and header agree after a real file change');
  await refresh.click();await pause(1800);assert.equal(await panel.getByText(/next use|下次.*核对/i).count(),0);await page.screenshot({path:join(output,'demand-desktop.png'),fullPage:true});report.screenshots.push('demand-desktop.png');
  await page.setViewportSize({width:430,height:932});await pause(500);await page.screenshot({path:join(output,'demand-mobile.png'),fullPage:true});report.screenshots.push('demand-mobile.png');
  await panel.getByRole('tab', { name: /^(Files|文件)$/ }).click();
  const row = panel.locator('[data-file-path="two"]').filter({ visible: true }).first();
  await row.waitFor({ timeout: 15000 });
  await pause(2000);
  const beforeFiles = await query('observer.health');
  await pause(4500);
  const afterFiles = await query('observer.health');
  assert.equal(afterFiles.git.commands, beforeFiles.git.commands);
  assert.equal(afterFiles.observationScheduler.watchedDirectories, 0);
  // Six visible repositories, including three discovered by the file panel.
  // One refresh needs at most one root validation and one status per repository.
  assert.equal(await row.getAttribute('data-git-mark'), '');
  writeFileSync(join(ui.project, 'two', 'README'), 'isolated manual refresh\n');
  await refresh.click();
  await wait(async () => await row.getAttribute('data-git-mark') === 'M', 10000);
  await pause(800);
  const afterRefresh = await query('observer.health');
  const commands = report.measurements.manualFilesGitCommands = afterRefresh.git.commands - afterFiles.git.commands;
  assert.ok(commands <= 12, 'duplicate Git work on manual file refresh: ' + commands);
  check('the mobile file tab stays idle and manual refresh sees edits with one status per repository at most');
  await panel.getByRole('tab', { name: 'Git', exact: true }).click();
  await selector.click();
  await panel.getByTestId('workspace-option-demand-target').getByText('demand-target', { exact: true }).click();
  const original = git(path, 'branch', '--show-current');
  assert.equal(original, 'obs/demand-target/one');
  const other = 'obs/demand-target/hotfix';
  const checkout = name => panel.getByText(name, { exact: true }).filter({ visible: true }).first();
  await checkout(original).waitFor({timeout:15000});
  assert.ok(!(await selector.innerText()).includes(original));
  const currentHead = git(path, 'rev-parse', 'HEAD');
  git(path, 'switch', '-qc', other);
  await refresh.click();
  await checkout(other).waitFor({timeout:15000});
  await wait(async () => (await selector.innerText()).includes('hotfix'), 5000);
  assert.ok((await selector.getAttribute('title')).includes(other));
  git(path, 'switch', '-q', original);
  assert.equal(git(path, 'rev-parse', 'HEAD'), currentHead);
  await refresh.click();
  await checkout(original).waitFor({timeout:15000});
  await wait(async () => !(await selector.innerText()).includes('hotfix'), 5000);
  assert.ok(!(await selector.getAttribute('title')).includes(other));
  check('one refresh follows both a same-prefix branch and a switch back at the same commit');
  assert.deepEqual(report.pageErrors,[]);report.ok=true;
}catch(error){report.ok=false;report.error=error.stack||String(error);if(page)await page.screenshot({path:join(output,'failure.png'),fullPage:true}).catch(()=>{});process.exitCode=1;}
finally{
 await browser?.close();await client?.close();await new Promise(r=>model.close(()=>r()));if(ui)writeFileSync(ui.continueFile,'done');
 if(hostExit){let timer;const code=await Promise.race([hostExit,new Promise(r=>{timer=setTimeout(()=>r('timeout'),30000);})]);clearTimeout(timer);report.hostExit=code;if(code!==0){report.ok=false;process.exitCode=1;}}
 writeFileSync(join(output,'demand-host.log'),logs);writeFileSync(join(output,'demand-report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({...report,output},null,2));
}
