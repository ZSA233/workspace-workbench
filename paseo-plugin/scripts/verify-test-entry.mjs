/** Optional sections, local discovery and project opt-out in a real, isolated plugin. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { backendRequest } from '../server/backend-supervisor.ts';

export async function verifyTestEntry({ page, ui, out, report, check }) {
  assert.match(ui.project, /^\/(?:private\/)?tmp\/wb-live-[^/]+\/a$/);
  assert.equal(new URL(page.url()).origin, ui.url);
  const config = join(ui.project, 'project.json'), socket = join(ui.project, 's.sock');
  const original = readFileSync(config, 'utf8');
  const repo = join(ui.project, 'one'), folder = join(repo, 'output/workbench/tests');
  const recent = join(folder, 'recent.json'), review = join(folder, 'review.json');
  const head = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const version = { id: 'build1', incomplete: false, repositories: [{ path: 'one', head, dirty: false }] };
  const source = { schema: 'workbench.tests/v1', provider: 'Example workspace' };
  const asOf = '2026-01-01T00:00:00Z', counts = { passed: 7, failed: 0, skipped: 0, not_run: 0 };
  const panel = page.getByTestId('workbench-project-panel').filter({ visible: true }).first();
  const tab = panel.getByRole('tab', { name: '测试', exact: true });
  const git = panel.getByRole('tab', { name: 'Git', exact: true });
  const body = panel.getByTestId('workbench-tests');
  const refresh = () => panel.getByTestId('workbench-refresh').click();
  const shot = async name => {
    await panel.screenshot({ path: join(out, name), animations: 'disabled' });
    report.screenshots.push(name);
  };
  const verifyTabs = async extra => {
    const bar = panel.getByTestId('workbench-tabs');
    const previous = await panel.getAttribute('style');
    try {
      for (const width of [390, 540, 620, 720]) {
        await panel.evaluate((el, w) => Object.assign(el.style, { width: w+'px', minWidth: w+'px',
          maxWidth: w+'px', alignSelf: 'flex-start' }), width);
        await page.waitForFunction(({ width, extra }) => {
          const el = [...document.querySelectorAll('[data-testid=workbench-tabs]')].find(e => e.clientWidth);
          const tabs = el?.querySelectorAll('[role=tab]');
          if (!el || Math.abs(el.clientWidth - width) > 3 || tabs.length < 5 + extra) return false;
          return [...tabs].every(t => !!t.querySelector('svg') === (width >= 540)) && el.scrollWidth <= el.clientWidth + 1;
        }, { width, extra }, {timeout: 5000});
        if (width === 540) await bar.screenshot({path: join(out, 'tabs-' + extra + '.png')});
      }
    } finally {
      await panel.evaluate((el, style) => style === null ? el.removeAttribute('style') : el.setAttribute('style', style), previous);
    }
  };
  const configure = async enabled => {
    const next = { ...JSON.parse(original), observations: { tests: { enabled, adapter: 'local-report-v1' } } };
    writeFileSync(config, enabled === 'auto' ? original : JSON.stringify(next));
    assert.ok((await backendRequest(socket, 'observer.reload'))?.ok);
    await page.reload();
    const chooser = page.getByText('选择项目', { exact: true }).filter({ visible: true }).first();
    await Promise.race([chooser.waitFor(), git.waitFor()]);
    if (await chooser.isVisible()) await page.getByText('a', { exact: true }).filter({ visible: true }).last().click();
    await git.waitFor();
  };
  await panel.getByText('one', { exact: true }).filter({ visible: true }).first().waitFor();
  assert.equal(await tab.count(), 0);
  await verifyTabs(0);
  const primary = panel.getByTestId('workbench-tabs');
  assert.equal(await primary.getAttribute('role'), 'tablist');
  assert.equal(await primary.locator('[role=tab][tabindex="0"]').count(), 1);
  const tools = primary.getByRole('tab', { name: '工具与技能' });
  const focused = node => node.evaluate(el => el === document.activeElement);
  await git.focus();
  await page.keyboard.press('ArrowLeft');
  assert.ok(await focused(tools));
  assert.equal(await git.getAttribute('aria-selected'), 'true');
  await page.keyboard.press('Enter');
  const skills = panel.getByRole('tab', { name: 'Skills', exact: true });
  await skills.waitFor();
  await skills.focus();
  await page.keyboard.press('End');
  const mcp = panel.getByRole('tab', { name: 'MCP', exact: true });
  assert.ok(await focused(mcp));
  assert.equal(await skills.getAttribute('aria-selected'), 'true');
  await page.keyboard.press('Enter');
  await panel.getByRole('tab', { name: 'MCP', selected: true }).waitFor();
  await git.click();
  check('each navigation strip supports keyboard exploration without opening intermediate pages');

  const trigger = panel.getByRole('button', { name: '打开 Workbench 布局菜单', exact: true });
  await trigger.press('Enter');
  const menu = panel.getByRole('menu');
  await menu.waitFor();
  const commands = menu.getByRole('button', { disabled: false });
  assert.ok(await focused(commands.first()));
  await page.keyboard.press('ArrowUp');
  assert.ok(await focused(commands.last()));
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  assert.ok(await focused(trigger));
  check('the command menu wraps across enabled actions and restores trigger focus on Escape');
  appendFileSync(join(repo, '.git/info/exclude'), '\n/output/\n');
  mkdirSync(folder, { recursive: true });
  writeFileSync(recent, JSON.stringify({ ...source, runs: [{
    id: 'one-job', name: 'Quick check', version, kind: 'tests', status: 'passed', agent: null,
    startedAt: asOf, finishedAt: asOf, counts, exitCode: 0, examples: [],
  }] }));
  await refresh();
  await tab.click();
  await body.getByTestId('test-run-one-job').waitFor();
  assert.doesNotMatch(await body.innerText(), /变更测试|项目选测|用例去重|尚无版本复核/);
  await verifyTabs(1);
  check('the whole navigation row adapts to available width with and without the test entry');
  await shot('tests-activity-only.png');
  check('automatic discovery hides an unconnected project and detects the first report on refresh without optional panels');

  const other = join(ui.project, 'two');
  const local = join(other, '.local/workbench/tests');
  appendFileSync(join(other, '.git/info/exclude'), '\n/.local/\n');
  mkdirSync(local, { recursive: true });
  const otherHead = execFileSync('git', ['-C', other, 'rev-parse', 'HEAD'], {encoding:'utf8'}).trim();
  const second = { ...source, provider: 'Server', runs: [{
    ...JSON.parse(readFileSync(recent, 'utf8')).runs[0],
    version: { ...version, repositories: [{path: 'two', head: otherHead, dirty: false}] },
    startedAt: '2026-01-02T10:00:00Z', finishedAt: '2026-01-02T10:00:01Z', name: 'Server test', id: 'second-job',
  }] };
  writeFileSync(join(local, 'recent.json'), JSON.stringify(second));
  await refresh();
  await body.getByTestId('test-run-second-job').waitFor();
  assert.equal(await body.getByTestId('test-run-one-job').count(), 0);
  await body.getByTestId('test-source-one').click();
  await body.getByTestId('test-run-one-job').waitFor();
  await shot('tests-multiple.png');
  await body.getByTestId('test-source-two').click();
  await body.getByTestId('test-run-second-job').waitFor();
  unlinkSync(join(local, 'recent.json'));
  check('multiple repositories open on the latest activity and expose independent histories');
  await git.click();
  unlinkSync(recent);
  await refresh();
  await tab.waitFor({ state: 'detached' });
  writeFileSync(review, JSON.stringify({ ...source, asOf, version, counts, executions: 2, scope: 'examples',
    baseRef: 'main', bases: [], methods: { summary: { zh: '包含重试' }, counts: { zh: '每次尝试单独计入' } } }));
  await refresh();
  await tab.click();
  await body.getByTestId('test-metric-executed').waitFor();
  await body.getByText(/包含重试/).waitFor();
  assert.doesNotMatch(await body.innerText(), /变更测试|项目选测|运行记录|用例去重/);
  await body.getByRole('button', { name: '来源、版本与统计口径' }).click();
  assert.match(await body.innerText(), /每次尝试单独计入/);
  await shot('tests-review-only.png');
  check('review-only provider can describe its own counting semantics without a history or policy section');

  await git.click();
  await configure(false);
  await panel.getByText('one', { exact: true }).filter({ visible: true }).first().waitFor();
  assert.equal(await tab.count(), 0);
  assert.equal((await backendRequest(socket, 'observer.health')).result.testObservationMode, 'disabled');
  await shot('tests-disabled.png');
  check('explicit opt-out keeps the tab hidden even with compatible data present');

  unlinkSync(review);
  await configure(true);
  await tab.click();
  await body.getByText('未收到测试记录', { exact: true }).waitFor();
  await shot('tests-empty.png');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  writeFileSync(recent, JSON.stringify({ ...source, runs: [] }));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await body.getByText('暂无执行记录', { exact: true }).waitFor();
  check('returning to the open test page reads newly reported data without a manual refresh');
  writeFileSync(recent, '{');
  await refresh();
  await body.getByText(/部分记录格式异常/).waitFor();
  assert.equal(await body.getByTestId('test-metric-executed').count(), 0);
  check('explicit opt-in remains visible without reports and diagnoses invalid records without passing counts');
  unlinkSync(recent);
  await git.click();
  await configure('auto');
}
