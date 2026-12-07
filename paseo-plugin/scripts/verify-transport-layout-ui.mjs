/** Actual isolated host: transient read errors must never become list rows. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, expect } from 'playwright/test';
import { DaemonClient } from '@getpaseo/client/internal/daemon-client';
import WebSocket from 'ws';
import { startArchiveFixture } from '../tests/helpers/archive-service.ts';
import { openIsolatedWorkbench } from './ui-project-selection.mjs';
import { forwardWithRpcFaults } from './ui-rpc-fault-proxy.mjs';

const plugin = resolve(import.meta.dirname, '..');
const output = resolve(process.env.WORKBENCH_VERIFY_OUTPUT || mkdtempSync(join(tmpdir(), 'workbench-transport-layout-')));
mkdirSync(output, { recursive: true });
const fixture = await startArchiveFixture();
const original = fixture.state.topics[0].messages[0];
const newest = Math.max(...fixture.state.topics.flatMap(topic => topic.messages.map(message => message.createdAt))) + 60000;
for (let i = 0; i < 2; i++) fixture.state.chatMessages.push({ ...structuredClone(original), id: 'layout-message-' + i,
  version: 'layout-version-' + i, createdAt: newest - i * 1000,
  text: Array.from({ length: 15 }, (_, line) => '缓存聊天 ' + i + ' / ' + line + '：连接中断时保持原文、滚动位置和已选材料。').join('\n'),
  assets: i ? [] : original.assets });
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
const report = { kind: 'actual-isolated-paseo-quiet-topic-recovery', browser: 'Playwright; Browser plugin not available', checks: [], measurements: [], pageErrors: [], screenshots: [], injectedReads: 0, transportCloses: 0, browserConnections: 0 };
const check = text => { report.checks.push(text); console.log(JSON.stringify({ check: text })); };
const faults = new Set(), once = new Set();
let heldGroupRead;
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
async function measure(list, anchor) {
  return { list: await list.boundingBox(), anchor: await anchor.boundingBox(),
    basket: await page.getByTestId('topics-basket').boundingBox(), status: await page.getByTestId('topics-status').boundingBox(),
    scroll: await list.evaluate(node => ({ top: node.scrollTop, height: node.scrollHeight })),
    selected: await page.getByTestId('topics-basket-items').innerText() };
}
function unchanged(before, after) {
  for (const part of ['list', 'anchor', 'basket', 'status']) {
    assert.ok(before[part] && after[part], part + ' must remain visible');
    for (const key of ['x', 'y', 'width', 'height'])
      assert.ok(Math.abs(before[part][key] - after[part][key]) <= .75, part + '.' + key + ': ' + before[part][key] + ' -> ' + after[part][key]);
  }
  assert.ok(Math.abs(before.scroll.top - after.scroll.top) <= .75, 'scroll position changed');
  assert.ok(Math.abs(before.scroll.height - after.scroll.height) <= .75, 'list gained or lost content');
  assert.equal(after.selected, before.selected, 'selected material changed');
}
try {
  ui = await ready;
  client = new DaemonClient({ url: ui.url.replace('http:', 'ws:') + '/ws', clientId: 'transport-layout-verification', clientType: 'mcp', reconnect: { enabled: false }, webSocketFactory: (url, options) => new WebSocket(url, options?.protocols, { headers: options?.headers }) });
  await client.connect();
  const base = { projectConfig: join(ui.project, 'project.json'), extensionId: 'project-communications' };
  const rpc = (method, input) => client.invokePluginRpc('workspace-workbench-paseo', method, { ...base, ...input });
  const watchedGroups = [{ sourceId: 'dingtalk:fixture', channelId: 'feedback' }];
  await rpc('workspace.workbench.communications-connection', { action: 'configure', revision: 1, connection: { endpoint: fixture.url, projectId: 'fixture-unused', libraryId: 'default', watchedGroups }, token: fixture.token });
  await rpc('workspace.workbench.extensions', { action: 'enable' });
  const request = request => rpc('workspace.workbench.archive-topics', { connectionRevision: 2, request });
  const sources = await request({ action: 'requirements.sources' });
  await request({ action: 'requirements.bind', source: sources.items[0], revision: sources.revision });
  browser = await chromium.launch({ headless: true, executablePath: executable() });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN', colorScheme: 'dark' });
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => report.pageErrors.push(error.message));
  await page.routeWebSocket(/\/ws(?:\?|$)/, socket => {
    report.browserConnections++;
    const server = socket.connectToServer();
    const inject = forwardWithRpcFaults(socket, server);
    socket.onMessage(message => {
      let envelope, value;
      try { envelope = JSON.parse(String(message)); value = envelope.type === 'session' ? envelope.message : envelope; } catch { server.send(message); return; }
      const action = value.input?.request?.action;
      const scoped = value.type === 'plugin.rpc.invoke.request' && value.input?.projectConfig === base.projectConfig && value.method === 'workspace.workbench.archive-topics';
      const fail = () => {
        report.injectedReads++;
        const response = { type: 'rpc_error', payload: { requestId: value.requestId, requestType: value.type, code: 'handler_error', error: 'Transport closed' } };
        inject(JSON.stringify(envelope.type === 'session' ? { ...envelope, message: response } : response));
      };
      if (scoped && action === 'group.messages' && faults.delete('close-once')) {
        report.transportCloses++;
        socket.close({ code: 1012, reason: 'isolated transient transport close' });
        return;
      }
      if (scoped && action === 'group.messages' && faults.has('defer-group')) { heldGroupRead = fail; return; }
      if (scoped && (faults.has(action) || once.delete(action))) fail(); else server.send(message);
    });
  });
  await openIsolatedWorkbench(page, ui.url, 'a');
  await page.getByText('话题', { exact: true }).filter({ visible: true }).first().click();
  await page.getByTestId('topics-source-group').click();
  await page.getByTestId('topic-message-layout-message-0').waitFor();
  await page.getByTestId('topic-message-layout-message-0').click();
  await page.getByTestId('topics-basket-items').waitFor();
  await page.setViewportSize({ width: 390, height: 950 });
  await expect(page.getByTestId('group-chat-refresh')).toBeEnabled();
  const firstList = page.getByTestId('group-chat-messages'), firstRecord = page.getByTestId('topic-message-layout-message-0');
  const initial = await measure(firstList, firstRecord);
  await page.evaluate(() => {
    window.quietTopicMonitor = { statuses: [], dialogs: 0 };
    window.quietTopicObserver = new MutationObserver(() => {
      const status = document.querySelector('[data-testid="topics-status"]')?.textContent || '';
      if (status && window.quietTopicMonitor.statuses.at(-1) !== status) window.quietTopicMonitor.statuses.push(status);
      if (document.querySelector('[data-testid="topics-status-dialog"]')) window.quietTopicMonitor.dialogs++;
    });
    window.quietTopicObserver.observe(document.querySelector('[data-testid="workbench-topics-panel"]'), { subtree: true, childList: true, characterData: true });
  });
  faults.add('group.messages');
  const briefOutage = setTimeout(() => faults.delete('group.messages'), 2400);
  await page.getByTestId('group-chat-refresh').click();
  await expect.poll(() => report.injectedReads).toBeGreaterThan(0);
  await expect(page.getByTestId('group-chat-refresh')).toBeEnabled();
  clearTimeout(briefOutage); faults.delete('group.messages');
  const brief = await page.evaluate(() => { window.quietTopicObserver.disconnect(); return window.quietTopicMonitor; });
  assert.deepEqual(brief.statuses, [], 'a brief reconnect must not surface an error or ask for manual repair');
  assert.equal(brief.dialogs, 0);
  unchanged(initial, await measure(firstList, firstRecord));
  check('a 2.4-second outage silently recovers without an error prompt, dialog or second click');
  const cases = [
    { source: 'group', list: 'group-chat-messages', refresh: 'group-chat-refresh', action: 'group.messages', anchor: 'topic-message-layout-message-0' },
    { source: 'tapd', list: 'tapd-issues-list', refresh: 'tapd-refresh', action: 'issues.status', anchor: 'tapd-issue-' + fixture.state.issues[0].id },
    { source: 'requirements', list: 'requirements-list', refresh: 'requirements-refresh', action: 'requirements.list', anchor: 'requirement-' + fixture.requirements.records[0].id },
  ];
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 950 });
    for (const testCase of cases) {
      await page.getByTestId('topics-source-' + testCase.source).click();
      const list = page.getByTestId(testCase.list), anchor = page.getByTestId(testCase.anchor);
      await anchor.waitFor();
      await expect(page.getByTestId(testCase.refresh)).toBeEnabled();
      await list.evaluate(node => { node.scrollTop = Math.min(70, Math.max(0, node.scrollHeight - node.clientHeight)); });
      await page.evaluate(() => new Promise(resolveFrame => requestAnimationFrame(() => requestAnimationFrame(resolveFrame))));
      const before = await measure(list, anchor);
      const initialFailures = report.injectedReads;
      faults.add(testCase.action);
      await page.getByTestId(testCase.refresh).click();
      const status = page.getByTestId('topics-status');
      await status.getByText(/连接暂不可用/).waitFor();
      await expect(page.getByTestId(testCase.refresh)).toBeEnabled();
      assert.equal(report.injectedReads - initialFailures, 5, 'a persistent outage gets four bounded read retries');
      const after = await measure(list, anchor);
      report.measurements.push({ width, source: testCase.source, before, after });
      const shot = join(output, testCase.source + '-' + width + '-interrupted.png');
      await page.screenshot({ path: shot }); report.screenshots.push(shot);
      unchanged(before, after);
      assert.equal((await list.innerText()).includes('Transport closed'), false, 'transport error appeared in list content');
      await expect(status.getByText('连接暂不可用，正在后台恢复', { exact: true })).toBeVisible();
      await expect(status).toHaveAttribute('aria-disabled', 'true');
      await status.evaluate(node => node.click());
      await expect(page.getByTestId('topics-status-dialog')).toHaveCount(0);
      faults.delete(testCase.action);
      await page.getByTestId(testCase.refresh).click();
      await status.getByText(/连接暂不可用/).waitFor({ state: 'hidden' });
      unchanged(before, await measure(list, anchor));
      check(width + 'px ' + testCase.source + ': passive fixed status, no dialog, stable list/scroll/basket and optional refresh');
    }
  }
  // A brief close recovers through the read query itself, without a second click.
  await page.getByTestId('topics-source-group').click();
  const messages = page.getByTestId('group-chat-messages'), original = page.getByTestId('topic-message-layout-message-0');
  await original.waitFor();
  const beforeRetry = await measure(messages, original), failures = report.injectedReads;
  once.add('group.messages');
  await page.getByTestId('group-chat-refresh').click();
  await expect.poll(() => report.injectedReads).toBe(failures + 1);
  await expect(page.getByTestId('group-chat-refresh')).toBeEnabled();
  await expect(page.getByTestId('topics-status').getByText(/Transport closed|连接暂不可用/)).toHaveCount(0);
  unchanged(beforeRetry, await measure(messages, original));
  check('a brief transport close recovers with one read retry and no layout change');
  const beforeClose = await measure(messages, original), connections = report.browserConnections;
  faults.add('close-once');
  await page.getByTestId('group-chat-refresh').click();
  await expect.poll(() => report.browserConnections, { timeout: 20000 }).toBeGreaterThan(connections);
  await expect(page.getByTestId('group-chat-refresh')).toBeEnabled();
  await expect(page.getByTestId('topics-status').getByText(/Transport closed|连接暂不可用/)).toHaveCount(0);
  await expect(page.getByTestId('topics-status-dialog')).toHaveCount(0);
  unchanged(beforeClose, await measure(messages, original));
  check('an actual browser WebSocket close reconnects and restores reads without user intervention');
  const beforeLong = await measure(messages, original);
  faults.add('group.messages');
  await page.getByTestId('group-chat-refresh').click();
  await page.getByTestId('topics-status').getByText('连接暂不可用，正在后台恢复', { exact: true }).waitFor();
  await expect(page.getByTestId('group-chat-refresh')).toBeEnabled();
  faults.delete('group.messages');
  await page.getByTestId('topics-status').getByText(/连接暂不可用/).waitFor({ state: 'hidden', timeout: 30000 });
  await expect(page.getByTestId('topics-status-dialog')).toHaveCount(0);
  unchanged(beforeLong, await measure(messages, original));
  check('a longer outage clears itself through existing host status refresh without a click or new polling');
  faults.add('defer-group');
  await page.getByTestId('group-chat-refresh').click();
  await expect.poll(() => Boolean(heldGroupRead)).toBe(true);
  await page.getByTestId('topics-source-tapd').click();
  await page.getByTestId('tapd-issue-' + fixture.state.issues[0].id).waitFor();
  faults.delete('defer-group'); heldGroupRead(); heldGroupRead = undefined;
  await page.getByTestId('tapd-refresh').click();
  await expect(page.getByTestId('tapd-refresh')).toBeEnabled();
  await expect(page.getByTestId('topics-status').getByText(/Transport closed|连接暂不可用/)).toHaveCount(0);
  check('a late group-read error cannot replace the current source status');
  const cfg = await rpc('workspace.workbench.communications-connection', { action: 'read' });
  assert.equal(cfg.revision, 2); assert.deepEqual(cfg.connection.watchedGroups, watchedGroups);
  assert.equal(fixture.state.requests.filter(request => !['GET', 'HEAD'].includes(request.method)).length, 0);
  assert.equal(report.pageErrors.length, 0, JSON.stringify(report.pageErrors));
  check('followed groups, frozen selections and business writes remain unchanged');
  report.ok = true;
} catch (error) {
  report.ok = false; report.error = error.stack || String(error); process.exitCode = 1;
  if (page) await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
} finally {
  await browser?.close(); await client?.close();
  if (ui) writeFileSync(ui.continueFile, 'continue'); else host.kill('SIGTERM');
  report.isolatedHostExitCode = await exited; await fixture.close();
  if (report.isolatedHostExitCode !== 0) { report.ok = false; process.exitCode = 1; }
  writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));
  writeFileSync(join(output, 'host.log'), logs);
  console.log(JSON.stringify({ ok: report.ok, checks: report.checks, error: report.error, output }));
}
