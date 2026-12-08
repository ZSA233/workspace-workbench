/** Actual plugin in the existing isolated-home harness. Service/Agent responses are fixtures. */
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { digest } from '../server/session-state.ts';
import { createInterface } from 'node:readline';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, existsSync, readdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { DaemonClient } from '@getpaseo/client/internal/daemon-client';
import { createPaseoApi } from '@getpaseo/client';
import WebSocket from 'ws';
import { openIsolatedWorkbench } from './ui-project-selection.mjs';
import { startArchiveFixture } from '../tests/helpers/archive-service.ts';
const plugin=resolve(import.meta.dirname,'..'),output=mkdtempSync(join(tmpdir(),'wb-skills-ui-'));
const archive=await startArchiveFixture();let oldApi=false,submits=0;
const service=createServer(async(req,res)=>{
 const url=req.url||'';if(/\/sources$/.test(url)){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({code:0,data:{items:[{id:'dingtalk:fixture',provider:'dingtalk',name:'示例钉钉账号',enabled:true,status:{identity:{profile:'fixture-account'}}}]}}));return;}
 if(url.includes('/dingtalk/')){
  if(oldApi){res.statusCode=404;res.end('not deployed');return;}
  if(url.endsWith('/capabilities')){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({code:0,data:{sourceId:'dingtalk:fixture',sourceAccountId:'fixture-account',available:true,operations:['documents.inspect','documents.fetch','documents.access_info'].map(operation=>({operation,readOnly:true,inputSchema:{type:'object'}}))}}));return;}
  if(url.endsWith('/read')){let raw='';for await(const chunk of req)raw+=chunk;const input=JSON.parse(raw);assert.equal(input.sourceAccountId,'fixture-account');res.setHeader('Content-Type','application/json');res.end(JSON.stringify({code:0,data:{sourceId:'dingtalk:fixture',sourceAccountId:'fixture-account',nodeId:'fixture-node',...(input.operation==='documents.access_info'?{state:'access_info',requestable:true,availableRoles:[{roleId:'READER'}],approvers:[{userId:'fixture-owner',name:'示例审批人',canNotify:true}]}:{state:'permission_required',readable:false,nextAction:'inspect_access',diagnostic:{code:'document_permission_denied'}})}}));return;}
  if(url.endsWith('/access-requests'))submits++;
  res.statusCode=400;res.end('no mutations in UI verification');return;
 }
 const result=await fetch(archive.url+url,{method:req.method,headers:{authorization:'Bearer '+archive.token}});res.writeHead(result.status,Object.fromEntries(result.headers));res.end(Buffer.from(await result.arrayBuffer()));
});
await new Promise(resolve=>service.listen(0,'127.0.0.1',resolve));
const endpoint='http://127.0.0.1:'+service.address().port;
const host=spawn(process.execPath,[join(plugin,'scripts/verify-live.mjs')],{env:{...process.env,WORKBENCH_LIVE_UI:'1',WORKBENCH_LIVE_TOPICS:'1',WORKBENCH_VERIFY_OUTPUT:output},stdio:['ignore','pipe','pipe']});
let logs='',browser,client,ui,page;const exited=new Promise(resolve=>host.once('exit',resolve));host.stderr.on('data',bytes=>logs+=bytes);
const ready=new Promise((yes,no)=>{const timer=setTimeout(()=>no(Error('isolated host timeout')),180000);createInterface({input:host.stdout}).on('line',line=>{logs+=line+'\n';try{const data=JSON.parse(line);if(data.kind==='ui-ready'){clearTimeout(timer);yes(data);}}catch{}});void exited.then(code=>{clearTimeout(timer);no(Error('isolated host exited '+code));});});
const report={output,kind:'actual-isolated-host-workspace-skills-ui',browser:'Playwright; Browser plugin not available',checks:[],pageErrors:[],console:[],screenshots:[]};
const check=value=>{report.checks.push(value);console.log(JSON.stringify({check:value}));};
function executable(){if(existsSync(chromium.executablePath()))return chromium.executablePath();const root=join(homedir(),'Library/Caches/ms-playwright');for(const name of readdirSync(root).filter(name=>name.startsWith('chromium_headless_shell-')).sort().reverse()){const path=join(root,name,'chrome-headless-shell-mac-arm64/chrome-headless-shell');if(existsSync(path))return path;}throw Error('Playwright executable unavailable');}
try{
 ui=await ready;report.url=ui.url;
 client=new DaemonClient({url:ui.url.replace('http:','ws:')+'/ws',clientId:'skills-ui',clientType:'mcp',reconnect:{enabled:false},webSocketFactory:(url,options)=>new WebSocket(url,options?.protocols,{headers:options?.headers})});await client.connect();
 const projectConfig=join(ui.project,'project.json'),rpc=(name,input)=>client.invokePluginRpc('workspace-workbench-paseo','workspace.workbench.'+name,{projectConfig,...input});
 await rpc('communications-connection',{extensionId:'project-communications',action:'configure',revision:1,connection:{endpoint,projectId:'fixture',libraryId:'default'},token:archive.token});
 const created=await rpc('workspace-create',{name:'skills-ui-a',repositories:['one']});assert.ok(created.ok,JSON.stringify(created));
 browser=await chromium.launch({headless:true,executablePath:executable()});page=await browser.newPage({viewport:{width:1440,height:1000}});page.setDefaultTimeout(20000);page.on('pageerror',error=>report.pageErrors.push(error.message));page.on('console',message=>{if(['error','warning'].includes(message.type()))report.console.push(message.text());});
 await openIsolatedWorkbench(page,ui.url,'a');
 await page.getByRole('button',{name:/^(Open (?:Workbench|Observer) layout menu|打开 (?:Workbench|Observer) 布局菜单)$/}).filter({visible:true}).first().click();await page.getByRole('button',{name:'工作区技能',exact:true}).filter({visible:true}).click();
 const dialog=page.getByTestId('workspace-skills-dialog');await dialog.waitFor();await dialog.getByTestId('skills-target').click();const picker=page.getByTestId('skills-target-picker');await picker.getByRole('button',{name:'skills-ui-a',exact:true}).first().click();
 await dialog.getByTestId('skills-install').click();await dialog.getByText('已安装 · 已启用',{exact:true}).waitFor();
 const snapshot=await rpc('workspace-skills',{action:'targets'}),target=snapshot.targets.find(t=>t.workspaceId==='skills-ui-a');assert.ok(target);assert.ok(existsSync(join(target.cwd,'.agents/skills/dingtalk-resources/SKILL.md')));
 check('original settings menu opens actual plugin dialog; target choice and install write owned package into selected workspace');
 await dialog.getByRole('button',{name:'服务与授权',exact:true}).click();await dialog.getByRole('button',{name:'选择钉钉账号',exact:true}).click();await dialog.getByRole('button',{name:'示例钉钉账号 · fixture-account',exact:true}).click();await dialog.getByRole('button',{name:'保存授权范围',exact:true}).click();await dialog.getByText('当前账号：fixture-account',{exact:true}).waitFor();
 await dialog.getByRole('button',{name:'检测账号与接口',exact:true}).click();await dialog.getByText('账号可用',{exact:true}).waitFor();
 check('service tab uses existing connection, reads source/account, persists workspace authorization and verifies deployed contract fixture');
 const api=createPaseoApi(client);const agent=await api.agents.create({cwd:target.cwd,config:{provider:'codex/recovery-fixture'},title:'技能生效检查'});report.agentId=agent.id;
 await dialog.getByRole('button',{name:'能力包',exact:true}).click();await dialog.getByTestId('skills-verify').click();await dialog.getByText('已找到技能',{exact:true}).waitFor();await dialog.getByText('技能生效检查',{exact:true}).waitFor();await dialog.getByText('可用性待确认',{exact:true}).waitFor();assert.doesNotMatch(await dialog.innerText(),/cwd|宿主|热加载|调用器/);assert.equal((await dialog.innerText()).includes(agent.id),false);
 await page.screenshot({path:join(output,'skills-desktop.png')});report.screenshots.push(join(output,'skills-desktop.png'));
 check('actual Codex catalog verification is separate from fixture host session loaded/needs-reopen state');
 const project=JSON.parse(readFileSync(projectConfig,'utf8')),stateRoot=resolve(dirname(projectConfig),project.stateRoot),token=JSON.parse(readFileSync(join(stateRoot,'orchestration',digest('session:'+agent.id)+'.json'),'utf8')).token;
 const gateway=JSON.parse(readFileSync(join(dirname(ui.project),'paseo','workspace-workbench','gateway.json'),'utf8'));
 const gatewayConfig={url:'http://127.0.0.1:'+gateway.port+'/mcp',headers:{Authorization:'Bearer '+token,'X-Workbench-Gateway-Key':gateway.key,'X-Workbench-Project':projectConfig,'X-Workbench-Role':'interactive'}};
 const caller=async(action,input={})=>JSON.parse((await promisify(execFile)(process.execPath,[join(target.cwd,'.agents/skills/dingtalk-resources/scripts/call.mjs'),JSON.stringify({action,input})],{cwd:target.cwd,env:{...process.env,WORKBENCH_SKILL_GATEWAY:JSON.stringify(gatewayConfig)},timeout:15000})).stdout);
 const gap=await caller('read',{url:'https://alidocs.dingtalk.com/i/nodes/fixture-node',operation:'documents.fetch'});assert.equal(gap.ok,true);assert.equal(gap.result.readable,false);assert.equal(gap.result.state,'permission_required');assert.ok(gap.result.materialId);
 const prepared=await caller('access.prepare',{url:'https://alidocs.dingtalk.com/i/nodes/fixture-node',requestId:'ui-request',role:'READER',approverIds:['fixture-owner'],reason:'核对隔离夹具'});assert.equal(prepared.result.state,'pending');
 await dialog.getByRole('button',{name:'权限申请',exact:true}).click();await dialog.getByRole('button',{name:'刷新申请',exact:true}).click();await dialog.getByText('理由：核对隔离夹具',{exact:true}).waitFor();await dialog.getByText('阅读（READER）',{exact:true}).waitFor();await dialog.getByText('审批人：示例审批人',{exact:true}).waitFor();assert.equal(await dialog.getByText('申请 ID：ui-request',{exact:true}).count(),0);assert.equal((await dialog.innerText()).includes(agent.id),false);await dialog.getByRole('button',{name:'允许本次申请',exact:true}).click();await dialog.getByText('已允许本次申请',{exact:true}).waitFor();assert.equal((await caller('access.receipt',{requestId:'ui-request'})).result.state,'approved');assert.equal(submits,0);
 check('copied generic caller uses actual session HTTP gateway, saves permission gap material and creates a draft; UI approval persists the exact scope without submitting');

 oldApi=true;await dialog.getByRole('button',{name:'服务与授权',exact:true}).click();await dialog.getByRole('button',{name:'检测账号与接口',exact:true}).click();await dialog.getByText('服务暂不可用',{exact:true}).waitFor();await dialog.getByText('档案服务尚未提供资料读取功能，请更新服务后重试。',{exact:true}).waitFor();await dialog.getByRole('button',{name:'查看服务检查详情',exact:true}).click();await dialog.getByText('service_http_404',{exact:true}).waitFor();oldApi=false;
 check('undeployed API 404 is visible as a service failure without claiming readiness');
 await dialog.getByRole('button',{name:'权限申请',exact:true}).click();await dialog.getByText('已允许本次申请',{exact:true}).waitFor();assert.equal(submits,0);
 await page.setViewportSize({width:390,height:844});await dialog.waitFor();
 const requestCard=dialog.getByTestId('skill-access-request');assert.doesNotMatch(await dialog.innerText(),/Agent|submitted|requestId|cwd|宿主|热加载/);assert.equal((await dialog.innerText()).includes(agent.id),false);
 await page.screenshot({path:join(output,'skills-mobile.png')});report.screenshots.push(join(output,'skills-mobile.png'));
 await requestCard.getByRole('button',{name:'查看申请详情',exact:true}).click();await requestCard.getByText('申请 ID：ui-request',{exact:true}).waitFor();await requestCard.getByText('会话 ID：'+agent.id,{exact:true}).waitFor();await requestCard.getByText('审批人 ID：fixture-owner（示例审批人）',{exact:true}).waitFor();
 await page.screenshot({path:join(output,'skills-mobile-details.png')});report.screenshots.push(join(output,'skills-mobile-details.png'));await requestCard.getByRole('button',{name:'查看申请详情',exact:true}).click();assert.equal(await requestCard.getByText('申请 ID：ui-request',{exact:true}).count(),0);
 const bounds=await dialog.boundingBox();assert.ok(bounds.x>=0&&bounds.width<=390);assert.equal(await page.getByText(/TypeError|ReferenceError/).count(),0);
 check('default mobile copy uses plain language, named approver and Chinese role; expanding details preserves exact request/session/approver IDs and collapsing hides them; no notification sent');
 await page.setViewportSize({width:1440,height:1000});await dialog.getByRole('button',{name:'能力包',exact:true}).click();await dialog.getByRole('button',{name:'停用',exact:true}).click();await dialog.getByText('未启用',{exact:true}).waitFor();assert.equal(existsSync(join(target.cwd,'.agents/skills/dingtalk-resources/SKILL.md')),false);await dialog.getByRole('button',{name:'移除',exact:true}).click();await dialog.getByText('尚未安装',{exact:true}).waitFor();check('disable and remove revoke workspace authorization and remove only owned package files');
 assert.equal(report.pageErrors.length,0,JSON.stringify(report.pageErrors));report.ok=true;
}catch(error){if(page){await page.screenshot({path:join(output,'failure.png')}).catch(()=>{});writeFileSync(join(output,'failure-dom.txt'),await page.locator('body').innerText().catch(()=>''));}throw error;}finally{
 writeFileSync(join(output,'report.json'),JSON.stringify(report,null,2));writeFileSync(join(output,'host.log'),logs);
 await browser?.close();await client?.close();service.closeAllConnections();await new Promise(resolve=>service.close(resolve));await archive.close();
 if(ui)writeFileSync(ui.continueFile,'done');else host.kill('SIGTERM');
 const code=await Promise.race([exited,new Promise(resolve=>setTimeout(()=>resolve('timeout'),45000))]);console.log(JSON.stringify({...report,hostExit:code}));
}
