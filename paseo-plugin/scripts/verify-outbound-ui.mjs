/** Focused actual-host proof; isolated Paseo + Go HTTP + local DWS fixture only. */
import assert from 'node:assert/strict';
import { spawn,execFileSync } from 'node:child_process';
import { mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,existsSync,readdirSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { homedir } from 'node:os';
import { createServer } from 'node:net';
import { chromium } from 'playwright';
import { DaemonClient } from '@getpaseo/client/internal/daemon-client';
import WebSocket from 'ws';
import { startService,until } from '../tests/helpers/communications-service.mjs';
import { openIsolatedWorkbench } from './ui-project-selection.mjs';
const plugin=resolve(import.meta.dirname,'..'),root=mkdtempSync('/tmp/wb-outbound-qa-'),proof=mkdtempSync('/tmp/wb-outbound-proof-');
const project=join(root,'project'),home=join(root,'paseo'),registry=join(root,'projects.json'),ledger=join(root,'sends.jsonl');
let service,daemon,client,browser,page,logs='';
const checks=[];
const sendCount=()=>existsSync(ledger)?readFileSync(ledger,'utf8').trim().split('\n').length:0;
const check=text=>{checks.push(text);console.log(JSON.stringify({check:text}));};
const delay=ms=>new Promise(r=>setTimeout(r,ms));
try{
 mkdirSync(project);mkdirSync(home);mkdirSync(join(project,'one'));
 const repo=join(project,'one'),git=(...args)=>execFileSync('git',['-C',repo,...args],{stdio:'pipe'});
 git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
 writeFileSync(join(repo,'report.pdf'),'synthetic document');writeFileSync(join(repo,'chart.png'),Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64'));
 git('add','.');git('commit','-qm','fixture');
 const readonlyPath='.workspace-workbench/worktrees/work/客户端协议.md',readonlyText='# 客户端协议\n\n明确选择的工作区文档。\n';
 mkdirSync(join(project,'.workspace-workbench/worktrees/work'),{recursive:true});writeFileSync(join(project,readonlyPath),readonlyText);
 const config=join(project,'project.json');
 writeFileSync(config,JSON.stringify({schemaVersion:1,project:{id:'outbound-qa'},sourceRoot:project,stateRoot:join(project,'state'),socketPath:join(project,'s.sock'),repositories:[{id:'one',path:'one'}],discovery:{mode:'manual'},management:{enabled:true}}));
 writeFileSync(registry,JSON.stringify({configs:[config]}));
 const net=createServer();await new Promise(r=>net.listen(0,'127.0.0.1',r));const port=net.address().port;await new Promise(r=>net.close(r));
 writeFileSync(join(home,'config.json'),JSON.stringify({version:1,pluginsEnabled:true,daemon:{listen:`127.0.0.1:${port}`,relay:{enabled:false},mcp:{enabled:false,injectIntoAgents:false}},features:{webUi:{enabled:true}},plugins:{'workspace-workbench-paseo':{source:'directory',path:plugin,enabled:true}}}));
 process.env.OUTBOUND_FIXTURE_LEDGER=ledger;
 service=await startService(join(root,'communications'),{startupTimeoutMs:60000});
 await service.request('/v1/projects/fixture','PUT',{name:'Fixture'});
 const direct=async request=>(await service.request('/v1/projects/fixture/actions','POST',request)).result;
 const snapshot=await direct({action:'snapshot'});
 snapshot.config.source={executable:join(plugin,'tests/fixtures/outbound-dws.mjs'),mode:'custom',clientId:'fixture-app',profile:'fixture-corp:fixture-user',botId:'fixture-app'};
 snapshot.config.analysis.enabled=false;
 await direct({action:'configure',revision:snapshot.revision,config:snapshot.config,appSecret:'fixture-secret'});
 await until(async()=>{const snap=await direct({action:'snapshot'});return snap.source.authenticated;});
 const read=async path=>{const response=await fetch(service.url+'/v2/archive/'+path,{headers:{Authorization:'Bearer '+service.token}});const body=await response.json();if(!response.ok)throw Error(JSON.stringify(body));return body.data;};
 await until(async()=>{try{return (await read('libraries/fixture/sources')).items.some(s=>s.id==='dingtalk:fixture'&&s.status?.identity?.profile);}catch{return false;}});
 check('real Go HTTP source is ready with only synthetic DWS evidence');
 const env={...process.env,PASEO_HOME:home,CODEX_HOME:join(root,'codex-home'),WORKBENCH_TEST_HOST_DROP:'1',PASEO_DICTATION_ENABLED:'false',PASEO_VOICE_MODE_ENABLED:'false',WORKSPACE_WORKBENCH_PROJECT_REGISTRY:registry,WORKSPACE_WORKBENCH_PLUGIN_ROOT:plugin};
 delete env.WORKSPACE_WORKBENCH_CONFIG;
 daemon=spawn(process.env.PASEO_CLI||'paseo',['daemon','run','--home',home],{env,stdio:['ignore','pipe','pipe']});
 daemon.stdout.on('data',b=>{logs=(logs+b).slice(-100000)});daemon.stderr.on('data',b=>{logs=(logs+b).slice(-100000)});
 const url=`http://127.0.0.1:${port}`;
 client=new DaemonClient({url:`ws://127.0.0.1:${port}/ws`,clientId:'outbound-proof',clientType:'mcp',reconnect:{enabled:false},webSocketFactory:(url,options)=>new WebSocket(url,options?.protocols,{headers:options?.headers})});
 const deadline=Date.now()+60000;
 while(true){try{await client.connect();break;}catch(e){if(Date.now()>deadline)throw e;await delay(500);}}
 const rpc=(name,input)=>client.invokePluginRpc('workspace-workbench-paseo',name,{projectConfig:config,...input});
 await rpc('workspace.workbench.communications-connection',{extensionId:'project-communications',action:'configure',revision:1,connection:{endpoint:service.url,projectId:'fixture',libraryId:'fixture'},token:service.token});
 await rpc('workspace.workbench.extensions',{extensionId:'project-communications',action:'enable'});
 let executable=process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||chromium.executablePath();
 if(!existsSync(executable)){
  const cache=join(homedir(),process.platform==='darwin'?'Library/Caches/ms-playwright':'.cache/ms-playwright');
  for(const name of readdirSync(cache).filter(n=>n.startsWith('chromium_headless_shell-')).sort().reverse()){
   const p=join(cache,name,process.platform==='darwin'?'chrome-headless-shell-mac-arm64/chrome-headless-shell':'chrome-headless-shell-linux64/chrome-headless-shell');if(existsSync(p)){executable=p;break;}
  }
 }
 browser=await chromium.launch({headless:true,executablePath:executable});
 page=await browser.newPage({viewport:{width:1440,height:1000},locale:'zh-CN'});const errors=[],warnings=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error'||m.type()==='warning')warnings.push(m.text());});
 await page.addInitScript(()=>{window.__exportSaves=[];window.showSaveFilePicker=async options=>{const chunks=[];return {createWritable:async()=>({write:async bytes=>chunks.push(...new Uint8Array(bytes)),close:async()=>window.__exportSaves.push({name:options.suggestedName,bytes:chunks}),abort:async()=>{}})};};});
 const avatar=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAIAAAABgCAIAAABaGO0eAAAA70lEQVR4nO3RMQ0CAQAEQYSgEZ3IoaGhAQV05PfJzeYEXDKXx/Nl4S75g/EBALA9AAC2BwDA9r4CXG93++EAANgeAADbAwBgewAAbA8AgO0BALA9AAC2BwDA9gAA2B4AANs7AuA9E4A4AHEA4gDEAYgDEAcgDkAcgDgAcQDiAMQBiAMQByAOQByAOABxAOIAxAGIAxAHIA5AHIA4AHEA4gDEAYgDEAcgDkAcgDgAcQDiAMQBiDspgAE47wAA2B4AANsDAGB7AABsDwCA7QEAsD0AALYHAMD2AADYHoB/A7BjBgDA9gAA2B4AANsDEO8D97fe16TJ2KEAAAAASUVORK5CYII=','base64');
 await page.route('https://static.dingtalk.com/media/workbench-outbound-fixture*.png',route=>route.request().url().includes('broken')?route.abort():route.fulfill({status:200,contentType:'image/png',body:avatar}));
 await openIsolatedWorkbench(page,url,'outbound-qa');
 assert.equal(new URL(page.url()).host,new URL(url).host);assert.ok((await page.title()).length>0);
 if(!process.env.WORKBENCH_NATIVE_EXPORT_ONLY){
 await page.getByRole('tab',{name:/^(Files|文件)$/}).click();
 await page.locator('[data-file-path="one"]').click();
 await page.locator('[data-file-path="one/report.pdf"]').click();
 await page.locator('[data-file-path="one/chart.png"]').click({modifiers:['ControlOrMeta']});
 await page.getByRole('button',{name:/^(发送到钉钉|Send to DingTalk)$/}).click();
 await page.getByRole('button',{name:'最近项目群',exact:true}).waitFor({timeout:20000});
 await page.getByRole('img',{name:/最近项目群(头像| avatar)$/}).waitFor();
 await page.getByLabel(/早期项目群(默认头像| default avatar)$/).waitFor();
 const names=await page.getByRole('button').allTextContents();
 assert.ok(names.findIndex(n=>n.includes('最近项目群'))<names.findIndex(n=>n.includes('早期项目群')));
 await page.getByRole('button',{name:'最近项目群',exact:true}).click();
 await page.getByRole('button',{name:/^(准备发送|Prepare delivery)$/}).click();
 await page.getByRole('button',{name:/^(以机器人发送|Send as robot)$/}).waitFor({timeout:20000});
 await page.getByRole('img',{name:/最近项目群(头像| avatar)$/}).waitFor();
 await page.screenshot({path:join(proof,'desktop-preview.png')});
 await page.getByRole('button',{name:/^(以机器人发送|Send as robot)$/}).click();
 await page.getByText(/^(平台已接收全部文件|All files accepted)$/).waitFor({timeout:20000});
 assert.equal(sendCount(),2);
 check('desktop multi-selection uploads two original files and bot sends once per file to the newest group');
 await page.screenshot({path:join(proof,'desktop-receipts.png')});
 await page.getByRole('button',{name:/^(关闭|Close)$/,exact:true}).last().click();
 // Seed an old, pre-preview failure in the isolated home with real staged fixture files.
 const base=join(project,'state/extensions/outbound'),jobs=join(base,readdirSync(base)[0]);
 const index=JSON.parse(readFileSync(join(jobs,'index.json'),'utf8'));
 const {scope,request,files,uploaded,sourceId}=JSON.parse(readFileSync(join(jobs,index.items[0].id+'.json'),'utf8'));
 const legacy={id:'a'.repeat(64),scope,sourceId,files,uploaded,request:{...request,requestId:'legacy',recipientId:'b'.repeat(64)},state:'failed',error:'outbound_person_unresolved',updatedAt:Date.now()};
 writeFileSync(join(jobs,legacy.id+'.json'),JSON.stringify(legacy));
 index.items.unshift({id:legacy.id,updatedAt:legacy.updatedAt});
 writeFileSync(join(jobs,'index.json'),JSON.stringify(index));
 await openIsolatedWorkbench(page,url,'outbound-qa');
 await page.getByRole('tab',{name:/^(Files|文件)$/}).click();
 await page.setViewportSize({width:390,height:844});
 await page.getByRole('button',{name:/^(钉钉发送记录|DingTalk send history)$/}).click();
 await page.getByRole('button',{name:/最近项目群.*(平台已接收全部文件|All files accepted)/}).click();
 await page.getByText(/^(平台已接收全部文件|All files accepted)$/).waitFor();
 await page.screenshot({path:join(proof,'mobile-restored.png')});
 assert.equal(sendCount(),2);
 check('mobile history restores the same receipts after a full page reload without resubmitting');
 await page.getByRole('button',{name:/^(发送记录|Send history)$/}).click();
 await page.getByRole('button',{name:/待选收件人|Choose recipient/}).click();
 await page.getByRole('button',{name:/^(重选收件人|Reselect recipient)$/}).click();
 await page.getByRole('button',{name:'最近联系人',exact:true}).click();
 await page.getByRole('button',{name:/^(准备发送|Prepare delivery)$/}).click();
 await page.getByRole('button',{name:/^(以机器人发送|Send as robot)$/}).waitFor({timeout:20000});
 const updated=JSON.parse(readFileSync(join(jobs,'index.json'),'utf8'));
 const recovered=JSON.parse(readFileSync(join(jobs,updated.items[0].id+'.json'),'utf8'));
 assert.equal(recovered.originId,legacy.id);
 assert.deepEqual(recovered.uploaded,uploaded);
 assert.equal(recovered.preview.target.userId,'fixture-peer');
 assert.equal(sendCount(),2);
 check('mobile history recovers legacy unresolved jobs into a new preview with the same staged files and no automatic delivery');
 await page.getByRole('button',{name:/^(关闭|Close)$/,exact:true}).last().click();
 if(!await page.locator('[data-file-path="one/chart.png"]').isVisible())await page.locator('[data-file-path="one"]').click();
 await page.locator('[data-file-path="one/chart.png"]').click();
 await page.getByRole('button',{name:/^(发送到钉钉|Send to DingTalk)$/}).click();
 await page.getByRole('button',{name:'最近联系人',exact:true}).waitFor();
 await page.getByRole('img',{name:/最近联系人(头像| avatar)$/}).waitFor();
 await page.getByRole('button',{name:'最近联系人',exact:true}).click({trial:true});
 await page.screenshot({path:join(proof,'mobile-recipient-picker.png')});
 await page.getByRole('button',{name:'最近联系人',exact:true}).click();
 await page.getByRole('button',{name:/^(准备发送|Prepare delivery)$/}).click();
 await page.getByRole('button',{name:/^(以机器人发送|Send as robot)$/}).waitFor({timeout:20000});
 await page.getByRole('button',{name:/^(以机器人发送|Send as robot)$/}).click();
 await page.getByText(/^(平台已接收全部文件|All files accepted)$/).waitFor({timeout:20000});
 const sends=readFileSync(ledger,'utf8').trim().split('\n').map(line=>JSON.parse(line));
 assert.equal(sends.length,3);assert.ok(sends[2].args.includes('--users'));assert.ok(sends[2].args.includes('fixture-peer'));assert.ok(!sends[2].args.includes('personal'));
 assert.equal((await direct({action:'snapshot'})).groups.length,0);
 check('mobile picker sends the selected image as a bot file to the resolved peer without binding collection groups');
 await page.getByRole('button',{name:/^(新发送|New send)$/}).click();
 await page.getByRole('button',{name:'早期项目群',exact:true}).click();
 await page.getByRole('button',{name:/^(准备发送|Prepare delivery)$/}).click();
 await page.getByRole('button',{name:/^(以钉钉用户发送|Send as user)$/}).waitFor({timeout:20000});
 await page.screenshot({path:join(proof,'mobile-user-preview.png')});
 await page.getByRole('button',{name:/^(以钉钉用户发送|Send as user)$/}).click();
 await page.getByText(/^(平台已接收全部文件|All files accepted)$/).waitFor({timeout:20000});
 const userSends=readFileSync(ledger,'utf8').trim().split('\n').map(line=>JSON.parse(line));
 assert.equal(userSends.length,4);assert.ok(userSends[3].args.includes('--file'));assert.ok(!userSends[3].args.includes('send-by-bot'));
 check('known missing group bot produces an explicit user preview and sends only after user confirmation');
 await page.getByRole('button',{name:/^(新发送|New send)$/}).click();
 await page.getByText(/^(查找人员|Find person) ›$/).waitFor();
 await page.getByRole('button',{name:'合成同事',exact:true}).click();
 await page.getByText('fixture-colleague',{exact:true}).waitFor();
 assert.equal(await page.getByLabel(/^(搜索群或人员|Search groups or people)$/).inputValue(),'合成同事');
 assert.ok(await page.getByRole('button',{name:/^(准备发送|Prepare delivery)$/}).isDisabled());
 assert.equal(sendCount(),4);
 check('a chat-only recent contact opens person search and requires an explicit identity selection');
 await page.getByRole('button',{name:'合成同事',exact:true}).click();
 await page.getByLabel(/合成同事(默认头像| default avatar)$/).waitFor({timeout:10000});
 await page.getByRole('button',{name:/^(准备发送|Prepare delivery)$/}).click();
 await page.getByRole('button',{name:/^(以机器人发送|Send as robot)$/}).click({timeout:20000});
 await page.getByText(/^(平台已接收全部文件|All files accepted)$/).waitFor({timeout:20000});
 const peopleSends=readFileSync(ledger,'utf8').trim().split('\n').map(line=>JSON.parse(line));
 assert.equal(peopleSends.length,5);assert.ok(peopleSends[4].args.includes('fixture-colleague'));
 check('person search reads native result/meta identities and bot sends without an existing direct conversation');
 check('desktop and mobile render group/peer avatars in recipients and previews; missing or failed images retain name fallbacks');

 await page.getByRole('button',{name:/^(关闭|Close)$/,exact:true}).last().click();
 }
 const baselineSends=existsSync(ledger)?sendCount():0;
 // Explicit selections in read-only/worktree directories remain exportable.
 await page.setViewportSize({width:1440,height:1000});
 await openIsolatedWorkbench(page,url,'outbound-qa');await page.getByRole('tab',{name:/^(Files|文件)$/}).click();
 for(const path of ['.workspace-workbench','.workspace-workbench/worktrees','.workspace-workbench/worktrees/work']){
  const row=page.locator(`[data-file-path="${path}"]`);await row.waitFor();
  if(await row.getByRole('button').getAttribute('aria-expanded')!=='true')await row.click();
 }
 const readonlyRow=page.locator(`[data-file-path="${readonlyPath}"]`);await readonlyRow.waitFor();
 assert.match(await readonlyRow.innerText(),/只读|Read only/);
 await readonlyRow.click({button:'right'});
 const downloadMenu=page.getByRole('button',{name:/^(下载 \/ ZIP|Download \/ ZIP)$/});
 assert.equal(await downloadMenu.isDisabled(),false);
 assert.equal(await page.getByRole('button',{name:/^(发送到钉钉…|Send to DingTalk…)$/}).isDisabled(),false);
 for(const name of [/^(重命名|Rename)$/,/^(永久删除…|Delete permanently…)$/,/^(剪切|Cut)$/])assert.equal(await page.getByRole('button',{name}).isDisabled(),true);
 await downloadMenu.click();await page.waitForFunction(()=>window.__exportSaves.length===1);
 assert.equal(Buffer.from((await page.evaluate(()=>window.__exportSaves[0])).bytes).toString(),readonlyText);
 await readonlyRow.click({button:'right'});await page.getByRole('button',{name:/^(发送到钉钉…|Send to DingTalk…)$/}).click();
 await page.getByRole('button',{name:'最近项目群',exact:true}).click();await page.getByRole('button',{name:/^(准备发送|Prepare delivery)$/}).click();
 await page.getByRole('button',{name:/^(以机器人发送|Send as robot)$/}).waitFor({timeout:20000});
 assert.equal(sendCount(),baselineSends,'preview never sends');
 await page.screenshot({path:join(proof,'readonly-file-send-preview.png')});
 await page.getByRole('button',{name:/^(以机器人发送|Send as robot)$/}).click();await page.getByText(/^(平台已接收全部文件|All files accepted)$/).waitFor({timeout:20000});
 assert.equal(sendCount(),baselineSends+1);
 await page.getByRole('button',{name:/^(关闭|Close)$/,exact:true}).last().click();
 await readonlyRow.dblclick();const document=page.getByTestId('workbench-document-panel');await document.waitFor();
 await document.getByRole('button',{name:/^(下载|Download)$/,exact:true}).click();await page.waitForFunction(()=>window.__exportSaves.length===2);
 assert.equal(Buffer.from((await page.evaluate(()=>window.__exportSaves[1])).bytes).toString(),readonlyText);
 check('read-only worktree files support right-click download, explicit DingTalk preview/send and preview-page download with exact nonzero bytes while mutations stay disabled');

 // Real host selection, not injected plugin props: the same native file strip as the report.
 const native=await client.createWorkspace({source:{kind:'directory',path:project},title:'会话文件导出验收',idempotencyKey:'native-file-outbound'});assert.ok(native.workspace?.id);await client.setWorkspaceTitle(native.workspace.id,'会话文件导出验收');
 const nativeURL=new URL(page.url()),hostPath=nativeURL.pathname.match(/^\/h\/[^/]+/)?.[0];assert.ok(hostPath);nativeURL.pathname=hostPath+'/workspace/'+native.workspace.id;
 await page.goto(nativeURL.href);await page.getByText('会话文件导出验收',{exact:true}).first().waitFor({timeout:20000});
 const modules=await page.evaluate(async()=>{
  const script=[...document.scripts].find(s=>s.defer&&/\/_expo\/static\/js\/web\/index-[a-f0-9]+\.js$/.test(new URL(s.src).pathname));
  const source=await(await fetch(script.src)).text(),chunks=source.split(/(?=__d\(function\()/);
  const find=term=>{const c=chunks.find(c=>c.startsWith('__d(function(')&&c.includes(term));if(!c)throw Error('Missing host module '+term);return Number(c.match(/\},(\d+),\[[\d,]*\]\);/)[1]);};
  return {opener:find('e.openWorkspaceFileFromExplorer='),layout:find('"useWorkspaceLayoutStore",'),keys:find('e.buildWorkspaceTabPersistenceKey='),route:find('e.parseHostWorkspaceRouteFromPathname=')};
 });
 // Current Paseo asks which viewer to use on first opening Markdown.
 const useViewer=page.getByTestId('file-panel-picker-use');
 await page.addLocatorHandler(useViewer,async()=>{await useViewer.click();});
 await page.evaluate(({ids,path})=>{
  const route=window.__r(ids.route).parseHostWorkspaceRouteFromPathname(location.pathname),layout=window.__r(ids.layout).useWorkspaceLayoutStore,key=window.__r(ids.keys).buildWorkspaceTabPersistenceKey(route);
  window.__r(ids.opener).openWorkspaceFileFromExplorer({filePath:path,persistenceKey:key,openWorkspaceTabInFocusedPane:(workspaceKey,target,placement)=>layout.getState().openTab({workspaceKey,target,intent:'reveal',placement}),revealWorkspaceTab:()=>{}});
 },{ids:modules,path:readonlyPath});
 await page.getByRole('button',{name:/^(打开 Workspace Workbench|Open Workspace Workbench)$/}).click();
 await page.getByRole('tab',{name:/^(Files|文件)$/}).click();
 await page.getByTestId('files-native-selection').getByText('客户端协议.md',{exact:true}).waitFor({timeout:15000});
 assert.equal(await page.getByRole('button',{name:/^(发送到钉钉|Send to DingTalk)$/}).isDisabled(),false);
 await page.getByRole('button',{name:/^(下载选中文件|Download selected files)$/}).click();await page.waitForFunction(()=>window.__exportSaves.length===1);
 assert.equal(Buffer.from((await page.evaluate(()=>window.__exportSaves[0])).bytes).toString(),readonlyText);
 await page.getByRole('button',{name:/^(发送到钉钉|Send to DingTalk)$/}).click();
 await page.getByRole('button',{name:'最近项目群',exact:true}).click();await page.getByRole('button',{name:/^(准备发送|Prepare delivery)$/}).click();
 await page.getByRole('button',{name:/^(以机器人发送|Send as robot)$/}).waitFor({timeout:20000});
 assert.equal(sendCount(),baselineSends+1);
 await page.screenshot({path:join(proof,'native-file-send-preview.png')});
 await page.getByRole('button',{name:/^(以机器人发送|Send as robot)$/}).click();await page.getByText(/^(平台已接收全部文件|All files accepted)$/).waitFor({timeout:20000});
 assert.equal(sendCount(),baselineSends+2);
 await page.setViewportSize({width:430,height:1000});await delay(600);
 const accepted=page.getByText(/^(平台已接收全部文件|All files accepted)$/).filter({visible:true});
 if(!await accepted.isVisible().catch(()=>false)){
  let filesTab=page.getByRole('tab',{name:/^(Files|文件)$/}).filter({visible:true}).last();
  const bounds=await filesTab.boundingBox({timeout:800}).catch(()=>null);
  if(!bounds||bounds.x<0||bounds.x+bounds.width>431){
   const controls=page.getByRole('button').filter({visible:true});
   const toggle=await controls.evaluateAll(nodes=>nodes.map((node,index)=>{const r=node.getBoundingClientRect();return{index,top:r.top,right:r.right,width:r.width,label:node.getAttribute('aria-label')}}).filter(r=>r.top<65&&r.width<60&&r.right>innerWidth-25).sort((a,b)=>b.right-a.right)[0]);
   assert.ok(toggle,'native phone side-panel toggle');await controls.nth(toggle.index).click();
   const workbench=page.getByRole('tab',{name:'Workspace Workbench',exact:true}).filter({visible:true}).last();if(await workbench.isVisible().catch(()=>false))await workbench.click();
  }
  filesTab=page.getByRole('tab',{name:/^(Files|文件)$/}).filter({visible:true}).last();await filesTab.click();
  await page.getByTestId('files-native-selection').filter({visible:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:/^(发送到钉钉|Send to DingTalk)$/}).filter({visible:true}).isDisabled(),false);
  await page.getByRole('button',{name:/^(钉钉发送记录|DingTalk send history)$/}).filter({visible:true}).click();
  await page.getByRole('button',{name:/最近项目群.*(平台已接收全部文件|All files accepted)/}).first().click();
 }
 await accepted.waitFor();assert.equal(sendCount(),baselineSends+2,'phone receipt recovery never resends');
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 await page.screenshot({path:join(proof,'native-file-send-mobile.png'),animations:'disabled'});
 check('native conversation file selection downloads exact bytes and enters the same explicit recipient/preview/receipt flow, without depending on tree selection or a managed Workspace ID');

 assert.equal(errors.length,0,JSON.stringify(errors));
 assert.equal(await page.getByText(/Internal Server Error|Uncaught Error|Something went wrong/).count(),0);
 check('page identity, meaningful content, framework-overlay absence and console exception checks passed');
 console.log(JSON.stringify({kind:'focused-outbound-actual-host',checks,proof,warnings,browser:'Browser plugin not available; existing Playwright Chromium',realPlatform:false}));
}catch(error){if(page){await page.screenshot({path:join(proof,'failure.png'),fullPage:true}).catch(()=>{});writeFileSync(join(proof,'failure.html'),await page.content().catch(()=>''));console.error(JSON.stringify({proof,url:page.url()}));}console.error(logs.slice(-2000));throw error;}
finally{
 await browser?.close();await client?.close();
 if(daemon){daemon.kill('SIGTERM');await Promise.race([new Promise(r=>daemon.once('exit',r)),delay(5000)]);if(daemon.exitCode===null)daemon.kill('SIGKILL');}
 await service?.close();rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
