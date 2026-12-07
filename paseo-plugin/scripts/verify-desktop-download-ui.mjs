/** Actual isolated host + browser download. Does not reload the normal plugin. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { DaemonClient } from '@getpaseo/client/internal/daemon-client';
import WebSocket from 'ws';
import { openIsolatedWorkbench } from './ui-project-selection.mjs';

const plugin = resolve(import.meta.dirname, '..');
const output = await mkdtemp(join(tmpdir(), 'workbench-desktop-download-'));
const report = { kind: 'actual-isolated-paseo-desktop-download', checks: [], errors: [],
  limitations: ['Chromium on macOS with a Windows Paseo Desktop user agent and denied picker; not a Windows OS save-dialog acceptance test.'] };
const check = text => { report.checks.push(text); console.log(JSON.stringify({ check: text })); };
const pause = ms => new Promise(resolvePause => setTimeout(resolvePause, ms));
const host = spawn(process.execPath, [join(plugin, 'scripts/verify-live.mjs')], {
  env: { ...process.env, WORKBENCH_LIVE_UI: '1', WORKBENCH_VERIFY_OUTPUT: output }, stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '', ui, browser, page, client;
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
function executable() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
  if (existsSync(chromium.executablePath())) return chromium.executablePath();
  const cache = join(homedir(), process.platform === 'darwin' ? 'Library/Caches/ms-playwright' : '.cache/ms-playwright');
  for (const name of readdirSync(cache).filter(name => name.startsWith('chromium_headless_shell-')).sort().reverse()) {
    const file = join(cache, name, process.platform === 'darwin' ? 'chrome-headless-shell-mac-arm64/chrome-headless-shell' : 'chrome-headless-shell-linux64/chrome-headless-shell');
    if (existsSync(file)) return file;
  }
  throw Error('No installed Playwright browser');
}
try {
  ui = await ready;
  assert.match(ui.project, /^\/(?:private\/)?tmp\/wb-live-[^/]+\/a$/);
  const bytes = Buffer.alloc(33784); for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
  await writeFile(join(ui.project, 'report.md'), bytes);
  client = new DaemonClient({ url: ui.url.replace('http:', 'ws:') + '/ws', clientId: 'desktop-download-verification', clientType: 'mcp', reconnect: { enabled: false }, webSocketFactory: (url, options) => new WebSocket(url, options?.protocols, { headers: options?.headers }) });
  await client.connect();
  const rpc = async request => {
    const response = await client.invokePluginRpc('workspace-workbench-paseo', 'workspace.workbench.files', { projectConfig: join(ui.project, 'project.json'), request });
    assert.ok(response.ok, JSON.stringify(response.error)); return response.result;
  };
  browser = await chromium.launch({ headless: true, executablePath: executable() });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN', colorScheme: 'dark', acceptDownloads: true,
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Paseo/0.19.2 Chrome/152.0.0.0 Electron/44.2.0 Safari/537.36' });
  page.on('pageerror', error => report.errors.push(error.message));
  await page.addInitScript(() => {
    window.__deniedSavePickerCalls = 0;
    window.showSaveFilePicker = async () => { window.__deniedSavePickerCalls++; throw new DOMException('File system permission denied', 'NotAllowedError'); };
  });
  await openIsolatedWorkbench(page, ui.url, 'a');
  await page.getByTestId('workbench-workspace-selector-toggle').click();
  await page.getByText(/^(Main workspace|主工作区)$/, { exact: true }).filter({ visible: true }).last().click();
  await page.getByRole('tab', { name: /^(Files|文件)$/, exact: true }).click();
  const row = page.locator('[data-file-path="report.md"]');
  await row.waitFor({ timeout: 20000 });
  const downloadPending = page.waitForEvent('download', { timeout: 20000 });
  await row.click({ button: 'right' });
  await page.getByText(/^(Download \/ ZIP|下载 \/ ZIP)$/, { exact: true }).click();
  const download = await downloadPending;
  assert.equal(download.suggestedFilename(), 'report.md');
  assert.equal(await download.failure(), null);
  const saved = join(output, 'downloaded-report.md'); await download.saveAs(saved);
  const actual = await readFile(saved); assert.deepEqual(actual, bytes);
  report.bytes = actual.length; report.sha256 = createHash('sha256').update(actual).digest('hex');
  check('actual plugin RPC, OPFS staging and browser download preserve all 33,784 source bytes');
  assert.equal(await page.evaluate(() => window.__deniedSavePickerCalls), 0);
  check('exposed but denied desktop picker is never opened');
  let task;
  for (let i = 0; i < 100; i++) {
    task = (await rpc({ action: 'tasks', limit: 200 })).tasks.find(item => item.direction === 'download' && item.name === 'report.md');
    if (task?.state === 'delegated') break;
    await pause(100);
  }
  assert.equal(task?.state, 'delegated'); assert.equal(task.offset, bytes.length);
  check('actual backend receipt records delegation, without claiming an OS save completed');
  await page.screenshot({ path: join(output, 'desktop-download.png') });
  assert.deepEqual(report.errors, []); report.ok = true;
} catch (error) {
  report.ok = false; report.failure = error.stack || String(error); process.exitCode = 1;
  await page?.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
} finally {
  await browser?.close(); await client?.close();
  if (ui) await writeFile(ui.continueFile, 'done');
  let exitTimer;
  const code = await Promise.race([exited, new Promise(resolveExit => { exitTimer = setTimeout(() => resolveExit('timeout'), 30000); })]);
  clearTimeout(exitTimer);
  report.hostExit = code;
  if (code !== 0) { report.ok = false; process.exitCode = 1; }
  await writeFile(join(output, 'host.log'), logs);
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ...report, output }, null, 2));
}
