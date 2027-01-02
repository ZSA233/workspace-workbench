/** Isolated real host and plugin, fixture agents, synthetic official usage reports. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join, resolve } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { DaemonClient } from '@getpaseo/client/internal/daemon-client';
import WebSocket from 'ws';
import { chromium } from 'playwright';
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
  browser=await chromium.launch({headless:true});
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
          report:{status:'available',windows:[{id:'five_hour',label:'5h',remainingPct:0},{id:'weekly',label:'weekly',remainingPct:62.19999999999},{id:'other',label:'SECRET',durationSeconds:604800,remainingPct:12}],
          balances:[{id:'usd',label:'SECRET',remaining:32.1,unit:'usd'},{id:'tokens',label:'SECRET',remaining:90,unit:'tokens'},{id:'credits',label:'SECRET',remaining:350,unit:'credits'}]}};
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
  await page.getByRole('button',{name:'Workspace Workbench',exact:true}).first().click();
  await page.getByText('选择项目',{exact:true}).waitFor();
  await page.getByText('本机额度',{exact:false}).first().click();
  await page.getByTestId('ww-quota-card').getByText('0%',{exact:true}).first().waitFor();
  const url=new URL(page.url());url.pathname=url.pathname.split('/plugin/')[0]+'/workspace/'+a.workspaceId;
  await page.goto(url.href);
  const pill=page.getByTestId('plugin-composer-pill-workspace-workbench-paseo-workbench-overview');
  const card=page.getByTestId('workbench-overview');
  console.log(await page.getByRole('button',{name:'Workbench',exact:true}).first().getAttribute('data-testid'));
  await pill.waitFor({timeout:10000});
  const before=reads.filter(r=>r.agent===a.id).length;
  console.log('official pill ready');
  const cdp = await page.context().newCDPSession(page);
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
  outcome='normal';
  for(const [width,height] of [[1440,940],[360,764],[844,390],[320,568]]) {
    await page.setViewportSize({width,height});await wait(500);
    for (count of [1,3,10]) {
    await pill.tap();
    await card.getByText('62.2%',{exact:true}).first().waitFor();
    await card.getByTestId('workbench-overview-facts').waitFor();
    assert.equal(await card.getByText('0%',{exact:true}).count(), Math.min(count,3));
    await wait(400);
    const region = await card.getByTestId('ww-quota-card').boundingBox();
    console.log({width,count,height:region.height});
    assert.ok(region.height<=220);
    const next=card.getByRole('button',{name:'下一页'});
    const top=async()=>{
      await wait(550);
      const y=(await next.boundingBox()).y;
      console.log('pager',y,(await card.getByTestId('ww-quota-card').boundingBox()).height);
      return y;
    };
    const listY=count===10?await top():0;
    assert.ok(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    if(count>1)assert.ok((await card.getByTestId('ww-account-1').boundingBox()).height>=43.9);
    await page.screenshot({path:resolve(out,'list-'+width+'-'+count+'.png')});
    if (count===10) {
      await card.getByText('会话剩余 · 10 个账号',{exact:true}).waitFor();
      await card.getByRole('button',{name:'下一页'}).tap();
      await card.getByTestId('ww-account-5').tap();
    } else if(count===1) await card.getByText(/另有 4 项/).tap();
    else await card.getByTestId('ww-account-2').tap();
    await card.getByText(/每周 · 2\/2/).waitFor();
    const detailY=await top();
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
    await cdp.send('Input.synthesizeScrollGesture',{...point,xDistance:0,yDistance:-1000,gestureSourceType:'touch',speed:1750});
    await wait(450);
    assert.ok(await card.getByRole('button',{name:'会话视图',exact:true}).evaluate(inside),'must scroll to last action');
    assert.ok(await button.evaluate(inside) && await dismiss.evaluate(inside),'toolbar stays pinned after scrolling');
    console.log('quota, last row and pinned controls verified',width,height);
    if(width===320 && count===10)await button.tap();
    else await card.getByRole('button',{name:'关闭工作区概览'}).tap();
    await card.waitFor({state:'hidden'});
    }
  }
  await page.getByTestId('workbench-project-panel').filter({visible:true}).first().waitFor();
  assert.equal(reads.filter(r=>r.agent===a.id).length-before,process.argv.includes('--timing')?137:17);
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
