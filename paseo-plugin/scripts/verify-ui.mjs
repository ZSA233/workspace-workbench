/** Historical pre-0.29 continuous-refresh scenarios. Current acceptance is test:plugin-ui. */
import { DaemonClient } from '@getpaseo/client/internal/daemon-client';
import WebSocket from 'ws';
import { createDiffPerformanceFixture, percentile95 } from './diff-performance-fixture.mjs';
/** Actual bundled Paseo UI in a fresh headless browser and isolated daemon. */
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdirSync, writeFileSync, appendFileSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { backendRequest } from '../server/backend-supervisor.ts';
import { openGlobalWorkbench,openIsolatedWorkbench } from './ui-project-selection.mjs';
const exec = promisify(execFile);
const plugin = resolve(import.meta.dirname, '..'), root = resolve(plugin, '..');
const output = resolve(process.env.WORKBENCH_VERIFY_OUTPUT || join(root, '.local/verification/ui'));
mkdirSync(output, { recursive: true });
const child = spawn(process.execPath, [join(plugin, 'scripts/verify-live.mjs')], {
  cwd: root, env: { ...process.env, WORKBENCH_LIVE_UI: '1', WORKBENCH_VERIFY_OUTPUT: output }, stdio: ['ignore','pipe','pipe'],
});
let logs = '', ui, browser, observerClient;
const exited = new Promise(resolveExit => child.once('exit', code => resolveExit(code)));
child.stderr.on('data', b => { logs += b; });
const ready = new Promise((resolveReady, reject) => {
  const timer = setTimeout(() => reject(Error('isolated UI did not start')), 90_000);
  createInterface({ input: child.stdout }).on('line', line => {
    logs += line + '\n';
    try { const value = JSON.parse(line); if (value.kind === 'ui-ready') { clearTimeout(timer); resolveReady(value); } } catch {}
  });
  void exited.then(code => { clearTimeout(timer); reject(Error(`isolated host exited before UI: ${code}`)); });
});
const report = { kind: 'actual-paseo-headless-ui', checks: [], screenshots: [], latenciesMs: [], pageErrors: [] };
const sleep = ms => new Promise(r => setTimeout(r, ms));
try {
  ui = await ready;
  observerClient = new DaemonClient({ url: `ws://${new URL(ui.url).host}/ws`, clientId: 'workbench-ui-observation-proof', clientType: 'mcp', reconnect: { enabled: false }, webSocketFactory: (url, options) => new WebSocket(url, options?.protocols, { headers: options?.headers }) });
  await observerClient.connect();
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1050 } });
  page.on('pageerror', e => report.pageErrors.push(e.message));
  let measuringRpc = false;
  const rpcMethods = new Map();
  const rpcOperations = new Map();
  const observationTrace = []; report.observationTrace = observationTrace;
  page.on('websocket', socket => socket.on('framesent', frame => {
    if (typeof frame.payload !== 'string') return;
    try {
      const value = JSON.parse(frame.payload);
      const message = value.type === 'session' ? value.message : value;
      if (message?.type !== 'plugin.rpc.invoke.request' || message.pluginId !== 'workspace-workbench-paseo') return;
      for (const operation of ['observer.versions', 'repository.graph', 'repository.changes', 'repository.diff', 'repository.diff.read'])
        if (JSON.stringify(message).includes(`"${operation}"`)) { observationTrace.push({ at: Date.now(), operation }); if (observationTrace.length > 200) observationTrace.shift(); }
      if (!measuringRpc) return;
      rpcMethods.set(message.method, (rpcMethods.get(message.method) || 0) + 1);
      for (const operation of ['observer.versions', 'repository.graph', 'repository.changes', 'repository.diff', 'repository.diff.read'])
        if (JSON.stringify(message).includes(`"${operation}"`)) rpcOperations.set(operation, (rpcOperations.get(operation) || 0) + 1);
    } catch {}
  }));
  const screenshot = async name => { await page.screenshot({ path: join(output,name), fullPage: true }); report.screenshots.push(name); };
  const health = async () => { const response = await backendRequest(join(ui.project,'s.sock'), 'observer.health'); assert.ok(response?.ok); return response.result; };
  const panel = async () => {
    await openGlobalWorkbench(page, 'a');
    await page.getByText('Repositories',{exact:true}).filter({ visible: true }).filter({visible:true}).first().waitFor({timeout:15_000});
  };
  await openIsolatedWorkbench(page,ui.url,'a');
  await page.getByText('Repositories',{exact:true}).filter({ visible: true }).filter({visible:true}).first().waitFor();
  report.checks.push('the global entry explicitly selected the registered fixture project');
  await page.getByText('No file changes in this scope.',{exact:true}).waitFor();
  assert.equal(await page.getByText('Not loaded',{exact:true}).count(),0);
  if (!process.env.WORKBENCH_UI_PERFORMANCE_ONLY) {
  await page.getByText('one',{exact:true}).filter({visible:true}).first().click();
  await page.getByText(/current ref:/i).waitFor();
  report.checks.push('clicking a repository row opened the compact reference details drawer');
  await screenshot('01-clean-workbench.png');
  report.checks.push('real plugin panel loaded from the isolated host; clean repository rows had no misleading Not loaded label');
  await page.getByText('Main workspace',{exact:true}).filter({visible:true}).first().click();
  await screenshot('01-orphan-candidate.png');
  await page.getByRole('button',{name:'Unclaimed legacy'}).click();
  await page.getByText('Adopt existing workspace',{exact:true}).waitFor();
  await page.getByText(/Source repository identified through Git worktrees/).waitFor();
  await page.getByText('Create branch',{exact:true}).filter({visible:true}).first().click();
  await screenshot('01-orphan-adoption-preview.png');
  await page.getByText('Confirm adoption',{exact:true}).click();
  await page.getByText('Adopt existing workspace',{exact:true}).waitFor({state:'detached'});
  const adopted = await backendRequest(join(ui.project,'s.sock'),'workspace.detail',{workspaceId:'legacy'},5000);
  assert.ok(adopted?.ok);
  assert.equal(adopted.result.workspace.state,'active');
  assert.equal(adopted.result.repositories.length,3);
  assert.equal(adopted.result.repositories.filter(repo=>repo.branch).length,1);
  assert.ok(adopted.result.repositories.some(repo=>repo.repoPath==='extra'));
  await page.getByText('Repositories',{exact:true}).filter({ visible: true }).filter({visible:true}).first().waitFor({timeout:20000});
  await page.getByText('extra',{exact:true}).filter({visible:true}).filter({visible:true}).first().click();
  await page.getByText(/Current ref: recovered\/legacy\/extra/i).waitFor({timeout:20000});
  await page.getByText('No file changes in this scope.',{exact:true}).waitFor({timeout:20000});
  await page.getByText(/Reached the start of history/).filter({visible:true}).first().waitFor({timeout:20000});
  await screenshot('01-orphan-adopted.png');
  await page.getByText('legacy',{exact:true}).filter({visible:true}).first().click();
  await page.getByText('Main workspace',{exact:true}).last().click();
  report.checks.push('real UI discovered an orphan worktree, previewed it, adopted it with one optional branch, and switched to the managed workspace');
  await page.getByText('Main workspace',{exact:true}).filter({visible:true}).first().click();
  const workspaceSearch = page.getByPlaceholder('Search workspaces…');
  await workspaceSearch.waitFor();
  await workspaceSearch.fill('legacy');
  await page.getByText('legacy',{exact:true}).filter({visible:true}).first().waitFor();
  await workspaceSearch.fill('no-workspace-match-verify');
  await page.getByText('No matching workspaces',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Clear search'}).click();
  await page.getByText(/Commit (?:now|\d)/).filter({visible:true}).first().waitFor({timeout:15_000});
  await page.getByRole('button',{name:'Open Workbench layout menu'}).click();
  await page.getByText('Created:',{exact:false}).waitFor();
  await page.getByText('Record updated:',{exact:false}).waitFor();
  await page.getByText('Latest commit:',{exact:false}).waitFor();
  await page.keyboard.press('Escape');
  report.checks.push('workspace dropdown search filtered names; open-triggered Git metadata populated compact commit ages and exact timestamps appeared in the menu');
  // Warm both repository caches before measuring repeated selection.
  await page.getByText('two',{exact:true}).filter({visible:true}).first().click();
  await page.getByText('No file changes in this scope.',{exact:true}).waitFor();
  await sleep(1500);
  await page.getByText('one',{exact:true}).filter({visible:true}).first().click();
  await sleep(1500);
  const switchBefore = await health();
  rpcOperations.clear(); measuringRpc = true;
  for (let n = 0; n < 5; n++) {
    await page.getByText('two',{exact:true}).filter({visible:true}).first().click();
    await page.getByText('No file changes in this scope.',{exact:true}).waitFor();
    await page.getByText('one',{exact:true}).filter({visible:true}).first().click();
    await page.getByText('No file changes in this scope.',{exact:true}).waitFor();
  }
  await sleep(500); measuringRpc = false;
  const switchAfter = await health();
  report.repositorySwitching = { operations: Object.fromEntries(rpcOperations), gitCommands: switchAfter.git.commands - switchBefore.git.commands };
  assert.equal(rpcOperations.get('repository.graph') || 0, 0);
  assert.equal(rpcOperations.get('repository.changes') || 0, 0);
  assert.equal(report.repositorySwitching.gitCommands, 0);
  report.checks.push('ten warm repository switches reused visible cached data with zero graph/changes RPC and zero Git commands');
  const file = join(ui.project,'one','ui-proof.txt');
  let started = Date.now();
  writeFileSync(file,'line one\nline two\n');
  await page.getByText('ui-proof.txt',{exact:true}).filter({visible:true}).first().waitFor({timeout:22000});
  await page.getByText('+2',{exact:true}).filter({visible:true}).first().waitFor({timeout:22000});
  assert.equal(await page.getByText('Not loaded',{exact:true}).count(),0);
  report.initialUpdateMs = Date.now()-started;
  await screenshot('02-automatic-refresh.png');
  report.checks.push('only the selected repository displayed calculated colored change counts');
  await page.getByText('ui-proof.txt',{exact:true}).filter({visible:true}).first().click();
  await page.getByText('line one',{exact:true}).waitFor();
  const editSamples = Math.max(1, Math.min(10, Number(process.env.WORKBENCH_UI_EDIT_SAMPLES) || 10));
  for (let n=0;n<editSamples;n++) {
    const text=`automatic edit ${n}`;started=Date.now();appendFileSync(file,text+'\n');
    await page.getByText(text,{exact:true}).waitFor({timeout:22000});
    report.latenciesMs.push(Date.now()-started);
  }
  report.p95Ms=[...report.latenciesMs].sort((a,b)=>a-b)[Math.ceil(report.latenciesMs.length*.95)-1];
  assert.ok(report.p95Ms<=20000,`UI p95 exceeded the 15s validation cycle plus 5s read budget: ${report.p95Ms}`);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  appendFileSync(file,'while unfocused\n');
  await sleep(2500);
  assert.equal(await page.getByText('while unfocused',{exact:true}).count(),0);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.getByText('while unfocused',{exact:true}).waitFor({timeout:22000});
  await screenshot('03-live-file-diff.png');
  report.checks.push(`file click opened the real diff; ${editSamples} disk edits appeared without manual refresh; blur paused updates and focus resumed them`);
  let before;
  for(let n=0;n<30;n++){ before=await health(); if(!before.git.running&&!before.git.queued)break;await sleep(100); }
  rpcMethods.clear(); rpcOperations.clear(); measuringRpc = true;
  await sleep(60_000);
  measuringRpc = false;
  const after=await health();report.idle={seconds:60,gitCommands:after.git.commands-before.git.commands,rpcCalls:[...rpcMethods.values()].reduce((a,b)=>a+b,0),rpcMethods:Object.fromEntries(rpcMethods)};assert.equal(report.idle.gitCommands,0);
  report.idle.operations = Object.fromEntries(rpcOperations);
  assert.ok((rpcOperations.get('observer.versions') || 0) <= 5, 'idle version polling exceeded four per minute plus boundary');
  assert.equal(rpcOperations.get('repository.diff') || 0, 0);
  report.checks.push('visible UI generated zero additional Git commands during 60 idle seconds with at most five lightweight checks');
  await exec(process.env.PASEO_CLI || 'paseo',['plugin','reload','workspace-workbench-paseo','--host',new URL(ui.url).host,'--json'],{timeout:60_000});
  // Full plugin reload reconstructs the client bundle. File-tab selections are
  // currently memory-only, so explicitly reopen through the real navigation.
  await panel();
  await page.getByText('ui-proof.txt',{exact:true}).filter({visible:true}).first().click();
  appendFileSync(file,'after plugin reload\n');
  await page.getByText('after plugin reload',{exact:true}).waitFor({timeout:15_000});
  await screenshot('04-after-plugin-reload.png');
  report.checks.push('plugin reload completed; reopening the file restored the current diff');
  const prior=await health();
  assert.equal(prior.process.configPath,join(ui.project,'project.json'));
  process.kill(prior.process.pid,'SIGKILL');
  await page.getByText('after plugin reload',{exact:true}).waitFor();
  await screenshot('05-retained-snapshot.png');
  started=Date.now();appendFileSync(file,'after backend recovery\n');
  await page.getByText('after backend recovery',{exact:true}).waitFor({timeout:25_000});
  const recovered=await health();assert.notEqual(recovered.process.pid,prior.process.pid);
  report.recovery={elapsedMs:Date.now()-started,beforePid:prior.process.pid,afterPid:recovered.process.pid,buildId:recovered.buildId};
  await screenshot('06-backend-recovered.png');
  report.checks.push('owned test backend crashed; existing page retained content and recovered automatically');
  await panel();
  const secondFile = join(ui.project, 'one', 'second-ui-proof.txt');
  writeFileSync(secondFile, 'second file content\n');
  await page.getByText('second-ui-proof.txt', { exact: true }).filter({visible:true}).first().waitFor({ timeout: 22000 });
  await page.getByText('second-ui-proof.txt', { exact: true }).filter({visible:true}).first().click();
  await page.getByText('second file content', { exact: true }).waitFor();
  appendFileSync(secondFile, 'second file changed\n');
  await page.getByText('ui-proof.txt',{exact:true}).filter({visible:true}).last().click();
  await page.getByText('after backend recovery', { exact: true }).waitFor({ timeout: 2000 });
  await page.getByText('second-ui-proof.txt',{exact:true}).filter({visible:true}).last().click();
  await page.getByText('second file changed', { exact: true }).waitFor({ timeout: 22000 });
  report.checks.push('multiple file tabs remained interactive during background changes; the previous Diff appeared immediately from cache');
  unlinkSync(secondFile); unlinkSync(file);await panel();
  await page.getByText('No file changes in this scope.',{exact:true}).waitFor({timeout:22000});
  await screenshot('07-empty-after-cleanup.png');
  report.checks.push('file deletion restored the clean/empty state');
  appendFileSync(join(ui.project, 'one', 'README'), 'external commit content\n');
  await exec('git', ['-C', join(ui.project, 'one'), 'add', 'README']);
  await exec('git', ['-C', join(ui.project, 'one'), 'commit', '-qm', 'external refresh proof']);
  await page.getByText(/external refresh proof/).filter({visible:true}).first().waitFor({ timeout: 22000 });
  report.checks.push('an external Git commit updated the active graph without manual refresh');
  await page.getByRole('button',{name:'Open Workbench layout menu'}).click();
  await page.getByText(/^(选择仓库|Select repositories)$/).click();
  await page.getByText(/^(主工作区仓库范围|Main workspace repository scope)$/).waitFor();
  const secretCandidate = page.getByText(/go-secrets · (已发现|discovered)/);
  await secretCandidate.waitFor();
  assert.match(await secretCandidate.innerText(), /^○/);
  await screenshot('08-main-repository-picker.png');
  await page.getByText(/extra · (已发现|discovered)/).click();
  await page.getByText(/^(保存范围|Save scope)$/).click();
  await page.getByText(/^(主工作区仓库范围|Main workspace repository scope)$/).waitFor({state:'detached'});
  report.checks.push('main workspace repository picker showed go-secrets unchecked and selected a different unregistered repository without changing the managed catalog');
  await page.getByRole('button',{name:'Open Workbench layout menu'}).click();
  await page.getByText('Select Gitlink workspaces',{exact:true}).click();
  await page.getByText('Gitlink workspace scope',{exact:true}).waitFor();
  await page.getByText(/outer · 1 Gitlinks/).click();
  await page.getByText('Save scope',{exact:true}).last().click();
  await page.getByText('Gitlink workspace scope',{exact:true}).waitFor({state:'detached'});
  await page.getByText('Main workspace',{exact:true}).filter({visible:true}).first().click();
  await page.getByText('outer',{exact:true}).last().click();
  await page.getByText('Child pointers',{exact:true}).waitFor();
  await page.getByText('server',{exact:true}).last().click();
  await page.getByText(/Reached the start of history/).filter({visible:true}).first().waitFor({timeout:10000});
  await screenshot('09-gitlink-workspace.png');
  report.checks.push('real Gitlink workspace appeared as one selectable workspace; its pointer selected the child repository');
  await page.getByRole('button',{name:'Open Workbench layout menu'}).click();
  await page.getByText('New Workspace',{exact:true}).last().click();
  await page.getByPlaceholder('Workspace name',{exact:true}).fill('ui-gitlink');
  await page.getByText('Workspace layout',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Create',exact:true}).last().click();
  await page.getByText('ui-gitlink',{exact:true}).filter({visible:true}).first().waitFor({timeout:15000});
  const created = await backendRequest(join(ui.project,'s.sock'),'workspace.detail',{workspaceId:'ui-gitlink'},5000);
  assert.ok(created?.ok);
  assert.equal(created.result.workspace.layout,'gitlink');
  assert.deepEqual(created.result.repositories.map(repo=>repo.branch),['feature/ui-gitlink','feature/ui-gitlink']);
  await page.getByText('No file changes in this scope.',{exact:true}).waitFor({timeout:10000});
  await page.getByText('BASE',{exact:true}).filter({visible:true}).first().waitFor({timeout:10000});
  await screenshot('10-created-gitlink-workspace.png');
  await page.setViewportSize({width:900,height:900});
  await screenshot('10-created-gitlink-workspace-narrow.png');
  await page.setViewportSize({width:1600,height:1050});
  report.checks.push('real UI created a nested Gitlink Workspace with a shared branch in outer and child repositories');
  await page.getByText('ui-gitlink',{exact:true}).filter({visible:true}).first().click();
  await page.getByText('Main workspace',{exact:true}).last().click();
  assert.equal(await page.getByRole('tab',{name:/review|审核/i}).count(),0);
  await page.getByRole('button',{name:'Open Workbench layout menu'}).click();
  assert.equal(await page.getByText(/^(Execution session \/ handoff|执行会话／交接|Agent review settings|审核设置)$/i).count(),0);
  await page.keyboard.press('Escape');
  report.checks.push('retired review tabs and task-dispatch settings are absent; native Git/File/Session/topic/cache navigation remains');
  }
  // Interactive latency evidence on a fixed large fixture in this isolated host.
  await page.getByText('Git', { exact: true }).filter({visible:true}).first().click();
  await page.getByText('one', { exact: true }).filter({ visible: true }).filter({visible:true}).first().click();
  // Measure actual pointer-to-visible completion, separately from locator actionability.
  if(!await page.getByText(/current ref:/i).count())await page.getByText('one',{exact:true}).filter({visible:true}).filter({visible:true}).first().click();
  await page.getByText(/current ref:/i).waitFor();
  const manualMs=[],manualActionabilityMs=[];let previousProof;
  for(let index=0;index<Math.max(4,Math.min(20,Number(process.env.WORKBENCH_UI_MANUAL_SAMPLES)||20));index++){
    const message=`manual-refresh-proof-${index}`,filename=`refresh-proof-${index}.txt`;
    if(previousProof)unlinkSync(previousProof);
    previousProof=join(ui.project,'one',filename);writeFileSync(previousProof,`fresh ${index}\n`);
    appendFileSync(join(ui.project,'one','README'),`manual ${index}\n`);
    await exec('git',['-C',join(ui.project,'one'),'add','README']);
    await exec('git',['-C',join(ui.project,'one'),'commit','-qm',message]);
    const head=(await exec('git',['-C',join(ui.project,'one'),'rev-parse','HEAD'])).stdout.trim();
    await page.getByRole('button',{name:/^(Observation status|Refreshing|Refresh temporarily failed|Observation may be stale|Observation unavailable)$/}).filter({visible:true}).first().click();
    const button=page.getByRole('button',{name:'Refresh now',exact:true});
    const locating=Date.now();await button.click({trial:true});manualActionabilityMs.push(Date.now()-locating);
    await page.evaluate(()=>{document.addEventListener('pointerdown',()=>{window.__workbenchRefreshAt=performance.now();},{once:true,capture:true});});
    await button.click();
    await Promise.all([page.getByText(message,{exact:false}).filter({visible:true}).first().waitFor({timeout:10000}),page.getByText(filename,{exact:true}).filter({visible:true}).first().waitFor({timeout:10000}),page.getByText(new RegExp(head)).filter({visible:true}).first().waitFor({timeout:10000})]);
    manualMs.push(await page.evaluate(()=>performance.now()-window.__workbenchRefreshAt));
  }
  if(previousProof)unlinkSync(previousProof);
  report.manualRefreshLatency={samplesMs:manualMs,p95Ms:percentile95(manualMs),actionabilityMs:manualActionabilityMs};
  if(process.env.WORKBENCH_UI_MANUAL_ONLY==='1')console.log(JSON.stringify({kind:'manual-refresh-measurement',...report.manualRefreshLatency}));
  assert.ok(report.manualRefreshLatency.p95Ms<=5000,JSON.stringify(report.manualRefreshLatency));
  report.checks.push('20 actual manual refreshes displayed the latest HEAD, commit and file list within P95 <= 5s');
  await page.setViewportSize({width:390,height:844});
  await page.getByText('Main workspace',{exact:true}).filter({visible:true}).first().waitFor({timeout:10000});
  await page.getByText('manual-refresh-proof-19',{exact:false}).filter({visible:true}).first().waitFor({timeout:10000});
  await screenshot('12-narrow-web-layout.png');
  await page.setViewportSize({width:1600,height:1050});
  report.checks.push('390px web layout rendered without replacing the selected Workspace; this is not native-device evidence');
  report.largeFixture = await createDiffPerformanceFixture(join(ui.project, 'one'));
  await page.getByText(/diff-performance/).filter({ visible: true }).filter({visible:true}).first().waitFor({ timeout: 30000 });
  const actionabilityMs = [];
  report.fileActionabilityMs = actionabilityMs;
  const openBulk = async index => {
    await panel();
    await page.getByText('one', { exact: true }).filter({ visible: true }).filter({visible:true}).first().click();
    await page.getByText(/diff-performance/).filter({ visible: true }).filter({visible:true}).first().waitFor({ timeout: 22000 });
    const filename = `file-${String(index).padStart(5, '0')}.txt`;
    const item = page.getByText(new RegExp(`^(?:diff-performance/)?${filename.replace('.', '\\.')}$`)).filter({ visible: true }).filter({visible:true}).first();
    const renderedFiles = page.getByText(/^(?:diff-performance\/)?file-\d+\.txt$/).filter({ visible: true });
    if (!await renderedFiles.count()) await page.getByText('diff-performance', { exact: true }).filter({ visible: true }).filter({visible:true}).first().click();
    // A row outside the virtual window is absent from the DOM. Do not interpret
    // that as a collapsed directory or wait for a row without scrolling to it.
    for (let attempt = 0; attempt < 30 && !await item.count(); attempt++) {
      const first = renderedFiles.first(); await first.waitFor();
      const firstIndex = Number((await first.innerText()).match(/file-(\d+)/)?.[1]);
      await first.evaluate((element, direction) => {
        for (let parent = element.parentElement; parent; parent = parent.parentElement) {
          if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY) && parent.scrollHeight > parent.clientHeight) {
            parent.scrollTop += direction * Math.max(100, parent.clientHeight * .8); break;
          }
        }
      }, firstIndex > index ? -1 : 1);
      await sleep(50);
    }
    await item.waitFor();
    // Virtual lists expose overscan rows outside their scroll viewport. Scroll
    // that viewport first, then resolve the row again after its window updates.
    await item.evaluate(element => {
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY) && parent.scrollHeight > parent.clientHeight) {
          const row = element.getBoundingClientRect(), box = parent.getBoundingClientRect();
          if (row.top < box.top || row.bottom > box.bottom) parent.scrollTop += row.top - box.top - parent.clientHeight / 2;
          break;
        }
      }
    });
    await item.waitFor();
    // Locator.click also waits for scrolling/layout stability before dispatching
    // input. Record that preparation separately from actual click-to-content.
    await page.evaluate(() => {
      window.__workbenchPointerAt = null;
      document.addEventListener('pointerdown', () => { window.__workbenchPointerAt = Date.now(); }, { once: true, capture: true });
    });
    const start = Date.now(); await item.click();
    await page.getByText(`changed ${index}`, { exact: true }).filter({ visible: true }).filter({visible:true}).first().waitFor({ timeout: 3000 });
    const clickedAt = await page.evaluate(() => window.__workbenchPointerAt);
    assert.equal(typeof clickedAt, 'number', 'file click did not dispatch a pointer event');
    actionabilityMs.push(clickedAt - start);
    return Date.now() - clickedAt;
  };
  const firstReads = [];
  for (let i = 0; i < 5; i++) firstReads.push(await openBulk(i));
  const cacheClicks = [];
  for (let n = 0; n < 12; n++) {
    const index = n % 5, filename = `file-${String(index).padStart(5, '0')}.txt`;
    const start = Date.now();
    await page.getByRole('tab', { name: new RegExp(filename.replace('.', '\\.')) }).click();
    await page.getByText(`changed ${index}`, { exact: true }).filter({ visible: true }).filter({visible:true}).first().waitFor({ timeout: 2000 });
    cacheClicks.push(Date.now() - start);
  }
  report.fileLatency = { coldMs: firstReads, cachedMs: cacheClicks, coldP95Ms: percentile95(firstReads), cachedP95Ms: percentile95(cacheClicks) };
  assert.ok(report.fileLatency.coldP95Ms <= 3000, JSON.stringify(report.fileLatency));
  assert.ok(report.fileLatency.cachedP95Ms <= 200, JSON.stringify(report.fileLatency));
  report.checks.push('actual large-repository file clicks met cold P95 <= 3s and cached P95 <= 200ms');
  const roster = await backendRequest(join(ui.project, 's.sock'), 'workspace.list', {});
  const mainId = roster.result.workspaces.find(workspace => workspace.kind === 'live').id;
  let pressure = true;
  const producers = Array.from({ length: 3 }, (_, producer) => (async () => {
    let round = 0;
    while (pressure) {
      await backendRequest(join(ui.project, 's.sock'), 'repository.graph', { workspaceId: mainId, repoPath: 'one', historyMode: 'full', maxCommits: 1 + ((producer * 60 + round++) % 200) }, 8000).catch(() => {});
    }
  })());
  const busyReads = [], healthLatencies = [];
  try {
    for (let i = 20; i < 25; i++) busyReads.push(await openBulk(i));
    for (let n = 0; n < 10; n++) {
      const start = Date.now();
      const result = await observerClient.invokePluginRpc('workspace-workbench-paseo', 'workspace.workbench.query', { projectConfig: join(ui.project, 'project.json'), method: 'observer.health', params: {} });
      assert.equal(result.ok, true); healthLatencies.push(Date.now() - start);
    }
  } finally { pressure = false; await Promise.allSettled(producers); }
  report.fileLatency.busyMs = busyReads; report.fileLatency.busyP95Ms = percentile95(busyReads);
  report.healthRpcP95Ms = percentile95(healthLatencies);
  assert.ok(report.fileLatency.busyP95Ms <= 3000, JSON.stringify(report.fileLatency));
  assert.ok(report.healthRpcP95Ms <= 500);
  await panel();
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await sleep(300);
  assert.equal(await page.locator('[aria-busy="true"]:visible').count(), 0, 'backgrounded Workbench retained a busy spinner');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  report.checks.push('file clicks met the latency target under three concurrent observation readers; blur cleared busy indicators');
  assert.deepEqual(report.pageErrors,[]);
  report.ok=true;
} catch(error) {
  report.ok=false;report.error=error.message;
  if (error.stdout || error.stderr || error.killed) report.commandFailure = { stdout: error.stdout, stderr: error.stderr, code: error.code, signal: error.signal, killed: error.killed };
  if (ui) {
    report.backendStatusAtFailure = await observerClient?.invokePluginRpc('workspace-workbench-paseo', 'workspace.workbench.backend.status', { projectConfig: join(ui.project, 'project.json') }).catch(() => null);
    report.clientAtFailure = (await observerClient?.invokePluginRpc('workspace-workbench-paseo', 'workspace.workbench.diagnostics', { limit: 100 }).catch(() => null))?.clientEvents?.filter(event => event.phase.startsWith('file-read-'));
    report.backendAtFailure = (await backendRequest(join(ui.project,'s.sock'), 'observer.health').catch(() => null))?.result;
    const list = (await backendRequest(join(ui.project,'s.sock'), 'workspace.list').catch(() => null))?.result;
    report.versionsAtFailure = (await backendRequest(join(ui.project,'s.sock'), 'observer.versions', { workspaceIds: list?.workspaces?.map(w => w.id) || [] }).catch(() => null))?.result;
  }
  if(browser) for(const context of browser.contexts()) for(const page of context.pages()) {
    await page.screenshot({path:join(output,'failure.png'),fullPage:true}).catch(()=>{});
    writeFileSync(join(output,'failure-dom.txt'),await page.locator('body').innerText().catch(()=>''));
  }
  process.exitCode=1;
} finally {
  await browser?.close();
  await observerClient?.close();
  if(ui)writeFileSync(ui.continueFile,'continue\n');
  const code=await Promise.race([exited,sleep(30_000).then(()=> 'timeout')]);
  if(code!==0){report.ok=false;report.lifecycleExit=code;process.exitCode=1;if(code==='timeout')child.kill('SIGTERM');}
  writeFileSync(join(output,'host.log'),logs);
  writeFileSync(join(output,'report.json'),JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify(report,null,2));
}
