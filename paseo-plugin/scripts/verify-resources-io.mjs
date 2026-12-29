/** Reproducible actual-host Resources/I/O QA. Isolated home, registry and cache paths.
 * Browser fallback: caller verifies Browser/IAB availability before using this opt-in script. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createRequire } from 'node:module';
import {fileURLToPath} from 'node:url';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
const plugin = fileURLToPath(new URL('..',import.meta.url)).replace(/[\\/]$/,'');
const require = createRequire(plugin + '/package.json');
const { chromium } = require('playwright');
const { DaemonClient } = await import(require.resolve('@getpaseo/client/internal/daemon-client'));
const { default: WebSocket } = await import(require.resolve('ws'));
const { openIsolatedWorkbench } = await import(plugin + '/scripts/ui-project-selection.mjs');
const output = process.env.WORKBENCH_VERIFY_OUTPUT || mkdtempSync('/tmp/wb-resources-proof-');
mkdirSync(output, {recursive: true});
const report = { output, checks: [], measurements: {}, pageErrors: [], console: [], screenshots: [] };
let hostLog = '', host, hostExit, ui, browser, page, client;
try {
    host = spawn(process.execPath, [plugin + '/scripts/verify-live.mjs'], { env: { ...process.env, WORKBENCH_LIVE_UI: '1', WORKBENCH_LIVE_CACHE: '1', WORKBENCH_LIVE_USAGE:'1', WORKBENCH_VERIFY_OUTPUT: output }, stdio: ['ignore', 'pipe', 'pipe'] });
    hostExit = new Promise(r => host.once('exit', r));
    host.stderr.on('data', b => hostLog += b);
    ui = await new Promise((yes, no) => { const timer = setTimeout(() => no(Error('isolated host readiness timeout')), 120000); createInterface({ input: host.stdout }).on('line', line => { hostLog += line + '\n'; try {
        const value = JSON.parse(line);
        if (value.kind === 'ui-ready') {
            clearTimeout(timer);
            yes(value);
        }
    }
    catch { } }); void hostExit.then(code => { clearTimeout(timer); no(Error('isolated host exited ' + code)); }); });
    assert.match(ui.project, /^\/(?:private\/)?tmp\/wb-live-[^/]+\/a$/);
    const cacheFixture = join(ui.project, 'state', 'cache', 'shared');
    for (const name of ['go-build', 'go-mod'])
        mkdirSync(join(cacheFixture, name), { recursive: true });
    mkdirSync(join(cacheFixture, 'go-build', '00'));
    writeFileSync(join(cacheFixture, 'go-build', '00', '0'.repeat(64) + '-a'), 'isolated cache fixture');
    const pause = ms => new Promise(r => setTimeout(r, ms));
    let executablePath = chromium.executablePath();
    if (!existsSync(executablePath)) {
        const cache = join(homedir(), process.platform === 'darwin' ? 'Library/Caches/ms-playwright' : '.cache/ms-playwright');
        for (const n of readdirSync(cache).filter(n => n.startsWith('chromium_headless_shell-')).sort().reverse()) {
            const p = join(cache, n, process.platform === 'darwin' ? 'chrome-headless-shell-mac-arm64/chrome-headless-shell' : 'chrome-headless-shell-linux64/chrome-headless-shell');
            if (existsSync(p)) {
                executablePath = p;
                break;
            }
        }
    }
    browser = await chromium.launch({ headless: true, executablePath });
    page = await browser.newPage({ viewport: { width: 1568, height: 1003 }, colorScheme: 'dark' });
    const memoryClipboard = process.env.WORKBENCH_TEST_MEMORY_CLIPBOARD === '1';
    if (memoryClipboard) {
        await page.addInitScript(() => {
            let text = '';
            Object.defineProperty(navigator, 'clipboard', { value: {
                writeText: async value => { text = String(value); },
                readText: async () => text,
            } });
        });
    } else await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ui.url });
    client = new DaemonClient({ url: ui.url.replace('http:', 'ws:') + '/ws', clientId: 'resources-proof', clientType: 'mcp', reconnect: { enabled: false }, webSocketFactory: (url, options) => new WebSocket(url, options?.protocols, { headers: options?.headers }) });
    const rpc = async (name, input) => { const r = await client.invokePluginRpc('workspace-workbench-paseo', name, input); if (r.error)
        throw Error(r.error); return r; };
    const query = async (method, params = {}) => { const r = await rpc('workspace.workbench.query', { projectConfig: join(ui.project, 'project.json'), method, params: { ...params, proof: Date.now() } }); if (!r.ok)
        throw Error(JSON.stringify(r.error)); return r.result; };
    const snapshot = () => rpc('workspace.workbench.io-activity', { projectConfig: join(ui.project, 'project.json'), scope: 'project', minutes: 15, action: 'snapshot' });
    const shot = async (name) => { await page.screenshot({ path: join(output, name), fullPage: true }); report.screenshots.push(name); };
    page.on('pageerror', e => report.pageErrors.push(e.message));
    page.on('console', m => { if (m.type() === 'error')
        report.console.push(m.text()); });
    await client.connect();
    await openIsolatedWorkbench(page, ui.url, 'a');
    const panel = page.getByTestId('workbench-project-panel').filter({ visible: true }).last();
    await panel.getByRole('tab', { name: '资源', exact: true }).click();
    await page.getByTestId('workbench-cache-panel').waitFor();
    await pause(3000);
    await shot('01-space-desktop.png');
    const usage=page.getByTestId('workbench-usage-panel');
    const usageButton=name=>usage.getByRole('button',{name,exact:true});
    await panel.getByRole('tab',{name:'用量',exact:true}).evaluate(el=>el.addEventListener('click',()=>{window.usageStart=performance.now()},{once:true,capture:true}));
    await panel.getByRole('tab',{name:'用量',exact:true}).click();
    await usage.getByText('64%',{exact:true}).waitFor();
    report.measurements.usagePaintMs=await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>resolve(performance.now()-window.usageStart))));
    if(process.env.WORKBENCH_BENCH_USAGE==='1'){
      const samples=[];
      for(let i=0;i<20;i++){
        await panel.getByRole('tab',{name:'I/O 活动',exact:true}).click();
        await usage.waitFor({state:'detached'});
        const tab=panel.getByRole('tab',{name:'用量',exact:true});
        await tab.evaluate(el=>el.addEventListener('click',()=>{window.usageStart=performance.now()},{capture:true,once:true}));
        await tab.click();
        await usage.getByText('64%',{exact:true}).waitFor();
        samples.push(await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>resolve(performance.now()-window.usageStart)))));
      }
      report.measurements.usagePaintP95=samples.sort((a,b)=>a-b)[18];
    }
    await usage.getByText('本机',{exact:true}).waitFor();
    await usage.getByText('未归属',{exact:true}).waitFor();
    await usage.getByText('38.97M',{exact:true}).first().waitFor();
    const split = usage.getByTestId('usage-breakdown');
    await split.getByText('占比', { exact: true }).waitFor();
    assert.match(await split.innerText(), /96\.8%/);
    await split.getByText('输入', { exact: true }).waitFor();
    await split.getByText('输出', { exact: true }).waitFor();
    report.checks.push('desktop usage detail breaks down input, output and share against the filtered total');
    await shot('usage-host.png');
    await usageButton('Token 明细').click();
    await usage.getByText('Codex · 来源身份不匹配 1', { exact: true }).waitFor();
    await shot('usage-health.png');
    await page.keyboard.press('Escape');
    await usageButton('统计范围').click();
    await shot('usage-scopes.png');
    await usageButton('项目').click();
    await usage.getByText('37.72M',{exact:true}).first().waitFor();
    assert.equal(await usage.getByText('未归属',{exact:true}).count(),0);
    await usageButton('Token 明细').click();
    await usage.getByText('采集状态', { exact: true }).waitFor();
    assert.equal(await usage.getByText(/来源身份不匹配/).count(), 0);
    await page.keyboard.press('Escape');
    report.checks.push('collection issue summary is visible only in the affected scope');
    await usageButton('统计范围').click();
    await usageButton('工作区').click();
    await usage.getByText('按会话',{exact:true}).waitFor();
    await usageButton('统计范围').click();
    await usageButton('本机').click();
    await usage.getByText('按项目',{exact:true}).waitFor();
    report.checks.push('host includes two projects and standalone CLI, project and workspace scopes stay separate');
    await usageButton('明细分组').click();
    await usageButton('按模型').click();
    await usage.getByText('gpt-demo',{exact:true}).waitFor();
    await shot('usage-models.png');
    await usageButton('近 7 天 ⌄').click();
    await shot('usage-presets.png');
    await usageButton('自定义').click();
    await usage.getByLabel('开始时间',{exact:true}).waitFor();
    await shot('usage-range.png');
    const from=usage.getByLabel('开始时间',{exact:true});
    const valid=await from.inputValue();
    await from.fill(await usage.getByLabel('结束时间',{exact:true}).inputValue());
    await usageButton('应用').click();
    await usage.getByText(/结束时间须晚于开始时间/).waitFor();
    await from.fill(valid);
    await usageButton('应用').click();
    await usageButton('月度热力图').click();
    await usage.getByText(/当月选区/).waitFor();
    await shot('usage-calendar.png');
    await usageButton('查看全部额度').click();
    await usage.getByText('示例来源 · 示例账号',{exact:true}).waitFor();
    await shot('usage-quotas.png');
    await page.keyboard.press('Escape');
    await usageButton('本周剩余 64%').click();
    await usage.getByText('69%',{exact:true}).waitFor();
    await shot('usage-history.png');
    await page.keyboard.press('Escape');
    report.checks.push('usage SQLite fixture, model group, minute range, heatmap and quota history');

    await panel.getByRole('tab', { name: 'I/O 活动', exact: true }).click();
    await page.getByTestId('workbench-io-panel').waitFor();
    await pause(1500);
    await shot('02-io-desktop.png');
    await page.getByRole('button', { name: '频率类别', exact: true }).click();
    await page.getByRole('button', { name: 'Git 查询', exact: true }).click();
    assert.match(await page.getByRole('button', { name: '频率类别', exact: true }).innerText(), /Git 查询/);
    const before = await query('observer.health');
    await pause(5500);
    const records = await snapshot();
    await pause(2500);
    await page.evaluate(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')); });
    await pause(1000);
    await panel.getByTestId('workbench-refresh').click();
    await pause(1000);
    const recordsAfter = await snapshot(), after = await query('observer.health');
    report.measurements.ioGitCommands = after.git.commands - before.git.commands;
    assert.equal(report.measurements.ioGitCommands, 0);
    report.measurements.recordDelta = recordsAfter.groups.map(g => ({ ...g, delta: g.actual - (records.groups.find(b => b.kind === g.kind && b.operation === g.operation && b.source === g.source && b.trigger === g.trigger)?.actual || 0) })).filter(g => g.delta);
    assert.ok(!report.measurements.recordDelta.some(g => ['git'].includes(g.kind) || ['opendir', 'directory.read', 'lstat'].includes(g.operation)), JSON.stringify(report.measurements.recordDelta));
    report.checks.push('I/O open/focus/manual refresh executes zero Git and starts no directory enumeration; health probes are measured separately');
    await page.getByRole('button', { name: '记录设置', exact: true }).click();
    await page.getByRole('dialog', { name: '记录设置' }).waitFor();
    assert.equal(await page.getByRole('switch', { name: '详细采样', exact: true }).getAttribute('aria-checked'), 'false');
    await shot('04-settings-desktop.png');
    await page.getByRole('button', { name: '存储与导出', exact: true }).click();
    await page.getByRole('button', { name: '复制导出记录', exact: true }).click();
    // Await each asynchronous read. Polling a promise as a truthy predicate
    // races the export RPC and a second clipboard read can see different data.
    let exported;
    for (let attempt = 0; attempt < 100 && !exported; attempt++) {
        exported = await page.evaluate(async () => {
            try {
                const value = JSON.parse(await navigator.clipboard.readText());
                return value?.format === 'workbench-io-export' ? value : null;
            } catch { return null; }
        });
        if (!exported) await pause(100);
    }
    assert.ok(exported, 'export did not reach the clipboard');
    assert.equal(exported.format, 'workbench-io-export');
    assert.ok(exported.groups.length > 0);
    report.checks.push(memoryClipboard
        ? 'the real export RPC delivered retained JSON to a page-local test clipboard'
        : 'the real export RPC and clipboard contain the retained JSON document');
    await page.getByRole('button', { name: '保留时长', exact: true }).click();
    await page.getByRole('button', { name: '3 天', exact: true }).click();
    await page.getByRole('switch', { name: '详细采样', exact: true }).click();
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.getByRole('dialog', { name: '记录设置' }).waitFor({ state: 'hidden' });
    const saved=await snapshot();
    assert.equal(saved.settings.retentionDays, 3);assert.ok(saved.settings.detailUntil>Date.now());
    await page.getByRole('button', { name: '记录设置', exact: true }).click();
    await page.getByRole('switch', { name: '详细采样', exact: true }).click();
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.getByRole('dialog', { name: '记录设置' }).waitFor({ state: 'hidden' });
    assert.equal((await snapshot()).settings.detailUntil,0);
    report.checks.push('record settings save through the real plugin RPC and persist across the next read');
    await rpc('workspace.workbench.query', { projectConfig: join(ui.project, 'project.json'), method: 'observer.versions', io: { source: 'git', trigger: 'focus' }, params: { workspaceIds: ['main'], demand: true, forceDemand: true } });
    await pause(1000);
    await panel.getByTestId('workbench-refresh').click();
    await pause(500);
    await page.getByRole('button', { name: '查看明细', exact: true }).click();
    await page.getByTestId('io-source-summary').waitFor();
    assert.match(await page.getByTestId('io-source-summary').innerText(), /git status/);
    await page.getByRole('button', { name: '任务摘要与样例', exact: true }).click();
    report.checks.push('frequency category switches from recorded data only; source aggregates and task summaries stay available; detailed capture defaults off');
    await pause(200);
    const gitRecord = page.getByRole('dialog', { name: '调用详情' }).getByRole('button').filter({ hasText: 'git status' }).first();
    if (await gitRecord.count()) {
        await gitRecord.click();
        await shot('04-call-desktop.png');
    }
    await shot('04-details-desktop.png');
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 430, height: 1000 });
    await pause(400);
    await shot('05-io-mobile.png');
    await panel.getByRole('tab',{name:'用量',exact:true}).click();
    await usageButton('按小时').click();
    await usage.getByText('64%',{exact:true}).waitFor();
    await split.getByText('占比', { exact: true }).waitFor();
    assert.equal(await split.getByText('输入', { exact: true }).count(), 0);
    assert.ok(await split.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    report.checks.push('compact usage detail preserves the total and share without horizontal scroll');
    await shot('usage-phone.png');
    await usageButton('筛选模型').click();
    await usage.getByLabel('搜索模型').fill('demo');
    await usage.getByRole('button',{name:/^gpt-demo/}).click();
    await usageButton('模型 · gpt-demo ×').waitFor();
    await usage.getByText('18.49M',{exact:true}).first().waitFor();
    assert.equal(await usage.getByTestId('usage-total').innerText(),'18.49M');
    await shot('usage-phone-model.png');
    assert.ok(await usage.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await usageButton('明细分组').click();
    await usageButton('按会话').click();
    await usage.getByText('按会话',{exact:true}).waitFor();
    await usageButton('Token 明细').click();
    await usage.getByText('18,488,000',{exact:true}).waitFor();
    await shot('usage-phone-details.png');
    await page.keyboard.press('Escape');
    await panel.getByRole('tab',{name:'I/O 活动',exact:true}).click();
    await page.getByTestId('workbench-io-panel').waitFor();
    await page.getByRole('button', { name: '记录设置', exact: true }).click();
    await shot('05-settings-mobile.png');
    await page.getByRole('button', { name: '取消', exact: true }).last().click();
    await panel.getByRole('tab', { name: '空间', exact: true }).click();
    await pause(1000);
    await shot('05-space-mobile.png');
    await page.setViewportSize({ width: 1568, height: 1003 });
    await pause(300);
    await page.getByRole('button', { name: /^查看全部/ }).click();
    const search = page.getByRole('textbox', { name: '搜索工作区' });
    await search.fill('sample');
    await shot('03-workspaces-search.png');
    await search.press('Escape');
    assert.equal(await search.inputValue(), '');
    await page.keyboard.press('Escape');
    await page.getByTestId('resource-row-project').click();
    await page.getByRole('dialog').getByRole('button').filter({ hasText: /编译缓存/ }).first().click();
    const clean = page.getByRole('dialog').getByRole('button').filter({ hasText: /清理/ }).first();
    if (await clean.count() && await clean.isEnabled()) {
        await clean.click();
        await page.getByRole('dialog', { name: '清理预览' }).waitFor();
        await shot('03-cleanup-desktop.png');
        await page.setViewportSize({ width: 430, height: 1000 });
        await pause(250);
        await shot('03-cleanup-mobile.png');
        await page.setViewportSize({ width: 1568, height: 1003 });
        await pause(250);
        const config = join(ui.project, 'project.json');
        const preview = await query('cache.list');
        assert.ok(preview.resources.filter(r => r.scope === 'project').every(r => r.paths.every(p => p.includes('wb-live-'))));
        await page.getByTestId('cache-confirm-cleanup').click();
        await page.getByRole('dialog', { name: '清理预览' }).waitFor({ state: 'hidden' });
        let receipt;
        for (let i = 0; i < 100; i++) {
            receipt = await query('cache.task');
            if (!['queued', 'running'].includes(receipt.state))
                break;
            await pause(100);
        }
        assert.equal(receipt.kind, 'cleanup');
        assert.equal(receipt.state, 'complete', receipt.error);
        report.cleanupReceipt = receipt;
        report.checks.push('native cache cleanup preview, confirmation and completed durable receipt operate only on isolated fixture paths');
    }
    else
        throw Error('isolated project build cache must support native cleanup');
    report.dom = { url: page.url(), title: await page.title(), text: (await panel.innerText()).slice(0, 1500), overflow: await page.evaluate(() => document.documentElement.scrollWidth > innerWidth) };
    assert.equal(report.dom.overflow, false);
    assert.equal(await page.locator('vite-error-overlay,#webpack-dev-server-client-overlay').count(), 0);
    assert.deepEqual(report.pageErrors, []);
    report.ok = true;
}
catch (error) {
    report.ok = false;
    report.error = error.stack;
    if (page) {
        await page.screenshot({ path: join(output, 'failure.png'), fullPage: true }).catch(() => { });
        report.screenshots.push('failure.png');
    }
    process.exitCode = 1;
}
finally {
    await client?.close();
    await browser?.close();
    if (ui)
        writeFileSync(ui.continueFile, 'done');
    let timer;
    report.hostExit = await Promise.race([hostExit || Promise.resolve('not-started'), new Promise(r => { timer = setTimeout(() => r('timeout'), 60000); })]);
    clearTimeout(timer);
    if (report.hostExit !== 0) {
        report.ok = false;
        process.exitCode = 1;
        if (report.hostExit === 'timeout')
            host?.kill('SIGTERM');
    }
    writeFileSync(join(output, 'host.log'), hostLog);
    writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
}
