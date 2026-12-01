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
let service,daemon,client,browser,logs='';
const checks=[];
const check=text=>{checks.push(text);console.log(JSON.stringify({check:text}));};
const delay=ms=>new Promise(r=>setTimeout(r,ms));
try{
 mkdirSync(project);mkdirSync(home);mkdirSync(join(project,'one'));
 const repo=join(project,'one'),git=(...args)=>execFileSync('git',['-C',repo,...args],{stdio:'pipe'});
 git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
 writeFileSync(join(repo,'report.pdf'),'synthetic document');writeFileSync(join(repo,'chart.png'),Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64'));
 git('add','.');git('commit','-qm','fixture');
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
 const env={...process.env,PASEO_HOME:home,PASEO_DICTATION_ENABLED:'false',PASEO_VOICE_MODE_ENABLED:'false',WORKSPACE_WORKBENCH_PROJECT_REGISTRY:registry,WORKSPACE_WORKBENCH_PLUGIN_ROOT:plugin};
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
 const page=await browser.newPage({viewport:{width:1440,height:1000},locale:'zh-CN'}),errors=[],warnings=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error'||m.type()==='warning')warnings.push(m.text());});
 await openIsolatedWorkbench(page,url,'outbound-qa');
 assert.equal(new URL(page.url()).host,new URL(url).host);assert.ok((await page.title()).length>0);
 await page.getByRole('tab',{name:/^(Files|文件)$/}).click();
 await page.locator('[data-file-path="one"]').click();
 await page.locator('[data-file-path="one/report.pdf"]').click();
 await page.locator('[data-file-path="one/chart.png"]').click({modifiers:['ControlOrMeta']});
 await page.getByRole('button',{name:/^(发送到钉钉|Send to DingTalk)$/}).click();
 await page.getByRole('button',{name:'最近项目群',exact:true}).waitFor({timeout:20000});
 const names=await page.getByRole('button').allTextContents();
 assert.ok(names.findIndex(n=>n.includes('最近项目群'))<names.findIndex(n=>n.includes('早期项目群')));
 await page.getByRole('button',{name:'最近项目群',exact:true}).click();
 await page.getByRole('button',{name:/^(准备发送|Prepare delivery)$/}).click();
 await page.getByRole('button',{name:/^(以机器人发送|Send as robot)$/}).waitFor({timeout:20000});
 await page.screenshot({path:join(proof,'desktop-preview.png')});
 await page.getByRole('button',{name:/^(以机器人发送|Send as robot)$/}).click();
 await page.getByText(/^(平台已接收全部文件|All files accepted)$/).waitFor({timeout:20000});
 assert.equal(readFileSync(ledger,'utf8').trim().split('\n').length,2);
 check('desktop multi-selection uploads two original files and bot sends once per file to the newest group');
 await page.screenshot({path:join(proof,'desktop-receipts.png')});
 await page.getByRole('button',{name:/^(关闭|Close)$/,exact:true}).last().click();
 await openIsolatedWorkbench(page,url,'outbound-qa');
 await page.getByRole('tab',{name:/^(Files|文件)$/}).click();
 await page.setViewportSize({width:390,height:844});
 await page.getByRole('button',{name:/^(钉钉发送记录|DingTalk send history)$/}).click();
 await page.getByRole('button',{name:/最近项目群.*(平台已接收全部文件|All files accepted)/}).click();
 await page.getByText(/^(平台已接收全部文件|All files accepted)$/).waitFor();
 await page.screenshot({path:join(proof,'mobile-restored.png')});
 assert.equal(readFileSync(ledger,'utf8').trim().split('\n').length,2);
 check('mobile history restores the same receipts after a full page reload without resubmitting');
 await page.getByRole('button',{name:/^(关闭|Close)$/,exact:true}).last().click();
 if(!await page.locator('[data-file-path="one/chart.png"]').isVisible())await page.locator('[data-file-path="one"]').click();
 await page.locator('[data-file-path="one/chart.png"]').click();
 await page.getByRole('button',{name:/^(发送到钉钉|Send to DingTalk)$/}).click();
 await page.getByRole('button',{name:'最近联系人',exact:true}).waitFor();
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
 await page.getByRole('button',{name:/^(单聊|People)$/}).click();
 await page.getByLabel(/^(搜索群或人员|Search groups or people)$/).fill('合成同事');
 await page.getByRole('button',{name:'合成同事',exact:true}).click();
 await page.getByRole('button',{name:/^(准备发送|Prepare delivery)$/}).click();
 await page.getByRole('button',{name:/^(以机器人发送|Send as robot)$/}).click({timeout:20000});
 await page.getByText(/^(平台已接收全部文件|All files accepted)$/).waitFor({timeout:20000});
 const peopleSends=readFileSync(ledger,'utf8').trim().split('\n').map(line=>JSON.parse(line));
 assert.equal(peopleSends.length,5);assert.ok(peopleSends[4].args.includes('fixture-colleague'));
 check('person search reads native result/meta identities and bot sends without an existing direct conversation');

 assert.equal(errors.length,0,JSON.stringify(errors));
 assert.equal(await page.getByText(/Internal Server Error|Uncaught Error|Something went wrong/).count(),0);
 check('page identity, meaningful content, framework-overlay absence and console exception checks passed');
 console.log(JSON.stringify({kind:'focused-outbound-actual-host',checks,proof,warnings,browser:'Browser plugin not available; existing Playwright Chromium',realPlatform:false}));
}catch(error){console.error(logs.slice(-12000));throw error;}
finally{
 await browser?.close();await client?.close();
 if(daemon){daemon.kill('SIGTERM');await Promise.race([new Promise(r=>daemon.once('exit',r)),delay(5000)]);if(daemon.exitCode===null)daemon.kill('SIGKILL');}
 await service?.close();rmSync(root,{recursive:true,force:true});
}
