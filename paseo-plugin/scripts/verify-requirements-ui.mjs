import {verifyImageLightbox} from './verify-image-lightbox.mjs';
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
fixture.project.enabled = true;
const slow = process.env.WORKBENCH_VERIFY_SLOW_REQUIREMENTS === '1';
fixture.requirements.directRecordId = 'two';
const richNotes = '补充一：增加导出字段。\n\n补充二：保留换行。';
fixture.requirements.records[0].notes = { markdown: richNotes };
for (const topic of fixture.state.topics) {
  topic.sourceAccountId = 'account-a';
  for (const message of topic.messages) message.sourceAccountId = 'account-a';
}
fixture.state.context.sourceAccountId = 'account-a';
const host = spawn(process.execPath, [join(plugin, 'scripts/verify-live.mjs')], {
  env: {
    ...process.env,
    WORKBENCH_LIVE_SKILLS_ONLY: '1',
    WORKBENCH_LIVE_UI: '1',
    WORKBENCH_LIVE_TOPICS: '1',
    WORKBENCH_VERIFY_OUTPUT: output,
  },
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
const report = {
  kind: 'actual-isolated-paseo-requirements-ui',
  output,
  checks: [],
  screenshots: [],
  pageErrors: [],
  consoleIssues: [],
  ok: false,
};
const check = (text) => {
  report.checks.push(text);
  console.log(JSON.stringify({ check: text }));
};
function executable() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
  if (existsSync(chromium.executablePath())) return chromium.executablePath();
  const cache =
    process.platform === 'darwin'
      ? join(homedir(), 'Library/Caches/ms-playwright')
      : join(homedir(), '.cache/ms-playwright');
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
      publicUrl: 'https://access.example.test/gateway/cs',
      projectId: 'legacy-unused',
      libraryId: 'default',
      watchedGroups: [{ sourceId: 'dingtalk:fixture', channelId: 'feedback' }],
    },
    token: fixture.token,
  });
  await rpc('workspace.workbench.extensions', { action: 'enable' });
  browser = await chromium.launch({ headless: true, executablePath: executable() });
  page = await browser.newPage({
    viewport: { width: 1440, height: 1080 },
    locale: 'zh-CN',
    hasTouch: true,
    colorScheme: process.env.WB_REQUIREMENT_THEME || 'dark',
  });
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => report.pageErrors.push(error.message));
  page.on('console', (message) => {
    if (['warning', 'error'].includes(message.type()) && report.consoleIssues.length < 30)
      report.consoleIssues.push(message.text().slice(0, 180));
  });
  await page.addLocatorHandler(page.getByTestId('plugin-execution-approval'), async (approval) => {
    assert.equal(new URL(page.url()).origin, new URL(ui.url).origin);
    assert.ok((await approval.innerText()).includes('workspace-workbench-paseo'));
    const onboarding = page.getByTestId('onboarding-modal');
    if (await onboarding.isVisible()) {
      // Both first-run dialogs can overlap. Dismiss only this isolated home's
      // optional onboarding, then use the visible plugin consent button.
      await onboarding
        .getByRole('button', { name: /^(Skip setup|跳过设置)$/, exact: true })
        .evaluate((button) => button.click());
    }
    await approval.getByRole('button', { name: /^(Allow|允许)$/, exact: true }).click();
  });
  await openIsolatedWorkbench(page, ui.url, 'a');
  assert.equal(new URL(page.url()).origin, new URL(ui.url).origin);
  report.origin = new URL(ui.url).origin;
  report.title = await page.title();
  await page.getByText('话题', { exact: true }).filter({ visible: true }).first().click();
  await page.getByTestId('topics-source-requirements').click();
  await page.getByTestId('requirements-configure').click();
  await page.getByRole('button', { name: '小修改清单 · 需求池', exact: true }).click();
  const one = page.getByTestId('requirement-one'),
    two = page.getByTestId('requirement-two');
  const detail = page.getByTestId('requirement-detail-one');
  const byButton = (item, name) => item.getByRole('button', { name, exact: true });
  const menu = page.getByTestId('topic-record-menu');
  const inline = page.getByTestId('requirement-inline-one');
  const openDetail = async (id) => {
    if (!(await page.getByTestId('requirement-open-' + id).isVisible()))
      await page.getByTestId('requirement-expand-' + id).click();
    await page.getByTestId('requirement-open-' + id).click();
  };
  const back = async () => {
    if (await detail.isVisible()) await byButton(detail, '返回列表').click();
  };
  await one.waitFor();
  if (slow) {
    fixture.requirements.delayOnceMs = 31000;
    await openIsolatedWorkbench(page, ui.url, 'a');
    await page.getByText('话题', { exact: true }).filter({ visible: true }).first().click();
    await page.getByTestId('topics-source-requirements').click();
    const recent = page.getByTestId('requirements-recent');
    await recent.getByText('下载提示', { exact: true }).waitFor({ timeout: 5000 });
    assert.equal(await one.count(), 0);
    await one.waitFor({ timeout: 50000 });
    assert.equal(await recent.count(), 0);
    check('reload shows a read-only snapshot before the 31-second live list replaces it');
  }
  fixture.requirements.originals.set('inline', await page.getByTestId('requirements-list').screenshot());
  fixture.requirements.originals.set('attachment', fixture.image);
  const rowButton = page.getByTestId('requirement-expand-one');
  await rowButton.focus();
  await page.keyboard.press('Enter');
  await inline.getByRole('checkbox', { name: '选择需求说明' }).waitFor();
  assert.equal(await detail.count(), 0);
  await inline.getByText('需求补充', { exact:true }).waitFor();
  await inline.getByText(/补充二：保留换行/).waitFor();
  await shot('expanded-notes');
  await inline.getByRole('checkbox', { name: '选择需求说明' }).click();
  await inline.getByRole('checkbox', { name: '选择 正文截图.png', checked: false }).waitFor();
  await inline.getByRole('checkbox', { name: '选择 独立附件.png', checked: false }).click();
  await shot('inline-selection');
  await rowButton.click({ button: 'right' });
  await byButton(menu, '取消选择').waitFor();
  await shot('requirement-menu');
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await rowButton.focus();
  await page.keyboard.press('Shift+F10');
  await byButton(menu, '收起').waitFor();
  await page.waitForFunction(() => document.activeElement?.innerText === '收起');
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.evaluate(() => document.activeElement.innerText), '取消选择');
  await page.keyboard.press('Enter');
  await page.locator('[data-testid="requirement-select-one"][aria-checked="false"]').waitFor();
  await page.getByTestId('requirement-one-more').tap();
  await byButton(menu, '修改状态').tap();
  await page.getByTestId('requirements-status-dialog').getByText('更新 1 条需求状态').waitFor();
  await byButton(page.getByTestId('requirements-status-dialog'), '关闭').last().click();
  assert.equal(fixture.requirements.writes, 0);
  fixture.requirements.rejectNext = { code: 409, message: 'capability_revision_conflict' };
  await page.getByTestId('requirement-one-status').click();
  const refusal = page.getByTestId('requirements-status-dialog');
  await byButton(refusal, '进行中').click();
  await page.getByTestId('requirements-status-confirm').click();
  await refusal.getByText(/未提交.*需求表配置有更新/).waitFor();
  assert.equal(await byButton(refusal, '核对原回执').count(), 0);
  await shot('status-conflict');
  await byButton(refusal, '关闭').last().click();
  for (const [code, message] of [
    ['capability_authorization_revoked', /未提交.*写入前校验未通过/],
    ['requirement_preflight_busy', /未提交.*钉钉请求排队或限流/],
    ['requirement_preflight_timeout', /未提交.*核对需求时超时/],
  ]) {
    fixture.requirements.preflightFailure = code;
    await page.getByTestId('requirement-one-status').click();
    await byButton(refusal, '进行中').click();
    await page.getByTestId('requirements-status-confirm').click();
    await refusal.getByText(message).waitFor();
    assert.equal(await byButton(refusal, '核对原回执').count(), 0);
    await byButton(refusal, '关闭').last().click();
  }
  check('preflight failures show localized not-submitted receipts without a replay');
  assert.equal(fixture.requirements.writes, 0);
  check(
    'inline body and media are independent; right click, keyboard and touch menus reach selection and manual status only',
  );
  await openDetail('one');
  await detail.getByText('需求补充',{exact:true}).waitFor();
  await detail.getByText(/补充一：增加导出字段/).waitFor();
  await detail.getByRole('img', { name: '正文截图.png', exact: true }).waitFor();
  await detail.getByRole('img', { name: '独立附件.png', exact: true }).waitFor();
  assert.equal(await detail.getByText('来源上下文').count(), 0);
  await detail.getByTestId('requirement-originals').click();
  await byButton(detail, '查看 群聊截图.png').scrollIntoViewIfNeeded();
  await detail.getByText('登记原话', { exact: true }).waitFor();
  assert.equal(await detail.getByText('来源上下文').count(), 0);
  await detail.getByRole('img', { name: '群聊截图.png' }).waitFor();
  await byButton(detail, '查看 正文截图.png').click();
  const gallery = page.getByTestId('requirement-gallery');
  await verifyImageLightbox(page,gallery);
  await shot('fullscreen-image');
  await byButton(gallery, '放大').click();
  await gallery.getByText('150%').waitFor();
  await byButton(gallery, '下一张').click();
  await gallery.getByText('独立附件.png').waitFor();
  await shot('gallery');
  await byButton(gallery, '上一张').click();
  await gallery.getByText('100%',{exact:true}).waitFor();
  const surface=gallery.getByTestId('lightbox-surface');
  await surface.click({position:{x:3,y:3}});
  await gallery.waitFor({state:'hidden'});
  assert.ok(await detail.isVisible());
  await byButton(detail,'查看 正文截图.png').click();
  await gallery.waitFor();await page.keyboard.press('Escape');
  await gallery.waitFor({state:'hidden'});
  assert.ok(await detail.isVisible());
  await page.setViewportSize({width:390,height:844});
  await byButton(detail,'查看 正文截图.png').tap();
  await surface.locator('img').waitFor();
  const touch=await page.context().newCDPSession(page);
  try{
    const pinch=(type,points)=>touch.send('Input.dispatchTouchEvent',{type,touchPoints:points.map(([id,x,y])=>({id,x,y,radiusX:2,radiusY:2,force:1}))});
    const start=Number(await surface.getAttribute('data-media-scale'));
    const pageScale=await page.evaluate(()=>visualViewport.scale);
    await pinch('touchStart',[[1,155,420],[2,235,420]]);
    await pinch('touchMove',[[1,100,420],[2,290,420]]);
    await pinch('touchEnd',[]);
    await page.waitForFunction(s=>Number(document.querySelector('[data-testid=lightbox-surface]')?.dataset.mediaScale)>s*1.6,start);
    assert.equal(await page.evaluate(()=>visualViewport.scale),pageScale);
    await shot('gallery-pinch');
    await byButton(gallery,'适应窗口').tap();
    await surface.tap({position:{x:10,y:16}});
    await gallery.waitFor({state:'hidden'});
    assert.ok(await detail.isVisible());
  }finally{await touch.detach();}
  await page.setViewportSize({width:1440,height:1080});
  check('Fullscreen image wheel zoom, drag, navigation, backdrop and Escape preserve the underlying detail');
  await byButton(detail, '查看 复现场景.mp4').scrollIntoViewIfNeeded();
  await detail.getByRole('img', { name: '复现场景.mp4' }).waitFor();
  await byButton(detail, '查看 复现场景.mp4').click();
  const media = page.getByTestId('topics-asset-preview');
  await media.waitFor();
  await media.locator('video').evaluate(async (video) => {
    video.muted = true;
    await video.play();
  });
  await page.waitForFunction(() => document.querySelector('video')?.currentTime > 0);
  assert.ok((await media.locator('img').count()) >= 3);
  await shot('context-video');
  await media.getByRole('button',{name:/^查看画面 /}).first().click();
  const frame=page.getByRole('dialog',{name:'视频画面',exact:true});
  await frame.getByTestId('lightbox-surface').locator('img').waitFor();
  await byButton(frame,'关闭').click();
  assert.ok(await media.isVisible());
  await byButton(media, '关闭').last().click();
  check('context image, zoom, next, previous and video poster work without a topic');
  await page.getByTestId('requirement-select-one').click();
  await page.getByTestId('topics-basket').getByLabel('需求 1', { exact: true }).waitFor();
  for (const name of ['复现场景.mp4', '场景说明.pdf']) {
    await detail.getByRole('checkbox', { name: '选择 ' + name, checked: false }).click();
    await detail.getByRole('checkbox', { name: '选择 ' + name, checked: true }).waitFor();
  }
  await page.getByTestId('requirement-select-two').click();
  await page.getByTestId('topics-basket').getByLabel('需求 2', { exact: true }).waitFor();
  await byButton(detail, '查看 正文截图.png').scrollIntoViewIfNeeded();
  await detail.getByTestId('requirement-single-status').scrollIntoViewIfNeeded();
  await shot('requirements-desktop');
  await back();
  const directDetail = page.getByTestId('requirement-detail-two');
  const showDirect = async () => {
    await openDetail('two');
    await directDetail.getByTestId('requirement-originals').click();
    await directDetail.getByText('机器人单聊 · 登记时').waitFor();
    await directDetail.getByRole('img', { name: '独立附件.png', exact: true }).waitFor();
    const link = directDetail.getByRole('link', { name: /alidocs\.dingtalk\.com/ });
    await link.scrollIntoViewIfNeeded();
    assert.equal(await link.innerText(), 'https://alidocs.dingtalk.com/i/nodes/example?tableId=demo');
    assert.equal(await byButton(directDetail, '查看前后消息').count(), 0);
    assert.equal(await byButton(directDetail, '查看 原话图片.png').count(), 0);
    assert.equal(await byButton(directDetail, '查看 独立附件.png').count(), 1);
    assert.doesNotMatch(await directDetail.innerText(), /internal-direct-id/);
    await directDetail.getByText('已关联附件 · 独立附件.png').scrollIntoViewIfNeeded();
  };
  await showDirect();
  const documentUrl = 'https://alidocs.dingtalk.com/i/nodes/example?tableId=demo';
  // Intercept the new tab before it can leave the isolated browser.
  await page
    .context()
    .route('https://alidocs.dingtalk.com/**', (route) =>
      route.fulfill({ contentType: 'text/plain', body: 'isolated document fixture' }),
    );
  const [document] = await Promise.all([
    page.context().waitForEvent('page', { timeout: 8000 }),
    directDetail.getByRole('link', { name: documentUrl }).click(),
  ]);
  await document.getByText('isolated document fixture').waitFor();
  assert.equal(document.url(), documentUrl);
  await document.close();
  const original = directDetail.getByRole('checkbox', { name: '选择原话 小林' });
  assert.equal(await original.getAttribute('aria-checked'), 'false');
  await original.click();
  await directDetail.getByRole('checkbox', { name: '选择原话 小林', checked: true }).waitFor();
  await shot('direct-desktop');
  await byButton(directDetail, '返回列表').click();
  check(
    'direct registration keeps the document link, optional original and one table copy of the image without group navigation',
  );
  check(
    'actual plugin discovers and binds an account/library/table; untitled richText with two paragraphs, inline image and separate original renders and selects',
  );
  // An older service can return a nameless, untyped attachment and a
  // private context locator. Named files wait for an explicit open.
  const oldImage = fixture.requirements.originals.get('inline');
  const textFile = '重现步骤：点击需求附件，再返回需求列表。';
  fixture.requirements.originals.set('steps', Buffer.from(textFile));
  fixture.requirements.originals.set('binary', Buffer.from([0, 15, 255, 128]));
  const oldRow = fixture.requirements.records[2];
  const legacyFile = { ...oldRow.materials[0], mimeType: '' };
  Object.assign(oldRow, {
    releasedAt: Date.now() - 5 * 86400000,
    archivedAt: Date.now() - 2 * 86400000,
    context: 'https://internal.example.invalid/?context=' + 'a'.repeat(64) + '&library=default&resource=test',
    inlineImages: [],
    materials: [
      { ...legacyFile, resourceId: 'inline', name: undefined, size: oldImage.length },
      { ...legacyFile, resourceId: 'steps', name: '操作说明.md' },
      { ...legacyFile, resourceId: 'binary', name: '设计稿.bin' },
    ],
  });
  const fileReads = () => fixture.state.requests.filter(({ url }) => url.includes('/records/three/attachments/'));
  const chooseView = async (name) => {
    await page.getByTestId('requirements-view').click();
    await page.getByRole('dialog', { name: '需求视图', exact: true }).getByRole('button', {name, exact:true}).click();
  };
  for (const name of ['已归档', '最近上线']) {
    await chooseView(name);
    await page.getByTestId('requirement-three').waitFor();
    assert.equal(await one.count(), 0);
  }
  await shot('requirements-archived');
  await chooseView('当前需求');
  await one.waitFor();
  await page.getByTestId('requirements-more').click();
  await page.getByTestId('requirements-more').waitFor({state:'hidden'});
  assert.equal(await page.getByTestId('requirement-three').count(), 0);
  await chooseView('全部需求');
  await one.waitFor();
  check('archive and recent views find later pages, current hides history and all restores access');
  await page.getByTestId('requirements-filter').click();
  await page
    .getByRole('dialog', { name: '筛选原表状态', exact: true })
    .getByRole('button', { name: '已上线', exact: true })
    .click();
  await page.getByTestId('requirement-three').waitFor();
  assert.equal(fileReads().length, 0);
  await page.getByTestId('requirement-expand-three').click();
  const oldDetail = page.getByTestId('requirement-inline-three');
  await byButton(oldDetail, '查看 图片.png').click();
  await gallery.getByRole('img', { name: '图片.png', exact: true }).waitFor();
  await byButton(gallery, '放大').click();
  await gallery.getByText('150%').waitFor();
  await shot('untyped-image');
  await byButton(gallery, '关闭').last().click();
  assert.equal(fileReads().length, 1);
  assert.doesNotMatch(await oldDetail.innerText(), /internal\.example\.invalid/);
  await byButton(oldDetail, '查看 操作说明.md').click();
  await media.getByText(textFile, { exact: true }).waitFor();
  await shot('attachment-text');
  await byButton(media, '关闭').last().click();
  await byButton(oldDetail, '查看 设计稿.bin').click();
  await media.getByText(/此附件无法直接预览/).waitFor();
  await byButton(media, '打开钉钉原表').waitFor();
  await shot('attachment-fallback');
  await byButton(media, '关闭').last().click();
  assert.equal(fileReads().length, 3);
  await page.getByTestId('requirement-expand-three').click();
  check(
    'missing name and MIME, byte-detected gallery, text preview and actionable binary fallback without loading unrelated files',
  );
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
  check(
    'search and original status filter preserve selected materials; an empty filtered page retains its continuation',
  );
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
  const copy = dialog.getByTestId('requirement-material-one');
  const personalCopy = dialog.getByTestId('requirement-material-two');
  await dialog.getByTestId('topic-content-row-turn-1').waitFor();
  assert.equal(await byButton(personalCopy, '查看 独立附件.png').count(), 1);
  assert.equal(await byButton(personalCopy, '查看 原话图片.png').count(), 0);
  await byButton(copy, '编辑发送副本').click();
  await copy.getByLabel('本次发送副本').fill('这次只分析此副本，不修改原表。');
  await byButton(copy, '完成副本编辑').click();
  await copy.getByText('这次只分析此副本，不修改原表。').waitFor();
  assert.match(fixture.requirements.records[0].descriptionText, /第一段说明/);
  await dialog.getByTestId('topics-send-note').fill('请归纳改动范围');
  await page.getByTestId('topics-target').click();
  await page
    .getByRole('dialog', { name: '目标会话', exact: true })
    .getByRole('button', { name: '需求隔离验收会话', exact: true })
    .click();
  await page.getByTestId('topics-confirm').click();
  await dialog.waitFor({ state: 'hidden', timeout: 30000 });
  assert.equal(fixture.requirements.writes, 2);
  assert.ok(fixture.requirements.records.every((record) => record.id === 'three' || record.status === '进行中'));
  if (!(await page.getByTestId('requirement-detail-one').isVisible())) await openDetail('one');
  await detail.getByTestId('requirement-history').click();
  await detail.getByText('已发送到会话 · 不代表需求完成', { exact: true }).waitFor();
  const timeline = await client.fetchAgentTimeline(session.id, { limit: 100 });
  const marker = timeline.entries.find(
    (e) => e.item.type === 'plugin' && e.item.kind === 'workbench-topic-images' && !e.item.data.hidden,
  );
  assert.ok(
    marker &&
      timeline.entries.some(
        (e) =>
          e.item.type === 'user_message' &&
          (e.item.messageId === marker.item.data.messageId || e.item.clientMessageId === marker.item.data.messageId),
      ),
  );
  const sessionMedia = (assetId) =>
    client.invokePluginRpc('workspace-workbench-paseo', 'workspace.workbench.topic-chat-media', {
      ...marker.item.data,
      agentId: session.id,
      assetId,
      action: 'read',
    });
  const manifest = await sessionMedia();
  assert.equal(manifest.images.length, 2);
  assert.equal(manifest.videos.length, 1);
  assert.equal(manifest.files.filter((f) => f.mimeType === 'application/pdf' && f.available).length, 1);
  assert.ok(Buffer.from((await sessionMedia(manifest.videos[0].assetId)).base64, 'base64').equals(fixture.video));
  for (const image of manifest.images) {
    const original = Buffer.from((await sessionMedia(image.assetId)).base64, 'base64');
    assert.ok([...fixture.requirements.originals.values()].some((data) => data.equals(original)));
  }
  check(
    'isolated native receiver timeline has the accepted message, two distinct originals, the original MP4 and an accessible PDF',
  );
  check(
    'bulk status update writes and reads back independently; shared preview sends the original selection to an actual isolated Paseo session and retains a material/target receipt',
  );
  await back();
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
  await openDetail('one');
  await page.getByTestId('requirement-single-status').click();
  await shot('requirements-status-phone');
  await page
    .getByTestId('requirements-status-dialog')
    .getByRole('button', { name: '关闭', exact: true })
    .last()
    .click();
  await back();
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
  await page.getByTestId('topics-model').click();
  await page.getByTestId('topics-session-picker').getByTestId('topics-provider-codex').waitFor();
  await byButton(page.getByTestId('topics-session-picker'), '关闭').click();
  await page.getByTestId('topics-effort').click();
  await page.getByTestId('topics-session-picker').locator('[data-testid^=topics-effort-]').last().click();
  await shot('requirements-send-phone');
  await page.getByTestId('topics-confirm').click();
  await dialog.waitFor({ state: 'hidden', timeout: 30000 });
  check(
    '390px viewport supports source selection, single status action, material preview and creating/sending to a new actual isolated session',
  );
  assert.equal(report.pageErrors.length, 0, JSON.stringify(report.pageErrors));
  assert.equal(fixture.requirements.writes, 2);
  const resize = async (width) => {
    await page.setViewportSize({ width, height: width > 800 ? 1080 : 880 });
    await page.waitForFunction((w) => document.documentElement.clientWidth === w, width);
    await page.waitForTimeout(200);
  };
  const fit = async (item) => {
    const width = page.viewportSize().width;
    const overflow = await item.evaluate(
      (root, w) =>
        [...root.querySelectorAll('[role="button"],[role="tab"],[role="checkbox"],input,textarea')].flatMap((node) => {
          const r = node.getBoundingClientRect();
          return r.width && (r.left < -1 || r.right > w + 1)
            ? [[node.getAttribute('aria-label') || node.innerText, r.left, r.right]]
            : [];
        }),
      width,
    );
    assert.deepEqual(overflow, [], 'controls outside ' + width + 'px ' + JSON.stringify(overflow));
  };
  const panel = page.getByTestId('workbench-topics-panel');
  const basket = page.getByTestId('topics-basket');
  const choose = async (name) => page.getByTestId('topics-source-' + name).click();
  await byButton(basket, '清空材料').click();
  for (const width of [320, 360, 390, 480]) {
    await resize(width);
    await page.getByTestId('requirement-expand-one').waitFor();
    await showDirect();
    await fit(directDetail);
    await shot('direct-' + width);
    await byButton(directDetail, '返回列表').click();
    await shot('list-' + width);
    await fit(panel);
    await page.getByTestId('requirement-expand-one').tap();
    await byButton(inline, '查看 正文截图.png').waitFor();
    assert.equal(await one.isVisible(), true);
    await fit(inline);
    await shot('inline-' + width);
    await page.getByTestId('requirement-open-one').tap();
    await byButton(detail, '查看 正文截图.png').waitFor();
    assert.equal(await one.isVisible(), false);
    await detail.getByRole('img', { name: '正文截图.png' }).waitFor();
    await page.waitForTimeout(120);
    await shot('detail-' + width);
    await fit(detail);
    if (width === 360) {
      await detail.getByTestId('requirement-originals').click();
      await byButton(detail, '查看前后消息').click();
      const context = page.getByRole('dialog', { name: '上下文' });
      await context.getByTestId('topic-message-context-1').waitFor();
      await shot('wider-context');
      await byButton(context, '完成').click();
    }
    await back();
    await page.getByTestId('requirements-settings').tap();
    const settings = page.getByTestId('requirement-settings');
    await settings.getByText(/协作空间/).waitFor();
    await settings.getByText('已绑定', { exact: true }).waitFor();
    await shot('settings-' + width);
    await fit(settings);
    await byButton(settings, '取消').click();
  }
  check('320/360/390/480 touch list, detail, table settings and watched group context fit');
  await resize(390);
  await page.getByTestId('requirements-source').click();
  await byButton(page, '＋ 绑定新表').click();
  const settings = page.getByTestId('requirement-settings');
  await settings.getByLabel('资源名称').fill('移动端需求');
  await byButton(settings, '默认模板新建').click();
  assert.equal(await settings.getByText(/来源上下文/).count(), 0);
  await shot('provision');
  await page.getByTestId('requirement-settings-save').click();
  await settings.getByText('已识别 8 列').waitFor();
  assert.equal(await settings.getByTestId('mapping-context').count(), 0);
  assert.equal(await settings.getByText(/来源上下文/).count(), 0);
  assert.equal(fixture.project.provisions, 1);
  await byButton(settings, '业务规则').click();
  await settings.getByLabel('Skill 版本').waitFor();
  await shot('business-rules');
  await byButton(settings, '表格权限').click();
  await settings.getByText(/新绑定默认/).waitFor();
  assert.equal(await settings.getByRole('checkbox').count(), 0);
  await byButton(settings, '资源绑定').click();
  await page.getByTestId('requirement-settings-save').click();
  await settings.getByText('尚未授权群聊').waitFor();
  await settings.getByText('尚未授权单聊成员').waitFor();
  const binding = fixture.requirements.bindings.at(-1);
  assert.deepEqual(binding.groupGrants, []);
  assert.deepEqual(binding.directGrants, []);
  assert.equal(fixture.project.publications.length, 1);
  const body = fixture.project.publications[0];
  assert.equal(body.preserveAccess, true);
  assert.deepEqual(body.groupGrants, []);
  assert.equal('directGrants' in body, false);
  await shot('access-empty');
  let requestedUrl;
  await page.context().route('https://access.example.test/**', (route) => {
    const headers = route.request().headers();
    assert.ok(!headers.authorization && !headers.cookie);
    requestedUrl = route.request().url();
    return route.fulfill({ contentType: 'text/html', body: '<title>Fixture</title>' });
  });
  const site = page.context().waitForEvent('page');
  await page.getByTestId('requirement-access-open').click();
  const external = await site;
  await external.waitForURL(
    'https://access.example.test/gateway/cs/?settings=robot&library=default&bindingId=' + binding.id,
  );
  assert.equal(requestedUrl, external.url());
  await external.close();
  await page.bringToFront();
  // Only the synthetic CS administrator changes grants. The WB form stays read-only.
  binding.groupGrants = [
    { channelId: 'feedback', operations: ['read', 'create', 'append', 'notify'], memberIds: ['owner'] },
  ];
  binding.directGrants = [{ userId: 'person-123456', botId: 'bot-112233', operations: ['read', 'create', 'append'] }];
  binding.accessRevision = 2;
  const refreshAccess = () => byButton(settings, '刷新权限').click();
  await refreshAccess();
  await settings.getByText('产品反馈群', { exact: true }).waitFor();
  await settings.getByText('小林', { exact: true }).waitFor();
  await settings.getByText(/可手动通知/).waitFor();
  for (const width of [320, 360, 390, 480, 1024, 1440]) {
    await resize(width);
    await fit(settings);
    await shot('access-' + width);
  }
  await byButton(settings, '完成').click();
  await settings.waitFor({ state: 'hidden' });
  await page.getByTestId('requirements-source').getByText('移动端需求').waitFor();
  await page.getByTestId('requirements-settings').click();
  await settings.getByText(/协作空间/).waitFor();
  const tab = byButton(settings, '表格权限');
  await tab.focus();
  await page.keyboard.press('Enter');
  await settings.getByText('产品反馈群', { exact: true }).waitFor();
  fixture.project.summaryOffline = true;
  await refreshAccess();
  await settings.getByText(/权限读取失败/).waitFor();
  assert.equal(await settings.getByText('小林', { exact: true }).count(), 0);
  await shot('access-offline');
  fixture.project.summaryOffline = false;
  fixture.project.summaryOverrides = {
    direct: binding.directGrants.map((g) => ({ ...g, active: false, reason: '机器人已变更' })),
  };
  await refreshAccess();
  await settings.getByText('机器人已变更').waitFor();
  await shot('access-inactive');
  fixture.project.summaryOverrides = {
    direct: ['123456', '654321'].map((suffix) => ({
      label: '小林',
      userId: 'member-' + suffix,
      botId: 'robot-112233',
      operations: ['read'],
      active: true,
    })),
  };
  await refreshAccess();
  await settings.getByText('单聊 · 2', { exact: true }).waitFor();
  await settings.getByText(/123456 \/ 112233/).waitFor();
  await settings.getByText(/654321 \/ 112233/).waitFor();
  assert.equal(await settings.getByRole('checkbox').count(), 0);
  await shot('access-same-label');
  fixture.project.summaryOverrides = {};
  await byButton(settings, '取消').click();
  assert.equal(fixture.project.publications.length, 1);
  fixture.requirements.accessPolicyVersion = undefined;
  await page.getByTestId('requirements-refresh').click();
  await page.getByTestId('requirements-settings').click();
  await settings.getByText(/不支持独立授权/).waitFor();
  assert.equal(await page.getByTestId('requirement-settings-save').isDisabled(), true);
  await shot('access-legacy');
  await byButton(settings, '取消').click();
  fixture.requirements.accessPolicyVersion = 1;
  await page.getByTestId('requirements-refresh').click();
  check(
    'preserving publication, empty access, prefix-safe login without credentials, read-only groups and direct entries, offline refresh, re-entry and keyboard at six widths',
  );
  await resize(390);
  await settings.waitFor({ state: 'hidden' });
  await page.getByTestId('requirements-source').getByText('移动端需求').waitFor();
  assert.equal(fixture.requirements.bindings.length, 2);
  assert.equal(fixture.state.groups[0].enabled, false);
  await page.getByTestId('requirements-add').click();
  const editor = page.getByTestId('requirement-editor');
  await editor.getByLabel('标题', { exact: true }).fill('移动端列表筛选');
  await editor.getByLabel('需求说明').fill('新增状态多选');
  await editor.getByLabel('补充',{exact:true}).fill(richNotes);
  await byButton(editor,'待测试').click();
  await shot('editor');
  await byButton(editor, '确认新增').click();
  await editor.waitFor({ state: 'hidden' });
  fixture.requirements.records.find(r=>r.id==='row3').notes={markdown:richNotes};
  await page.getByTestId('requirements-refresh').click();
  await openDetail('row3');
  const newDetail = page.getByTestId('requirement-detail-row3');
  await byButton(newDetail, '编辑').click();
  assert.equal(await editor.getByLabel('补充',{exact:true}).inputValue(),richNotes);
  await editor.getByLabel('补充',{exact:true}).fill(richNotes+'\n仅补充截图');
  assert.equal(await editor.getByTestId('requirement-reopen').count(),0);
  await editor.getByLabel('补充',{exact:true}).fill(richNotes+'\n新增渠道字段');
  await editor.getByTestId('requirement-reopen').getByText(/待测试 → 待处理/).waitFor();
  await editor.getByLabel('补充',{exact:true}).fill(richNotes);
  assert.equal(await editor.getByTestId('requirement-reopen').count(),0);
  await editor.getByLabel('需求说明').fill('新增状态与时间多选');
  await editor.getByTestId('requirement-reopen').getByText(/待测试 → 待处理/).waitFor();
  await shot('reopen-supplement');
  await byButton(editor, '保存到原表').click();
  await editor.waitFor({ state: 'hidden' });
  await newDetail.getByText('新增状态与时间多选', { exact: true }).waitFor();
  assert.equal('notes' in fixture.requirements.inputs.at(-1),false);
  assert.equal(fixture.requirements.inputs.at(-1).status,'待处理');
  check('changed implementation resets test status in the same save, undo cancels the suggestion');
  await newDetail.getByText(/补充二：保留换行/).waitFor();
  check('rich-text notes appear in inline and detail views and survive unrelated form edits');
  await byButton(newDetail, '返回列表').click();
  assert.equal(fixture.project.notifications, 0);
  check(
    'provisioned template and separate access, no change to group following, real form creation and digest-protected edit in fixture',
  );
  await page.getByTestId('requirement-select-row3').click();
  await basket.getByLabel('需求 1', { exact: true }).waitFor();
  await page.getByTestId('requirements-notify').click();
  const cards=page.getByTestId('requirement-notice');
  await cards.getByRole('checkbox',{name:/选择通知群/}).click();
  await cards.getByTestId('notice-card-options').waitFor();
  await cards.getByText('请补充两项需求').waitFor();
  await byButton(cards,'添加提醒成员').click();
  await byButton(cards,'测试丙').click();
  await byButton(cards,'完成选择').click();
  await cards.getByTestId('requirement-notice-note').fill('请帮忙验证。');
  await shot('subscription-choices');
  await byButton(cards,'生成预览').click();
  await byButton(cards,'核对发送').click();
  const confirmation=cards.getByTestId('notice-card-confirm');
  await confirmation.waitFor();
  for(const word of ['引用 提出甲','@提出甲','@关注乙','@测试丙','请帮忙验证。'])assert.ok((await confirmation.innerText()).includes(word));
  await shot('subscription-confirm');
  await byButton(cards,'返回编辑').click();
  await byButton(cards,'改为引用 登记丁').click();
  await byButton(cards,'核对发送').click();
  await confirmation.getByText(/引用 登记丁/).waitFor();
  await byButton(cards,'返回编辑').click();
  await cards.getByRole('checkbox',{name:'仅发卡片'}).click();
  await byButton(cards,'核对发送').click();
  await confirmation.getByText(/只发送一张卡片/).waitFor();
  assert.ok(!(await confirmation.innerText()).includes('@'));
  check('card-only confirmation contains no quoted reply or mention');
  assert.equal(fixture.project.notifications,0);
  await byButton(cards,'取消').click();
  await cards.waitFor({state:'hidden'});
  fixture.project.drafts.clear();
  check('single record quoted card, default author, subscriber, extra member, note, quote change and cancel');
  await page.getByTestId('requirement-select-one').click();
  await basket.getByLabel('需求 2', { exact: true }).waitFor();
  await page.getByTestId('requirements-notify').click();
  const notice = page.getByTestId('requirement-notice');
  await notice.getByRole('checkbox', { name: /选择通知群/ }).click();
  await byButton(notice, '生成预览').click();
  const note=notice.getByTestId('requirement-notice-note');
  const summary=notice.getByRole('textbox',{name:/^汇总 · /});
  await byButton(notice, '核对发送').waitFor();
  assert.ok((await summary.inputValue()).startsWith('本次处理进度'));
  assert.equal(fixture.project.drafts.size, 0);
  assert.equal(await note.inputValue(),'');
  await byButton(notice, '核对发送').click();
  await byButton(notice, '返回编辑').waitFor();
  const noticeTemplate=[...fixture.project.drafts.values()][0].text;
  assert.equal(await notice.getByText(noticeTemplate,{exact:true}).count(),1);
  await byButton(notice, '返回编辑').click();
  const extra='请重点验证提现记录。';
  await note.fill(extra);
  if (slow) fixture.project.delayOnceMs = 31000;
  await byButton(notice, '生成预览').click();
  await byButton(notice, '核对发送').waitFor();
  assert.equal(await summary.inputValue(),noticeTemplate);
  assert.equal(await note.inputValue(),extra);
  assert.equal(fixture.project.drafts.size, 1);
  await shot('manual-notice-note');
  await byButton(notice, '核对发送').click();
  await byButton(notice, '返回编辑').waitFor({timeout: slow ? 50000 : 15000});
  assert.equal(fixture.project.drafts.size, 2);
  assert.ok((await notice.innerText()).includes(noticeTemplate+'\n\n'+extra));
  await byButton(notice, '返回编辑').click();
  await note.fill('补充已调整。');
  await summary.fill('两条进展，请复核。');
  await byButton(notice, '生成预览').click();
  await byButton(notice, '核对发送').click();
  await byButton(notice, '返回编辑').waitFor();
  assert.equal(fixture.project.notifications, 0);
  assert.ok((await notice.innerText()).includes('两条进展，请复核。\n\n补充已调整。'));
  assert.ok(!(await notice.innerText()).includes(extra));
  await shot('manual-summary');
  fixture.project.loseNext = true;
  await byButton(notice, '确认发送到 1 个群').click();
  await byButton(notice, '核对原回执').click();
  await notice.getByText('平台已接收').waitFor();
  assert.equal(fixture.project.notifications, 1);
  await byButton(notice, '完成').click();
  check('separate notification preview, edited copy, explicit confirmation, lost response followed by GET only');
  await byButton(basket, '清空材料').click();
  await openDetail('one');
  await detail.getByTestId('requirement-originals').click();
  await byButton(detail, '查看 群聊截图.png').scrollIntoViewIfNeeded();
  await shot('record-context');
  await detail.getByRole('checkbox', { name: '选择原话 小林' }).click();
  await basket.getByLabel('需求 1', { exact: true }).waitFor();
  await detail.getByRole('checkbox', { name: '选择需求说明' }).click();
  await back();
  await choose('tapd');
  const issue = fixture.state.issues[0];
  await page.getByTestId('tapd-expand-' + issue.id).click();
  await page.getByTestId('issue-change-status').waitFor();
  const tapdRow = page.getByTestId('tapd-issue-' + issue.id);
  await byButton(tapdRow, '查看 复现报告.pdf').click();
  await media.getByText(/PDF 文件/).waitFor();
  assert.equal(await byButton(media, '打开钉钉原表').count(), 0);
  await byButton(media, '关闭').last().click();
  assert.equal(fixture.state.requests.filter((r) => r.url.endsWith('/transitions')).length, 0);
  fixture.project.queryFailure = true;
  await page.getByTestId('tapd-expand-' + issue.id).click({ button: 'right' });
  await shot('tapd-menu');
  await byButton(menu, '查看与修改状态').click();
  const transition = page.getByTestId('issue-transition');
  await transition.getByText(/流转查询失败/).waitFor();
  await shot('tapd-fetch-failed');
  fixture.project.queryFailure = false;
  await byButton(transition, '重新查询流转').click();
  await byButton(transition, '已解决').click();
  assert.ok(await byButton(transition, '确认修改 TAPD').isDisabled());
  await transition.getByLabel('处理说明').fill('复核文件名');
  await shot('tapd-manual');
  fixture.project.transitionFailure = { code: 409, message: 'issue_version_conflict' };
  await byButton(transition, '确认修改 TAPD').click();
  await transition.getByText(/未提交.*缺陷状态已变化/).waitFor();
  assert.equal(fixture.project.transitions, 0);
  await byButton(transition, '重新查询流转').click();
  await byButton(transition, '已解决').click();
  await transition.getByLabel('处理说明').fill('重新核对现场');
  fixture.project.loseNext = true;
  await byButton(transition, '确认修改 TAPD').click();
  await transition.getByText(/结果待核对/).waitFor();
  await shot('tapd-uncertain');
  await byButton(transition, '关闭').last().click();
  await page.getByTestId('tapd-issue-' + issue.id + '-status').click();
  await byButton(transition, '核对原回执').waitFor();
  assert.equal(await byButton(transition, '确认修改 TAPD').count(), 0);
  await byButton(transition, '核对原回执').click();
  await transition.getByText('已读回 · resolved').waitFor();
  assert.equal(fixture.project.transitions, 1);
  await byButton(transition, '关闭').last().click();
  await page
    .getByTestId('tapd-issue-' + issue.id)
    .getByText('已解决', { exact: true })
    .first()
    .waitFor();
  await page.getByTestId('tapd-select-' + issue.id).click();
  await basket.getByLabel('缺陷 1', { exact: true }).waitFor();
  await choose('group');
  await page.getByPlaceholder('搜索群聊天').fill('文件列表出现');
  await page.getByTestId('group-chat-panel').getByTestId('topic-message-message-1').click();
  await shot('group');
  await choose('chat');
  await page.getByPlaceholder('搜索话题').fill('下载附件');
  await page.getByTestId('topic-expand-topic-3').click();
  await page.getByTestId('topic-detail-topic-3').waitFor();
  await shot('topic-inline');
  await page.getByTestId('topic-expand-topic-3').click();
  await page.getByTestId('topic-row-topic-3-more').tap();
  await byButton(menu, '选择材料').tap();
  await basket.getByLabel('来源 2', { exact: true }).waitFor();
  await shot('topics');
  await page.getByTestId('topic-expand-topic-3').click({ button: 'right' });
  await byButton(menu, '发送到会话').click();
  await page.getByTestId('topics-send-dialog').waitFor();
  assert.equal(fixture.project.transitions, 1);
  assert.equal(fixture.requirements.writes, 4);
  await dialog.getByTestId('requirement-material-one').waitFor();
  await dialog.getByTestId('tapd-material-' + issue.id).waitFor();
  await dialog.getByTestId('topic-content-row-message-3').waitFor();
  assert.equal(await dialog.getByTestId('topic-content-row-message-1').count(), 1);
  await dialog.getByTestId('topics-send-note').fill('只核对并汇总，勿修改业务。');
  await shot('mixed');
  await fit(dialog);
  await dialog.getByTestId('topics-model').scrollIntoViewIfNeeded();
  for (const width of [320, 360, 390, 480, 1440]) {
    await resize(width);
    await fit(dialog);
    await shot('send-' + width);
  }
  await byButton(dialog, '返回').click();
  assert.equal(fixture.requirements.writes, 4);
  for (const width of [320, 390]) {
    await resize(width);
    for (const [tab, id] of [
      ['chat', 'topic-row-topic-3'],
      ['tapd', 'tapd-issue-' + issue.id],
      ['requirements', 'requirement-one'],
    ]) {
      await choose(tab);
      await page.getByTestId(id + '-more').tap();
      await byButton(menu, '发送到会话').waitFor();
      await fit(menu);
      await shot(tab + '-menu-' + width);
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'hidden' });
    }
  }
  await resize(1440);
  check(
    'three row menus fit mobile screens and failed query, refused transition and lost receipt have distinct recovery actions',
  );
  await choose('tapd');
  fixture.project.writable = false;
  await page.getByTestId('tapd-refresh').click();
  const panelTapd = page.getByTestId('tapd-issues-panel');
  await page.getByTestId('tapd-issue-' + issue.id + '-status').click();
  await transition.getByText('仅支持原站处理', { exact: true }).waitFor();
  await byButton(panelTapd, '在 TAPD 查看').waitFor();
  assert.equal(await byButton(transition, '确认修改 TAPD').count(), 0);
  await shot('tapd-read-only');
  await byButton(transition, '关闭').last().click();
  check('TAPD read-only retains the original-site link without a write control');
  assert.equal(fixture.project.notifications, 1);
  assert.equal(fixture.project.transitions, 1);
  check('TAPD required fields, readback, mixed 4-way selection, deduplicated messages, manual cancel without sending');
  // Test with more rows than one status RPC can carry, including a title-only
  // row and a broken image. Never make a real service connection here.
  await byButton(basket, '清空材料').click();
  const template = fixture.requirements.records.find((row) => row.id === 'one');
  const rows = Array.from({ length: 30 }, (_, i) => ({
    ...template,
    id: 'bulk' + i,
    recordId: 'bulk' + i,
    title: '批量状态测试 ' + (i + 1),
    descriptionText: i ? '一条独立的测试需求' : '',
    inlineImages: [],
    materials: i === 1 ? template.materials : [],
    status: '待处理',
    effectiveStatus: '待处理',
  }));
  fixture.requirements.pageSize = 30;
  fixture.requirements.records.splice(0, fixture.requirements.records.length, ...rows);
  fixture.requirements.originals.delete('attachment');
  await choose('requirements');
  await page.getByTestId('requirements-refresh').click();
  await page.getByTestId('requirement-select-bulk0').waitFor();
  await resize(390);
  const selectAll = page.getByTestId('requirements-select-page');
  const bulkButton = page.getByTestId('requirements-update-selected');
  const reads = () => fixture.state.requests.filter(({ url }) => url.includes('/capability-bindings')).length;
  const baseline = reads();
  await page.getByTestId('requirement-select-bulk0').tap();
  await page.getByTestId('requirement-select-bulk1').tap();
  await bulkButton.getByText('批量改状态 · 2').waitFor();
  assert.equal(await selectAll.getAttribute('aria-checked'), 'mixed');
  await selectAll.tap();
  await bulkButton.getByText('批量改状态 · 30').waitFor();
  assert.equal(await selectAll.getAttribute('aria-checked'), 'true');
  assert.ok(await bulkButton.isEnabled());
  await fit(panel);
  await shot('bulk-selected');
  await selectAll.tap();
  assert.equal(await selectAll.getAttribute('aria-checked'), 'false');
  await selectAll.tap();
  await bulkButton.tap();
  await byButton(statusDialog, '进行中').click();
  await shot('bulk-confirm');
  assert.equal(reads(), baseline);
  const before = fixture.requirements.writes;
  await page.getByTestId('requirements-status-confirm').click();
  await statusDialog.getByText('已写入并读回确认', { exact: true }).waitFor();
  assert.equal(fixture.requirements.writes - before, 30);
  assert.ok(rows.every((row) => row.status === '进行中'));
  assert.equal(fixture.project.notifications, 1);
  await byButton(statusDialog, '关闭').last().click();
  fixture.requirements.lostWriteReply = true;
  await bulkButton.click();
  await byButton(statusDialog, '待测试').click();
  await page.getByTestId('requirements-status-confirm').click();
  await statusDialog.getByText('结果待核对，请勿重新提交').waitFor();
  await byButton(statusDialog, '核对原回执').click();
  await statusDialog.getByText('部分更新完成', { exact: true }).waitFor();
  await statusDialog.getByText('已确认 1 / 30 条').waitFor();
  assert.equal(fixture.requirements.writes - before, 31);
  assert.equal(fixture.project.notifications, 1);
  assert.deepEqual(report.pageErrors, []);
  check(
    'local selection and clear including title-only and unavailable image, all 30 rows in one confirmation, unknown stops without replay',
  );
  report.ok = true;
} catch (error) {
  report.error = error.stack || String(error);
  console.error(report.error.slice(0, 340), report.error.split('\n').at(-1));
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
