/** Real isolated workspace and browser. All test report data in this check is synthetic. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export async function verifyTestObservation({ page, ui, created, workspaceUrl, out, pill, card, settledCard, report, check }) {
  assert.match(ui.project, /^\/(?:private\/)?tmp\/wb-live-[^/]+\/a$/);
  const repo = resolve(created.treePath, 'one');
  assert.ok(repo.startsWith(ui.project + '/'));
  appendFileSync(join(ui.project, 'one/.git/info/exclude'), '\n/output/\n');
  const head = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const folder = join(repo, 'output/workbench/tests');
  mkdirSync(folder, { recursive: true });
  const version = { id: 'demo-1', incomplete: false, repositories: [{ path: 'one', head, dirty: false }] };
  const base = { schema: 'workbench.tests/v1', provider: 'Sample project' };
  const counts = { passed: 11, failed: 1, skipped: 2, not_run: 0 };
  const at = '2026-04-05T04:00:00Z', after = '2026-04-05T04:10:00Z';
  const run = { id: 'fixture-run', name: 'Offline suite', kind: 'tests', agent: 'fixture-session',
    status: 'failed', version, startedAt: at, finishedAt: at, exitCode: 1, counts,
    examples: ['tests/unit::test_failure'], samples: ['tests/unit::test_success'],
    evidence: 'output/summary.json', command: 'private-argument' };
  const writeRuns = runs => writeFileSync(join(folder, 'recent.json'), JSON.stringify({ ...base, runs }));
  writeRuns([run]);
  writeFileSync(join(folder, 'review.json'), JSON.stringify({
    ...base, asOf: at, version, baseRef: 'main', bases: [{ path: 'one', head }], scope: 'unit', executions: 1,
    counts, limits: [], expectations: [{ label: 'unit', unit: 'files', total: 4, seen: 3, failed: 1, missing: ['tests/unseen'] }],
    changes: { added: { total: 2, seen: 1, failed: 0 }, modified: { total: 0, seen: 0, failed: 0 },
      items: [{ name: 'tests/unit::test_unseen', status: 'missing', change: 'added', run: null },
        { name: 'tests/unit::test_success', status: 'passed', change: 'added', run: run.id }],
      otherFiles: [], otherCount: 0 },
  }));
  await page.goto(workspaceUrl);
  await pill().waitFor();
  await pill().tap();
  const shortcut = card().getByTestId('workbench-test-overview');
  await shortcut.waitFor();
  await settledCard();
  assert.match(await shortcut.innerText(), /11 通过.*1 失败/);
  const box = await shortcut.boundingBox();
  assert.ok(box && box.y >= 0 && box.y + box.height <= page.viewportSize().height);
  await page.screenshot({ path: join(out, 'phone-test-overview.png') });
  report.screenshots.push('phone-test-overview.png');
  await shortcut.tap();
  const view = page.getByTestId('workbench-tests').filter({ visible: true });
  const metric = key => view.getByTestId('test-metric-' + key);
  const row = id => view.getByTestId('test-run-' + id);
  await metric('executed').waitFor();
  assert.match(await metric('executed').innerText(), /已执行\s*12/);
  assert.match(await metric('passed').innerText(), /通过\s*11/);
  assert.match(await metric('failed').innerText(), /失败\s*1/);
  assert.match(await metric('skipped').innerText(), /跳过\s*2/);
  for (const key of ['executed', 'passed', 'failed', 'skipped']) {
    const offset = await metric(key).evaluate(cell => {
      const center = element => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const box = range.getBoundingClientRect();
        return box.x + box.width / 2;
      };
      return Math.abs(center(cell.firstElementChild) - center(cell.lastElementChild));
    });
    assert.ok(offset <= 1, key + ' label and value should share a center on phones, offset ' + offset);
  }
  check('phone metric labels align with their values without reserving room for desktop icons');
  const info = view.getByRole('button', { name: '来源、版本与统计口径' });
  await info.tap();
  await view.getByText(/版本复核 · unit/).waitFor();
  await view.getByText(/快照 · demo-1/).waitFor();
  await info.tap();
  await page.screenshot({ path: join(out, 'phone-tests.png') });
  report.screenshots.push('phone-tests.png');
  await view.getByTestId('test-strip-fixture-run').tap();
  await view.getByText('通过样本 1', { exact: true }).tap();
  await view.getByText('tests/unit::test_success', { exact: true }).waitFor();
  await view.getByTestId('test-strip-fixture-run').tap();
  await view.getByTestId('test-jump').tap();
  await row('fixture-run').tap();
  await view.getByText('tests/unit::test_failure', { exact: true }).waitFor();
  assert.ok(!(await view.innerText()).includes('private-argument'));
  assert.match(await view.innerText(), /fixture-session/);
  await view.getByText('来源与版本', { exact: true }).tap();
  assert.match(await view.innerText(), /output\/summary.json/);
  assert.match(await view.innerText(), /快照 · demo-1/);
  await row('fixture-run').tap();
  await view.getByTestId('test-change-added').tap();
  await view.getByText('tests/unit::test_unseen', { exact: true }).waitFor();
  const origin = view.getByTestId('test-change-origin');
  const provenance = view.getByTestId('test-change-provenance');
  assert.equal(await origin.count(), 1);
  assert.match(await origin.getAttribute('aria-label'), /test_success.*Offline suite/);
  assert.equal(await origin.getAttribute('aria-expanded'), 'false');
  await origin.tap();
  await provenance.getByText('Agent · fixture-session', { exact: true }).waitFor();
  assert.equal(await origin.getAttribute('aria-expanded'), 'true');
  await provenance.getByText('来源与版本', { exact: true }).tap();
  assert.match(await provenance.innerText(), /运行 · fixture-run/);
  assert.match(await provenance.innerText(), /output\/summary.json/);
  assert.ok(!(await provenance.innerText()).includes('private-argument'));
  await origin.tap();
  await provenance.waitFor({ state: 'detached' });
  assert.equal(await origin.getAttribute('aria-expanded'), 'false');
  check('a changed definition opens its exact reported Agent and evidence inline while a missing test has no link');
  await view.getByTestId('test-change-added').tap();
  await view.getByTestId('test-expectation-0').tap();
  assert.match(await view.innerText(), /未见执行记录 · 1 文件/);
  await view.getByText('tests/unseen', { exact: true }).waitFor();
  assert.ok(await view.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await view.getByTestId('test-expectation-0').tap();
  check('test shortcut opens only the selected instance with recorded cases, missing definitions and selection gaps');
  writeRuns([run, { ...run, id: 'retry', name: 'Subset', startedAt: after, finishedAt: after,
    status: 'passed', counts: { ...counts, passed: 1, failed: 0 }, exitCode: 0, examples: [] }]);
  await page.getByRole('button', { name: '刷新', exact: true }).filter({ visible: true }).first().tap();
  await view.getByTestId('test-review-context').getByText(/另有 1 次运行未计入/).waitFor();
  await info.tap();
  await view.getByText(/有更新的运行/).waitFor();
  await info.tap();
  assert.match(await view.innerText(), /最近运行\s*2 次/);
  assert.match(await view.getByTestId('test-issues').innerText(), /失败\s*1/);
  await row('retry').waitFor();
  await view.getByTestId('test-issues').tap();
  await row('fixture-run').waitFor();
  assert.equal(await view.getByTestId('test-issues').getAttribute('aria-pressed'), 'true');
  assert.equal(await view.getByTestId('test-all').getAttribute('aria-pressed'), 'false');
  assert.equal(await row('retry').count(), 0);
  await view.getByTestId('test-all').tap();
  await row('retry').waitFor();
  check('refresh preserves earlier failure after subset success, marking the older review stale');
  const previous = { ...run, id: 'historical', name: 'Earlier version', version: {
    ...version, id: 'demo-0', repositories: [{ path: 'one', head: 'a'.repeat(40), dirty: false }],
  } };
  writeRuns([run, previous]);
  await page.getByRole('button', { name: '刷新', exact: true }).filter({ visible: true }).first().tap();
  await row('retry').waitFor({ state: 'hidden' });
  await view.getByTestId('test-scope').waitFor();
  assert.match(await view.innerText(), /最近运行\s*1 次/);
  assert.match(await view.getByTestId('test-issues').innerText(), /失败\s*1/);
  assert.equal(await view.getByTestId('test-scope').innerText(), '当前提交');
  assert.match(await view.innerText(), /运行记录\s*1 \/ 2/);
  assert.equal(await view.getByText('Earlier version', { exact: true }).count(), 0);
  await view.getByRole('button', { name: '含旧版本 (2)' }).tap();
  await view.getByText('Earlier version', { exact: true }).waitFor();
  await view.getByText('历史提交', {exact:true}).waitFor();
  assert.doesNotMatch(await row('historical').innerText(), /提交已变化/);
  await row('historical').tap();
  await view.getByText(/提交已变化/).first().waitFor();
  await row('historical').tap();
  await view.getByTestId('test-scope').tap();
  await row('historical').waitFor({ state: 'detached' });
  check('the current commit is distinct from historical run evidence');

  const refresh = () => page.getByTestId('workbench-refresh').filter({ visible: true }).first().tap();
  const zero = { passed: 0, failed: 0, skipped: 0, not_run: 0 };
  const pendingVersion = { ...version, repositories: [{path:'one',head,dirty:true}] };
  const waiting = { ...run, name:'Task runner', kind:'tests', status:'running', version:pendingVersion,
    id:'waiting', startedAt:after, finishedAt:null, exitCode:null, counts:zero, examples:[], samples:[],
    target:{title:'api/account',detail:'Focused check'} };
  const earlier = { ...previous, name:'Task runner', target:{title:'billing/ledger',detail:'12 cases',unit:'cases'} };
  const successes = Array.from({length:8}, (_,i)=>({ ...earlier, id:'success-'+i,
    target:{title:'storage/history',detail:'12 cases',unit:'cases'},status:'passed',exitCode:0,
    counts:{...counts,failed:0},examples:[] }));
  const longTarget = 'CheckTransactionRollbackAfterDelayedDeliveryAndConcurrentArchival';
  successes[0].target.title = longTarget;
  writeRuns([waiting,earlier,...successes]);
  writeFileSync(join(folder, 'review.json'),JSON.stringify({ ...base, asOf:at, version:earlier.version, baseRef:'main',
    bases:[],scope:'unit',executions:1,runId:earlier.id,counts,limits:[] }));
  await refresh();
  await row('waiting').waitFor();
  assert.match(await view.getByTestId('test-review-context').innerText(), /历史统计.*1 次运行未计入/);
  assert.match(await row('historical').innerText(), /billing\/ledger/);
  assert.match(await row('waiting').innerText(), /api\/account/);
  assert.equal(await view.getByText('历史提交',{exact:true}).count(),1);
  assert.ok((await row('success-0').getAttribute('aria-label')).includes(longTarget));
  const height = id => row(id).evaluate(el => el.getBoundingClientRect().height);
  assert.equal(await height('success-0'), await height('success-1'));
  assert.equal(await height('waiting'), await height('success-1'));
  assert.doesNotMatch(await view.innerText(),/提交已变化|版本待核对|Task runner/);
  assert.equal(await view.evaluate(el=>el.scrollWidth-el.clientWidth),0);
  await view.evaluate(el=>{el.scrollTop=0;});
  await page.screenshot({path:join(out,'phone-test-targets.png')});report.screenshots.push('phone-test-targets.png');
  await view.getByTestId('test-pending').tap();
  assert.equal(await row('historical').count(),0);
  assert.equal(await row('waiting').count(),1);
  await view.getByTestId('test-issues').tap();
  assert.equal(await row('waiting').count(),0);
  assert.equal(await view.getByTestId('test-runs-count').innerText(),'1');
  await row('historical').tap();
  assert.match(await view.innerText(), /Task runner/);
  await row('historical').tap();
  await view.getByTestId('test-all').tap();
  check('targets identify the task, version context is grouped and unfinished commands stay separate from failures');
  const command = { ...run, name: 'Smoke command', id: 'command', agent: null, status: 'passed',
    kind: 'command', counts: zero, samples: [], examples: [], exitCode: 0 };
  unlinkSync(join(folder, 'review.json'));
  writeRuns([command]);
  await refresh();
  await row('command').waitFor();
  assert.match(await row('command').innerText(), /命令成功/);
  assert.equal(await metric('executed').count(), 0);
  assert.doesNotMatch(await view.innerText(), /尚无版本复核|变更测试|项目选测|用例去重/);
  await row('command').tap();
  await view.getByText('未关联会话', { exact: true }).waitFor();
  await row('command').tap();
  check('a command exit cannot stand in for executed tests, reviewed scope or an Agent association');

  const pending = { ...run, id: 'pending', name: 'A long test suite '.repeat(16).trim(),
    updatedAt: after, counts: { passed: 985321234, failed: 1, skipped: 310000, not_run: 318 },
    finishedAt: null, exitCode: null, status: 'running' };
  writeRuns([pending, ...Array.from({ length: 20 }, (_, i) => ({ ...command, id: 'cmd-' + i }))]);
  await refresh();
  await row('pending').waitFor();
  assert.equal(await view.getByTestId('test-runs-count').innerText(), '21');
  assert.equal(await row('cmd-19').count(), 0);
  await view.getByText(/更多记录/).tap();
  await row('cmd-19').waitFor();
  await view.getByTestId('test-issues').tap();
  assert.equal(await view.getByTestId('test-runs-count').innerText(), '1');
  await row('pending').tap();
  assert.match(await view.innerText(), /985321234 通过.*318 待报告/);
  assert.match(await view.innerText(), /尚无结束记录/);
  for (const width of [320, 390, 480]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.ok(await view.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'test surface at width ' + width);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  check('large counts retain exact evidence, pending failures remain inspectable, and pagination fits narrow touch panels');
  unlinkSync(join(folder, 'recent.json'));
  await refresh();
  await view.getByText('未收到测试记录', { exact: true }).waitFor();
  assert.equal(await row('pending').count(), 0);
  check('removing the isolated source shows unknown evidence with no leftover rows');
}
