/** Focused actual-host UI check with isolated Paseo home, registry and HTTP data. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { DaemonClient } from '@getpaseo/client/internal/daemon-client';
import WebSocket from 'ws';
import { startArchiveFixture } from '../tests/helpers/archive-service.ts';
import { openIsolatedWorkbench } from './ui-project-selection.mjs';

const plugin=resolve(import.meta.dirname,'..'),output=resolve(process.env.WORKBENCH_VERIFY_OUTPUT||join(plugin,'../.local/provisional-topics/ui'));
mkdirSync(output,{recursive:true});
const fixture=await startArchiveFixture();
Object.assign(fixture.state.topics[0],{associationState:'provisional',provisionalReason:{code:'association_below_threshold',detail:'关联评分未达接续门槛'},pendingMerge:{targetTopicId:'topic-2',waitReason:'receipt'},mergedHistory:[{id:'topic-3',title:fixture.state.topics[2].title}]});
const host=spawn(process.execPath,[join(plugin,'scripts/verify-live.mjs')],{env:{...process.env,WORKBENCH_LIVE_UI:'1',WORKBENCH_LIVE_TOPICS:'1',WORKBENCH_VERIFY_OUTPUT:output},stdio:['ignore','pipe','pipe']});
let logs='',ui,browser,client;
const exited=new Promise(resolve=>host.once('exit',resolve));
host.stderr.on('data',data=>{logs+=data});
const ready=new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(Error('isolated host readiness timeout')),90000);
  createInterface({input:host.stdout}).on('line',line=>{logs+=line+'\n';try{const value=JSON.parse(line);if(value.kind==='ui-ready'){clearTimeout(timer);resolve(value)}}catch{}});
  void exited.then(code=>{clearTimeout(timer);reject(Error('isolated host exited '+code))});
});
const report={kind:'actual-isolated-paseo-topic-association-ui',browser:'Playwright; browser plugin unavailable',checks:[],pageErrors:[],screenshots:[]};
function browserExecutable(){
  if(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE)return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
  if(existsSync(chromium.executablePath()))return chromium.executablePath();
  const cache=join(homedir(),process.platform==='darwin'?'Library/Caches/ms-playwright':'.cache/ms-playwright');
  for(const name of readdirSync(cache).filter(name=>name.startsWith('chromium_headless_shell-')).sort().reverse()){
    const file=join(cache,name,process.platform==='darwin'?'chrome-headless-shell-mac-arm64/chrome-headless-shell':'chrome-headless-shell-linux64/chrome-headless-shell');
    if(existsSync(file))return file;
  }
  throw Error('No installed Playwright executable');
}
try {
  ui=await ready;
  client=new DaemonClient({url:ui.url.replace('http:','ws:')+'/ws',clientId:'topic-association-ui',clientType:'mcp',reconnect:{enabled:false},webSocketFactory:(url,options)=>new WebSocket(url,options?.protocols,{headers:options?.headers})});
  await client.connect();
  await client.invokePluginRpc('workspace-workbench-paseo','workspace.workbench.communications-connection',{projectConfig:join(ui.project,'project.json'),extensionId:'project-communications',action:'configure',revision:1,connection:{endpoint:fixture.url,projectId:'fixture-unused',libraryId:'default',watchedGroups:[{sourceId:'dingtalk:fixture',channelId:'feedback'}]},token:fixture.token});
  browser=await chromium.launch({headless:true,executablePath:browserExecutable()});
  const page=await browser.newPage({viewport:{width:1440,height:1000},locale:'zh-CN'});
  page.on('pageerror',error=>report.pageErrors.push(error.message));
  await openIsolatedWorkbench(page,ui.url,'a');
  await page.getByText('话题',{exact:true}).filter({visible:true}).first().click();
  await page.getByTestId('topics-enable').click();
  const row=page.getByTestId('topic-row-topic-1');
  await row.waitFor();
  await page.getByTestId('topic-expand-topic-1').click();
  for(const width of [1440,390]){
    await page.setViewportSize({width,height:950});
    await row.getByText(/归属暂定/).waitFor();
    await row.getByText('关联评分未达接续门槛',{exact:true}).waitFor();
    await row.getByText(/等待当前任务及投递回执/).waitFor();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth)<=width);
    const screenshot=join(output,'association-'+width+'.png');await page.screenshot({path:screenshot});report.screenshots.push(screenshot);
    report.checks.push(width+'px provisional association, independent processing status and pending merge reason');
  }
  await row.getByRole('button',{name:/归并历史/}).click();
  await page.getByTestId('topic-detail-topic-3').waitFor();
  report.checks.push('merged history navigates through the existing scoped topic reader');
  assert.equal(fixture.state.requests.filter(request=>request.method!=='GET').length,0);
  assert.equal(report.pageErrors.length,0,JSON.stringify(report.pageErrors));report.ok=true;
} catch(error){report.ok=false;report.error=error.stack||String(error);process.exitCode=1;}
finally {
  await browser?.close();await client?.close?.();
  if(ui)writeFileSync(ui.continueFile,'continue');else host.kill('SIGTERM');
  report.isolatedHostExitCode=await exited;await fixture.close();
  if(report.isolatedHostExitCode!==0){report.ok=false;process.exitCode=1}
  writeFileSync(join(output,'report.json'),JSON.stringify(report,null,2));writeFileSync(join(output,'host.log'),logs);
  console.log(JSON.stringify(report));
}
