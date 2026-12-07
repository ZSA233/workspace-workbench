/** Topic connection recovery through an actual isolated host, with read-RPC fault injection. */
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
import { forwardWithRpcFaults } from './ui-rpc-fault-proxy.mjs';

const plugin = resolve(import.meta.dirname, '..');
const output = resolve(process.env.WORKBENCH_VERIFY_OUTPUT || join(plugin, '../.local/topic-refresh-ui'));
mkdirSync(output, { recursive: true });
const fixture = await startArchiveFixture();
const host = spawn(process.execPath, [join(plugin, 'scripts/verify-live.mjs')], {
  env: { ...process.env, WORKBENCH_LIVE_UI: '1', WORKBENCH_LIVE_TOPICS: '1', WORKBENCH_VERIFY_OUTPUT: output },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '', ui, browser, client, page;
const exited = new Promise(resolveExit => host.once('exit', resolveExit));
host.stderr.on('data', data => { logs += data; });
const ready = new Promise((yes, no) => {
  const timer = setTimeout(() => no(Error('isolated host readiness timeout')), 120000);
  createInterface({ input: host.stdout }).on('line', line => {
    logs += line + '\n';
    try { const value = JSON.parse(line); if (value.kind === 'ui-ready') { clearTimeout(timer); yes(value); } } catch {}
  });
  void exited.then(code => { clearTimeout(timer); no(Error('isolated host exited ' + code)); });
});
const report = { kind: 'actual-isolated-paseo-topic-refresh', checks: [], pageErrors: [], screenshots: [], injectedReads: 0, invalidScopedReads: 0 };
const check = text => { report.checks.push(text); console.log(JSON.stringify({ check: text })); };
function executable() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
  if (existsSync(chromium.executablePath())) return chromium.executablePath();
  const cache = join(homedir(), process.platform === 'darwin' ? 'Library/Caches/ms-playwright' : '.cache/ms-playwright');
  for (const name of readdirSync(cache).filter(name => name.startsWith('chromium_headless_shell-')).sort().reverse()) {
    const file = join(cache, name, process.platform === 'darwin' ? 'chrome-headless-shell-mac-arm64/chrome-headless-shell' : 'chrome-headless-shell-linux64/chrome-headless-shell');
    if (existsSync(file)) return file;
  }
  throw Error('No installed Playwright executable');
}
try {
  ui = await ready;
  client = new DaemonClient({ url: ui.url.replace('http:', 'ws:') + '/ws', clientId: 'topic-refresh-verification', clientType: 'mcp', reconnect: { enabled: false }, webSocketFactory: (url, options) => new WebSocket(url, options?.protocols, { headers: options?.headers }) });
  await client.connect();
  const projectConfig = join(ui.project, 'project.json'), base = { projectConfig, extensionId: 'project-communications' };
  const rpc = (method, input) => client.invokePluginRpc('workspace-workbench-paseo', method, { ...base, ...input });
  const watchedGroups = [{ sourceId: 'dingtalk:fixture', channelId: 'feedback' }];
  await rpc('workspace.workbench.communications-connection', { action: 'configure', revision: 1, connection: { endpoint: fixture.url, projectId: 'fixture-unused', libraryId: 'default', watchedGroups }, token: fixture.token });
  await rpc('workspace.workbench.extensions', { action: 'enable' });
  browser = await chromium.launch({ headless: true, executablePath: executable() });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' });
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => report.pageErrors.push(error.message));
  let connectionAvailable = false, extensionAvailable = true, preferencesAvailable = true;
  await page.routeWebSocket(/\/ws(?:\?|$)/, socket => {
    const server = socket.connectToServer();
    const inject = forwardWithRpcFaults(socket, server);
    socket.onMessage(message => {
      const envelope = JSON.parse(String(message)), value = envelope.type === 'session' ? envelope.message : envelope;
      const request = value.type === 'plugin.rpc.invoke.request' && value.input?.projectConfig === projectConfig;
      if (request && value.method.startsWith('workspace.workbench.archive-topics') && !(value.input.connectionRevision > 0)) report.invalidScopedReads++;
      const unavailable = request && (!connectionAvailable && value.method === 'workspace.workbench.communications-connection' && value.input.action === 'read'
        || !extensionAvailable && value.method === 'workspace.workbench.extensions' && value.input.action === 'status'
        || !preferencesAvailable && value.method === 'workspace.workbench.archive-topics' && value.input.request?.action === 'preferences' && !value.input.request.value);
      if (unavailable) {
        report.injectedReads++;
        const response = { type: 'rpc_error', payload: { requestId: value.requestId, requestType: value.type, code: 'handler_error', error: 'WebSocket not open (readyState=3)' } };
        inject(JSON.stringify(envelope.type === 'session' ? { ...envelope, message: response } : response));
      } else server.send(message);
    });
  });
  await openIsolatedWorkbench(page, ui.url, 'a');
  await page.getByText('话题', { exact: true }).filter({ visible: true }).first().click();
  const panel = page.getByTestId('workbench-topics-panel');
  await panel.getByTestId('topics-status').getByText(/WebSocket|Paseo.*连接|与 Paseo|连接暂不可用/).waitFor();
  assert.ok(report.injectedReads > 0);
  assert.equal(fixture.state.requests.some(request => /\/topics(?:[/?]|$)/.test(request.url)), false);
  connectionAvailable = true;
  await page.getByTestId('topics-refresh').click();
  await page.getByTestId('topic-row-topic-1').waitFor();
  check('manual refresh recovers an initial connection read failure without reopening the panel');
  await page.getByTestId('topic-select-topic-1').click();
  const basket = page.getByTestId('topics-basket-items');
  await page.getByTestId('topic-basket-topic-1').waitFor();
  const selected = await basket.innerText();
  connectionAvailable = false;
  await page.getByTestId('topics-refresh').click();
  await panel.getByTestId('topics-status').getByText(/WebSocket|Paseo.*连接|与 Paseo|连接暂不可用/).waitFor();
  assert.equal(await basket.innerText(), selected);
  fixture.state.topics[0].revision++;
  fixture.state.topics[0].inputRevision++;
  fixture.state.topics[0].messages.push({ ...fixture.state.topics[0].messages[0], id: 'late-original', text: 'This later original must remain unselected.' });
  connectionAvailable = true;
  await page.getByTestId('topics-refresh').click();
  await panel.getByTestId('topics-status').getByText(/WebSocket|Paseo.*连接|与 Paseo|连接暂不可用/).waitFor({ state: 'hidden' });
  assert.equal(await basket.innerText(), selected);
  assert.equal((await basket.innerText()).includes('This later original'), false);
  check('refresh after transport recovery keeps frozen selected material and does not select later messages');
  extensionAvailable = false;
  await page.getByTestId('topics-refresh').click();
  await panel.getByTestId('topics-status').getByText(/WebSocket|Paseo.*连接|与 Paseo|连接暂不可用/).waitFor();
  extensionAvailable = true;
  await page.getByTestId('topics-refresh').click();
  await panel.getByTestId('topics-status').getByText(/WebSocket|Paseo.*连接|与 Paseo|连接暂不可用/).waitFor({ state: 'hidden' });
  check('manual refresh also rechecks failed extension status');
  preferencesAvailable = false;
  await page.getByTestId('topics-refresh').click();
  await panel.getByTestId('topics-status').getByText(/WebSocket|Paseo.*连接|与 Paseo|连接暂不可用/).waitFor();
  preferencesAvailable = true;
  await page.getByTestId('topics-refresh').click();
  await panel.getByTestId('topics-status').getByText(/WebSocket|Paseo.*连接|与 Paseo|连接暂不可用/).waitFor({ state: 'hidden' });
  assert.equal(await basket.innerText(), selected);
  assert.equal(report.invalidScopedReads, 0);
  check('failed preference reads recover without invalid connection revisions or replaying preference writes');
  const saved = await rpc('workspace.workbench.communications-connection', { action: 'read' });
  assert.equal(saved.revision, 2); assert.deepEqual(saved.connection.watchedGroups, watchedGroups);
  assert.equal(fixture.state.requests.filter(request => !['GET', 'HEAD'].includes(request.method)).length, 0);
  assert.equal(report.pageErrors.length, 0, JSON.stringify(report.pageErrors));
  check('connection identity, followed groups and remote business state are unchanged');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    const path = join(output, 'topic-refresh-' + width + '.png');
    await page.screenshot({ path }); report.screenshots.push(path);
  }
  report.ok = true;
} catch (error) {
  report.ok = false; report.error = error.stack || String(error); process.exitCode = 1;
  if (page) {
    report.lastStatus = await page.getByTestId('topics-status').innerText({ timeout: 1000 }).catch(() => 'missing');
    report.lastPanel = await page.getByTestId('workbench-topics-panel').innerText({ timeout: 1000 }).catch(() => 'missing');
    await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
  }
}
finally {
  await browser?.close(); await client?.close();
  if (ui) writeFileSync(ui.continueFile, 'continue'); else host.kill('SIGTERM');
  report.isolatedHostExitCode = await exited; await fixture.close();
  if (report.isolatedHostExitCode !== 0) { report.ok = false; process.exitCode = 1; }
  writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));
  writeFileSync(join(output, 'host.log'), logs);
  console.log(JSON.stringify(report));
}
