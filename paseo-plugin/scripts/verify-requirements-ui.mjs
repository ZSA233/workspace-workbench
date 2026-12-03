/** Actual isolated Paseo host with synthetic HTTP requirements. No DingTalk writes. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { chromium } from 'playwright';
import { DaemonClient } from '@getpaseo/client/internal/daemon-client';
import { createPaseoApi } from '@getpaseo/client';
import WebSocket from 'ws';
import { startArchiveFixture } from '../tests/helpers/archive-service.ts';
import { openIsolatedWorkbench } from './ui-project-selection.mjs';
const plugin = resolve(import.meta.dirname, '..'),
  output = process.env.WORKBENCH_VERIFY_OUTPUT || mkdtempSync(join(tmpdir(), 'wb-requirements-ui-'));
mkdirSync(output, { recursive: true });
const fixture = await startArchiveFixture();
const host = spawn(process.execPath, [join(plugin, 'scripts/verify-live.mjs')], {
  env: { ...process.env, WORKBENCH_LIVE_UI: '1', WORKBENCH_LIVE_TOPICS: '1', WORKBENCH_VERIFY_OUTPUT: output },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '',
  ui,
  client,
  browser,
  page;
const exited = new Promise((done) => host.once('exit', done));
host.stderr.on('data', (bytes) => (logs += bytes));
const ready = new Promise((yes, no) => {
  const timer = setTimeout(() => no(Error('isolated host readiness timeout')), 120000);
  createInterface({ input: host.stdout }).on('line', (line) => {
    logs += line + '\n';
    try {
      const value = JSON.parse(line);
      if (value.kind === 'ui-ready') {
        clearTimeout(timer);
        yes(value);
      }
    } catch {}
  });
  void exited.then((code) => {
    clearTimeout(timer);
    no(Error('isolated host exited ' + code));
  });
});
const report = { kind: 'actual-isolated-paseo-requirements-ui', output, checks: [], screenshots: [], pageErrors: [], ok: false };
const check = (text) => {
  report.checks.push(text);
  console.log(JSON.stringify({ check: text }));
};
function executable() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
  if (existsSync(chromium.executablePath())) return chromium.executablePath();
  const cache =
    process.platform === 'darwin' ? join(homedir(), 'Library/Caches/ms-playwright') : join(homedir(), '.cache/ms-playwright');
  for (const name of readdirSync(cache)
    .filter((name) => name.startsWith('chromium_headless_shell-'))
    .sort()
    .reverse()) {
    const path = join(
      cache,
      name,
      process.platform === 'darwin'
        ? 'chrome-headless-shell-mac-arm64/chrome-headless-shell'
        : 'chrome-headless-shell-linux64/chrome-headless-shell',
    );
    if (existsSync(path)) return path;
  }
  throw Error('Chromium missing');
}
const shot = async (name) => {
  const path = join(output, name + '.png');
  await page.screenshot({ path });
  report.screenshots.push(path);
};
try {
  ui = await ready;
  client = new DaemonClient({
    url: ui.url.replace('http:', 'ws:') + '/ws',
    clientId: 'requirements-ui',
    clientType: 'mcp',
    reconnect: { enabled: false },
    webSocketFactory: (url, options) => new WebSocket(url, options?.protocols, { headers: options?.headers }),
  });
  await client.connect();
  const config = join(ui.project, 'project.json');
  const rpc = (name, input = {}) =>
    client.invokePluginRpc('workspace-workbench-paseo', name, {
      projectConfig: config,
      extensionId: 'project-communications',
      ...input,
    });
  await rpc('workspace.workbench.communications-connection', {
    action: 'configure',
    revision: 1,
    connection: {
      endpoint: fixture.url,
      projectId: 'legacy-unused',
      libraryId: 'default',
      watchedGroups: [{ sourceId: 'dingtalk:fixture', channelId: 'feedback' }],
    },
    token: fixture.token,
  });
  await rpc('workspace.workbench.extensions', { action: 'enable' });
  browser = await chromium.launch({ headless: true, executablePath: executable() });
  page = await browser.newPage({ viewport: { width: 1440, height: 1080 }, locale: 'zh-CN', colorScheme: 'dark' });
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => report.pageErrors.push(error.message));
  await page.addLocatorHandler(page.getByTestId('plugin-execution-approval'), async (approval) => {
    assert.equal(new URL(page.url()).origin, new URL(ui.url).origin);
    assert.ok((await approval.innerText()).includes('workspace-workbench-paseo'));
    const onboarding = page.getByTestId('onboarding-modal');
    if (await onboarding.isVisible()) {
      // Both first-run dialogs can overlap. Dismiss only this isolated home's
      // optional onboarding, then use the visible plugin consent button.
      await onboarding.getByRole('button', {name: /^(Skip setup|跳过设置)$/, exact: true}).evaluate(button => button.click());
    }
    await approval.getByRole('button', {name: /^(Allow|允许)$/, exact: true}).click();
  });
  await openIsolatedWorkbench(page, ui.url, 'a');
  await page.getByText('话题', { exact: true }).filter({ visible: true }).first().click();
  await page.getByTestId('topics-source-requirements').click();
  await page.getByTestId('requirements-configure').click();
  await page.getByRole('button', { name: '小修改清单 · 需求池', exact: true }).click();
  const one = page.getByTestId('requirement-one'),
    two = page.getByTestId('requirement-two');
  await one.waitFor();
  await page.getByTestId('requirement-expand-one').click();
  await one.getByRole('img', { name: '正文截图.png', exact: true }).waitFor();
  await one.getByRole('img', { name: '独立附件.png', exact: true }).waitFor();
  await page.getByTestId('requirement-select-one').click();
  await page.getByTestId('requirement-select-two').click();
  await page.getByTestId('topics-basket').getByLabel('需求 2', { exact: true }).waitFor();
  await shot('requirements-desktop');
  check(
    'actual plugin discovers and binds an account/library/table; untitled richText with two paragraphs, inline image and separate original renders and selects',
  );
  await page.getByTestId('requirements-filter').click();
  await page
    .getByRole('dialog', { name: '筛选原表状态', exact: true })
    .getByRole('button', { name: '已上线', exact: true })
    .click();
  await page.getByTestId('requirements-more').click();
  await page.getByTestId('requirement-three').waitFor();
  await page.getByTestId('requirements-filter').click();
  await page
    .getByRole('dialog', { name: '筛选原表状态', exact: true })
    .getByRole('button', { name: '全部状态', exact: true })
    .click();
  await one.waitFor();
  await page.getByRole('textbox', { name: '搜索需求', exact: true }).fill('下载');
  await two.waitFor();
  await one.waitFor({ state: 'hidden' });
  await page.getByRole('textbox', { name: '搜索需求', exact: true }).fill('');
  await one.waitFor();
  check('search and original status filter preserve selected materials; an empty filtered page retains its continuation');
  await page.getByTestId('requirements-update-selected').click();
  const statusDialog = page.getByTestId('requirements-status-dialog');
  await statusDialog.getByRole('button', { name: '进行中', exact: true }).click();
  await page.getByTestId('requirements-status-confirm').click();
  await statusDialog.getByText('已写入并读回确认', { exact: true }).waitFor();
  await statusDialog.getByRole('button', { name: '关闭', exact: true }).last().click();
  assert.equal(fixture.requirements.records[0].status, '进行中');
  assert.equal(fixture.requirements.records[1].status, '进行中');
  const session = await createPaseoApi(client).agents.create({
    cwd: ui.project,
    config: { provider: 'codex/recovery-fixture' },
    title: '需求隔离验收会话',
  });
  await page.getByTestId('topics-send').click();
  let dialog = page.getByTestId('topics-send-dialog');
  await dialog
    .getByText(/原表状态：待处理（未填写）/)
    .first()
    .waitFor();
  await page.getByTestId('topics-target').click();
  await page
    .getByRole('dialog', { name: '目标会话', exact: true })
    .getByRole('button', { name: '需求隔离验收会话', exact: true })
    .click();
  await page.getByTestId('topics-confirm').click();
  await dialog.waitFor({ state: 'hidden', timeout: 30000 });
  assert.equal(fixture.requirements.writes, 2);
  assert.ok(fixture.requirements.records.every((record) => record.id === 'three' || record.status === '进行中'));
  if (!(await page.getByTestId('requirement-detail-one').isVisible())) await page.getByTestId('requirement-expand-one').click();
  await one.getByRole('button', { name: '刷新发送记录', exact: true }).click();
  await one.getByText('已发送到会话 · 不代表需求完成', { exact: true }).waitFor();
  check(
    'bulk status update writes and reads back independently; shared preview sends the original selection to an actual isolated Paseo session and retains a material/target receipt',
  );
  await page.setViewportSize({ width: 390, height: 900 });
  await page.getByTestId('topics-source-requirements').waitFor();
  const bounds = await page.getByTestId('workbench-topics-panel').boundingBox();
  assert.ok(bounds.x >= -1 && bounds.x + bounds.width <= 391);
  await page.getByTestId('requirements-source').click();
  await shot('requirements-source-phone');
  await page
    .getByRole('dialog', { name: '选择需求表', exact: true })
    .getByRole('button', { name: '关闭', exact: true })
    .last()
    .click();
  await one.getByRole('button', { name: '更新此条状态', exact: true }).click();
  await shot('requirements-status-phone');
  await page.getByTestId('requirements-status-dialog').getByRole('button', { name: '关闭', exact: true }).last().click();
  await page.getByTestId('topics-basket').getByRole('button', { name: '清空材料', exact: true }).click();
  await page.getByTestId('requirement-select-one').click();
  await page.getByTestId('topics-send').click();
  dialog = page.getByTestId('topics-send-dialog');
  await dialog.getByRole('button', { name: '新建会话', exact: true }).click();
  await page.getByTestId('topics-confirm').getByText('创建并发送', { exact: true }).waitFor();
  await page.waitForFunction(() => {
    const button = document.querySelector('[data-testid=topics-confirm]');
    return button && !button.disabled && button.getAttribute('aria-disabled') !== 'true';
  });
  await shot('requirements-send-phone');
  await page.getByTestId('topics-confirm').click();
  await dialog.waitFor({ state: 'hidden', timeout: 30000 });
  check(
    '390px viewport supports source selection, single status action, material preview and creating/sending to a new actual isolated session',
  );
  assert.equal(report.pageErrors.length, 0, JSON.stringify(report.pageErrors));
  assert.equal(fixture.requirements.writes, 2);
  report.ok = true;
} catch (error) {
  report.error = error.stack || String(error);
  process.exitCode = 1;
  if (page) await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
} finally {
  await browser?.close();
  await client?.close?.();
  if (ui) writeFileSync(ui.continueFile, 'continue');
  else host.kill('SIGTERM');
  report.hostExit = await exited;
  await fixture.close();
  if (report.hostExit !== 0) {
    report.ok = false;
    process.exitCode = 1;
  }
  writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));
  writeFileSync(join(output, 'host.log'), logs);
  console.log(JSON.stringify(report));
}
