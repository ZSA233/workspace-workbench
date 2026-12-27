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
  await shot('tests-activity-only.png');
  check('automatic discovery hides an unconnected project and detects the first report on refresh without optional panels');

  await git.click();
  unlinkSync(recent);
  await refresh();
  await tab.waitFor({ state: 'detached' });
  writeFileSync(review, JSON.stringify({ ...source, asOf, version, counts, executions: 2, scope: 'examples',
    baseRef: 'main', bases: [], methods: { summary: { zh: '包含重试' }, counts: { zh: '每次尝试单独计入' } } }));
  await refresh();
  await tab.click();
  await body.getByTestId('test-metric-executed').waitFor();
  assert.match(await body.innerText(), /包含重试/);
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
