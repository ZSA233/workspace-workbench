import {verifyImageLightbox} from './verify-image-lightbox.mjs';
/** Actual isolated Paseo UI + HTTP archive fixture; no model or normal deployment. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { chromium } from 'playwright';
import { DaemonClient } from '@getpaseo/client/internal/daemon-client';
import { createPaseoApi } from '@getpaseo/client';
import { createHash } from 'node:crypto';
import WebSocket from 'ws';
import { backendRequest } from '../server/backend-supervisor.ts';
import { startArchiveFixture } from '../tests/helpers/archive-service.ts';
import { fixturePng } from '../tests/helpers/raster.ts';
import { openIsolatedWorkbench, selectGlobalWorkbenchProject } from './ui-project-selection.mjs';
import {verifyMessageParts} from './verify-topic-message-parts.mjs';

const plugin = resolve(import.meta.dirname, '..');
const output = process.env.WORKBENCH_VERIFY_OUTPUT || mkdtempSync(join(tmpdir(), 'wb-topics-ui-'));
mkdirSync(output, { recursive: true });
const fixture = await startArchiveFixture();
const nativeMediaExperiment=process.env.WORKBENCH_VERIFY_NATIVE_MEDIA_EXPERIMENT==='1';
fixture.state.topics[0].question = fixture.state.topics[0].title;
fixture.state.topics[0].title = '[图片消息](mediaId=$truncated';
fixture.state.topics[0].updatedAt = new Date(2026, 10, 19, 16, 20).getTime();
fixture.state.topics[0].messages[0].displayText = fixture.state.topics[0].messages[0].text;
fixture.state.topics[0].messages[0].text = '[图片消息](mediaId=$image-1)' + fixture.state.topics[0].messages[0].text;
// A generic upstream label must not disable the ordinary image send flow.
fixture.state.topics[0].messages[0].assets[0].mimeType = 'image';
fixture.state.topics[0].messages[0].createdAt = fixture.state.topics[0].updatedAt;
fixture.state.context.displayText = fixture.state.context.text;
fixture.state.context.text = '[图片消息](mediaId=$context-image)' + fixture.state.context.text;
fixture.state.context.assets = [{ id: 'context-image', kind: 'image', mimeType: 'image/png', state: 'ready', name: 'context.png' }];
fixture.state.assetBytes.set('context-image', { bytes: fixture.image, mimeType: 'image/png' });
const unformedChat={...structuredClone(fixture.state.context),id:'unformed-chat',version:'unformed-v1',text:'群里新提出的翻译问题，还没有形成话题。',displayText:undefined,
  createdAt:Math.max(...fixture.state.topics.flatMap(topic=>topic.messages.map(message=>message.createdAt)))+3600000,
  assets:[{id:'group-original',name:'群聊截图.png',mimeType:'image/png',state:'ready'}]};
fixture.state.chatMessages.push(unformedChat);
fixture.state.assetBytes.set('group-original',{bytes:fixture.image,mimeType:'image/png'});
fixture.state.issues[0].title = '【后台-附件管理】下载报告后，保存弹窗的文件名显示为空，无法区分不同版本';
fixture.state.issues[1].status = '已解决';
fixture.state.topics[1].status = 'closed';
const videoTopic=fixture.state.topics[3],videoMessage=videoTopic.messages[0];
videoTopic.title='视频播放与镜像反馈';
videoMessage.text='fileName=mmexport123.mp4\nurl: @opaque-native-video';
videoMessage.assets=[{id:'video-original',name:'attachment',mimeType:'video',state:'pending'}];
for(let index=1;index<=8;index++)videoTopic.messages.push({...videoMessage,id:'video-followup-'+index,version:'video-followup-version-'+index,createdAt:videoMessage.createdAt+index*60000,text:'后续讨论 '+index,assets:[]});
videoTopic.messageCount=videoTopic.messages.length;
const host = spawn(process.execPath, [join(plugin, 'scripts/verify-live.mjs')], {
  env: { ...process.env, WORKBENCH_LIVE_UI: '1', WORKBENCH_LIVE_TOPICS: '1', WORKBENCH_LIVE_CHAT_MEDIA: nativeMediaExperiment?'1':'0', WORKBENCH_VERIFY_OUTPUT: output },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '', ui, browser, page, client;
const pendingTopicReads = new Set();
const exited = new Promise(resolveExit => host.once('exit', resolveExit));
host.stderr.on('data', bytes => { logs += bytes; });
const ready = new Promise((yes, no) => {
  const timer = setTimeout(() => no(Error('isolated host readiness timeout')), 120000);
  createInterface({ input: host.stdout }).on('line', line => {
    logs += line + '\n';
    try { const value = JSON.parse(line); if (value.kind === 'ui-ready') { clearTimeout(timer); yes(value); } } catch {}
  });
  void exited.then(code => { clearTimeout(timer); no(Error('isolated host exited ' + code)); });
});
const report = { kind: 'actual-isolated-paseo-topics-ui', output, browser: 'Playwright: Browser plugin not available',
  checks: [], screenshots: [], pageErrors: [], console: [], fidelity: [] };
const check = text => { report.checks.push(text); console.log(JSON.stringify({ check: text })); };
function browserExecutable() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
  if (existsSync(chromium.executablePath())) return chromium.executablePath();
  const cache = process.platform === 'darwin' ? join(homedir(), 'Library/Caches/ms-playwright') : join(homedir(), '.cache/ms-playwright');
  for (const name of readdirSync(cache).filter(name => name.startsWith('chromium_headless_shell-')).sort().reverse()) {
    const file = join(cache, name, process.platform === 'darwin' ? 'chrome-headless-shell-mac-arm64/chrome-headless-shell' : 'chrome-headless-shell-linux64/chrome-headless-shell');
    if (existsSync(file)) return file;
  }
  throw Error('No installed Playwright executable');
}
async function shot(name) {
  const file = join(output, name + '.png');
  await page.getByTestId('workbench-topics-panel').screenshot({ path: file });
  report.screenshots.push(file);
}
async function settleTopicReads() {
  for (const deadline = Date.now() + 10000; Date.now() < deadline;) {
    if (!pendingTopicReads.size) {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      if (!pendingTopicReads.size) return;
    }
    await page.waitForTimeout(25);
  }
  throw Error('topic reads did not settle');
}
const renderedText = locator => locator.evaluate(element => {
  const style = getComputedStyle(element);
  return { size: parseFloat(style.fontSize), weight: Number(style.fontWeight), color: style.color, align: style.textAlign, x: element.getBoundingClientRect().left };
});
try {
  ui = await ready; report.url = ui.url;
  client = new DaemonClient({ url: ui.url.replace('http:', 'ws:') + '/ws', clientId: 'topics-ui', clientType: 'mcp', reconnect: { enabled: false },
    webSocketFactory: (url, options) => new WebSocket(url, options?.protocols, { headers: options?.headers }) });
  await client.connect();
  const config = join(ui.project, 'project.json');
  const rpc = (name, input = {}) => client.invokePluginRpc('workspace-workbench-paseo', name, { projectConfig: config, extensionId: 'project-communications', ...input });
  await rpc('workspace.workbench.communications-connection', { action: 'configure', revision: 1, connection: {
    endpoint: fixture.url, projectId: 'legacy-unused', libraryId: 'default', watchedGroups: [{ sourceId: 'dingtalk:fixture', channelId: 'feedback' }],
  }, token: fixture.token });
  const created = await backendRequest(join(ui.project, 's.sock'), 'workspace.create', { name: 'topics-dev', repositories: ['one'] }, 30000);
  assert.ok(created.ok, JSON.stringify(created));
  const fixtureBindings = { schemaVersion: 'workspace.workbench.agent-bindings/v2', bindings: [{
    workspaceId: created.result.id, agentId: 'archive-fixture-worker', relationship: 'independent', paseoWorkspaceId: 'fixture-host',
    cwd: created.result.treePath, provider: 'fixture', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  }] };
  browser = await chromium.launch({ headless: true, executablePath: browserExecutable() });
  page = await browser.newPage({ viewport: { width: 1448, height: 1120 }, locale: 'zh-CN', colorScheme: 'dark' });
  let loseNextTopicSend = false, lostTopicResponses = 0;
  await page.routeWebSocket(/\/ws(?:\?|$)/, socket => {
    const server = socket.connectToServer(), pending = new Set();
    socket.onMessage(message => {
      try {
        const envelope = JSON.parse(String(message)), value = envelope.type === 'session' ? envelope.message : envelope;
        if (value.type === 'plugin.rpc.invoke.request' && value.method === 'workspace.workbench.archive-topics' && ['list', 'read'].includes(value.input?.request?.action)) pendingTopicReads.add(value.requestId);
        if (loseNextTopicSend && value.type === 'plugin.rpc.invoke.request' && value.method === 'workspace.workbench.archive-topics-delivery' && value.input?.request?.action === 'send') {
          pending.add(value.requestId); loseNextTopicSend = false;
        }
      } catch {}
      server.send(message);
    });
    server.onMessage(message => {
      try {
        const envelope = JSON.parse(String(message)), value = envelope.type === 'session' ? envelope.message : envelope;
        if (value.payload?.requestId) pendingTopicReads.delete(value.payload.requestId);
        if (value.type === 'plugin.rpc.invoke.response' && pending.delete(value.payload.requestId)) {
          lostTopicResponses++;
          const response = {type:'rpc_error',payload:{requestId:value.payload.requestId,requestType:'plugin.rpc.invoke.request',code:'handler_error',error:'fixture_acknowledgement_lost_after_dispatch'}};
          socket.send(JSON.stringify(envelope.type === 'session' ? {...envelope,message:response} : response));
          return;
        }
      } catch {}
      socket.send(message);
    });
  });
  page.setDefaultTimeout(20000);
  page.on('pageerror', error => report.pageErrors.push(error.message));
  page.on('console', message => { if (['error', 'warning'].includes(message.type())) report.console.push(message.text()); });
  await openIsolatedWorkbench(page, ui.url, 'a');
  assert.equal(await page.getByText(/^(审核集|Review set|Agent 审核|Agent Review)$/).filter({ visible: true }).count(), 0);
  await page.getByText('话题', { exact: true }).filter({ visible: true }).first().click();
  const panel = page.getByTestId('workbench-topics-panel');
  await panel.waitFor();
  await page.getByTestId('topics-enable').getByText('启用话题', { exact: true }).waitFor();
  assert.equal(fixture.state.requests.some(request => /\/topics(?:[/?]|$)/.test(request.url)), false,
    'the visible disabled entry must not read topic originals');
  const beforeEnable = await rpc('workspace.workbench.communications-connection', { action: 'read' });
  assert.deepEqual(beforeEnable.connection.watchedGroups, [{ sourceId: 'dingtalk:fixture', channelId: 'feedback' }]);
  await shot('topics-disabled-entry');
  await page.getByTestId('topics-enable').click();
  await page.getByTestId('topic-row-topic-1').waitFor();
  check('a disabled project keeps its topic tab and followed groups; activation opens existing topics without changing scope');
  assert.equal(await panel.getByText(/DWS|模型与预算|需求台账|自动回复/).count(), 0);
  check('actual plugin renders the topics entry with no collection/model/requirements UI');
  if(process.env.WORKBENCH_VERIFY_MESSAGE_PARTS_ONLY==='1'){
    await createPaseoApi(client).agents.create({cwd:ui.project,config:{provider:'codex/recovery-fixture'},title:'档案材料验收会话'});
    await verifyMessageParts({page,fixture,ui,report,check,shot});
    assert.equal(report.pageErrors.length,0,JSON.stringify(report.pageErrors));report.ok=true;
  }else{
  const chatTab = panel.getByRole('tab', { name: '钉钉话题', exact: true });
  const tapdTab = panel.getByRole('tab', { name: 'TAPD 缺陷', exact: true });
  assert.equal(await chatTab.getAttribute('aria-selected'), 'true');
  assert.equal(fixture.state.requests.some(request => request.url.includes('/sources/tapd')), false);
  fixture.state.issueMachineRead = false;
  await tapdTab.click();
  await panel.getByText('档案服务尚未开放 TAPD 读取', { exact: true }).waitFor();
  await panel.getByRole('button', { name: '配置档案服务公网地址', exact: true }).click();
  const archiveSettings = page.getByTestId('communications-settings-dialog');
  const publicUrl = 'https://access.example.test/communications/';
  await archiveSettings.getByTestId('communications-public-url').fill(publicUrl);
  await archiveSettings.getByRole('button', { name: '保存', exact: true }).click();
  await archiveSettings.getByRole('button', { name: '完成', exact: true }).click();
  const connection = await rpc('workspace.workbench.communications-connection', { action: 'read' });
  assert.equal(connection.connection.publicUrl, publicUrl);
  assert.equal(connection.connection.endpoint, fixture.url);
  await tapdTab.click();
  const target = publicUrl + '?view=plugin&provider=tapd&page=issues&library=default';
  await page.context().route('https://access.example.test/**', route => route.fulfill({ body: 'Archive browser fixture' }));
  const browserPage = page.context().waitForEvent('page');
  await panel.getByRole('button', { name: '打开档案服务', exact: true }).click();
  const opened = await browserPage;
  await opened.waitForURL(target);
  await opened.close();
  check('TAPD opens the HTTPS archive gateway with its path prefix from the actual plugin');
  await chatTab.click();
  await page.getByTestId('topic-select-topic-2').click();
  await page.getByTestId('topic-basket-topic-2').waitFor();
  fixture.state.issueMachineRead = true;
  await tapdTab.click();
  await page.getByTestId('tapd-refresh').click();
  const [issue, secondIssue] = fixture.state.issues;
  const issueRow = page.getByTestId('tapd-issue-' + issue.id);
  const secondRow = page.getByTestId('tapd-issue-' + secondIssue.id);
  await issueRow.getByText('处理中', { exact: true }).waitFor();
  await issueRow.getByText(/ · .*\d{2}:\d{2}$/).waitFor();
  assert.equal(await tapdTab.getAttribute('aria-selected'), 'true');
  await panel.getByRole('button', { name: '更多缺陷', exact: true }).click();
  await secondRow.getByText('已解决', { exact: true }).waitFor();
  const tapdTitle = await renderedText(issueRow.getByText(issue.title, { exact: true }));
  assert.equal(tapdTitle.align, 'left');
  const secondTitle = secondRow.getByText(secondIssue.title, { exact: true });
  const settledTitle = await renderedText(secondTitle);
  const activeStatus = await renderedText(issueRow.getByText('处理中', { exact: true }));
  assert.notEqual(settledTitle.color, tapdTitle.color);
  assert.ok(settledTitle.weight < tapdTitle.weight);
  const settledStatus = await renderedText(secondRow.getByText('已解决', { exact: true }));
  assert.notEqual(settledStatus.color, activeStatus.color);
  for (const label of ['已关闭', '已完成']) {
    secondIssue.status = label;
    await page.getByTestId('tapd-refresh').click();
    await secondRow.getByText(label, { exact: true }).waitFor();
    assert.equal((await renderedText(secondTitle)).color, settledTitle.color);
    assert.equal((await renderedText(secondTitle)).weight, settledTitle.weight);
    assert.equal((await renderedText(secondRow.getByText(label, { exact: true }))).color, settledStatus.color);
  }
  for (const label of ['新建', '重新打开']) {
    secondIssue.status = label;
    await page.getByTestId('tapd-refresh').click();
    await secondRow.getByText(label, { exact: true }).waitFor();
    assert.equal((await renderedText(secondTitle)).color, tapdTitle.color);
    assert.equal((await renderedText(secondTitle)).weight, tapdTitle.weight);
    assert.equal((await renderedText(secondRow.getByText(label, { exact: true }))).color, activeStatus.color);
  }
  secondIssue.status = '已关闭';
  await page.getByTestId('tapd-refresh').click();
  await secondRow.getByText('已关闭', { exact: true }).waitFor();
  assert.notEqual((await renderedText(secondTitle)).color, tapdTitle.color);
  await page.getByTestId('tapd-expand-' + issue.id).click();
  const issueDetail = page.getByTestId('tapd-detail-' + issue.id);
  const description = issueDetail.getByText(issue.body, { exact: true });
  await description.waitFor();
  const descriptionStyle = await renderedText(description);
  assert.equal(descriptionStyle.align, 'left');
  const detailLabel = await renderedText(issueDetail.getByText('缺陷描述', { exact: true }));
  const detailFrame = await issueDetail.getByTestId('topic-detail-content').evaluate(element => {
    const css = getComputedStyle(element); return { border: css.borderLeftWidth, padding: css.paddingLeft };
  });
  assert.ok(tapdTitle.size > descriptionStyle.size && descriptionStyle.size > detailLabel.size);
  assert.ok(detailLabel.x > tapdTitle.x && detailLabel.color !== tapdTitle.color);
  await shot('tapd-issue-hierarchy-desktop');
  const issueSearch = panel.getByRole('textbox', { name: '搜索缺陷标题或编号', exact: true });
  await issueSearch.fill(secondIssue.number);
  await issueRow.waitFor({ state: 'hidden' });
  await secondRow.waitFor();
  await issueSearch.fill(issue.number);
  await secondRow.waitFor({ state: 'hidden' });
  await page.getByTestId('tapd-select-' + issue.id).click();
  await issueRow.getByText(issue.body, { exact: true }).waitFor();
  await issueRow.getByRole('checkbox', { name: '选择缺陷描述', exact: true, checked: true }).waitFor();
  assert.equal(await issueRow.getByRole('checkbox', { name: /选择评论/ }).getAttribute('aria-checked'), 'false');
  await issueRow.getByRole('checkbox', { name: '选择 复现报告.pdf', exact: true }).click();
  await issueRow.getByRole('button', { name: '查看 复现截图.png', exact: true }).click();
  const issueImage = page.getByRole('dialog', { name: '复现截图.png', exact: true });
  await issueImage.getByRole('img', { name: '复现截图.png', exact: true }).waitFor();
  await verifyImageLightbox(page,issueImage);
  await issueImage.getByRole('button', { name: '关闭', exact: true }).click();
  await shot('tapd-topics-desktop');
  await page.setViewportSize({ width: 390, height: 900 });
  await page.waitForFunction(() => {
    const bounds = id => document.querySelector('[data-testid="' + id + '"]')?.getBoundingClientRect();
    const panel = bounds('workbench-topics-panel'), tab = bounds('topics-source-tapd'), send = bounds('topics-send');
    return panel && tab && send && panel.left >= -1 && panel.right <= innerWidth + 1 &&
      tab.right <= panel.right + 1 && send.right <= panel.right + 1;
  });
  await shot('tapd-topics-phone');
  await page.getByTestId('topics-send').click();
  const mixed = page.getByTestId('topics-send-dialog');
  await mixed.getByTestId('tapd-material-' + issue.id).waitFor();
  const mixedText = await mixed.innerText();
  assert.ok(mixedText.includes(issue.body) && mixedText.includes(fixture.state.topics[1].messages[0].text));
  assert.equal(mixedText.includes(issue.comments[0].text) || mixedText.includes(issue.attachments[1].name), false);
  const mixedScreenshot = join(output, 'tapd-topics-mixed-confirmation.png');
  await mixed.screenshot({ path: mixedScreenshot });
  report.screenshots.push(mixedScreenshot);
  await mixed.getByRole('button', { name: '返回', exact: true }).click();
  await page.setViewportSize({ width: 1448, height: 1120 });
  issue.version = 'revision-2';
  await page.getByTestId('tapd-refresh').click();
  await issueRow.getByText('有更新', { exact: true }).waitFor();
  assert.equal(await issueRow.getByRole('checkbox', { name: '选择缺陷描述', exact: true }).isEnabled(), true);
  assert.equal(await issueRow.getByText('缺陷有更新，请重新选材', { exact: true }).count(), 0);
  await chatTab.click();
  await page.getByTestId('tapd-basket-' + issue.id).waitFor();
  await panel.getByRole('button', { name: '清空材料', exact: true }).click();
  check('source tabs support TAPD authorization status, versioned originals and mixed materials on desktop and phone');
  const container = page.getByTestId('workbench-project-panel').filter({ visible: true }).first();
  const savedStyle = await container.getAttribute('style');
  try {
    await container.evaluate(el => Object.assign(el.style, { width: '320px', minWidth: '320px', maxWidth: '320px', alignSelf: 'flex-start' }));
    const header = panel.getByTestId('topic-expand-topic-1');
    const title = header.getByText('文件列表错误提示挤压布局', {exact: true});
    const time = header.getByText(/ · 已确认 · /);
    await title.waitFor();
    await page.waitForFunction(node => node.isConnected && node.getBoundingClientRect().height > 0 &&
      node.getBoundingClientRect().height <= 21, await title.elementHandle(), { timeout: 5000 });
    assert.equal(await container.evaluate(el=>el.clientWidth), 320);
    assert.ok(await time.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    assert.equal(await header.getAttribute('aria-expanded'), 'false');
    await container.screenshot({path: join(output, 'topic-record-320.png'), animations:'disabled'});
  } finally {
    await container.evaluate((el, style) => style === null ? el.removeAttribute('style') : el.setAttribute('style', style), savedStyle);
  }
  check('at 320px the sample topic fits one title line and displays its source, confirmation and time');
  await page.getByTestId('topic-expand-topic-1').click();
  await page.getByTestId('topic-message-message-1').waitFor();
  await page.getByTestId('topic-original-message-message-1').getByRole('img',{name:'image-1.png',exact:true}).waitFor();
  await page.getByTestId('topic-original-message-message-2').getByRole('img',{name:'image-2.png',exact:true}).waitFor();
  check('each original message renders its own media below the text, before the next speaker');
  const chatRow = page.getByTestId('topic-row-topic-1');
  const chatTitle = chatRow.getByText('文件列表错误提示挤压布局', { exact: true });
  const chatBody = chatRow.getByText(fixture.state.topics[0].messages[0].displayText, { exact: true });
  assert.equal((await renderedText(chatTitle)).size, tapdTitle.size);
  assert.equal((await renderedText(chatBody)).size, descriptionStyle.size);
  assert.equal((await renderedText(chatTitle)).align, 'left');
  assert.equal((await renderedText(chatBody)).align, 'left');
  assert.deepEqual(await chatRow.getByTestId('topic-detail-content').evaluate(element => {
    const css = getComputedStyle(element); return { border: css.borderLeftWidth, padding: css.paddingLeft };
  }), detailFrame);
  await chatRow.getByText(/ · 已确认 · /).waitFor();
  assert.equal((await renderedText(chatRow.getByText('跟进中', { exact: true }))).color, activeStatus.color);
  const finishedTopic = fixture.state.topics[1], finishedRow = page.getByTestId('topic-row-topic-2');
  const finishedTitle = finishedRow.getByText(finishedTopic.title, { exact: true });
  for (const [status, label] of [['closed', '已关闭'], ['resolved', '已解决'], ['completed', '已完成']]) {
    finishedTopic.status = status;
    await page.getByTestId('topics-refresh').click();
    await finishedRow.getByText(label, { exact: true }).waitFor();
    await finishedRow.getByText(/ · 已确认 · /).waitFor();
    assert.equal((await renderedText(finishedTitle)).color, settledTitle.color);
    assert.equal((await renderedText(finishedTitle)).weight, settledTitle.weight);
    assert.equal((await renderedText(finishedRow.getByText(label, { exact: true }))).color, settledStatus.color);
  }
  finishedTopic.status = 'open';
  await page.getByTestId('topics-refresh').click();
  await finishedRow.getByText('跟进中', { exact: true }).waitFor();
  assert.equal((await renderedText(finishedTitle)).color, tapdTitle.color);
  assert.equal((await renderedText(finishedTitle)).weight, tapdTitle.weight);
  finishedTopic.status = 'closed';
  await page.getByTestId('topics-refresh').click();
  await finishedRow.getByText('已关闭', { exact: true }).waitFor();
  await shot('dingtalk-topic-hierarchy-desktop');
  check('DingTalk and TAPD share hierarchy and attention: resolved, closed and completed work is muted and lighter; new and reopened work regains attention without changing original status labels');
  assert.equal((await panel.innerText()).includes('mediaId='), false);
  assert.ok((await page.getByTestId('topic-row-topic-1').innerText()).includes('11-19 16:20'));
  await page.getByTestId('topic-message-message-1').click();
  await page.getByTestId('topic-basket-topic-1').getByRole('img', { name: 'image-1.png', exact: true }).waitFor();
  assert.equal(await page.getByTestId('topics-preview').count(), 0, 'the redundant eye action is removed');
  await page.getByTestId('topics-send').click();
  const initialPreview = page.getByTestId('topics-send-dialog');
  await initialPreview.getByRole('img', { name: 'image-1.png', exact: true }).waitFor();
  assert.equal((await initialPreview.innerText()).includes('mediaId='), false);
  await page.getByTestId('topics-edit-message-1').click();
  const firstSource=fixture.state.topics[0].messages[0].text;
  await page.getByTestId('topics-edit-text-message-1').fill('我补充了一段说明，原始归档不应变化。');
  assert.equal(fixture.state.topics[0].messages[0].text,firstSource);
  await initialPreview.getByRole('button',{name:'返回',exact:true}).click();
  await page.getByTestId('topics-send').click();
  assert.ok((await initialPreview.innerText()).includes('我补充了一段说明'));
  await page.getByTestId('topics-reset-message-1').click();
  assert.ok((await initialPreview.innerText()).includes('文件列表出现长错误提示后'));
  check('per-message edits survive closing confirmation, can be restored, and never change the archive original');
  await page.getByTestId('topics-send-note').fill('本次先定位问题，不修改代码。');
  await initialPreview.getByRole('button', { name: '返回', exact: true }).click();
  await page.getByTestId('topics-send').click();
  assert.equal(await page.getByTestId('topics-send-note').inputValue(), '本次先定位问题，不修改代码。');
  const frozenRoot = join(ui.project, 'state', 'extensions', 'topic-materials');
  assert.equal(existsSync(frozenRoot) && readdirSync(frozenRoot).some(name => name.endsWith('.json')), false,
    'opening and closing confirmation must not freeze or dispatch anything');
  await initialPreview.getByRole('button', { name: '返回', exact: true }).click();
  check('send opens a material confirmation with an optional per-send note; closing keeps the draft and creates no conversation or delivery');
  await page.getByTestId('topic-detail-topic-1').getByRole('button', { name: '查看上下文', exact: true }).first().click();
  const context = page.getByRole('dialog', { name: '上下文', exact: true });
  await context.getByText('这是原消息前的一条补充，只有主动选择后才交接。', { exact: true }).waitFor();
  assert.equal((await context.innerText()).includes('mediaId='), false);
  await context.getByRole('button', { name: '完成', exact: true }).click();
  check('archive titles, caption-only originals and context display cleanly; older dates are explicit and a checked message previews its image before a target is chosen');
  const nativeSession = await createPaseoApi(client).agents.create({ cwd: ui.project, config: { provider: 'codex/recovery-fixture' }, title: '档案材料验收会话' });
  await page.getByTestId('topics-send').click();
  await page.getByTestId('topics-target').click();
  const targetPicker = page.getByRole('dialog', { name: '目标会话', exact: true });
  await targetPicker.getByRole('button', { name: '档案材料验收会话', exact: true }).click();
  assert.ok((await initialPreview.innerText()).includes('codex · recovery-fixture'));
  await nativeSession.refresh();
  assert.ok(nativeSession.workspaceId);
  const renamedTitle = '【币商中心】钉钉与 TAPD 材料验收会话：按重命名标题查找并保留完整的缺陷上下文';
  await client.setWorkspaceTitle(nativeSession.workspaceId, renamedTitle);
  assert.equal((await nativeSession.refresh()).agent.title, '档案材料验收会话');
  await page.getByTestId('topics-target').click();
  const targetSearch = targetPicker.getByRole('textbox', { name: '搜索此项目会话', exact: true });
  const renamedButton = targetPicker.getByRole('button', { name: renamedTitle, exact: true });
  await renamedButton.waitFor();
  await targetSearch.fill('  币商中心  ');
  await renamedButton.waitFor();
  assert.equal(await renamedButton.evaluate(element => getComputedStyle(element).justifyContent), 'flex-start');
  assert.equal((await renderedText(renamedButton.getByText(renamedTitle, { exact: true }))).align, 'left');
  const targetDesktop = join(output, 'renamed-session-search-desktop.png');
  await targetPicker.screenshot({ path: targetDesktop }); report.screenshots.push(targetDesktop);
  await page.setViewportSize({ width: 390, height: 900 });
  const targetPhone = join(output, 'renamed-session-search-phone.png');
  await targetPicker.screenshot({ path: targetPhone }); report.screenshots.push(targetPhone);
  const titleBox = await renamedButton.getByText(renamedTitle, { exact: true }).boundingBox(), buttonBox = await renamedButton.boundingBox();
  assert.ok(titleBox.x < buttonBox.x + 45 && titleBox.x + titleBox.width <= buttonBox.x + buttonBox.width);
  assert.ok(titleBox.height > 20, 'a long renamed title must wrap inside the phone-sized picker');
  await targetSearch.fill('档案材料验收');
  await renamedButton.waitFor();
  await targetSearch.fill('没有这样的会话标题');
  await targetPicker.getByText('没有匹配的会话，可换个关键词或刷新', { exact: true }).waitFor();
  await client.setWorkspaceTitle(nativeSession.workspaceId, '【更新名称】材料验收');
  await targetSearch.fill('更新名称');
  await targetPicker.getByRole('button', { name: '刷新会话', exact: true }).click();
  await targetPicker.getByRole('button', { name: '【更新名称】材料验收', exact: true }).click();
  await page.getByTestId('topics-target').getByText('【更新名称】材料验收', { exact: true }).waitFor();
  await client.setWorkspaceTitle(nativeSession.workspaceId, '档案材料验收会话');
  await page.setViewportSize({ width: 1448, height: 1120 });
  check('the DingTalk target picker reads sidebar renames on open and refresh, searches new and original titles, shows no-match feedback, and aligns wrapped titles left on desktop and phone');
  await initialPreview.getByRole('button', { name: '返回', exact: true }).click();
  await page.getByRole('button', { name: '清空材料', exact: true }).click();
  await page.getByTestId('topic-select-topic-1').click();
  await page.getByTestId('topic-basket-topic-1').waitFor();
  await panel.getByRole('button', { name: '更多话题', exact: true }).click();
  await page.getByTestId('topic-select-topic-3').click();
  await page.getByTestId('topic-basket-topic-3').waitFor();
  await page.getByRole('img').first().waitFor().catch(() => {});
  await shot('topics-c-desktop');
  check('two topic selections are grouped in the fixed basket with original messages and image thumbnails');
  const footerBefore = await page.getByTestId('topics-basket').boundingBox();
  await page.getByTestId('topic-message-message-1').click();
  assert.equal(await page.getByTestId('topic-basket-topic-1').getByTestId('topic-remove-message-message-1').count(), 0);
  await page.getByTestId('topic-message-message-1').click();
  await page.getByTestId('topic-basket-topic-1').getByRole('button', { name: '移除 image-1.png', exact: true }).click();
  assert.equal(await page.getByTestId('topic-detail-topic-1').getByRole('checkbox', { name: '选择 image-1.png', exact: true }).getAttribute('aria-checked'), 'false');
  await page.getByTestId('topic-detail-topic-1').getByRole('checkbox', { name: '选择 image-1.png', exact: true }).click();
  check('original text and image choices are independent and immediately reflected in source and basket');
  await page.getByTestId('topics-send').click();
  const preview = page.getByTestId('topics-send-dialog');
  await preview.waitFor();
  assert.ok((await preview.innerText()).includes('文件列表出现长错误提示后，目录被往下挤了。'));
  assert.equal((await preview.innerText()).includes('派生分析'), false);
  assert.equal(await page.getByTestId('topics-send-note').inputValue(), '', 'clearing a material batch clears its note');
  await page.getByTestId('topics-send-note').fill('先核对原始图片，再给出排查步骤。');
  await preview.screenshot({ path: join(output, 'topics-send-confirmation.png') });
  await preview.getByRole('button', { name: '返回', exact: true }).click();
  check('preview shows exactly the chosen originals and image thumbnails, excluding optional analysis');
  await page.getByTestId('topics-settings').click();
  const settings = page.getByTestId('communications-settings-dialog');
  await settings.waitFor();
  assert.equal((await settings.innerText()).includes('DWS'), false);
  await settings.getByRole('button', { name: '管理群设置 产研反馈群', exact: true }).waitFor();
  assert.equal(await settings.getByRole('switch',{name:'自动建题'}).count(),0);
  assert.equal(await page.getByTestId('topics-tool-settings').count(),0);
  await settings.getByRole('button', { name: '完成', exact: true }).click();
  check('group policy is read-only and managed by Communications');
  await page.setViewportSize({ width: 760, height: 900 });
  await shot('topics-c-narrow');
  assert.ok(await page.getByTestId('topics-send').isVisible());
  const bounds = await panel.boundingBox(), send = await page.getByTestId('topics-send').boundingBox();
  assert.ok(send.x >= bounds.x && send.x + send.width <= bounds.x + bounds.width + 1);
  await page.getByTestId('topics-send').click();
  await page.getByTestId('topics-send-note').fill('窄屏的本次说明仍然可以编辑。');
  await preview.screenshot({ path: join(output, 'topics-send-confirmation-narrow.png') });
  await preview.getByRole('button', { name: '返回', exact: true }).click();
  check('narrow viewport preserves selected materials, complete primary action and independent scrolling');
  const beforeError = await page.getByTestId('topics-basket').boundingBox();
  fixture.state.failLists = true;
  await page.getByTestId('topics-refresh').click();
  const search = page.getByRole('textbox', { name: '搜索话题', exact: true });
  await search.focus();
  await page.getByTestId('topics-status').getByText('AI 助手暂不可用', { exact: true }).waitFor();
  assert.equal(await search.evaluate(element => element === document.activeElement), true);
  const afterError = await page.getByTestId('topics-basket').boundingBox();
  for (const axis of ['x','y','width','height']) assert.ok(Math.abs(beforeError[axis] - afterError[axis]) < 1, axis + ' moved when an error appeared');
  await shot('topics-c-connection-notice');
  fixture.state.failLists = false;
  await page.getByTestId('topics-refresh').click();
  await page.getByTestId('topics-status').getByText('AI 助手暂不可用', { exact: true }).waitFor({ state: 'hidden' });
  check('background connection failure preserves selected materials, footer geometry and input focus');
  await settleTopicReads();
  // The preceding narrow layout starts with its basket collapsed.
  const expandBasket=page.getByTestId('topics-basket').getByRole('button',{name:'展开材料',exact:true});
  if(await expandBasket.isVisible())await expandBasket.click();
  const selectedBefore = await page.getByTestId('topics-basket-items').innerText();
  fixture.state.topics[0].inputRevision++; fixture.state.topics[0].revision++;
  fixture.state.topics[0].messages.push({ ...fixture.state.topics[0].messages[0], id: 'late-original', text: 'late original must not be selected' });
  // Requery the list without refetching the expanded detail, matching a passive
  // list update. The ordinary refresh already updates both queries together.
  await search.fill(fixture.state.topics[0].title);
  await page.getByRole('button', { name: '读取话题更新', exact: true }).waitFor();
  assert.equal(await page.getByTestId('topics-basket-items').innerText(), selectedBefore);
  assert.equal(await page.getByTestId('topic-message-message-1').isEnabled(), true);
  await page.getByTestId('topic-detail-topic-1').getByRole('button', { name: '查看上下文', exact: true }).first().click();
  await context.getByTestId('topic-message-context-1').click();
  await context.getByRole('button', { name: '完成', exact: true }).click();
  const selectedWithContext = await page.getByTestId('topics-basket-items').innerText();
  await page.getByRole('button', { name: '读取话题更新', exact: true }).click();
  await page.getByRole('button', { name: '读取话题更新', exact: true }).waitFor({ state: 'hidden' });
  assert.equal(await page.getByTestId('topics-basket-items').innerText(), selectedWithContext);
  assert.equal(selectedWithContext.includes('late original must not be selected'), false);
  await search.fill('');
  // A draft can be edited and sent while chat keeps advancing. Only the chosen
  // originals/context are frozen; refreshing is never a destructive reset.
  await page.getByTestId('topic-basket-topic-1').getByTestId('topic-remove-message-message-2').click();
  await page.getByTestId('topics-send').click();
  await page.getByTestId('topics-target').click();
  await targetPicker.getByRole('button', { name: '档案材料验收会话', exact: true }).click();
  const activityNote = '发送已选原文与上下文，后续聊天不加入本次材料。';
  await page.getByTestId('topics-send-note').fill(activityNote);
  await preview.getByRole('img',{name:'context.png',exact:true}).waitFor();
  const approvedContext=structuredClone(fixture.state.context),approvedMessage=structuredClone(fixture.state.topics[0].messages[0]);
  const originalReads=fixture.state.requests.filter(item=>item.url.includes('/assets/context-image')).length;
  Object.assign(fixture.state.context,{version:'edited-after-selection',text:'原文已经被修改，这段新内容没有选中。',displayText:'原文已经被修改，这段新内容没有选中。'});
  Object.assign(fixture.state.topics[0].messages[0],{version:'root-edited-after-selection',text:'root message changed after selection'});
  fixture.state.assetBytes.delete('context-image');
  fixture.state.topics[0].inputRevision++; fixture.state.topics[0].revision++;
  assert.equal((await preview.innerText()).includes('late original must not be selected'), false);
  await preview.screenshot({ path: join(output, 'topics-active-chat-confirmation.png') });
  await page.getByTestId('topics-confirm').click();
  await preview.waitFor({ state: 'hidden' });
  await page.getByTestId('topics-send').getByText('打开会话', { exact: true }).waitFor();
  const frozen = readdirSync(frozenRoot).filter(name => name.endsWith('.json')).map(name => JSON.parse(readFileSync(join(frozenRoot, name), 'utf8')))
    .find(value => value.note === activityNote);
  assert.equal(frozen.state, 'accepted');
  assert.ok(frozen.text.includes(approvedContext.displayText));
  assert.equal(frozen.text.includes('原文已经被修改'),false);
  assert.equal(frozen.text.includes('late original must not be selected'), false);
  assert.equal(frozen.originalTexts.some(item => item.messageId === 'late-original'), false);
  assert.equal(frozen.originalTexts.some(item => item.messageId === 'message-2'), false);
  let actualInput;
  for (const deadline = Date.now() + 20000; Date.now() < deadline;) {
    const records = existsSync(ui.topicsFixtureRoot) ? readdirSync(ui.topicsFixtureRoot).filter(name => name.endsWith('.json')) : [];
    actualInput = records.flatMap(name => JSON.parse(readFileSync(join(ui.topicsFixtureRoot, name), 'utf8')).inputs || []).flat()
      .find(item => item.type === 'text' && item.text.includes(activityNote));
    if (actualInput) break;
    await page.waitForTimeout(50);
  }
  assert.ok(actualInput, 'the actual host provider must receive the selected material');
  assert.ok(actualInput.text.includes(approvedContext.displayText));
  assert.equal(actualInput.text.includes('late original must not be selected'), false);
  assert.equal(fixture.state.requests.filter(item=>item.url.includes('/assets/context-image')).length,originalReads);
  Object.assign(fixture.state.context,approvedContext);Object.assign(fixture.state.topics[0].messages[0],approvedMessage);
  fixture.state.assetBytes.set('context-image',{bytes:fixture.image,mimeType:'image/png'});
  await shot('topics-active-chat-send-accepted');
  check('after selection, upstream text/version changes and an unavailable original do not block delivery; the actual native provider receives the approved context and cached image without rereading it');
  await panel.getByRole('button', { name: '清空材料', exact: true }).click();
  await page.getByTestId('topic-basket-topic-1').waitFor({ state: 'detached' });
  await page.getByTestId('topics-source-group').click();
  const groupPanel=page.getByTestId('group-chat-panel');
  await groupPanel.getByTestId('topic-message-unformed-chat').click();
  await groupPanel.getByRole('img',{name:'群聊截图.png',exact:true}).waitFor();
  await groupPanel.getByRole('button',{name:'更早聊天',exact:true}).click();
  await page.setViewportSize({width:390,height:900});
  await page.waitForFunction(()=>{
    const panel=document.querySelector('[data-testid="group-chat-panel"]')?.getBoundingClientRect(),choice=document.querySelector('[data-testid="group-chat-choice"]')?.getBoundingClientRect();
    return panel&&choice&&panel.left>=-1&&panel.right<=innerWidth+1&&choice.left>=panel.left&&choice.right<=panel.right+1;
  });
  await shot('group-chat-selection-phone');
  await page.getByTestId('topics-source-chat').click();await page.getByTestId('topics-source-group').click();
  await page.getByTestId('topics-send').click();
  await page.getByTestId('topics-target').click();
  await targetPicker.getByRole('button',{name:'档案材料验收会话',exact:true}).click();
  const groupNote='群聊选材验收：无需等待话题形成';
  await page.getByTestId('topics-send-note').fill(groupNote);
  const chosenGroupText=unformedChat.text;
  unformedChat.version='changed';unformedChat.text='later group text must not replace the approved copy';
  fixture.state.assetBytes.delete('group-original');
  await page.getByTestId('topics-confirm').click();await preview.waitFor({state:'hidden'});
  const groupFrozen=readdirSync(frozenRoot).filter(name=>name.endsWith('.json')).map(name=>JSON.parse(readFileSync(join(frozenRoot,name),'utf8'))).find(value=>value.note===groupNote);
  assert.equal(groupFrozen.state,'accepted');assert.ok(groupFrozen.text.includes(chosenGroupText));
  assert.equal(groupFrozen.text.includes('later group text'),false);assert.equal(groupFrozen.assets[0].sha256,fixture.imageHash);
  assert.equal(fixture.state.requests.some(item=>/\/topics\/group-/.test(item.url)),false);
  check('the group-chat source pages and selects raw chat before a topic exists; desktop/phone use the same basket and an actual native session receives the immutable text and loaded image after upstream edits');
  await panel.getByRole('button',{name:'清空材料',exact:true}).click();
  await page.getByTestId('topics-source-chat').click();
  await page.setViewportSize({width:760,height:900});
  await search.fill('');
  await page.getByTestId('topic-select-topic-3').click();
  writeFileSync(join(ui.project, 'state', 'agent-bindings.json'), JSON.stringify(fixtureBindings));
  await page.getByTestId('topics-send').click();
  await page.getByTestId('topics-target').click();
  await targetPicker.getByRole('button', { name: 'topics-dev', exact: true }).click();
  await page.getByTestId('topics-confirm').click();
  await page.getByTestId('topics-confirm').getByText('查回执', { exact: true }).waitFor();
  assert.equal(await page.getByTestId('topics-send-note').isEditable(), false);
  const previewsBefore = readdirSync(join(ui.project, 'state', 'extensions', 'topic-materials')).filter(name => name.endsWith('.json')).length;
  await page.getByTestId('topics-confirm').click();
  const previewsAfter = readdirSync(join(ui.project, 'state', 'extensions', 'topic-materials')).filter(name => name.endsWith('.json')).length;
  assert.equal(previewsBefore, previewsAfter);
  await preview.getByRole('button', { name: '返回', exact: true }).click();
  check('an unavailable fixture worker yields uncertain receipt and queries never create another delivery');
  await page.getByTestId('topics-settings').click();
  await settings.getByRole('button', { name: '停用话题', exact: true }).click();
  await settings.getByRole('button', { name: '完成', exact: true }).click();
  await page.getByTestId('topics-enable').waitFor();
  assert.equal(await page.getByRole('tab', { name: '话题', exact: true }).isVisible(), true);
  const whileDisabled = await rpc('workspace.workbench.communications-connection', { action: 'read' });
  assert.deepEqual(whileDisabled.connection.watchedGroups, beforeEnable.connection.watchedGroups);
  await page.getByTestId('topics-enable').click();
  await page.getByTestId('topic-row-topic-1').waitFor();
  check('disabling leaves the active topic tab in place; re-enabling retains the saved followed-group scope');

  const discoveryBefore = JSON.stringify(fixture.state.groups);
  await page.getByTestId('topics-settings').click();
  const follow = settings.getByRole('checkbox', { name: '关注 产研反馈群', exact: true });
  assert.equal(await follow.getAttribute('aria-checked'), 'true');
  await follow.click();
  await settings.getByRole('button', { name: '保存', exact: true }).click();
  await settings.getByRole('button', { name: '完成', exact: true }).click();
  await page.getByText('此项目尚未关注群', { exact: true }).waitFor();
  await shot('topics-no-followed-groups');
  await page.getByRole('button', { name: '选择关注群', exact: true }).first().click();
  await follow.waitFor();
  assert.equal(await follow.getAttribute('aria-checked'), 'false');
  await follow.click();
  await settings.getByRole('button', { name: '保存', exact: true }).click();
  await settings.getByRole('button', { name: '完成', exact: true }).click();
  await page.getByTestId('topic-row-topic-1').waitFor();
  assert.equal(JSON.stringify(fixture.state.groups), discoveryBefore);
  check('an empty followed-group scope opens actual follow settings; saving a follow restores topics and leaves service discovery policy unchanged');
  await page.getByTestId('topic-expand-topic-1').click();
  await page.getByTestId('topic-message-message-1').click();
  await page.getByTestId('topics-send').click();
  await page.getByTestId('topics-target').click();
  await targetPicker.getByRole('button', { name: '档案材料验收会话', exact: true }).click();
  const existingNote = '请先检查截图中的布局问题，只给出排查建议。';
  await page.getByTestId('topics-send-note').fill(existingNote);
  loseNextTopicSend = true;
  await page.getByTestId('topics-confirm').click();
  await page.getByTestId('topics-confirm').getByText('查回执',{exact:true}).waitFor();
  assert.equal(lostTopicResponses,1);
  assert.equal(await page.getByTestId('topics-send-note').isEditable(),false);
  const frozenBeforeReceipt = readdirSync(frozenRoot).filter(name=>name.endsWith('.json')).length;
  await page.getByTestId('topics-confirm').click();
  await page.getByTestId('topics-send').getByText('打开会话', { exact: true }).waitFor();
  assert.equal(readdirSync(frozenRoot).filter(name=>name.endsWith('.json')).length,frozenBeforeReceipt);
  check('a lost frontend acknowledgement keeps the note and target locked; querying the saved receipt reconciles the accepted send without a second snapshot or dispatch');
  let deliveredImage = false, deliveredNote = false;
  for (const deadline = Date.now() + 20000; Date.now() < deadline;) {
    const records = existsSync(ui.topicsFixtureRoot) ? readdirSync(ui.topicsFixtureRoot).filter(name => name.endsWith('.json')) : [];
    for (const name of records) {
      const record = JSON.parse(readFileSync(join(ui.topicsFixtureRoot, name), 'utf8'));
      for (const item of (record.inputs || []).flat()) {
        if (item.type === 'text' && item.text.includes(existingNote)) deliveredNote = true;
        const bytes = item.type === 'localImage' && item.path ? readFileSync(item.path)
          : item.type === 'image' && typeof item.url === 'string' && item.url.startsWith('data:') ? Buffer.from(item.url.split(',')[1], 'base64') : undefined;
        if (bytes && createHash('sha256').update(bytes).digest('hex') === fixture.imageHash) deliveredImage = true;
      }
    }
    if (deliveredImage && deliveredNote) break;
    await page.waitForTimeout(100);
  }
  assert.equal(deliveredImage, true, 'the actual isolated Paseo host must deliver original image bytes to its local protocol fixture');
  assert.equal(deliveredNote, true, 'the host must deliver the users instructions together with the selected originals');
  await shot('topics-native-send-accepted');
  await page.getByTestId('topics-send').click();
  await page.getByText('RECOVERY_FIXTURE_COMPLETED', { exact: true }).filter({visible:true}).last().waitFor();
  assert.equal(await page.getByTestId('workbench-topics-panel').count(), 0);
  const chatImages=page.getByTestId('topic-chat-images').filter({visible:true}).last();
  await chatImages.getByRole('img').first().waitFor();
  await chatImages.getByRole('button',{name:'查看所选图片 1',exact:true}).click();
  await page.getByRole('dialog',{name:'图片',exact:true}).getByRole('img',{name:'所选原图',exact:true}).waitFor();
  await verifyImageLightbox(page,page.getByRole('dialog',{name:'图片',exact:true}));
  await page.getByRole('dialog',{name:'图片',exact:true}).getByRole('button',{name:'关闭',exact:true}).click();
  await page.screenshot({path:join(output,'existing-conversation-with-original-image.png')});
  check('the receiving conversation visibly renders the original photo, with a full-size image viewer');
  check('actual isolated Paseo sends original image bytes into an existing native session and opens that conversation; the local provider is a protocol fixture, not a model');
  await openIsolatedWorkbench(page, ui.url, 'a');
  await page.getByText('话题', { exact: true }).filter({ visible: true }).first().click();
  await page.getByTestId('topic-select-topic-1').click();
  await page.getByTestId('topics-send').click();
  await page.getByTestId('topics-send-dialog').getByRole('button', { name: '新建会话', exact: true }).click();
  await page.getByTestId('topics-model').getByText(/ · /).waitFor();
  await page.getByTestId('topics-permission').getByText('权限 · Full Access',{exact:true}).waitFor();
  await page.getByTestId('topics-model').click();
  const modelPicker=page.getByTestId('topics-session-picker');
  await modelPicker.getByRole('button',{name:'Codex',exact:true}).waitFor();
  assert.equal(await modelPicker.getByRole('button',{name:'Topic analysis fixture',exact:true}).count(),0);
  await modelPicker.getByRole('button',{name:'Codex',exact:true}).click();
  await modelPicker.getByRole('button',{name:'Topic analysis fixture',exact:true}).waitFor();
  await modelPicker.screenshot({path:join(output,'topics-provider-models.png')});
  await modelPicker.getByRole('button',{name:'返回 Provider',exact:true}).click();
  await modelPicker.getByRole('button',{name:'Codex',exact:true}).click();
  await modelPicker.getByRole('button',{name:'Topic analysis fixture',exact:true}).click();
  await page.getByTestId('topics-effort').click();
  await page.getByTestId('topics-effort-high').click();
  await page.getByTestId('topics-permission').click();
  await page.getByTestId('topics-permission-auto').click();
  await page.getByTestId('topics-permission').click();
  await page.getByTestId('topics-permission-full-access').click();
  for(const deadline=Date.now()+5000;;){
    const remembered=await rpc('workspace.workbench.archive-topics',{connectionRevision:(await rpc('workspace.workbench.communications-connection',{action:'read'})).revision,request:{action:'preferences'}});
    if(remembered.newSession?.model==='topic-alternate'&&remembered.newSession?.thinkingOptionId==='high'&&remembered.newSession?.modeId==='full-access')break;
    if(Date.now()>deadline)throw Error('last_session_choice_not_persisted');
    await page.waitForTimeout(50);
  }
  await page.reload();
  await selectGlobalWorkbenchProject(page,'a');
  await page.getByText('话题',{exact:true}).filter({visible:true}).first().click();
  await page.getByTestId('topic-select-topic-1').click();
  await page.getByTestId('topics-send').click();
  await page.getByTestId('topics-model').getByText('Codex · Topic analysis fixture',{exact:true}).waitFor();
  await page.getByTestId('topics-effort').getByText('推理强度 · High',{exact:true}).waitFor();
  await page.getByTestId('topics-permission').getByText('权限 · Full Access',{exact:true}).waitFor();
  check('provider-first model selection, per-model effort and Full Access choices survive a full page reload');
  const freshNote = '用新会话分析这组材料，先解释图片中的问题。';
  assert.equal(await page.getByTestId('topics-send-note').inputValue(), '');
  await page.getByTestId('topics-send-note').fill(freshNote);
  const editedMarker='已人工核实：仅检查页面布局。';
  await page.getByTestId('topics-edit-message-1').click();
  await page.getByTestId('topics-edit-text-message-1').fill(editedMarker+' @阿宁 请确认。');
  await page.getByTestId('topics-edit-message-1').click();
  await page.getByTestId('topics-identity-name').click();
  assert.ok((await page.getByTestId('topics-send-dialog').innerText()).includes('@阿宁 请确认。'));
  await page.getByTestId('topics-identity-alias').click();
  await page.getByTestId('topics-material-menu').click();
  const materialMenu=page.getByRole('dialog',{name:'材料处理',exact:true});
  await materialMenu.getByRole('button',{name:'查看对应',exact:true}).click();
  const people=page.getByRole('dialog',{name:'参与者对应',exact:true});
  assert.ok((await people.innerText()).includes('小林'));assert.ok((await people.innerText()).includes('阿宁'));
  await people.getByRole('button',{name:'关闭',exact:true}).click();
  await page.getByTestId('topics-template-new').click();
  await page.getByTestId('topics-template-name').fill('我的排查说明');
  const presetInstruction='请先定位问题，不要修改代码。';
  await page.getByTestId('topics-template-body').fill(presetInstruction+'\n{{note}}\n\n{{materials}}');
  await page.getByTestId('topics-template-editor').screenshot({path:join(output,'topics-instruction-template-editor.png')});
  await page.getByTestId('topics-template-save').click();
  await materialMenu.getByRole('button',{name:'我的排查说明',exact:true}).waitFor();
  await page.getByTestId('topics-content-preview').click();
  const finalContent=page.getByTestId('topics-final-content');
  const finalText=await finalContent.innerText();
  assert.ok(finalText.includes(presetInstruction));assert.ok(finalText.includes(freshNote));assert.ok(finalText.includes(editedMarker));
  assert.ok(finalText.includes('XL'));assert.ok(finalText.includes('AN'));assert.ok(finalText.includes('2026-11-19 16:20'));
  assert.equal(finalText.includes('阿宁'),false);assert.equal(finalText.includes('小林'),false);assert.equal(finalText.includes('mediaId='),false);
  await finalContent.screenshot({path:join(output,'topics-edited-conversation-preview.png')});
  await finalContent.getByRole('button',{name:'关闭',exact:true}).click();
  await materialMenu.getByRole('button',{name:'关闭',exact:true}).click();
  await page.setViewportSize({width:390,height:844});
  await page.waitForFunction(()=>{const node=document.querySelector('[data-testid="topics-send-dialog"]');if(!node)return false;const rect=node.getBoundingClientRect();return rect.x>=0&&rect.right<=window.innerWidth;});
  const editedDialog=page.getByTestId('topics-send-dialog'),editedBounds=await editedDialog.boundingBox();
  assert.ok(editedBounds.x>=0&&editedBounds.x+editedBounds.width<=390);
  const editedSendBounds=await page.getByTestId('topics-confirm').boundingBox();
  assert.ok(editedSendBounds.x>=editedBounds.x&&editedSendBounds.x+editedSendBounds.width<=editedBounds.x+editedBounds.width);
  await editedDialog.screenshot({path:join(output,'topics-editable-material-phone.png')});
  await page.setViewportSize({width:1448,height:1120});
  await page.waitForFunction(()=>{const node=document.querySelector('[data-testid="topics-send-dialog"]');return node&&node.getBoundingClientRect().width>390;});
  check('editable multi-speaker material keeps dated chronology, pinyin name initials and mention relationships, with a reusable custom instruction template');
  const topicSessionCount = async () => (await createPaseoApi(client).agents.list({filter:{labels:{'workspace-workbench.role':'topic-session'}},page:{limit:100}})).entries.length;
  assert.equal(await topicSessionCount(), 0, 'selecting a model must not create an empty conversation');
  await page.getByTestId('topics-send-dialog').screenshot({ path: join(output, 'topics-new-session-confirmation.png') });
  await page.getByTestId('topics-confirm').click();
  await page.getByTestId('topics-send').getByText('打开会话', { exact: true }).waitFor();
  assert.equal(await topicSessionCount(), 1);
  let freshDelivery = false;
  for (const deadline = Date.now() + 20000; Date.now() < deadline;) {
    for (const name of readdirSync(ui.topicsFixtureRoot).filter(name => name.endsWith('.json'))) {
      const record = JSON.parse(readFileSync(join(ui.topicsFixtureRoot, name), 'utf8'));
      if (record.requestedModel !== 'topic-alternate') continue;
      assert.equal(record.creationOptions?.approvalPolicy,'never');
      assert.equal(record.creationOptions?.sandbox,'danger-full-access');
      const inputs = (record.inputs || []).flat();
      const hasNote = inputs.some(item => item.type === 'text' && item.text.includes(freshNote)&&item.text.includes(editedMarker)&&item.text.includes(presetInstruction)&&!item.text.includes('阿宁'));
      const hasImage = inputs.some(item => {
        const bytes = item.type === 'localImage' && item.path ? readFileSync(item.path)
          : item.type === 'image' && item.url?.startsWith('data:') ? Buffer.from(item.url.split(',')[1], 'base64') : undefined;
        return bytes && createHash('sha256').update(bytes).digest('hex') === fixture.imageHash;
      });
      if (hasNote && hasImage && record.turnOptions?.some(option=>option.effort==='high'&&option.approvalPolicy==='never'&&option.sandboxPolicy?.type==='dangerFullAccess')) freshDelivery = true;
    }
    if (freshDelivery) break;
    await page.waitForTimeout(100);
  }
  assert.equal(freshDelivery, true, 'the provider must receive the selected model, high effort, Full Access, note and original images');
  await page.getByTestId('topics-send').click();
  await page.getByText('RECOVERY_FIXTURE_COMPLETED', { exact: true }).filter({visible:true}).last().waitFor();
  assert.equal(await page.getByTestId('workbench-topics-panel').count(), 0);
  await page.getByTestId('topic-chat-images').filter({visible:true}).last().getByRole('img').first().waitFor();
  await page.reload();
  await page.getByTestId('topic-chat-images').filter({visible:true}).last().getByRole('img').first().waitFor();
  await page.screenshot({path:join(output,'new-conversation-images-after-reload.png')});
  check('a new native conversation keeps visible photo attachments after a full page reload');
  check('confirmation creates one new native session with the explicitly selected host model, original image bytes and per-send instructions, then opens it');
  const pdfTopic = fixture.state.topics[2], pdfMessage = pdfTopic.messages[0];
  pdfMessage.assets.push({ id: 'pdf-original', name: 'feedback.pdf', kind: 'file', mimeType: 'application/pdf', state: 'ready' });
  const currentConnection = await rpc('workspace.workbench.communications-connection', { action: 'read' });
  const deliver = request => rpc('workspace.workbench.archive-topics-delivery', { connectionRevision: currentConnection.revision, request });
  const [issueImageAsset] = issue.attachments;
  const mixedPreview = await deliver({ action: 'preview', targetId: 'session:' + nativeSession.id, selections: [{
    topicId: pdfTopic.id, revision: pdfTopic.revision, inputRevision: pdfTopic.inputRevision,
    messages: [{ id: pdfMessage.id, version: pdfMessage.version }], includeAnalysis: false,
    assets: [{ id: 'pdf-original', messageId: pdfMessage.id, messageVersion: pdfMessage.version }],
  }], issueSelections: [{ issueId: issue.id, version: issue.version, body: true,
    comments: issue.comments.map(({ id, version }) => ({ id, version })), attachments: [{ id: issueImageAsset.id, version: issueImageAsset.version }],
  }] });
  const expectedText = [pdfMessage.text, issue.body, issue.comments[0].text];
  assert.ok(expectedText.every(original => mixedPreview.text.includes(original)), 'the frozen preview includes both sources');
  assert.equal((await deliver({ action: 'send', id: mixedPreview.id })).state, 'accepted');
  let deliveredMixed = false;
  for (const deadline = Date.now() + 20000; Date.now() < deadline;) {
    for (const name of readdirSync(ui.topicsFixtureRoot).filter(name => name.endsWith('.json'))) {
      const record = JSON.parse(readFileSync(join(ui.topicsFixtureRoot, name), 'utf8'));
      for (const input of record.inputs || []) {
        const texts = input.filter(item => item.type === 'text').map(item => item.text);
        const text = texts.join('\n');
        if (!expectedText.every(original => text.includes(original))) continue;
        const file = texts.find(item => item.includes('Uploaded file: feedback.pdf'));
        const path = file && /Path: ([^\n]+)/.exec(file)?.[1];
        const hasImage = input.some(item => item.type === 'localImage' && item.path && readFileSync(item.path).equals(fixture.image) ||
          item.type === 'image' && item.url?.startsWith('data:') && Buffer.from(item.url.split(',')[1], 'base64').equals(fixture.image));
        if (path && readFileSync(path).equals(fixture.pdf) && hasImage) deliveredMixed = true;
      }
    }
    if (deliveredMixed) break;
    await page.waitForTimeout(100);
  }
  assert.equal(deliveredMixed, true, 'one native send must deliver the selected chat and TAPD originals, including the PDF and image bytes');
  check('one native send delivers the selected chat text, TAPD description and comment, PDF file and image bytes');
  await openIsolatedWorkbench(page,ui.url,'a');
  await page.getByText('话题',{exact:true}).filter({visible:true}).first().click();
  await page.getByTestId('topic-row-topic-1').waitFor();
  await panel.getByPlaceholder('搜索话题').fill('视频播放');
  await page.getByTestId('topic-row-topic-4').waitFor();
  await page.getByTestId('topic-expand-topic-4').click();
  const videoSource=page.getByTestId('topic-original-message-'+videoMessage.id);
  const videoTile=videoSource.getByRole('button',{name:'查看 视频.mp4',exact:true});
  await videoTile.getByRole('img',{name:'视频.mp4',exact:true}).waitFor();
  const sourceBounds=await videoSource.boundingBox(),tileBounds=await videoTile.boundingBox(),nextBounds=await page.getByTestId('topic-original-message-video-followup-1').boundingBox();
  assert.ok(tileBounds.y>=sourceBounds.y&&tileBounds.y+tileBounds.height<=sourceBounds.y+sourceBounds.height);
  assert.ok(tileBounds.y+tileBounds.height<=nextBounds.y,'the video must precede later discussion messages');
  await panel.screenshot({path:join(output,'topics-inline-video-desktop.png')});
  await page.setViewportSize({width:390,height:844});
  await page.waitForFunction(()=>document.querySelector('[data-testid="workbench-topics-panel"]')?.getBoundingClientRect().width<=390);
  const directPreview=await videoTile.evaluate(element=>new Promise(resolve=>{const observer=new IntersectionObserver(entries=>{observer.disconnect();resolve(entries[0].intersectionRatio);});observer.observe(element);}));
  assert.equal(directPreview,1,'the phone topic tab must show the video without scrolling to the end or opening context');
  await panel.screenshot({path:join(output,'topics-inline-video-phone.png')});
  check('a long discussion shows the video in its own message on a phone viewport before any context or end-of-discussion scrolling');
  assert.equal((await panel.innerText()).includes('fileName='),false);
  assert.equal((await panel.innerText()).includes('@opaque-native-video'),false);
  await videoTile.click();
  const videoDialog=page.getByTestId('topics-asset-preview');
  await videoDialog.getByTestId('topic-video-frames').getByRole('img').nth(3).waitFor();
  await page.waitForFunction(()=>{const video=document.querySelector('[data-testid="topics-asset-preview"] video');return video&&video.readyState>=2&&video.duration===2;});
  await videoDialog.getByTestId('topic-video-player').evaluate(video=>video.play());
  await page.waitForFunction(()=>document.querySelector('[data-testid="topics-asset-preview"] video')?.currentTime>0);
  await videoDialog.getByTestId('topic-video-player').evaluate(video=>video.pause());
  await videoDialog.screenshot({path:join(output,'topics-video-original-and-frames.png')});
  await page.setViewportSize({width:390,height:844});
  await page.waitForFunction(()=>{const video=document.querySelector('[data-testid="topic-video-player"]');if(!video)return false;const rect=video.getBoundingClientRect();return rect.x>=0&&rect.right<=window.innerWidth;});
  await videoDialog.screenshot({path:join(output,'topics-video-phone.png')});
  await page.setViewportSize({width:1448,height:1120});
  await videoDialog.getByRole('button',{name:'关闭',exact:true}).click();
  check('a saved video advertised upstream as pending/video renders a real thumbnail and plays in the actual browser, with dated frame previews and a phone layout');
  await page.getByTestId('topic-message-'+videoMessage.id).click();
  await page.getByTestId('topics-send').click();
  await page.getByTestId('topics-identity-name').click();
  const videoNote='检查所选视频里的镜像展示，仅依据已附材料。';
  await page.getByTestId('topics-send-note').fill(videoNote);
  const expectedFrames=await deliver({action:'asset',part:'video-preview',topicId:videoTopic.id,messageId:videoMessage.id,assetId:'video-original'});
  await page.getByTestId('topics-send-dialog').screenshot({path:join(output,'topics-video-send-name-choice.png')});
  await page.getByTestId('topics-confirm').click();
  await page.getByTestId('topics-send').getByText('打开会话',{exact:true}).waitFor();
  let videoReceived=false;
  const expectedHashes=expectedFrames.frames.map(frame=>createHash('sha256').update(Buffer.from(frame.base64,'base64')).digest('hex'));
  for(const deadline=Date.now()+20000;Date.now()<deadline;){
    for(const name of readdirSync(ui.topicsFixtureRoot).filter(name=>name.endsWith('.json'))){
      const record=JSON.parse(readFileSync(join(ui.topicsFixtureRoot,name),'utf8'));
      for(const input of record.inputs||[]){
        if(!input.some(item=>item.type==='text'&&item.text.includes(videoNote)))continue;
        const hashes=input.flatMap(item=>{
          const bytes=item.type==='localImage'&&item.path?readFileSync(item.path):item.type==='image'&&item.url?.startsWith('data:')?Buffer.from(item.url.split(',')[1],'base64'):undefined;
          return bytes?[createHash('sha256').update(bytes).digest('hex')]:[];
        });
        const file=input.find(item=>item.type==='text'&&item.text.includes('Uploaded file: 视频.mp4'));
        const path=file&&/Path: ([^\n]+)/.exec(file.text)?.[1];
        if(path&&readFileSync(path).equals(fixture.video)&&JSON.stringify(hashes)===JSON.stringify(expectedHashes))videoReceived=true;
      }
    }
    if(videoReceived)break;
    await page.waitForTimeout(100);
  }
  assert.equal(videoReceived,true,'the actual provider protocol must receive the original MP4 file and all four native image parts');
  await page.getByTestId('topics-send').click();
  await page.getByTestId('topic-chat-video').filter({visible:true}).last().waitFor();
  await page.reload();
  const chatVideo=page.getByTestId('topic-chat-video').filter({visible:true}).last();
  await chatVideo.getByRole('img',{name:'所选视频 1',exact:true}).waitFor();
  await chatVideo.click();
  const chatVideoDialog=page.getByRole('dialog',{name:'视频',exact:true});
  await chatVideoDialog.getByTestId('topic-video-frames').getByRole('img').nth(3).waitFor();
  await page.waitForFunction(()=>{const video=document.querySelector('[data-testid="topic-video-player"]');return video&&video.readyState>=2&&video.duration===2;});
  await chatVideoDialog.screenshot({path:join(output,'conversation-video-after-reload.png')});
  await chatVideoDialog.getByRole('button',{name:'关闭',exact:true}).click();
  assert.equal((await deliver({action:'preferences'})).material.identity,'name');
  check('the actual local provider receives video bytes plus four native frame images; the conversation video still plays after reload and the visible identity choice is remembered');
  const largeVideo = Buffer.alloc(21 * 1024 * 1024, 9);
  const largeId = createHash('sha256').update('unified-large-movie').digest('hex');
  const recording = { id: largeId, name: '屏幕录制.mov', mimeType: 'video/quicktime', kind: 'video', state: 'ready', size: largeVideo.length, version: 'recording-1' };
  fixture.state.assetBytes.set(largeId, { bytes: largeVideo, mimeType: recording.mimeType });
  videoMessage.assets = [recording];
  issue.attachments = [recording]; issue.version = 'revision-3';
  await openIsolatedWorkbench(page, ui.url, 'a');
  await page.getByText('话题', { exact: true }).filter({ visible: true }).first().click();
  await page.getByTestId('topic-row-topic-1').waitFor();
  await panel.getByPlaceholder('搜索话题').fill('视频播放');
  await page.getByTestId('topic-expand-topic-4').click();
  await videoSource.getByRole('button', { name: '查看 屏幕录制.mov', exact: true }).getByText('可选择并发送原视频', { exact: true }).waitFor();
  await videoSource.getByRole('button', { name: '查看 屏幕录制.mov', exact: true }).click();
  const recordingDialog = page.getByRole('dialog', { name: '屏幕录制.mov', exact: true });
  await recordingDialog.getByTestId('topic-video-file').getByText('21.0 MiB', { exact: true }).waitFor();
  await recordingDialog.getByRole('button', { name: '选择原视频', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 900 });
  await shot('dingtalk-shared-video-fallback-phone');
  await tapdTab.click();
  await page.getByTestId('tapd-expand-' + issue.id).click();
  const issueRecording = page.getByTestId('tapd-detail-' + issue.id);
  await issueRecording.getByRole('button', { name: '查看 屏幕录制.mov', exact: true }).getByText('可选择并发送原视频', { exact: true }).waitFor();
  await issueRecording.getByRole('button', { name: '查看 屏幕录制.mov', exact: true }).click();
  await recordingDialog.getByTestId('topic-video-file').getByText('21.0 MiB', { exact: true }).waitFor();
  await recordingDialog.getByRole('button', { name: '选择原视频', exact: true }).click();
  await shot('tapd-shared-video-fallback-phone');
  await page.getByTestId('topics-send').click();
  await page.getByTestId('topics-send-dialog').getByRole('button', { name: '已有会话', exact: true }).click();
  await client.setWorkspaceTitle(nativeSession.workspaceId, '【TAPD 修复】视频原件验收');
  await page.getByTestId('topics-target').click();
  await targetSearch.fill('TAPD 修复');
  await targetPicker.getByRole('button', { name: '【TAPD 修复】视频原件验收', exact: true }).click();
  await page.getByTestId('topics-target').getByText('【TAPD 修复】视频原件验收', { exact: true }).waitFor();
  await client.setWorkspaceTitle(nativeSession.workspaceId, '档案材料验收会话');
  const fallbackNote = '核对这两条材料所附的屏幕录制。';
  await page.getByTestId('topics-send-note').fill(fallbackNote);
  await page.getByTestId('topics-confirm').click();
  await page.getByTestId('topics-send').getByText('打开会话', { exact: true }).waitFor();
  check('TAPD uses the same renamed-session search and delivers to the original Agent even when its sidebar title changes after selection');
  let largeOriginalReceived = false;
  for (const deadline = Date.now() + 20000; Date.now() < deadline;) {
    for (const file of readdirSync(ui.topicsFixtureRoot).filter(name => name.endsWith('.json'))) {
      const record = JSON.parse(readFileSync(join(ui.topicsFixtureRoot, file), 'utf8'));
      for (const input of record.inputs || []) {
        if (!input.some(part => part.type === 'text' && part.text.includes(fallbackNote))) continue;
        const attached = input.find(part => part.type === 'text' && part.text.includes('Uploaded file: 屏幕录制.mov'));
        const path = attached && /Path: ([^\n]+)/.exec(attached.text)?.[1];
        if (path && readFileSync(path).equals(largeVideo)) largeOriginalReceived = true;
      }
    }
    if (largeOriginalReceived) break;
    await page.waitForTimeout(100);
  }
  assert.equal(largeOriginalReceived, true);
  await page.getByTestId('topics-send').click();
  await page.getByTestId('topic-chat-video').filter({ visible: true }).last().getByText('屏幕录制.mov', { exact: true }).waitFor();
  check('DingTalk and TAPD share video fallback cards and one actual native send delivers the larger MOV original when decoding is unavailable');

  const inlineBodyBefore = '🚀 正文截图前。', inlineBodyAfter = '正文截图后，继续检查文件名。';
  const inlineCommentBefore = '评论截图前。', inlineCommentAfter = '评论截图后，再核对移动端。';
  const inlineBodyId = createHash('sha256').update('tapd-inline-body').digest('hex');
  const inlineCommentId = createHash('sha256').update('tapd-inline-comment').digest('hex');
  issue.version = 'inline-revision-1'; issue.attachments = []; issue.attachmentsState = 'empty';
  issue.body = inlineBodyBefore + inlineBodyAfter;
  issue.comments[0].version = 'inline-comment-1';
  issue.comments[0].text = inlineCommentBefore + inlineCommentAfter;
  issue.inlineImages = [
    { id: inlineBodyId, name: '正文截图.png', state: 'ready', offset: Array.from(inlineBodyBefore).length },
    { id: inlineCommentId, name: '评论截图.png', state: 'ready', offset: Array.from(inlineCommentBefore).length, commentId: issue.comments[0].id },
  ];
  await page.setViewportSize({ width: 1448, height: 1120 });
  await openIsolatedWorkbench(page, ui.url, 'a');
  await page.getByText('话题', { exact: true }).filter({ visible: true }).first().click();
  await page.getByTestId('topic-row-topic-1').waitFor();
  await tapdTab.click();
  await page.getByTestId('tapd-expand-' + issue.id).click();
  const inlineDetail = page.getByTestId('tapd-detail-' + issue.id);
  const inlineBody = page.getByTestId('tapd-body-content-' + issue.id);
  const inlineComment = page.getByTestId('tapd-comment-content-' + issue.comments[0].id);
  await inlineBody.getByRole('img', { name: '正文截图.png', exact: true }).waitFor();
  await inlineComment.getByRole('img', { name: '评论截图.png', exact: true }).waitFor();
  const beforeImage = await inlineBody.getByText(inlineBodyBefore, { exact: true }).boundingBox();
  const placedImage = await inlineBody.getByRole('img', { name: '正文截图.png', exact: true }).boundingBox();
  const afterImage = await inlineBody.getByText(inlineBodyAfter, { exact: true }).boundingBox();
  assert.ok(beforeImage.y < placedImage.y && placedImage.y < afterImage.y);
  await inlineDetail.getByRole('checkbox', { name: '选择缺陷描述', exact: true }).click();
  await inlineBody.getByRole('checkbox', { name: '选择 正文截图.png', exact: true, checked: true }).waitFor();
  await inlineComment.getByRole('checkbox', { name: '选择 评论截图.png', exact: true, checked: false }).waitFor();
  await inlineDetail.getByRole('checkbox', { name: /^选择评论 / }).click();
  await inlineComment.getByRole('checkbox', { name: '选择 评论截图.png', exact: true, checked: true }).waitFor();
  await inlineBody.getByRole('checkbox', { name: '选择 正文截图.png', exact: true }).click();
  assert.equal(await inlineDetail.getByRole('checkbox', { name: '选择缺陷描述', exact: true }).getAttribute('aria-checked'), 'true');
  await inlineBody.getByRole('button', { name: '查看 正文截图.png', exact: true }).click();
  const inlineImageDialog = page.getByRole('dialog', { name: '正文截图.png', exact: true });
  await inlineImageDialog.getByRole('img', { name: '正文截图.png', exact: true }).waitFor();
  await inlineImageDialog.getByRole('button', { name: '选择附件', exact: true }).click();
  await shot('tapd-inline-images-desktop');
  await page.setViewportSize({ width: 390, height: 900 });
  await shot('tapd-inline-images-phone');
  await page.getByTestId('topics-send').click();
  const inlinePreview = page.getByTestId('topics-send-dialog');
  await inlinePreview.getByRole('img', { name: '正文截图.png', exact: true }).waitFor();
  await inlinePreview.getByRole('img', { name: '评论截图.png', exact: true }).waitFor();
  await inlinePreview.getByRole('button', { name: '已有会话', exact: true }).click();
  await page.getByTestId('topics-target').click();
  await page.getByRole('dialog', { name: '目标会话', exact: true }).getByRole('button', { name: '档案材料验收会话', exact: true }).click();
  const inlineNote = '核对 TAPD 正文和评论中的图片。';
  await page.getByTestId('topics-send-note').fill(inlineNote);
  await page.getByTestId('topics-confirm').click();
  await page.getByTestId('topics-send').getByText('打开会话', { exact: true }).waitFor();
  let inlineReceived = false;
  for (const deadline = Date.now() + 20000; Date.now() < deadline;) {
    for (const file of readdirSync(ui.topicsFixtureRoot).filter(name => name.endsWith('.json'))) {
      const record = JSON.parse(readFileSync(join(ui.topicsFixtureRoot, file), 'utf8'));
      for (const input of record.inputs || []) {
        if (!input.some(part => part.type === 'text' && part.text.includes(inlineNote) && part.text.includes(issue.body) && part.text.includes(issue.comments[0].text))) continue;
        const images = input.flatMap(part => part.type === 'localImage' && part.path ? [readFileSync(part.path)]
          : part.type === 'image' && part.url?.startsWith('data:') ? [Buffer.from(part.url.split(',')[1], 'base64')] : []);
        if (images.length === 1 && images[0].equals(fixture.image)) inlineReceived = true;
      }
    }
    if (inlineReceived) break;
    await page.waitForTimeout(100);
  }
  assert.equal(inlineReceived, true, 'selected inline originals must reach the native session with their body and comment text, deduplicated by bytes');
  await page.getByTestId('topics-send').click();
  await page.getByTestId('topic-chat-images').filter({ visible: true }).last().getByRole('img').first().waitFor();
  check('TAPD body and comment images retain Unicode placement on desktop and phone, share original-image selection and previews, and reach an actual native session with exact bytes');
  const threeOriginals=[fixturePng(220,80,80),fixturePng(80,180,120),fixturePng(80,120,220)];
  const threeIds=threeOriginals.map((bytes,index)=>createHash('sha256').update('distinct-tapd-'+index).digest('hex'));
  issue.version='three-originals-revision';issue.body='三张原图随长正文发送。\n'+'原始缺陷内容，保留全部文字。\n'.repeat(100);
  issue.comments=[];issue.commentsState='empty';
  issue.inlineImages=threeIds.map((id,index)=>({id,name:'TAPD 图片 '+(index+1),state:'ready',offset:10+index*20}));
  threeIds.forEach((id,index)=>fixture.state.assetBytes.set(id,{bytes:threeOriginals[index],mimeType:'image/png'}));
  const threeNote='TAPD 三张原图与长正文回显验收';
  const waitForIdle=async()=>{
    for(const deadline=Date.now()+10000;;){
      if((await nativeSession.refresh())?.agent.status==='idle')return;
      if(Date.now()>deadline)throw Error('media_fixture_turn_not_idle');
      await page.waitForTimeout(25);
    }
  };
  await waitForIdle();
  const threePreview=await deliver({action:'preview',targetId:'session:'+nativeSession.id,note:threeNote,selections:[],issueSelections:[{
    issueId:issue.id,version:issue.version,body:true,comments:[],attachments:threeIds.map(id=>({id,version:issue.version})),
  }]});
  const threeSent=await deliver({action:'send',id:threePreview.id});assert.equal(threeSent.state,'accepted');
  const threeGallery=page.getByTestId('topic-chat-images').filter({visible:true}).last();
  await threeGallery.getByTestId('chat-media-receipt-status').getByText('已发送 · 3 张图片',{exact:true}).waitFor();
  await threeGallery.getByRole('img').nth(2).waitFor();
  const threeTimeline=await client.fetchAgentTimeline(nativeSession.id,{limit:100});
  const threeMessage=threeTimeline.entries.findIndex(entry=>entry.item.type==='user_message'&&(entry.item.messageId===threeSent.messageId||entry.item.clientMessageId===threeSent.messageId));
  const threeMedia=threeTimeline.entries.findIndex(entry=>entry.item.type==='plugin'&&entry.item.id==='topic-images:'+threePreview.id);
  assert.ok(threeMessage>=0&&threeMedia>threeMessage,'TAPD photos must follow their accepted original message');
  await page.screenshot({path:join(output,'tapd-three-images-after-message.png')});
  report.screenshots.push(join(output,'tapd-three-images-after-message.png'));
  check('three distinct TAPD originals stay after their long accepted message with an explicit sent-image count');

  if(nativeMediaExperiment){
  const pocketSender=new DaemonClient({url:ui.url.replace('http:','ws:')+'/ws',clientId:'independent-pocket-sender',clientType:'browser',reconnect:{enabled:false},
    webSocketFactory:(url,options)=>new WebSocket(url,options?.protocols,{headers:options?.headers})});
  let peer;
  try {
    await pocketSender.connect();
    const uploaded=await pocketSender.uploadFile({fileName:'跨端附件.pdf',mimeType:'application/pdf',bytes:fixture.pdf});
    assert.ok(uploaded.file&&!uploaded.error,JSON.stringify(uploaded.error));
    const pocketMessage='pocket-media-'+Date.now(),pocketText='来自另一个 Pocket 客户端的三张图片和 PDF 附件';
    await waitForIdle();
    await pocketSender.sendAgentMessage(nativeSession.id,pocketText,{messageId:pocketMessage,images:threeOriginals.map(bytes=>({data:bytes.toString('base64'),mimeType:'image/png'})),attachments:[uploaded.file]});
    let nativeReceipt;
    for(const deadline=Date.now()+10000;;){
      const timeline=await client.fetchAgentTimeline(nativeSession.id,{limit:100});
      const marker=timeline.entries.find(entry=>entry.item.type==='plugin'&&entry.item.kind==='workbench-chat-media'&&entry.item.data.messageId===pocketMessage);
      if(marker){nativeReceipt=marker.item.data;break;}
      if(Date.now()>deadline)throw Error('native_media_receipt_not_recorded');
      await page.waitForTimeout(50);
    }
    const nativeManifest=await client.invokePluginRpc('workspace-workbench-paseo','workspace.workbench.chat-media',{...nativeReceipt,agentId:nativeSession.id});
    assert.equal(nativeManifest.images.length,3);assert.equal(nativeManifest.files.length,1);assert.equal(nativeManifest.files[0].name,'跨端附件.pdf');
    for(const [index,image] of nativeManifest.images.entries()){
      const bytes=await client.invokePluginRpc('workspace-workbench-paseo','workspace.workbench.chat-media',{...nativeReceipt,agentId:nativeSession.id,assetId:image.assetId});
      assert.ok(Buffer.from(bytes.base64,'base64').equals(threeOriginals[index]));
    }
    // Connection preferences are shared; attachment IndexedDB is deliberately absent.
    const receiver=await browser.newContext({storageState:await page.context().storageState(),viewport:{width:1448,height:1120},locale:'zh-CN',colorScheme:'dark'});
    // Exercise the ordinary browser download fallback (e.g. Safari), rather than
    // opening Chromium's OS file chooser in this headless UI run.
    await receiver.addInitScript(()=>Object.defineProperty(window,'showSaveFilePicker',{value:undefined,configurable:true}));
    peer=await receiver.newPage();peer.on('pageerror',error=>report.pageErrors.push(error.message));
    await peer.goto(page.url());
    const gallery=peer.getByTestId('topic-chat-images').filter({visible:true}).last();
    await gallery.getByText('已发送 · 3 张图片 · 1 个附件',{exact:true}).waitFor();
    await gallery.getByRole('img',{name:/^所选图片 [1-3]$/}).nth(2).waitFor();
    assert.equal(await gallery.getByRole('img',{name:/^所选图片 [1-3]$/}).count(),3);
    await gallery.getByTestId('chat-media-file').getByText('跨端附件.pdf',{exact:true}).waitFor();
    await peer.screenshot({path:join(output,'pocket-independent-receiver-desktop.png')});report.screenshots.push(join(output,'pocket-independent-receiver-desktop.png'));
    await gallery.getByRole('button',{name:'查看所选图片 2',exact:true}).click();
    await peer.getByRole('dialog',{name:'图片',exact:true}).getByRole('img',{name:'所选原图',exact:true}).waitFor();
    await peer.getByRole('dialog',{name:'图片',exact:true}).getByRole('button',{name:'关闭',exact:true}).click();
    const downloadPromise=peer.waitForEvent('download');
    await gallery.getByTestId('chat-media-file').getByRole('button',{name:'保存附件',exact:true}).click();
    const download=await downloadPromise;assert.ok(readFileSync(await download.path()).equals(fixture.pdf));
    await peer.reload();await gallery.getByRole('img',{name:/^所选图片 [1-3]$/}).nth(2).waitFor();
    await peer.setViewportSize({width:390,height:900});
    await gallery.getByText('已发送 · 3 张图片 · 1 个附件',{exact:true}).waitFor();
    const phoneImages=gallery.getByRole('img',{name:/^所选图片 [1-3]$/});
    await phoneImages.nth(2).waitFor();
    for(const deadline=Date.now()+10000;;){
      const ready=await phoneImages.evaluateAll(elements=>elements.length===3&&elements.every(element=>{
        const image=element instanceof HTMLImageElement?element:element.querySelector('img');
        return image?.complete&&image.naturalWidth>0;
      }));
      if(ready)break;if(Date.now()>deadline)throw Error('cross_client_phone_images_not_loaded');await peer.waitForTimeout(25);
    }
    await gallery.scrollIntoViewIfNeeded();
    await peer.screenshot({path:join(output,'pocket-independent-receiver-phone.png')});report.screenshots.push(join(output,'pocket-independent-receiver-phone.png'));
    await receiver.close();peer=undefined;
    assert.equal(JSON.parse(readFileSync(join(ui.topicsFixtureRoot,'native-media-child-env'),'utf8')).mediaPreloadInherited,false);
    check('research fixture only: a version-bound native recorder retains cross-client originals; this recorder is excluded from the plugin release and is not a production Pocket fix');
  } finally {await peer?.close();await pocketSender.close();}
  }

  // A reply's inherited resources are not fresh uploads. Keep a real pending
  // original alongside them to prove that readiness polling remains functional.
  const quoteTopic=structuredClone(fixture.state.topics[0]);
  quoteTopic.id='topic-quoted-attachments';quoteTopic.title='引用附件与原图状态';quoteTopic.question=quoteTopic.title;
  quoteTopic.lastAnswer='';quoteTopic.summary='';quoteTopic.updatedAt=Date.now();
  const baseMessage=structuredClone(quoteTopic.messages[0]),at=Date.now()-600000;
  const quotedSource={...baseMessage,id:'quoted-source',externalMessageId:'native-quoted-source',text:'先前上传的原始截图',displayText:'先前上传的原始截图',createdAt:at,
    assets:[{id:'image-2',name:'被引用的原图.png',kind:'image',mimeType:'image/png',state:'ready'}]};
  const currentPicture={...baseMessage,id:'quote-current-picture',externalMessageId:'native-current-picture',replyTo:quotedSource.externalMessageId,
    text:'本条消息上传的截图',displayText:'本条消息上传的截图',createdAt:at+60000,
    assets:[{id:'image-1',name:'本条截图.png',kind:'image',mimeType:'image/png',state:'ready'},
      {id:'quoted-resource-1',name:'attachment',mimeType:'application/octet-stream',state:'pending'}]};
  const quotedReply={...baseMessage,id:'quote-text-reply',externalMessageId:'native-text-reply',replyTo:currentPicture.externalMessageId,
    text:'修复后再上传',displayText:'修复后再上传',createdAt:at+180000,
    assets:[{id:'quoted-resource-2',name:'attachment',mimeType:'application/octet-stream',state:'pending'}]};
  const quotedFollowup={...quotedReply,id:'quote-followup',externalMessageId:'native-followup',replyTo:quotedSource.externalMessageId,
    text:'已确认这个现象',displayText:'已确认这个现象',createdAt:at+181000,
    assets:[{id:'quoted-resource-3',name:'attachment',mimeType:'application/octet-stream',state:'pending'}]};
  const realPending={...baseMessage,id:'actual-pending-picture',externalMessageId:'native-pending-picture',text:'等待归档的真实截图',displayText:'等待归档的真实截图',createdAt:at+240000,
    assets:[{id:'actual-pending-original',name:'归档中的截图.png',kind:'image',mimeType:'image/png',state:'pending'}]};
  for(const [message,target]of [[currentPicture,quotedSource],[quotedReply,currentPicture],[quotedFollowup,quotedSource]]){
    const asset=target.assets[0];
    message.replyPreview={state:'ready',captured:true,messageId:target.id,archiveId:'quote-ui-archive',sourceId:target.sourceId,sourceAccountId:target.sourceAccountId,
      channelId:target.channelId,sender:target.sender,textPreview:target.displayText,textTruncated:false,
      asset:{...asset,messageId:target.id,archiveId:'quote-ui-archive'}};
  }
  quoteTopic.messages=[quotedSource,currentPicture,quotedReply,quotedFollowup,realPending];quoteTopic.messageCount=5;
  fixture.state.topics.push(quoteTopic);fixture.state.context=structuredClone(quotedSource);
  for(const message of [currentPicture,quotedReply,quotedFollowup])fixture.state.originalMessages.set(message.id,{...structuredClone(message),nativeConversationId:'native-fixture-group',
    attachments:message.assets.map(asset=>({id:asset.id,resourceMessageId:asset.id.startsWith('quoted-resource-')?message.replyTo:message.externalMessageId,resourceConversationId:'native-fixture-group'}))});
  await page.setViewportSize({width:1448,height:1120});
  await openIsolatedWorkbench(page,ui.url,'a');
  await page.getByText('话题',{exact:true}).filter({visible:true}).first().click();await chatTab.click();
  await panel.getByRole('textbox',{name:'搜索话题',exact:true}).fill(quoteTopic.title);
  await page.getByTestId('topic-expand-'+quoteTopic.id).click();
  const quoteRow=page.getByTestId('topic-row-'+quoteTopic.id);
  await quoteRow.getByTestId('topic-original-message-'+quotedReply.id).getByTestId('topic-quote-content').waitFor();
  assert.equal(await quoteRow.getByTestId('topic-quote-content').count(),3);
  const ownPicture=quoteRow.getByTestId('topic-original-message-'+currentPicture.id);
  await ownPicture.getByRole('img',{name:'本条截图.png',exact:true}).waitFor();
  for(const message of [currentPicture,quotedReply,quotedFollowup])assert.equal((await quoteRow.getByTestId('topic-original-message-'+message.id).innerText()).includes('等待原件'),false);
  assert.equal(await quoteRow.getByTestId('topic-original-message-'+quotedReply.id).locator('img').count(),0);
  const quoteReference=quoteRow.getByTestId('topic-original-message-'+quotedFollowup.id).getByTestId('topic-quote-content');
  await quoteReference.getByRole('button',{name:'展开引用',exact:true}).click();
  await quoteReference.getByRole('img',{name:'被引用的原图.png',exact:true}).waitFor();
  await quoteReference.getByRole('button',{name:'查看 被引用的原图.png',exact:true}).click();
  const quotedImage=page.getByRole('dialog',{name:'被引用的原图.png',exact:true});
  await quotedImage.getByRole('img',{name:'被引用的原图.png',exact:true}).waitFor();
  await quotedImage.getByRole('button',{name:'关闭',exact:true}).click();
  await shot('quoted-attachments-desktop');
  check('reply-only descriptors render as captured quotation blocks instead of pending uploads; the current screenshot stays visible and expanding the quote opens its exact original');

  const pendingMessage=quoteRow.getByTestId('topic-original-message-'+realPending.id);
  await pendingMessage.getByText('等待原件',{exact:true}).waitFor();
  await quoteRow.getByTestId('topic-message-'+quotedReply.id).click();
  const frozenBasket=await page.getByTestId('topic-basket-'+quoteTopic.id).innerText();
  // Original bytes are loaded only within the visible detail. Selecting the
  // reply expands the basket, which can move the last message below the fold.
  await pendingMessage.scrollIntoViewIfNeeded();
  fixture.state.assetBytes.set('actual-pending-original',{bytes:fixture.image,mimeType:'image/png'});
  fixture.state.assetInfo.set('actual-pending-original',{id:'actual-pending-original',name:'归档完成的截图.png',kind:'image',mimeType:'image/png',size:fixture.image.length,state:'ready'});
  await pendingMessage.getByRole('img',{name:'归档完成的截图.png',exact:true}).waitFor({timeout:25000});
  assert.equal(await page.getByTestId('topic-basket-'+quoteTopic.id).innerText(),frozenBasket);
  const detailReads=()=>fixture.state.requests.filter(request=>request.url.endsWith('/topics/'+quoteTopic.id)).length;
  const settledReads=detailReads();await page.waitForTimeout(11500);
  assert.equal(detailReads(),settledReads,'only quoted placeholders remain; readiness polling must stop');
  await page.setViewportSize({width:390,height:900});
  await quoteRow.getByTestId('topic-original-message-'+quotedReply.id).getByTestId('topic-quote-content').waitFor();
  await quoteRow.getByTestId('topic-original-message-'+quotedReply.id).scrollIntoViewIfNeeded();
  await shot('quoted-attachments-phone');
  check('a genuine pending original automatically becomes an image in the foreground without a manual refresh, preserves chosen materials, and stops readiness polling after completion on desktop and phone');
  await verifyMessageParts({page,fixture,ui,report,check,shot});
  assert.equal(fixture.state.requests.some(request => request.url.startsWith('/v1/projects')), false);
  assert.equal(report.pageErrors.length, 0, JSON.stringify(report.pageErrors));
  report.fidelity.push('same flat topic-list + bottom-basket architecture as refined C',
    'short control labels; source text remains intact', 'selected rows use the workbench blue accent and checked controls',
    'original media is shown as thumbnails with individual selection', 'one footer action opens material confirmation, per-send notes and existing/new session choices',
    'narrow layout keeps the toolbar compact; source and basket retain separate scrolling');
  report.ok = true;
  }
} catch (error) {
  report.ok = false; report.error = error.stack || String(error);
  if (page) await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser?.close(); await client?.close?.();
  if (ui) writeFileSync(ui.continueFile, 'continue');
  else host.kill('SIGTERM');
  report.isolatedHostExitCode = await exited;
  if (report.isolatedHostExitCode !== 0) {
    report.ok = false; report.error ||= 'isolated host cleanup failed'; process.exitCode = 1;
  }
  await fixture.close();
  writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));
  writeFileSync(join(output, 'host.log'), logs);
  (report.ok ? console.log : console.error)(JSON.stringify(report));
}
