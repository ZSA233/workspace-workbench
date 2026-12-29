/** Actual isolated Paseo + local Codex protocol fixture (no model).
 * Browser plugin not available; use the repository's Playwright installation. */
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { DaemonClient } from '@getpaseo/client/internal/daemon-client';
import WebSocket from 'ws';
import { openIsolatedWorkbench } from './ui-project-selection.mjs';
const plugin = resolve(import.meta.dirname, '..'), out = resolve(process.env.WORKBENCH_VERIFY_OUTPUT || '/tmp/wb-integration-delivery/ui'); mkdirSync(out, { recursive: true });
const report = { kind: 'actual-isolated-paseo-workspace-integration', browserAvailability: 'Browser plugin not available; repository Playwright', checks: [], screenshots: [], pageErrors: [], console: [] };
const check = text => { report.checks.push(text); console.log(JSON.stringify({ check: text })); };
const git = (path, ...args) => execFileSync('git', ['-C', path, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const wait = async (fn, ms = 30000) => { const until = Date.now() + ms; while (Date.now() < until) { const value = await fn(); if (value) return value; await new Promise(r => setTimeout(r, 100)); } throw Error('verification timeout'); };
let host, exited, ui, browser, client, page, logs = '';
try {
  host = spawn(process.execPath, [join(plugin, 'scripts/verify-live.mjs')], { env: { ...process.env, WORKBENCH_LIVE_UI: '1', WORKBENCH_LIVE_INTEGRATION: '1', WORKBENCH_EXPERIMENTAL_INTEGRATION: '1', WORKBENCH_VERIFY_OUTPUT: out }, stdio: ['ignore', 'pipe', 'pipe'] });
  exited = new Promise(r => host.once('exit', r)); host.stderr.on('data', chunk => { logs += chunk; });
  ui = await new Promise((resolveReady, reject) => {
    const timer = setTimeout(() => reject(Error('isolated host readiness timeout')), 180000);
    createInterface({ input: host.stdout }).on('line', line => { logs += line + '\n'; try { const v = JSON.parse(line); if (v.kind === 'ui-ready') { clearTimeout(timer); resolveReady(v); } } catch {} });
    void exited.then(code => { clearTimeout(timer); reject(Error('isolated host exited ' + code)); });
  });
  writeFileSync(join(out, 'connection.json'), JSON.stringify(ui)); assert.match(ui.project, /^\/(?:private\/)?tmp\/wb-live-[^/]+\/a$/);
  const config = join(ui.project, 'project.json'), root = dirname(ui.project), pluginId = 'workspace-workbench-paseo';
  client = new DaemonClient({ url: `ws://${new URL(ui.url).host}/ws`, clientId: 'integration-ui-verification', clientType: 'mcp', reconnect: { enabled: false }, webSocketFactory: (url, options) => new WebSocket(url, options?.protocols, { headers: options?.headers }) }); await client.connect();
  const rpc = input => client.invokePluginRpc(pluginId, 'workspace.workbench.integration', { projectConfig: config, ...input });
  const query = async (method, params) => { const response = await client.invokePluginRpc(pluginId, 'workspace.workbench.query', { projectConfig: config, method, params }); assert.ok(response.ok, JSON.stringify(response)); return response.result; };
  assert.equal((await rpc({ action: 'capabilities' })).result.enabled, true);
  const makeAgent = async title => {
    const snapshot = await client.createAgent({ config: { provider: 'codex', model: 'recovery-fixture', cwd: ui.project, modeId: 'auto', featureValues: { plan_mode: false } }, title, initialPrompt: 'Integration source history: keep the original session and settings.' });
    return wait(async () => { const agent = (await client.fetchAgent({ agentId: snapshot.id })).agent; return agent?.runtimeInfo?.sessionId && !['running', 'initializing', 'pending'].includes(agent.status) ? agent : null; });
  };
  const current = await makeAgent('Integration acceptance'), sourceAgent = await makeAgent('Source session retained');
  const token = async id => {
    const path = join(ui.project, 'state', 'orchestration', createHash('sha256').update(JSON.stringify('session:' + id)).digest('hex') + '.json');
    return wait(() => existsSync(path) && JSON.parse(readFileSync(path, 'utf8')).token);
  };
  const currentToken = await token(current.id), sourceToken = await token(sourceAgent.id);
  const create = async (name, sessionToken) => { const result = await client.invokePluginRpc(pluginId, 'workspace.workbench.workspace-create', { projectConfig: config, token: sessionToken, name, repositories: ['one'], purpose: 'development', requestId: name }); assert.ok(result.ok, JSON.stringify(result)); return result.result; };
  const a = await create('integration-target', currentToken), b = await create('integration-source', sourceToken), ap = a.repositories[0].worktreePath, bp = b.repositories[0].worktreePath;
  writeFileSync(join(ap, 'README'), 'Target behavior\n'); git(ap, 'commit', '-qam', 'Target behavior');
  writeFileSync(join(bp, 'README'), 'Source behavior\n'); git(bp, 'commit', '-qam', 'Source behavior');
  const original = git(ap, 'rev-parse', 'HEAD'), metadata = readFileSync(join(ui.project, 'workspaces', 'records', a.id + '.json'), 'utf8');
  await client.archiveAgent(sourceAgent.id);
  const gateway = JSON.parse(readFileSync(join(root, 'paseo', 'workspace-workbench', 'gateway.json'), 'utf8'));
  const mcp = async (method, params) => { const response = await fetch(`http://127.0.0.1:${gateway.port}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', 'X-Workbench-Gateway-Key': gateway.key, 'X-Workbench-Project': config, Authorization: 'Bearer ' + currentToken }, body: JSON.stringify({ jsonrpc: '2.0', id: Math.random().toString(), method, params }), signal: AbortSignal.timeout(20000) }); const json = await response.json(); assert.equal(json.error, undefined, JSON.stringify(json)); return json.result; };
  assert.ok((await mcp('tools/list')).tools.some(t => t.name === 'workbench_workspace_integrate')); check('actual opt-in plugin and HTTP MCP expose the experiment in an isolated home and project registry');
  let executablePath = chromium.executablePath(); if (!existsSync(executablePath)) { const cache = join(homedir(), process.platform === 'darwin' ? 'Library/Caches/ms-playwright' : '.cache/ms-playwright'), name = readdirSync(cache).filter(n => n.startsWith('chromium_headless_shell-')).sort().at(-1); executablePath = join(cache, name, process.platform === 'darwin' ? 'chrome-headless-shell-mac-arm64/chrome-headless-shell' : 'chrome-headless-shell-linux64/chrome-headless-shell'); }
  browser = await chromium.launch({ headless: true, executablePath }); report.browser = browser.version();
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: 'dark' }); page = await context.newPage();
  page.on('pageerror', error => report.pageErrors.push(error.message)); page.on('console', entry => { if (['error', 'warning'].includes(entry.type())) report.console.push(entry.text()); });
  await openIsolatedWorkbench(page, ui.url, 'a'); const url = new URL(page.url()); url.pathname = url.pathname.split('/plugin/')[0] + '/workspace/' + current.workspaceId; report.url = url.href; await page.goto(url.href);
  await page.getByText('Integration acceptance', { exact: true }).first().waitFor({ timeout: 30000 }); await page.getByRole('button', { name: 'Open Workspace Workbench', exact: true }).click();
  const panel = page.getByTestId('workbench-project-panel').filter({ visible: true }).last();
  const selector = panel.getByTestId('workbench-workspace-selector-toggle'); if (!(await selector.innerText()).includes('integration-target')) { await selector.click(); await panel.getByTestId('workspace-option-' + a.id).getByRole('button').first().click(); }
  assert.equal(await panel.getByText('⚠ 开发分支包含测试范围的额外提交 · 查看依据', { exact: true }).count(), 0);
  const open = async () => { await panel.getByRole('button', { name: /^(Open Workbench layout menu|打开 Workbench 布局菜单)$/ }).click(); await page.getByRole('button', { name: /^(合并与来源记录（实验）|Integration and sources \(experimental\))$/ }).filter({ visible: true }).click(); await page.getByTestId('workspace-integration').waitFor(); };
  await open(); const dialog = page.getByTestId('workspace-integration'); await dialog.getByRole('checkbox', { name: '合并来源：integration-source', exact: true }).click(); await dialog.getByTestId('integration-start').click(); await dialog.getByText('冲突待处理', { exact: true }).first().waitFor({ timeout: 30000 });
  assert.equal(git(ap, 'rev-parse', 'HEAD'), original); assert.equal(git(ap, 'status', '--porcelain'), '');
  await dialog.screenshot({ path: join(out, 'desktop-conflict.png') }); report.screenshots.push('desktop-conflict.png'); check('actual UI starts a staged conflict while the target branch and worktree remain unchanged');
  await dialog.getByRole('button', { name: 'README', exact: true }).click(); await dialog.getByTestId('integration-conflict-content').fill('Target and source behavior preserved\n'); await dialog.getByTestId('integration-save-file').click(); await dialog.getByTestId('integration-continue').click(); await dialog.getByText('待核验并应用', { exact: true }).waitFor({ timeout: 30000 });
  assert.equal(git(ap, 'rev-parse', 'HEAD'), original); await dialog.getByTestId('integration-apply').click(); await dialog.getByText('已完成', { exact: true }).first().waitFor({ timeout: 30000 });
  assert.equal(readFileSync(join(ap, 'README'), 'utf8'), 'Target and source behavior preserved\n'); assert.equal(readFileSync(join(ui.project, 'workspaces', 'records', a.id + '.json'), 'utf8'), metadata); check('conflict editor saves with a file revision, Continue prepares a merge, Apply updates the target without rewriting Workspace metadata');
  await dialog.getByRole('button', { name: '查看历史', exact: true }).click(); await dialog.getByText('Integration source history: keep the original session and settings.', { exact: true }).waitFor({ timeout: 15000 }); check('actual host reads an archived source session through the recorded relationship without resuming it');
  await dialog.screenshot({ path: join(out, 'desktop-completed-history.png') }); report.screenshots.push('desktop-completed-history.png');
  await page.setViewportSize({ width: 390, height: 844 }); await dialog.waitFor(); assert.ok(await dialog.getByRole('button', { name: '关闭', exact: true }).first().isVisible()); await page.screenshot({ path: join(out, 'mobile-history.png') }); report.screenshots.push('mobile-history.png'); check('390px browser viewport keeps history and dialog controls accessible (browser simulation, no physical-device claim)');
  await dialog.getByRole('button', { name: '关闭', exact: true }).first().click(); await page.setViewportSize({ width: 1440, height: 1000 }); await open(); await dialog.getByText('已完成', { exact: true }).first().waitFor(); await dialog.getByTestId('integration-cleanup').click(); await wait(async () => { const value = await rpc({ action: 'list', hostWorkspaceId: current.workspaceId, workspaceId: a.id }); return value.result.operations[0].repositories.every(r => r.cleaned); }); check('closing/reopening restores the durable record; explicit cleanup removes only clean owned staging worktrees');
  const list = await rpc({ action: 'list', hostWorkspaceId: current.workspaceId, workspaceId: a.id }), operationId = list.result.operations[0].operationId;
  const read = await mcp('tools/call', { name: 'workbench_workspace_integrate', arguments: { action: 'history', operationId, sourceAgentId: sourceAgent.id } }); const value = JSON.parse(read.content[0].text); assert.equal(value.ok, true, JSON.stringify(value)); assert.equal(value.result.archived, true); check('the same recorded source history is readable through the actual session-owned HTTP MCP entry');
  const after = (await client.fetchAgent({ agentId: current.id })).agent; assert.equal(after.runtimeInfo.sessionId, current.runtimeInfo.sessionId); assert.equal(after.currentModeId, current.currentModeId); assert.deepEqual(after.features, current.features); assert.ok((await client.fetchAgent({ agentId: sourceAgent.id })).agent.archivedAt); check('current native thread, host mode and features are unchanged; the source session stays archived');
  await dialog.getByRole('button', { name: '关闭', exact: true }).first().click();
  const extra = await create('integration-manual-source', currentToken), ep = extra.repositories[0].worktreePath;
  writeFileSync(join(ep, 'manual-source.txt'), 'A normal development integration\n'); git(ep, 'add', 'manual-source.txt'); git(ep, 'commit', '-qm', 'normal development source');
  git(extra.repositories[0].sourcePath, 'update-ref', 'refs/remotes/origin/main', a.repositories[0].baseSha);
  git(extra.repositories[0].sourcePath, 'update-ref', 'refs/remotes/origin/test', git(ep, 'rev-parse', 'HEAD'));
  git(ap, 'merge', '--no-ff', '-qm', 'Combine normal development work', extra.repositories[0].branch);
  await wait(async () => (await query('workspace.detail', { workspaceId: a.id })).workspace.advisories?.some(a => a.code === 'test_changes_in_development'));
  await panel.getByRole('tab', { name: 'Git', exact: true }).click();
  assert.equal(await panel.getByText('⚠ 开发分支包含测试范围的额外提交 · 查看依据', { exact: true }).count(), 0);
  await panel.screenshot({ path: join(out, 'git-without-warning.png') }); report.screenshots.push('git-without-warning.png');
  check('ordinary manual Git integration still works; even with the old heuristic advisory present, the disruptive Git-page banner is absent');
  assert.deepEqual(report.pageErrors, []); report.ok = true;
} catch (error) { report.ok = false; report.error = error.stack || error.message; if (page) { await page.screenshot({ path: join(out, 'failure.png') }).catch(() => {}); writeFileSync(join(out, 'failure-dom.txt'), await page.locator('body').innerText().catch(() => '')); } process.exitCode = 1; }
finally {
  await browser?.close().catch(() => {}); await client?.close().catch(() => {});
  if (ui) { writeFileSync(ui.continueFile, 'continue'); const code = await Promise.race([exited, new Promise(r => setTimeout(() => r('timeout'), 45000))]); if (code !== 0) { report.ok = false; report.hostExit = code; process.exitCode = 1; } }
  else if (host) host.kill('SIGTERM');
  writeFileSync(join(out, 'host-run.log'), logs); writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report, null, 2));
}
