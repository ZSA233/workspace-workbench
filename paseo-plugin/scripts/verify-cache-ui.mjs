/** Actual isolated Paseo host; all Go cache paths and Git mutations are temporary. */
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { chromium } from 'playwright';
import { backendRequest } from '../server/backend-supervisor.ts';
import { cacheBytes } from '../client/cache-presentation.ts';
import { loadConfig } from '../server/backend/config.ts';
import { withCacheLease } from '../server/backend/cache-lease.ts';
import { openIsolatedWorkbench, openGlobalWorkbench, selectGlobalWorkbenchProject } from './ui-project-selection.mjs';

const plugin = resolve(import.meta.dirname, '..');
const output = resolve(process.env.WORKBENCH_VERIFY_OUTPUT || join(plugin, '../.local/verification/cache'));
mkdirSync(output, { recursive: true });
const child = spawn(process.execPath, [join(plugin, 'scripts/verify-live.mjs')], {
  env: { ...process.env, WORKBENCH_LIVE_UI: '1', WORKBENCH_LIVE_CACHE: '1', WORKBENCH_VERIFY_OUTPUT: output },
  stdio: ['ignore','pipe','pipe'],
});
let ui, browser, page, logs = '', releaseScanLease, scanLease;
const exit = new Promise(resolve => child.once('exit', resolve));
child.stderr.on('data', value => { logs += value; });
const ready = new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(Error('isolated host readiness timeout')), 90000);
  createInterface({ input: child.stdout }).on('line', line => {
    logs += line + '\n';
    try { const value = JSON.parse(line); if (value.kind === 'ui-ready') { clearTimeout(timer); resolve(value); } } catch {}
  });
  void exit.then(code => { clearTimeout(timer); reject(Error(`host exited: ${code}`)); });
});
const report = { kind: 'actual-isolated-paseo-cache-ui', browser: 'Playwright (Browser plugin not available)', checks: [], pageErrors: [], console: [], screenshots: [] };
async function waitFor(read, predicate, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const value = await read(); if (predicate(value)) return value; await new Promise(resolve => setTimeout(resolve, 100)); }
  throw Error('verification condition timed out');
}
function browserExecutable() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
  if (existsSync(chromium.executablePath())) return chromium.executablePath();
  const cache = process.platform === 'darwin' ? join(homedir(), 'Library/Caches/ms-playwright') : join(homedir(), '.cache/ms-playwright');
  for (const name of readdirSync(cache).filter(name => name.startsWith('chromium_headless_shell-')).sort().reverse()) {
    const executable = join(cache, name, process.platform === 'darwin' ? 'chrome-headless-shell-mac-arm64/chrome-headless-shell' : 'chrome-headless-shell-linux64/chrome-headless-shell');
    if (existsSync(executable)) return executable;
  }
  throw Error('Install a Playwright browser or set PLAYWRIGHT_CHROMIUM_EXECUTABLE');
}
try {
  ui = await ready;
  assert.match(ui.project, /^\/(?:private\/)?tmp\/wb-live-[^/]+\/a$/);
  const socket = join(ui.project, 's.sock');
  const call = async (method, params = {}) => {
    const response = await backendRequest(socket, method, params, 30000);
    assert.ok(response.ok, JSON.stringify(response)); return response.result;
  };
  const config = loadConfig(join(ui.project, 'project.json'));
  const root = resolve(ui.project, '..'), globalBuild = join(root, 'global-go-build'), globalModule = join(root, 'global-go-mod');
  const projectBuild = join(config.cacheRoot, 'shared/go-build/go1.26/darwin-arm64'), projectModule = join(config.cacheRoot, 'shared/go-mod');
  const other = loadConfig(join(root, 'b', 'project.json'));
  const otherBuild = join(other.cacheRoot, 'shared/go-build/go1.26/darwin-arm64');
  for (const path of [globalBuild, globalModule, projectBuild, projectModule, otherBuild]) {
    assert.ok(path.startsWith(root + '/'));
    mkdirSync(join(path, '00'), { recursive: true }); writeFileSync(join(path, '00', 'fixture-d'), Buffer.alloc(8192));
  }
  writeFileSync(join(projectModule, 'module-proof'), 'keep until module cleanup');
  const parent = await call('workspace.create', { name: 'cache-family', repositories: ['one'] });
  const childWorkspace = await call('workspace.create', { name: 'cache-child', repositories: ['one'], baseRefs: { one: parent.repositories[0].branch } });
  const recent = await call('workspace.create', { name: 'recent-proof', repositories: ['one'] });
  const commit = (workspace, date) => execFileSync('git', ['-C', workspace.repositories[0].worktreePath, 'commit', '--allow-empty', '-qm', 'Cache UI sorting proof'], {
    env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }, stdio: 'pipe' });
  commit(childWorkspace, '2030-01-01T00:00:00Z'); commit(recent, '2029-01-01T00:00:00Z');
  // Enough rows to exercise the selector's existing virtual list and scroll anchor.
  const spaces = new Map();
  for (let index = 0; index < 13; index++) {
    const name = `space-${String(index).padStart(2,'0')}`;
    spaces.set(name, await call('workspace.create', { name, repositories: ['one'] }));
  }
  browser = await chromium.launch({ headless: true, executablePath: browserExecutable() });
  page = await browser.newPage({ viewport: { width: 1000, height: 950 }, locale: 'en-US', colorScheme: 'light' });
  page.on('pageerror', error => report.pageErrors.push(error.message));
  page.on('console', message => { if (['error','warning'].includes(message.type())) report.console.push({ level: message.type(), text: message.text() }); });
  page.setDefaultTimeout(15000);
  await openIsolatedWorkbench(page, ui.url, 'a');
  await page.getByTestId('workbench-workspace-selector-toggle').waitFor({ timeout: 30000 });
  report.url = page.url(); report.title = await page.title();
  assert.equal(new URL(report.url).origin, new URL(ui.url).origin);
  assert.ok(report.title, 'the actual host has a page title');
  const selector = page.getByTestId('workbench-workspace-selector-toggle');
  const list = page.getByTestId('workbench-workspace-list');
  const ids = () => list.locator('[data-testid^="workspace-option-"]').evaluateAll(elements => elements.map(element => element.dataset.testid.slice(17)));
  const layout = page.getByRole('button', { name: 'Open Workbench layout menu', exact: true });
  const fullCheck = async () => {
    await layout.click();
    await page.getByRole('button', { name: 'Check all commits', exact: true }).click();
    await page.keyboard.press('Escape');
    await page.getByRole('menu').waitFor({ state: 'hidden' });
  };
  // Ordinary foreground reads cover visible rows. Request all before
  // asserting the relative order of a 16-workspace fixture.
  await fullCheck();
  await selector.click();
  await page.getByTestId('workspace-view-list').waitFor();
  const listMode = page.getByTestId('workspace-view-list');
  assert.equal(await listMode.getAttribute('aria-pressed'), 'true');
  assert.equal(await listMode.getAttribute('title'), 'List · Unchecked first · Recent changes ↓');
  await waitFor(ids, value => value[0] === 'cache-child' && value[1] === 'recent-proof');
  const pickerSearch = page.getByPlaceholder('Search workspaces…');
  const focused = locator => locator.evaluate(el => document.activeElement === el);
  assert.ok(await focused(pickerSearch));
  await page.keyboard.press('Tab');
  assert.ok(await page.getByTestId('workspace-picker').evaluate(el => el.contains(document.activeElement)));
  await pickerSearch.press('Shift+Tab');
  await list.waitFor({ state: 'hidden' });
  assert.ok(await focused(layout));
  await selector.click();
  await pickerSearch.waitFor();
  const searchWidth = (await pickerSearch.boundingBox()).width;
  await pickerSearch.fill('recent-proof');
  await waitFor(ids, value => value.length === 1 && value[0] === 'recent-proof');
  assert.equal((await pickerSearch.boundingBox()).width, searchWidth);
  await page.keyboard.press('Escape');
  assert.equal(await pickerSearch.inputValue(), '');
  await page.keyboard.press('Escape');
  await list.waitFor({ state: 'hidden' });
  assert.ok(await selector.evaluate(el => document.activeElement === el));
  await selector.click();
  await waitFor(ids, value => value[0] === 'cache-child' && value[1] === 'recent-proof');
  report.checks.push('search starts focused with stable width, Escape clears first and then returns to the picker trigger');
  const sorted = await ids();
  await selector.click(); await selector.click();
  assert.deepEqual((await ids()).slice(0, 4), sorted.slice(0, 4), 'opening uses the existing commit snapshot immediately');
  await page.getByTestId('workspace-view-tree').click();
  await waitFor(ids, value => value[0] === 'cache-family' && value[1] === 'cache-child');
  report.checks.push('list defaults, newest commit order, stable reopen and source tree grouping');
  await page.getByTestId('workspace-view-list').click();
  await pickerSearch.fill('recent-proof');
  await pickerSearch.press('Enter');
  await selector.getByText('recent-proof', {exact:true}).waitFor();
  assert.ok(await focused(selector), 'submitting the only result must return focus to the selected Workspace');
  await selector.click();
  commit(recent, '2031-01-01T00:00:00Z');
  // Close before any scan started with the new HEAD; reopen must discover it inside TTL.
  await selector.click(); await selector.click();
  await waitFor(ids, value => value[0] === 'recent-proof');
  assert.ok((await selector.innerText()).includes('recent-proof'));
  for (let index = 0; index < 3; index++) { await selector.click(); await selector.click(); }
  await waitFor(ids, value => value[0] === 'recent-proof');
  report.checks.push('new HEAD inside TTL, rapid close/reopen and selected Workspace retained');
  const scrollState = async (offset) => list.evaluate((element, offset) => {
    const scroller = [element, ...element.querySelectorAll('*')].find(node => node.scrollHeight > node.clientHeight + 20 && /auto|scroll/.test(getComputedStyle(node).overflowY));
    if (!scroller) throw Error('selector scroll container unavailable');
    if (offset !== null) { scroller.scrollTop = offset; scroller.dispatchEvent(new Event('scroll')); }
    const viewport = scroller.getBoundingClientRect();
    const visible = [...element.querySelectorAll('[data-testid^="workspace-option-"]')].filter(node =>
      node.getBoundingClientRect().bottom > viewport.top + 2 && node.getBoundingClientRect().top < viewport.bottom - 2);
    const first = visible[0];
    return { offset: scroller.scrollTop, first: first?.dataset.testid, delta: first?.getBoundingClientRect().top - viewport.top,
      following: visible.slice(2, -1).map(node => node.dataset.testid.slice(17)) };
  }, offset ?? null);
  await scrollState(210); await page.waitForTimeout(50); const anchored = await scrollState();
  // Manual refresh reads the selection and visible rows. Promote a row
  // below the anchor so the scroll position has to compensate for it.
  const promoted = anchored.following.find(id => spaces.has(id));
  assert.ok(promoted && anchored.offset > 0);
  commit(spaces.get(promoted), '2032-01-01T00:00:00Z');
  await page.getByTestId('workbench-refresh').click();
  await waitFor(ids, value => value[0] === promoted);
  const afterSort = await scrollState(); assert.equal(afterSort.first, anchored.first); assert.ok(Math.abs(afterSort.delta - anchored.delta) <= 2);
  report.checks.push('manual commit refresh preserves the first visible Workspace and its pixel position');
  await page.getByTestId('workspace-view-tree').click(); await selector.click();
  await page.reload(); await openGlobalWorkbench(page, 'a'); await selector.click();
  const treeMode = page.getByTestId('workspace-view-tree');
  await treeMode.waitFor();
  assert.equal(await treeMode.getAttribute('aria-pressed'), 'true');
  assert.equal(await treeMode.getAttribute('title'), 'Tree · Attention in group · Recent changes ↓');
  await page.getByTestId('workspace-view-list').click();
  const screenshot = async name => { await page.screenshot({ path: join(output, name), animations: 'disabled' }); report.screenshots.push(name); };
  await screenshot('selector-list-light.png');
  await page.getByTestId('workspace-view-tree').click(); await screenshot('selector-tree-light.png'); await selector.click();
  const cacheTab = page.getByRole('tab', { name: 'Resources', exact: true });
  await cacheTab.click(); await page.getByTestId('workbench-cache-panel').waitFor();
  const inventory = await waitFor(() => call('cache.list'), value => value.observedAt && !['running','queued'].includes(value.task?.state));
  assert.ok(inventory.resources.every(resource => resource.providerId === 'go'));
  assert.ok(inventory.resources.some(resource => resource.scope === 'project' && resource.references.length > 1));
  assert.ok(inventory.resources.some(resource => resource.kind === 'build' && resource.paths.includes(projectBuild)));
  await waitFor(() => page.getByTestId('workbench-cache-panel').innerText(), value => /[KM]iB/.test(value));
  await screenshot('cache-light.png');
  await page.getByRole('tab', { name: 'Space', exact: true }).waitFor();
  const beforeReopen = (await call('cache.list')).task.taskId;
  await page.getByRole('button', {name: /^View all/}).click();
  const workspaceSearch = page.getByRole('textbox',{name:'Search Workspaces'});
  await workspaceSearch.fill('RECENT-proof');
  await page.getByTestId('cache-sort').click();
  await page.getByTestId('cache-workspace-list').getByText('recent-proof',{exact:true}).click();
  await page.getByRole('dialog').getByText('Directory',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Back',exact:true}).last().click();
  assert.equal(await workspaceSearch.inputValue(),'RECENT-proof');
  assert.equal(await page.getByTestId('cache-sort').innerText(),'Smallest first');
  await workspaceSearch.fill('no-such-workspace');
  await page.getByText('No matching workspaces',{exact:true}).waitFor();
  await workspaceSearch.press('Escape');
  assert.equal(await workspaceSearch.inputValue(),'');
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({state:'hidden'});
  report.checks.push('workspace detail returns to the previous search and ordering, including an empty result and clear-on-Escape');
  for (let index = 0; index < 3; index++) {
    await page.getByRole('tab', { name: 'Files', exact: true }).click();
    await page.getByTestId('workbench-cache-panel').waitFor({ state: 'hidden' });
    await cacheTab.click(); await page.getByTestId('workbench-cache-panel').waitFor();
  }
  await page.waitForTimeout(500);
  assert.equal((await call('cache.list')).task.taskId, beforeReopen, 'reopening fresh cache results does not start another scan');
  report.checks.push('three cache-page reopenings reuse the existing per-target snapshots without a new scan');
  const target = inventory.resources.find(resource => resource.scope === 'project' && resource.kind === 'build');
  // Hold only this isolated home's host lease to make a real background task
  // visible long enough for deterministic UI interaction (no production hooks).
  scanLease = withCacheLease(join(root, 'paseo/workspace-workbench/cache-management'), new AbortController().signal,
    () => new Promise(resolve => { releaseScanLease = resolve; }));
  await waitFor(async () => !!releaseScanLease, Boolean);
  await page.getByRole('button', { name: 'Space details' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Rescan all' }).click();
  const refreshing = await waitFor(() => call('cache.list'), value => value.task?.kind === 'scan' && value.task.state === 'running');
  await dialog.getByText(/scan · running/).waitFor();
  assert.match(await page.getByTestId('workbench-cache-panel').innerText(), /[KM]iB/);
  const refresh = dialog.getByRole('button', { name: 'Refresh measurements' });
  assert.equal(await refresh.isEnabled(), true);
  await refresh.click();
  assert.equal((await call('cache.list')).task.taskId, refreshing.task.taskId, 'repeated refresh coalesces into the current scan');
  await screenshot('cache-background-update.png');
  await page.keyboard.press('Escape');
  await page.getByTestId('resource-row-project').click();
  await dialog.getByTestId('resource-row-' + target.id).click();
  const clean = dialog.getByRole('button', { name: 'Clean build cache' });
  assert.equal(await clean.isEnabled(), true);
  assert.ok(target.paths.length && target.paths.every(path => path.startsWith(root + '/')));
  await clean.click();
  await page.getByTestId('cache-confirm-cleanup').waitFor(); assert.ok((await page.locator('body').innerText()).includes(projectBuild));
  await screenshot('cache-cleanup-preview.png'); await page.getByTestId('cache-confirm-cleanup').click();
  await waitFor(() => call('cache.task'), value => value.kind === 'cleanup');
  releaseScanLease(); await scanLease; releaseScanLease = undefined;
  await waitFor(() => call('cache.task'), value => value.kind === 'cleanup' && value.state === 'complete');
  assert.equal(readFileSync(join(projectModule, 'module-proof'), 'utf8'), 'keep until module cleanup');
  assert.ok(!existsSync(join(projectBuild, '00', 'fixture-d')));
  // Cleanup invalidates a measurement. Only explicit demand should start
  // a new scan. The open drawer must reflect both states without reopening.
  await dialog.getByText('Previous measurement · outdated', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: 'Refresh measurements' }).click();
  const measured = await waitFor(() => call('cache.list'), value => {
    const current = value.resources.find(resource => resource.id === target.id)?.usage;
    return current && !current.invalidatedAt && current.observedAt > target.usage.observedAt &&
      current.bytes !== null && current.bytes < target.usage.bytes;
  });
  const usage = measured.resources.find(r => r.id === target.id).usage;
  await dialog.getByText('Previous measurement · outdated', { exact: true }).waitFor({ state: 'hidden' });
  await dialog.getByText(cacheBytes(usage.bytes), { exact: true }).waitFor();
  report.checks.push('the open drawer distinguishes invalidated storage from a fresh measurement after cleanup');
  await page.keyboard.press('Escape');
  report.checks.push('existing sizes remain visible during update; refresh coalesces; cleanup preview and native build cleanup work during scanning and keep modules intact');
  await page.emulateMedia({ colorScheme: 'dark' });
  // The host recreates plugin surfaces when its theme changes; global routing
  // intentionally requires an explicit project choice in the new surface.
  const chooser = page.getByText('Select project', { exact: true }).filter({ visible: true }).first();
  await chooser.waitFor();
  await selectGlobalWorkbenchProject(page, 'a', cacheTab);
  await cacheTab.click();
  await page.getByTestId('workbench-cache-panel').waitFor();
  await screenshot('cache-dark.png');
  // Resize the actual host panel, keeping its real theme and component tree.
  const surface = page.getByTestId('workbench-project-panel').filter({ visible: true }).first();
  await surface.evaluate(element => Object.assign(element.style, { width: '390px', maxWidth: '390px', height: '844px', maxHeight: '844px', alignSelf: 'flex-start' }));
  await screenshot('cache-narrow-dark.png');
  const overflow = await page.getByTestId('workbench-cache-panel').evaluate(element => element.scrollWidth > element.clientWidth + 1);
  assert.equal(overflow, false);
  report.checks.push('remembered view, light/dark and 390px actual web-host panel; no horizontal cache-page overflow');
  await layout.click();
  await page.getByRole('button', { name: 'Switch project', exact: true }).click();
  await chooser.waitFor();
  await selectGlobalWorkbenchProject(page, 'b', cacheTab);
  await cacheTab.click();
  const panel = page.getByTestId('workbench-cache-panel');
  await panel.getByTestId('resource-row-project').click();
  await dialog.getByRole('button').filter({ hasText: /build cache/i }).first().click();
  await waitFor(() => dialog.innerText(), value => value.includes(otherBuild));
  assert.doesNotMatch(await dialog.innerText(), /cache-family|recent-proof/);
  await page.keyboard.press('Escape');
  await panel.getByRole('button', { name: /^View all/ }).click();
  assert.doesNotMatch(await dialog.innerText(), /cache-family|recent-proof/);
  report.checks.push('switching projects cannot display the previous project’s cache or Workspace rows');
  assert.equal(report.pageErrors.length, 0, report.pageErrors.join('\n'));
  assert.equal(await page.locator('vite-error-overlay, nextjs-portal').count(), 0, 'no framework error overlay');
  report.ok = true;
} catch (error) {
  report.ok = false; report.error = error.stack; process.exitCode = 1;
  if (page) { report.visible = await page.locator('body').innerText().catch(() => ''); await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {}); }
} finally {
  releaseScanLease?.(); await scanLease?.catch(() => {});
  await browser?.close();
  if (ui) writeFileSync(ui.continueFile, 'continue\n'); else child.kill('SIGTERM');
  report.hostExitCode = await exit;
  if (report.hostExitCode !== 0) { report.ok = false; process.exitCode = 1; }
  writeFileSync(join(output, 'host.log'), logs); writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ...report, output }, null, 2));
}
