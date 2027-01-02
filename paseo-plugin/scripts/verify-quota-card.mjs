/** Isolated real host and plugin, fixture agents, synthetic official usage reports. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join, resolve } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { DaemonClient } from '@getpaseo/client/internal/daemon-client';
import WebSocket from 'ws';
import { chromium, webkit } from 'playwright';
import { forwardWithRpcFaults } from './ui-rpc-fault-proxy.mjs';
import { configureIsolatedPluginConsent } from './ui-project-selection.mjs';

const out = process.env.WORKBENCH_VERIFY_OUTPUT;
assert.ok(out);
mkdirSync(out,{recursive:true});
const child = spawn(process.execPath,[join(import.meta.dirname,'verify-live.mjs')],{
  env:{...process.env, WORKBENCH_LIVE_UI:'1', WORKBENCH_LIVE_TOPICS:'1', WORKBENCH_LIVE_SKILLS_ONLY:'1'},
  stdio:['ignore','pipe','pipe'],
});
child.stderr.resume();
const exited = new Promise(done=>child.once('exit',done));
let client,browser,ui,page;
const wait = ms=>new Promise(done=>setTimeout(done,ms));
try {
  ui=await new Promise((yes,no)=>{
    const timer=setTimeout(()=>no(Error('isolated host timeout')),100000);
    createInterface({input:child.stdout}).on('line',line=>{
      try {const message=JSON.parse(line);if(message.kind==='ui-ready'){clearTimeout(timer);yes(message);}} catch {}
    });
    exited.then(()=>{clearTimeout(timer);no(Error('isolated host stopped'));});
  });
  assert.match(ui.url,/^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(ui.project,/^\/(private\/)?tmp\/wb-live-[^/]+\/a$/);
  client=new DaemonClient({url:'ws://'+new URL(ui.url).host+'/ws',clientId:'isolated-overview-check',clientType:'mcp',reconnect:{enabled:false},
    webSocketFactory:(url,opts)=>new WebSocket(url,opts?.protocols,{headers:opts?.headers})});
  await client.connect();
  const agent=await client.createAgent({config:{provider:'codex',cwd:join(ui.project,'one'),modeId:'auto'},title:'Overview fixture',initialPrompt:'Inspect the isolated fixture.'});
  let a;
  for(let i=0;i<100;i++){
    a=(await client.fetchAgent({agentId:agent.id})).agent;
    if(a.workspaceId && a.status!=='running')break;
    await wait(250);
  }
  assert.ok(a.workspaceId);
  const safari=process.argv.includes('--webkit');
  browser=safari ? await webkit.launch({headless:true,executablePath:process.env.WEBKIT_EXECUTABLE_PATH}) : await chromium.launch({headless:true});
  const errors=[];
  page=await browser.newPage({viewport:{width:1440,height:940},locale:'zh-CN',hasTouch:true,isMobile:true});
  page.on('pageerror',e=>errors.push(e.name));
  page.on('console',m=>{if(m.type()==='error') console.log('browser error during isolated test');});
  const reads=[];
  let outcome = 'normal', count = 3, slow = false, delayed = 0;
  await page.routeWebSocket(/\/ws(?:\?|$)/, socket=>{
    const server=socket.connectToServer(), inject=forwardWithRpcFaults(socket,server);
    socket.onMessage(frame=>{
      let env;
      try{env=JSON.parse(String(frame));}catch{return server.send(frame);}
      const msg=env.type==='session'?env.message:env;
      if(slow && msg.method==='workspace.workbench.query' && msg.input?.method==='workspace.list'){
        delayed++;
        setTimeout(()=>server.send(frame),750);
        return;
      }
      if(msg.type!=='usage.list_reports.request')return server.send(frame);
      const reply=(type,data)=>{const message={type,payload:{requestId:msg.requestId,...data}};inject(JSON.stringify(env.type==='session'?{...env,message}:message));};
      reads.push({agent:msg.agentId,force:msg.forceRefresh});
      if(msg.agentId && ['empty','deny'].includes(outcome)) {
        return reply('usage.list_reports.response',{error:outcome==='empty'?null:'permission denied'});
      }
      for(let id=1;id<=count;id++){
        const report={id:'codex:'+id,sourceId:'codex',sourceLabel:'Codex',account:{label:'SECRET@example.invalid'},fetchedAt:new Date().toISOString(),
          report:{status:'available',windows:[{id:'five_hour',label:'5h',remainingPct:id===2?100:id===3?14:0,resetsAt:new Date(Date.now()+7200000).toISOString()},{id:'weekly',label:'weekly',remainingPct:62.19999999999,resetsAt:new Date(Date.now()+172800000).toISOString()},{id:'other',label:'SECRET',durationSeconds:604800,remainingPct:12}],
          balances:[{id:'usd',label:'SECRET',remaining:32.1,unit:'usd'},{id:'tokens',label:'SECRET',remaining:90,unit:'tokens'},{id:'credits',label:'SECRET',remaining:350,unit:'credits'}]}};
        if(outcome==='precision' && id===count){
          report.sourceId='openrouter';
          report.report.windows[0].remainingPct=94.7489;
          report.report.windows[1].remainingPct=0.03;
        } else if(outcome==='precision' && id===2) report.report.windows[1].remainingPct=99.99;
        if(outcome==='mixed'){
          report.report.windows=id===1?[{id:'daily',label:'daily',remainingPct:27}]:id===2?[{id:'weekly',label:'weekly',remainingPct:19}]:[];
          report.report.balances=id===3?[{id:'credits',label:'credits',remaining:17,unit:'credits',resetsAt:new Date(Date.now()+2000).toISOString()}]:[];
        }
        if(outcome==='other'){
          report.report.windows=id===1?[{id:'daily',label:'daily',remainingPct:49}]:[];
          report.report.balances=id===1?[]:id===2?[{id:'credits',label:'credits',remaining:11236,unit:'credits'}]:[{id:'calls',label:'calls',used:12,unit:'requests'}];
        }
        reply('usage.list_reports.update',{report});
      }
      reply('usage.list_reports.response',{error:null});
    });
  });
  await configureIsolatedPluginConsent(page,ui.url);
  await page.goto(ui.url);
  const launch=page.getByRole('button',{name:'Workspace Workbench',exact:true}).first();
  await launch.waitFor();
  await wait(800); // Paseo requests its own reports at startup, before WW is opened.
  const initial=reads.length;
  await launch.click();
  await page.getByText('选择项目',{exact:true}).waitFor();
  const panel=page.getByTestId('workbench-project-panel').filter({visible:true}).first();
  const header=panel.getByTestId('workbench-workspace-header');
  const limitsEntry=page.getByText('本机额度',{exact:true}).filter({visible:true});
  async function checkTop(global){
    await header.waitFor();
    await wait(400);
    assert.equal(await page.getByText(/^本机额度/).filter({visible:true}).count(),0);
    const offset=await header.evaluate((el,global)=>{
      const root=global?el.closest('[data-testid="plugin-surface-body"]'):el.parentElement.parentElement;
      return el.getBoundingClientRect().y-root.getBoundingClientRect().y;
    },global);
    console.log('workspace header offset',page.viewportSize().width,offset);
    assert.ok(Math.abs(offset)<1);
  }
  async function checkLimits(){
    const base=reads.length;
    await limitsEntry.tap();
    const report=page.getByTestId('ww-quota-card');
    await report.getByText('0%',{exact:true}).first().waitFor({timeout:8000});
    await report.getByText('62.2%',{exact:true}).first().waitFor();
    assert.deepEqual(reads.slice(base).map(r=>r.agent),[undefined]);
    await page.getByRole('button',{name:'完成',exact:true}).last().tap();
    await page.getByTestId('ww-quota-card').waitFor({state:'hidden'});
  }
  await wait(400);
  console.log('host startup and global opening',initial,reads.length);
  assert.equal(reads.length,initial);
  await page.setViewportSize({width:360,height:764});
  await wait(500);
  await checkLimits();
  await page.setViewportSize({width:1440,height:940});
  const created=await client.invokePluginRpc('workspace-workbench-paseo','workspace.workbench.query',{
    projectConfig:join(ui.project,'project.json'),method:'workspace.create',params:{name:'limits-layout',repositories:['one'],purpose:'diagnostic'}});
  assert.ok(created.ok);
  await page.getByText('a',{exact:true}).last().tap();
  await checkTop(true);
  await panel.getByRole('button',{name:'打开 Workbench 布局菜单',exact:true}).click();
  await limitsEntry.waitFor();
  assert.equal(reads.length,initial+1);
  await checkLimits();
  await page.setViewportSize({width:360,height:764});
  await checkTop(true);
  for(const name of ['文件','Git']){
    await panel.getByRole('tab',{name,exact:true}).tap();
    await checkTop(true);
  }
  const selector=panel.getByTestId('workbench-workspace-selector-toggle');
  const original=await selector.innerText();
  await selector.tap();
  await panel.getByTestId('workspace-option-'+created.result.id).getByText('limits-layout',{exact:true}).tap({timeout:5000});
  await checkTop(true);
  assert.notEqual(await selector.innerText(),original);
  await panel.getByRole('button',{name:'打开 Workbench 布局菜单',exact:true}).tap();
  await limitsEntry.waitFor();
  assert.equal(reads.length,initial+2);
  await checkLimits();
  await checkTop(true);
  assert.equal(reads.length,initial+3);
  console.log('explicit mobile picker, desktop and mobile menu reads only');
  await page.setViewportSize({width:1440,height:940});
  const url=new URL(page.url());url.pathname=url.pathname.split('/plugin/')[0]+'/workspace/'+a.workspaceId;
  await page.goto(url.href);
  const pill=page.getByTestId('plugin-composer-pill-workspace-workbench-paseo-workbench-overview');
  const card=page.getByTestId('workbench-overview');
  console.log(await page.getByRole('button',{name:'Workbench',exact:true}).first().getAttribute('data-testid'));
  await pill.waitFor({timeout:10000});
  const before=reads.filter(r=>r.agent===a.id).length;
  console.log('official pill ready');
  const cdp = safari ? null : await page.context().newCDPSession(page);
  const inside = el=>{const r=el.getBoundingClientRect();return r.height>=40 && r.width>=40 &&
    el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));};
  const dismiss=card.getByRole('button',{name:'关闭工作区概览'});
  if (process.argv.includes('--timing')) {
    for (const [width,height] of [[360,764],[1440,940]]) {
      await page.setViewportSize({width,height});await wait(500);
      for (slow of [false,true]) {
        const results=[], base=reads.filter(r=>r.agent===a.id).length, injected=delayed;
        for (let i=0;i<30;i++) {
          await pill.evaluate(el=>{
            window.measurement=new Promise(resolve=>{
              el.addEventListener('click',()=>{
                const start=performance.now();
                let button, quota;
                function measure() {
                  const c=document.querySelector('[data-testid="workbench-overview"]');
                  const action=c?.querySelector('[aria-label="打开 Workbench →"]');
                  const r=action?.getBoundingClientRect();
                  const elapsed=Math.round(performance.now()-start);
                  if(r && action.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))) button??=elapsed;
                  if(c?.innerText.includes('62.2%'))quota??=elapsed;
                  if(elapsed>3000 || (button!=null && quota!=null))resolve({button,quota});
                  else requestAnimationFrame(measure);
                }
                requestAnimationFrame(measure);
              },{once:true,capture:true});
            });
          });
          await pill.tap();
          const value=await page.evaluate(()=>window.measurement);
          assert.ok(value.button!=null && value.quota!=null);
          results.push(value);
          await card.getByTestId('workbench-overview-facts').waitFor();
          await dismiss.tap();await card.waitFor({state:'hidden'});
        }
        const quantiles=k=>{const values=results.map(r=>r[k]).sort((a,b)=>a-b);return [values[14],values[28]];};
        console.log({width,slow,button:quantiles('button'),quota:quantiles('quota'),queries:reads.filter(r=>r.agent===a.id).length-base,delays:delayed-injected});
        assert.equal(reads.filter(r=>r.agent===a.id).length-base,30);
        if(slow)assert.equal(delayed-injected,30);
      }
    }
    slow=false;
  }
  await page.setViewportSize({width:360,height:764});await wait(500);
  outcome='mixed';
  await pill.tap();
  await card.getByText('每日 · 27%',{exact:true}).waitFor();
  assert.match(await card.getByTestId('ww-account-2').innerText(),/—\s*19%/);
  await card.getByText(/17 积分/).waitFor();
  await card.getByTestId('ww-account-3').getByText('等待更新').waitFor({timeout:5000});
  assert.doesNotMatch(await card.innerText(),/17 积分/);
  assert.equal(await card.getByRole('button',{name:'重读额度'}).count(),0);
  await card.getByRole('button',{name:'刷新概览'}).tap();
  await card.getByText(/17 积分/).waitFor();
  await dismiss.tap();await card.waitFor({state:'hidden'});
  outcome='other';
  await pill.tap();
  const limits=card.getByTestId('ww-quota-card');
  await limits.getByText('额度',{exact:true}).waitFor();
  assert.doesNotMatch(await limits.innerText(),/5 小时|每周|剩余/);
  await limits.getByText('每日 · 49%',{exact:true}).waitFor();
  await limits.getByText('余额 · 11236 积分',{exact:true}).waitFor();
  const used=limits.getByTestId('ww-account-3');
  assert.match(await used.innerText(),/已用 12 次/);
  assert.doesNotMatch(await used.getAttribute('aria-label'),/余额|剩余/);
  assert.equal(await limits.locator('svg[viewBox="0 0 40 40"]').count(),1);
  await card.screenshot({path:resolve(out,'units.png')});
  await used.tap();
  await limits.getByText('已用',{exact:true}).waitFor();
  assert.doesNotMatch(await limits.innerText(),/余额|剩余/);
  await dismiss.tap();await card.waitFor({state:'hidden'});
  outcome='empty';
  await pill.tap();
  await card.getByText('查看本机额度',{exact:true}).tap();
  await card.getByText(/本机剩余/).waitFor();
  await card.getByText('0%',{exact:true}).first().waitFor();
  await dismiss.tap();
  await card.waitFor({state:'hidden'});
  outcome='deny';
  await pill.tap();
  await card.getByText('没有查看权限',{exact:true}).waitFor();
  assert.equal(await card.getByText('查看本机额度').count(),0);
  await dismiss.tap();await card.waitFor({state:'hidden'});
  outcome='precision';
  await page.setViewportSize({width:320,height:568});await wait(500);
  const noOverflow=async()=>assert.deepEqual(await limits.locator('div').evaluateAll(nodes=>nodes.filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.innerText)),[]);
  for(count of [3,1]){
    await pill.tap();
    if(count===3){
      const account=limits.getByTestId('ww-account-3');
      await account.getByText('94.7%',{exact:true}).waitFor();
      await account.getByText('<0.1%',{exact:true}).waitFor();
      await limits.getByText('>99.9%',{exact:true}).waitFor();
      assert.match(await account.getAttribute('aria-label'),/OpenRouter #3.*94.7489%.*0.03%/);
      await wait(650);
      await card.screenshot({path:resolve(out,'precision.png')});
      await noOverflow();
      for(const text of ['94.7%','<0.1%','>99.9%','OpenRouter #3']){
        const widths=await limits.getByText(text,{exact:true}).evaluate(el=>{
          const range=document.createRange();
          range.selectNodeContents(el);
          return [range.getBoundingClientRect().width,el.getBoundingClientRect().width,el.scrollWidth,el.clientWidth];
        });
        assert.ok(widths[0]<=widths[1]+0.5 && widths[2]<=widths[3],text+' '+widths);
      }
      await account.tap();
    }
    await limits.getByText('94.7489%',{exact:true}).waitFor();
    await limits.getByText('0.03%',{exact:true}).waitFor();
    await wait(650);
    await card.screenshot({path:resolve(out,'precision-'+count+'.png')});
    await noOverflow();
    await dismiss.tap();await card.waitFor({state:'hidden'});
  }
  console.log('320px fractional quotas and accessible values passed');
  outcome='normal';
  for(const [width,height] of [[1440,940],[360,764],[844,390],[320,568]]) {
    await page.emulateMedia({colorScheme:width===320 || width===1440?'dark':'light'});
    await page.setViewportSize({width,height});await wait(500);
    for (count of [1,3,10]) {
    await pill.tap();
    await card.getByText('62.2%',{exact:true}).first().waitFor();
    await card.getByTestId('workbench-overview-facts').waitFor();
    assert.equal(await card.getByText('0%',{exact:true}).count(),1);
    if(count>1)assert.equal(await limits.getByText('100%',{exact:true}).count(),1);
    const rings=limits.locator('svg[viewBox="0 0 40 40"]');
    assert.equal(await rings.count(),2*Math.min(count,3));
    assert.equal(await rings.first().locator('circle').count(),1);
    assert.equal(await rings.nth(1).locator('circle').count(),2);
    assert.ok(await limits.locator('div').evaluateAll(nodes=>nodes.every(el=>el.scrollWidth<=el.clientWidth+1)));
    await wait(400);
    const region = await card.getByTestId('ww-quota-card').boundingBox();
    console.log({width,count,height:region.height});
    assert.ok(region.height<=220);
    const next=card.getByRole('button',{name:'下一页'});
    const top=async()=>{
      // WebKit can still be animating the sheet after a fixed sleep.
      await wait(450);
      let y=(await next.boundingBox()).y;
      for(let i=0;i<15;i++){
        await wait(100);
        const current=(await next.boundingBox()).y;
        if(Math.abs(y-current)<0.05){
          console.log('pager',current,(await card.getByTestId('ww-quota-card').boundingBox()).height);
          return current;
        }
        y=current;
      }
      assert.fail('pager did not settle');
    };
    const listY=count===10?await top():0;
    assert.ok(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    if(count>1)assert.ok((await card.getByTestId('ww-account-1').boundingBox()).height>=43.9);
    await card.screenshot({path:resolve(out,'list-'+width+'-'+count+'.png')});
    if (count===10) {
      await card.getByText('会话剩余 · 10 个账号',{exact:true}).waitFor();
      await card.getByRole('button',{name:'下一页'}).tap();
      await card.getByTestId('ww-account-5').tap();
    } else if(count===1) await limits.getByRole('button',{name:/展开明细/}).tap();
    else await card.getByTestId('ww-account-2').tap();
    await card.getByText(/每周 · 2\/2/).waitFor();
    const detailY=await top();
    await card.screenshot({path:resolve(out,'detail-'+width+'-'+count+'.png')});
    await card.getByRole('button',{name:'下一页'}).tap();
    await card.getByText('350 积分',{exact:true}).waitFor();
    assert.ok(Math.abs(await top()-detailY)<1,'stable detail pager');
    await card.getByRole('button',{name:'返回',exact:true}).tap();
    if(count===10) {
      await card.getByTestId('ww-account-5').waitFor();
      await card.getByRole('button',{name:'下一页'}).tap();
      await card.getByRole('button',{name:'下一页'}).tap();
      await card.getByTestId('ww-account-10').waitFor();
      assert.ok(Math.abs(await top()-listY)<1,'stable list pager');
    }
    assert.doesNotMatch(await card.innerText(),/SECRET/);
    await wait(400);
    const button=card.getByRole('button',{name:'打开 Workbench →',exact:true});
    const hit=await button.evaluate(inside);
    for(const name of ['显示字段','刷新概览','关闭工作区概览'])assert.ok(await card.getByRole('button',{name,exact:true}).evaluate(inside),name);
    await page.screenshot({path:resolve(out,'overview-'+width+'.png')});
    assert.ok(hit,'footer must be reachable without scrolling at '+width);
    const area = await card.getByTestId('ww-overview-scroll').boundingBox();
    const point = {x: area.x + area.width/2, y: area.y + area.height*0.75};
    if(cdp) await cdp.send('Input.synthesizeScrollGesture',{...point,xDistance:0,yDistance:-1000,gestureSourceType:'touch',speed:1750});
    else await card.getByRole('button',{name:'会话视图',exact:true}).scrollIntoViewIfNeeded();
    await wait(450);
    assert.ok(await card.getByRole('button',{name:'会话视图',exact:true}).evaluate(inside),'must scroll to last action');
    assert.ok(await button.evaluate(inside) && await dismiss.evaluate(inside),'toolbar stays pinned after scrolling');
    console.log('quota, last row and pinned controls verified',width,height);
    if(width===320 && count===10)await button.tap();
    else await card.getByRole('button',{name:'关闭工作区概览'}).tap();
    await card.waitFor({state:'hidden'});
    }
  }
  await checkTop(false);
  assert.equal(reads.filter(r=>r.agent===a.id).length-before,process.argv.includes('--timing')?139:19);
  const ordinary=reads.length;
  await page.goto(url.href);
  await pill.waitFor();
  await pill.tap();
  await card.getByTestId('workbench-overview-facts').waitFor();
  const sessionBase=reads.length;
  await card.getByRole('button',{name:'会话视图',exact:true}).tap();
  await card.waitFor({state:'hidden'});
  await checkTop(false);
  assert.equal(reads.length,sessionBase);
  assert.ok(sessionBase>ordinary);
  assert.ok(!reads.some(r=>r.force));
  assert.deepEqual(errors,[]);
} catch(error) {
  if(page) await page.screenshot({path:join(out,'failed.png')}).catch(()=>{});
  throw error;
} finally {
  await browser?.close(); await client?.close();
  if(ui)writeFileSync(ui.continueFile,'continue');
  await Promise.race([exited,wait(10000)]);
  if(child.exitCode===null)child.kill('SIGTERM');
}
