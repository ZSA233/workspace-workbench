/** Real isolated Paseo/HTTP MCP, real temporary Git and local Codex protocol fixture. No model. */
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createInterface} from 'node:readline';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {chromium} from 'playwright';
import {DaemonClient} from '@getpaseo/client/internal/daemon-client';
import WebSocket from 'ws';
import {observerSettingsRpc} from '../shared/settings.ts';
import {openIsolatedWorkbench,configureIsolatedPluginConsent} from './ui-project-selection.mjs';
import { verifyTestEntry } from './verify-test-entry.mjs';
import { verifyTestObservation } from './verify-test-observation.mjs';
const plugin=resolve(import.meta.dirname,'..'),out=resolve(process.env.WORKBENCH_VERIFY_OUTPUT||'/tmp/wb-capsule-ui');mkdirSync(out,{recursive:true});
const report={kind:'actual-isolated-paseo-workbench-capsule',checks:[],screenshots:[],pageErrors:[],console:[]};
const pause=ms=>new Promise(r=>setTimeout(r,ms)),check=text=>{report.checks.push(text);console.log(JSON.stringify({check:text}));};
const wait=async fn=>{const until=Date.now()+30000;while(Date.now()<until){const value=await fn();if(value)return value;await pause(100);}throw Error('verification_timeout');};
let child,exited,ui,logs='',browser,client,page;
try{
 child=spawn(process.execPath,[join(plugin,'scripts/verify-live.mjs')],{env:{...process.env,WORKBENCH_LIVE_UI:'1',WORKBENCH_LIVE_USAGE:'1',WORKBENCH_LIVE_TOPICS:'1',WORKBENCH_VERIFY_OUTPUT:out},stdio:['ignore','pipe','pipe']});
 exited=new Promise(r=>child.once('exit',r));child.stderr.on('data',data=>logs+=data);
 ui=await new Promise((yes,no)=>{const timer=setTimeout(()=>no(Error('isolated_host_readiness_timeout')),120000);createInterface({input:child.stdout}).on('line',line=>{logs+=line+'\n';try{const value=JSON.parse(line);if(value.kind==='ui-ready'){clearTimeout(timer);yes(value);}}catch{}});void exited.then(code=>{clearTimeout(timer);no(Error('host_exited_'+code));});});
 assert.match(ui.project,/^\/(?:private\/)?tmp\/wb-live-[^/]+\/a$/);
 client=new DaemonClient({url:`ws://${new URL(ui.url).host}/ws`,clientId:'capsule-ui-proof',clientType:'mcp',reconnect:{enabled:false},webSocketFactory:(url,o)=>new WebSocket(url,o?.protocols,{headers:o?.headers})});await client.connect();
 const pluginId='workspace-workbench-paseo',config=join(ui.project,'project.json');
 const query=async(method,params)=>{const value=await client.invokePluginRpc(pluginId,'workspace.workbench.query',{projectConfig:config,method,params});assert.ok(value.ok,JSON.stringify(value));return value.result;};
 const created=await query('workspace.create',{name:'capsule-isolated-check',repositories:['one'],purpose:'diagnostic'});
 const hash=value=>createHash('sha256').update(value).digest('hex');
 const pack=join(ui.project,'..','session-tools',hash(config)),command='#!/bin/sh\nprintf scoped';
 mkdirSync(join(pack,'bin'),{recursive:true,mode:0o700});
 writeFileSync(join(pack,'bin/wb-fixture-session-tool'),command,{mode:0o700});
 writeFileSync(join(pack,'manifest.json'),JSON.stringify({schema:'workbench.session-tools/v1',config,source:ui.project,
   trees:join(ui.project,'workspaces/trees'),files:{'bin/wb-fixture-session-tool':hash(command)}}),{mode:0o600});
 const make=async(title,directory)=>{const agent=await client.createAgent({config:{provider:'codex',cwd:directory,modeId:'auto'},title,initialPrompt:'Inspect this isolated verification workspace. Do not edit files.'});
  const row=await wait(async()=>{const value=(await client.fetchAgent({agentId:agent.id})).agent;return value.status!=='running'&&value.workspaceId?value:null;});return row;};
 const a=await make('Workbench 胶囊验证',join(created.treePath,'one')),b=await make('独立会话验证',join(ui.project,'..','b'));
 report.nativeAgents=[a.id,b.id];
 const sessionTool=agent=>JSON.parse(readFileSync(join(ui.project,'..','codex-protocol',agent.runtimeInfo.sessionId+'.json'),'utf8')).sessionTool;
 assert.equal(sessionTool(a),'scoped');
 assert.equal(sessionTool(b),null);
 check('newly created checkout receives an installed command in the native provider process, independent project does not');
 const sid=a.runtimeInfo.sessionId;
 assert.match(sid,/^[a-f0-9-]{36}$/);
 const folder=resolve(ui.project,'../codex-home/sessions/2026/12/15');
 mkdirSync(folder,{recursive:true});
 const timestamp=new Date().toISOString();
 writeFileSync(join(folder,'rollout-'+sid+'.jsonl'),[
  {type:'session_meta',payload:{id:sid}},{type:'turn_context',payload:{model:'gpt-fixture'}},
  {type:'event_msg',payload:{type:'token_count',info:{total_token_usage:{input_tokens:500000,output_tokens:50000}}}}
 ].map(r=>JSON.stringify({timestamp,...r})).join('\n')+'\n');
 const stats=action=>client.invokePluginRpc(pluginId,'workspace.workbench.usage',{projectConfig:config,action,zone:'Asia/Shanghai',from:0,to:Date.now()+1,workspaceId:created.id,agentId:a.id});
 await stats('refresh');
 await wait(async()=>{const r=await stats('overview');return r.workspace===550000&&r.session===550000});
 check('isolated Codex log indexed once for the native session and Workbench workspace');

 browser=await chromium.launch({headless:true});report.browser=browser.version();
 const context=await browser.newContext({locale:'zh-CN',viewport:{width:1440,height:1000},colorScheme:'dark'});
 page=await context.newPage();page.on('pageerror',error=>report.pageErrors.push(error.message));page.on('console',event=>{if(['error','warning'].includes(event.type()))report.console.push(event.text());});
 const requests=[];page.on('websocket',socket=>socket.on('framesent',frame=>{try{const value=JSON.parse(frame.payload),message=value.type==='session'?value.message:value;
  if(message?.type==='plugin.rpc.invoke.request'&&message.pluginId===pluginId&&!/diagnostic/.test(message.method))requests.push(message);}catch{}}));
 await openIsolatedWorkbench(page,ui.url,'a');
 await verifyTestEntry({page,ui,out,report,check});
 const base=new URL(page.url());base.pathname=base.pathname.split('/plugin/')[0];
 const url=id=>{const value=new URL(base);value.pathname+='/workspace/'+id;return value.href;};
 await page.goto(url(a.workspaceId));
 const pill=()=>page.getByRole('button',{name:'Workbench',exact:true}).filter({visible:true});
 const card=()=>page.getByTestId('workbench-overview').filter({visible:true});
 const settledCard=async()=>{
  let previous='',stable=0;
  await wait(async()=>{const box=await card().boundingBox(),viewport=page.viewportSize();if(!box||box.y<0||box.y+box.height>viewport.height+1)return false;
   const opaque=await card().evaluate(element=>{for(let node=element;node;node=node.parentElement)if(Number(getComputedStyle(node).opacity)<0.98)return false;return true;});
   const position=JSON.stringify([Math.round(box.x),Math.round(box.y),Math.round(box.width),Math.round(box.height)]);stable=opaque&&position===previous?stable+1:0;previous=position;return stable>=3;});
 };
 await pill().waitFor({timeout:30000});assert.equal(await pill().count(),1);
 await page.screenshot({path:join(out,'desktop-collapsed.png')});report.screenshots.push('desktop-collapsed.png');
 const idle=requests.length;await pause(12000);assert.equal(requests.length,idle,'collapsed capsule performs no RPC or polling');check('one current-conversation pill, with zero plugin requests during 12 seconds collapsed');
 await pill().click();await card().getByTestId('workbench-overview-facts').waitFor();
 await settledCard();
 assert.match(await card().innerText(),/capsule-isolated-check/);assert.match(await card().innerText(),/排查验证/);
 const desktopBox=await card().boundingBox(),pillBox=await pill().boundingBox();assert.ok(desktopBox.width>=280&&desktopBox.width<=330);assert.ok(desktopBox.y+desktopBox.height<=pillBox.y+4);assert.ok(Math.abs(desktopBox.x-pillBox.x)<40);
 const checkInsets=async({x=0,width}=page.viewportSize())=>{
   const facts=await card().getByTestId('workbench-overview-facts').boundingBox();
   const left=facts.x-x;
   const right=width-left-facts.width;
   const starts=await Promise.all([card().getByRole('button',{name:'当前会话 · 累计'}),card().getByTestId('ww-workspace-title')].map(async item=>(await item.boundingBox()).x));
   const bounds={width,left,right,starts};
   console.log(JSON.stringify(bounds));
   assert.ok(left>=12&&Math.abs(left-right)<=1,JSON.stringify(bounds));
   assert.ok(starts.every(x=>Math.abs(x-facts.x)<=1),JSON.stringify(bounds));
   const toolbar=await card().getByRole('button',{name:'打开 Workbench →',exact:true}).boundingBox();
   assert.ok(toolbar.height>=40 && Math.abs(toolbar.x-facts.x)<=1,JSON.stringify(bounds));
 };
 await checkInsets(desktopBox);
 await card().screenshot({path:join(out,'desktop-card.png')});
 await page.screenshot({path:join(out,'desktop-overview.png')});report.screenshots.push('desktop-overview.png');check('desktop overview anchors above the pill and displays the actual one-repository diagnostic workspace');
 const openIdle=requests.length;await pause(6000);assert.equal(requests.length,openIdle,'open overview has no timer');
 const fieldsButton=card().getByRole('button',{name:'显示字段',exact:true});
 assert.equal(await fieldsButton.getAttribute('aria-expanded'),'false');
 await fieldsButton.click();
 const branchChoice=card().getByRole('checkbox',{name:'分支',exact:true});
 assert.equal(await fieldsButton.getAttribute('aria-expanded'),'true');
 assert.equal(await branchChoice.getAttribute('aria-checked'),'false');
 await branchChoice.click();
 await wait(async()=>await branchChoice.getAttribute('aria-checked')==='true');
 await wait(async()=>{const settings=await client.invokePluginRpc(pluginId,observerSettingsRpc.read.name,{});return settings.values?.overviewFields?.includes('branch');});
 await card().getByRole('button',{name:'关闭工作区概览',exact:true}).click();await card().waitFor({state:'hidden'});await pill().click();await card().getByTestId('workbench-overview-facts').waitFor();await card().getByLabel(/^分支 /).waitFor();check('field choices persist across closing/reopening; neither open nor collapsed state polls');
 await card().getByRole('button',{name:'当前会话 · 累计',exact:true}).click();
 await page.getByTestId('workbench-usage-panel').getByText('gpt-fixture',{exact:true}).waitFor();
 const usage=page.getByTestId('workbench-usage-panel');
 await usage.getByText('会话',{exact:true}).waitFor();
 assert.equal(await usage.getByTestId('usage-total').innerText(),'0.55M');
 await usage.getByRole('button',{name:'统计范围',exact:true}).click();
 await usage.getByRole('button',{name:'本机',exact:true}).click();
 await usage.getByText('按项目',{exact:true}).waitFor();
 assert.notEqual(await usage.getByTestId('usage-total').innerText(),'0.55M');
 check('session metric opens usage with the right model filter context');
 await page.goto(url(a.workspaceId));await pill().waitFor();await pill().click();await card().getByTestId('workbench-overview-facts').waitFor();
 await card().getByRole('button',{name:'打开 Workbench →',exact:true}).click();await card().waitFor({state:'hidden'});
 await page.getByTestId('workbench-project-panel').filter({visible:true}).waitFor();check('toolbar reveals the workspace home');
 await page.goto(url(b.workspaceId));await pill().waitFor();assert.equal(await pill().count(),1);await pill().click();await card().getByTestId('workbench-overview-facts').waitFor();
 assert.ok(!(await card().innerText()).includes('capsule-isolated-check'));check('switching native conversations replaces the capsule and resolves the other project without stale workspace facts');
 await card().getByRole('button',{name:'关闭工作区概览',exact:true}).click();
 await context.storageState({path:join(out,'storage.json')});
 const phone=await browser.newContext({locale:'zh-CN',storageState:join(out,'storage.json'),viewport:{width:390,height:844},deviceScaleFactor:2,isMobile:true,hasTouch:true,colorScheme:'light'});
 page=await phone.newPage();page.on('pageerror',error=>report.pageErrors.push(error.message));await configureIsolatedPluginConsent(page,ui.url);await page.goto(url(a.workspaceId));await pill().waitFor();
 await page.screenshot({path:join(out,'phone-collapsed.png')});report.screenshots.push('phone-collapsed.png');
 await pill().tap();await card().getByTestId('workbench-overview-facts').waitFor();
 await settledCard();
 const mobileBox=await card().boundingBox();assert.ok(mobileBox.height<=844*0.8&&mobileBox.y>=844*0.19);assert.ok(mobileBox.x>=0&&mobileBox.x+mobileBox.width<=391);assert.ok(await page.getByText('RECOVERY_FIXTURE_COMPLETED',{exact:true}).first().isVisible());
 await checkInsets();
 await page.screenshot({path:join(out,'phone-overview.png')});report.screenshots.push('phone-overview.png');check('390px touch browser opens a modest bottom sheet, retains visible chat context and has no horizontal overflow');
 for(const width of [360,430,390]){
   await page.setViewportSize({width,height:844});
   await settledCard();
   await checkInsets();
 }
 check('symmetric sheet insets and matching toolbar, metric and metadata left edges at 360, 390 and 430px');
 await card().getByRole('button',{name:'关闭工作区概览',exact:true}).tap();await card().waitFor({state:'hidden'});await pill().tap();await card().getByTestId('workbench-overview-facts').waitFor();
 await card().getByRole('button',{name:'打开 Workbench →',exact:true}).tap();await card().waitFor({state:'hidden'});await page.getByTestId('workbench-project-panel').filter({visible:true}).waitFor();check('touch Close and Open Workbench operate through the formal host popover/sheet API');
 const phonePanel=page.getByTestId('workbench-project-panel').filter({visible:true}).last();
 const picker=phonePanel.getByTestId('workbench-workspace-selector-toggle');
 const before=await phonePanel.getAttribute('style');
 try {
   await phonePanel.evaluate(el=>Object.assign(el.style,{height:'445px',maxHeight:'445px',width:'320px',maxWidth:'320px',flex:'none'}));
   const refresh=await phonePanel.getByTestId('workbench-refresh').boundingBox();
   assert.ok(refresh.width>=44 && refresh.height>=44);
   const top = await phonePanel.getByTestId('workbench-workspace-header').boundingBox();
   const beforeTabs = await phonePanel.getByTestId('workbench-tabs').boundingBox();
   assert.equal(top.height, 53, 'the touch header must retain the two-line layout');
   const nameRow = await picker.getByTestId('workspace-selector-name').boundingBox();
   const subtitle = picker.getByTestId('workspace-selector-subtitle');
   const detailRow = await subtitle.boundingBox();
   assert.ok((await subtitle.innerText()).trim().length);
   assert.equal(detailRow.x, nameRow.x);
   assert.equal(detailRow.y, nameRow.y + nameRow.height + 2);
   assert.ok(detailRow.y + detailRow.height <= top.y + top.height);
   assert.equal((await picker.boundingBox()).height, 44);
   await picker.tap();
   await phonePanel.getByTestId('workspace-picker').waitFor();
   assert.deepEqual(await phonePanel.getByTestId('workbench-tabs').boundingBox(),beforeTabs);
   const query=phonePanel.getByTestId('workspace-picker-search');
   assert.equal(await query.getAttribute('placeholder'),'搜索');
   assert.equal(await query.getAttribute('aria-label'),'搜索工作区…');
   assert.ok(await query.evaluate(el=>el!==document.activeElement));
   const tree = phonePanel.getByTestId('workspace-view-tree');
   const initialMode = await tree.getAttribute('aria-pressed');
   assert.ok(initialMode === 'true' || initialMode === 'false');
   await tree.tap();
   assert.equal(await tree.getAttribute('aria-pressed'), initialMode === 'true' ? 'false' : 'true');
   await tree.tap();
   assert.equal(await tree.getAttribute('aria-pressed'), initialMode);
   for (const width of [260, 320]) {
     await phonePanel.evaluate((el,w) => { el.style.width = el.style.maxWidth = w + 'px'; }, width);
     await phonePanel.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
     await query.fill('lega');
     await phonePanel.getByRole('button',{name:'待认领 legacy',exact:true}).waitFor();
     assert.ok(await query.evaluate(field => field.clientWidth - parseFloat(getComputedStyle(field).paddingRight) >= 48));
     await phonePanel.getByRole('button', {name:'清除搜索',exact:true}).tap();
     assert.equal(await query.inputValue(), '');
   }
   const choices=phonePanel.getByTestId('workbench-workspace-list');
   const unclaimed=choices.getByRole('button',{name:'待认领 legacy',exact:true});
   await unclaimed.scrollIntoViewIfNeeded();
   const area=await choices.boundingBox(), row=await unclaimed.boundingBox();
   assert.ok(row.y>=area.y-1 && row.y+row.height<=area.y+area.height+1);
   await phonePanel.screenshot({path:join(out,'picker-short-touch.png')});
   await picker.tap();
   check('compact touch picker keeps refresh reachable, does not summon the keyboard and scrolls through unclaimed items');
 } finally {
   await phonePanel.evaluate((el,style)=>style===null?el.removeAttribute('style'):el.setAttribute('style',style),before);
 }
 await verifyTestObservation({page,ui,created,workspaceUrl:url(a.workspaceId),out,pill,card,settledCard,report,check});
 for(const before of [a,b]){const after=(await client.fetchAgent({agentId:before.id})).agent;assert.equal(after.runtimeInfo.sessionId,before.runtimeInfo.sessionId);assert.equal(after.currentModeId,before.currentModeId);}
 assert.deepEqual(report.pageErrors,[]);report.ok=true;
}catch(error){report.ok=false;report.error=error.stack;process.exitCode=1;console.error(error);if(page)await page.screenshot({path:join(out,'failure.png'),fullPage:true}).catch(()=>{});}
finally{
 await browser?.close();await client?.close();if(ui)writeFileSync(ui.continueFile,'continue');
 if(child){await Promise.race([exited,pause(15000)]);if(child.exitCode===null&&!child.signalCode)child.kill('SIGTERM');}
 writeFileSync(join(out,'host.log'),logs);writeFileSync(join(out,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
}
