// Smoke test the release archive itself. Plugin behavior and upstream project
// creation flows belong to their own suites, not the independent web release.
import assert from 'node:assert/strict';
import {spawn, execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {mkdir, mkdtemp, readFile, writeFile, rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {verifyPublication, verifyRuntime} from './release.mjs';

const execFileAsync=promisify(execFile);
const releaseRoot=resolve(process.env.WEB_RELEASE_ROOT || fileURLToPath(new URL('../../.local/web-release/',import.meta.url)));
const lock=JSON.parse(await readFile(join(releaseRoot,'lock.json'),'utf8'));
const output=join(releaseRoot,'output'), evidence=join(releaseRoot,'evidence');
const descriptor=JSON.parse(await readFile(join(output,'frontend-release.json'),'utf8'));
const archive=await readFile(join(output,descriptor.archive.name));
verifyPublication(lock,descriptor,new Map([[descriptor.archive.name,archive]]));
assert.ok(process.env.PASEO_CLI,'The matching Paseo CLI is required');
const cli=process.env.PASEO_CLI;
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE_PATH);
await mkdir(evidence,{recursive:true});

const root=await mkdtemp(join(tmpdir(),'paseo-web-smoke-'));
const home=join(root,'home'), dist=join(root,'web');
let child, browser, page, status, exited, spawnError, exit;
let logs='';
const env={...process.env,PASEO_HOME:home,PASEO_DICTATION_ENABLED:'false',PASEO_VOICE_MODE_ENABLED:'false'};
delete env.WORKSPACE_WORKBENCH_CONFIG;
delete env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY;
delete env.WORKSPACE_WORKBENCH_PLUGIN_ROOT;
try {
  await mkdir(home);await mkdir(dist);
  await execFileAsync('tar',['-xzf',join(output,descriptor.archive.name),'-C',dist]);
  const listener=createServer();
  await new Promise((accept,reject)=>listener.once('error',reject).listen(0,'127.0.0.1',accept));
  const port=listener.address().port;
  await new Promise((accept,reject)=>listener.close(error=>error?reject(error):accept()));
  await writeFile(join(home,'config.json'),JSON.stringify({
    version:1,pluginsEnabled:false,
    daemon:{listen:`127.0.0.1:${port}`,relay:{enabled:false},mcp:{enabled:false,injectIntoAgents:false}},
    features:{webUi:{enabled:true,distDir:dist}},
  }));
  child=spawn(cli,['daemon','run','--home',home],{env,stdio:['ignore','pipe','pipe']});
  exit=new Promise(accept=>{
    child.once('exit',(code,signal)=>{exited={code,signal};accept();});
    child.once('error',error=>{spawnError=error;accept();});
  });
  for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{logs=(logs+chunk).slice(-1_000_000);});
  const url=`http://127.0.0.1:${port}`;
  const deadline=Date.now()+60_000;
  while(Date.now()<deadline) {
    if(spawnError)throw spawnError;
    if(exited)throw Error(`Isolated daemon exited: ${JSON.stringify(exited)}`);
    try {
      const response=await fetch(url+'/api/status',{signal:AbortSignal.timeout(1000)});
      if(response.ok)status=await response.json();
    } catch {} // Startup can precede the HTTP listener.
    if(status)break;
    await delay(100);
  }
  assert.ok(status,'Isolated daemon startup timed out');
  verifyRuntime(lock,descriptor,{name:'@getpaseo/server',version:status.version});
  browser=await chromium.launch({headless:true,...(process.env.CHROME_EXECUTABLE?{executablePath:process.env.CHROME_EXECUTABLE}:{})});
  // Use fresh browser contexts so a stored host cannot mask either startup path.
  const sockets={};
  for(const interrupt of [true,false]) {
    page=await browser.newPage({viewport:{width:1280,height:900}});
    const errors=[], scripts=new Set();
    page.on('pageerror',error=>errors.push(error.message));
    page.on('response',response=>{
      if(new URL(response.url()).origin!==url || !['script','stylesheet'].includes(response.request().resourceType()))return;
      if(response.status()>=400)errors.push(`${response.status()} ${new URL(response.url()).pathname}`);
      else if(response.request().resourceType()==='script')scripts.add(response.url());
    });
    page.on('requestfailed',request=>{
      if(new URL(request.url()).origin===url && ['script','stylesheet'].includes(request.resourceType()))
        errors.push(`${new URL(request.url()).pathname}: ${request.failure()?.errorText}`);
    });
    // A cold start must register the serving host without falling back to another port.
    let attempts=0;
    const unexpected=[];
    await page.routeWebSocket(/.*/, socket=>{
      const target=new URL(socket.url());
      if(target.port!==String(port) || !['localhost','127.0.0.1'].includes(target.hostname) || target.pathname!=='/ws'){
        unexpected.push(target.pathname);
        void socket.close();
        return;
      }
      if(++attempts===1 && interrupt) {
        void socket.close({code:1011,reason:'test handshake interruption'});
        return;
      }
      socket.connectToServer();
    });
    // Chromium 114 represents tcp://host:port with an opaque path. A browser
    // must connect via ws(s) without invoking the desktop-only address parser.
    if(interrupt) await page.addInitScript(()=>{
      const NativeURL=window.URL;
      window.URL=class extends NativeURL {
        get pathname(){return this.protocol==="tcp:" ? "//"+this.host : super.pathname;}
        set pathname(value){super.pathname=value;}
      };
    });
    const response=await page.goto(url,{waitUntil:'load'});
    assert.equal(response.status(),200);
    await page.waitForFunction(()=>Boolean(document.getElementById('root')?.textContent?.trim()),{},{timeout:30_000});
    await page.waitForFunction(serverId=>{
      const registry=localStorage.getItem('@paseo:daemon-registry');
      return registry?.includes(serverId) && !location.pathname.startsWith('/welcome');
    },status.serverId,{timeout:45_000});
    assert.ok(attempts>0,'startup must open a WebSocket to the isolated daemon');
    if(interrupt) assert.ok(attempts>=2,'startup must reconnect after the dropped handshake');
    assert.deepEqual(unexpected,[],'unexpected fallback connection');
    assert.ok(scripts.size,'The packaged application JavaScript must load');
    if(interrupt) for(const width of [1280,390]) {
      await page.setViewportSize({width,height:900});
      await page.screenshot({path:join(evidence,`web-${width}.png`)});
    }
    assert.deepEqual(errors,[],'The packaged web UI must load without script or asset errors');
    sockets[interrupt?'interrupted':'normal']=attempts;
    await page.close();
    page=undefined;
  }
  const report={ok:true,backend:status.version,viewports:[1280,390],archive:descriptor.archive.name,bootstrap_recovered:true,normal_startup:true,sockets,packaged_web:true,isolated_home:true};
  await writeFile(join(evidence,'result.json'),JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify(report));
} catch(error) {
  if(page&&!page.isClosed()) {
    await page.screenshot({path:join(evidence,'failure.png')}).catch(()=>{});
    await writeFile(join(evidence,'failure.txt'),(await page.locator('body').innerText()).slice(0,30_000)).catch(()=>{});
  }
  await writeFile(join(evidence,'failure.log'),`${error.stack}\n${logs}`,{mode:0o600});
  throw error;
} finally {
  if(browser)await browser.close().catch(()=>{});
  if(child) {
    await execFileAsync(cli,['daemon','stop','--home',home,'--timeout','5','--json'],{env,timeout:10_000}).catch(()=>{});
    if(!exited&&!spawnError)child.kill('SIGTERM');
    await Promise.race([exit,delay(5000,undefined,{ref:false})]);
    if(!exited&&!spawnError){child.kill('SIGKILL');await exit;}
  }
  await rm(root,{recursive:true,force:true});
}
