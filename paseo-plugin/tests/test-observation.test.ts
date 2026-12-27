import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { linkSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { loadConfig } from '../server/backend/config.ts';
import { Service } from '../server/backend/service.ts';
import { observeWorkspaceTests } from '../server/backend/test-observation.ts';
import { recentTests, testModeFromConfig, testReview } from '../shared/test-observation.ts';
import {
  filteredActivity, targetTitle, reviewTarget, versionGroup, openTests, watchTests, runLabel, countLabel, overviewLabel, durationLabel, durationMs, runTone,
  runsInScope, numberLabel, failureSamples, cellNumber, runTitle, evidenceParts, reviewedRuns, runMix, methodText, testSections,
} from '../client/test-observation.ts';

const base = { schema: 'workbench.tests/v1', provider: 'Local QA' };
const at = '2026-04-03T03:05:06.123456+00:00';
const counts = { passed: 8, failed: 1, skipped: 3, not_run: 0 };
function records(head: string) {
  const version = { id: 'abc1', incomplete: false, repositories: [{ path: 'app', head, dirty: false }] };
  const run = { id: 'case-1', name: 'Test samples / suite', version, kind: 'tests', agent: null,
    startedAt: at, finishedAt: at, exitCode: 1, counts, status: 'failed', examples: ['tests/file::f'] };
  const review = { ...base, asOf: at, version, scope: 'Test', baseRef: 'main', bases: [{ path: 'app', head }],
    counts, executions: 1, changes: { added: { total: 2, seen: 1, failed: 1 }, modified: { total: 0, seen: 0, failed: 0 },
      items: [{ change: 'added', name: 'tests/file::f', status: 'failed', run: 'case-1' }], otherFiles: [], otherCount: 0 },
    expectations: [{ label: 'app', unit: 'files', total: 2, seen: 1, failed: 1, missing: ['tests/b'] }], limits: [] };
  return { run, review };
}
const git = (repo: string, ...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Local',
  '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'workbench-tests-'))), repo = join(root, 'app');
  const folder = join(repo, 'output', 'workbench', 'tests');
  mkdirSync(folder, { recursive: true });
  git(repo, 'init', '-q');
  writeFileSync(join(repo, '.gitignore'), 'output/\n');
  git(repo, 'add', '.gitignore');
  git(repo, 'commit', '-qm', 'base');
  const config = join(root, 'project.json');
  writeFileSync(config, JSON.stringify({ schemaVersion: 1, sourceRoot: root, stateRoot: join(root, 'state'),
    workspaceRoot: join(root, 'workspaces'), socketPath: join(root, 's.sock'), repositories: [{ id: 'app', path: 'app' }],
    discovery: { mode: 'manual' }, management: { enabled: true } }));
  const head = git(repo, 'rev-parse', 'HEAD');
  const { run, review } = records(head);
  const workspace = { id: 'main', state: 'active', instanceKey: 'main:' + root, repositories: [
    { repoPath: 'app', worktreePath: repo, baseSha: head }] };
  const params = { workspaceId: workspace.id, instanceKey: workspace.instanceKey };
  const recent = join(folder, 'recent.json'), snapshot = join(folder, 'review.json');
  return { root, repo, config, folder, run, review, workspace, params, recent, snapshot,
    remove: () => rmSync(root, { recursive: true, force: true }) };
}

test('test configuration defaults to discovery, supports explicit projects and rejects unknown adapters', () => {
  assert.equal(testModeFromConfig(undefined), 'auto');
  assert.equal(testModeFromConfig({ other: true }), 'auto');
  for (const [enabled, mode] of [[true, 'enabled'], [false, 'disabled'], ['auto', 'auto']]) {
    assert.equal(testModeFromConfig({ tests: { enabled, adapter: 'local-report-v1' } }), mode);
  }
  for (const input of [null, 'yes', { enabled: 'false' }, { adapter: 'external.js' }, { path: 'untrusted' }]) {
    assert.equal(testModeFromConfig({ tests: input }), 'unsupported');
  }
});

test('discovery is bound to the instance, accepts either valid source, and never includes report details', async () => {
  const f = fixture();
  const probe = () => observeWorkspaceTests(f.workspace, { ...f.params, discover: true });
  try {
    assert.equal((await probe()).discovered, false);
    writeFileSync(f.recent, '{');
    assert.equal((await probe()).discovered, false);
    writeFileSync(f.snapshot, JSON.stringify(f.review));
    const available = await probe();
    assert.deepEqual(available.sources, []);
    assert.equal(available.discovered, true);
    assert.equal(available.instanceKey, f.params.instanceKey);
    rmSync(f.snapshot);
    writeFileSync(f.recent, JSON.stringify({ ...base, runs: [] }));
    assert.equal((await probe()).discovered, true);
    writeFileSync(f.recent, JSON.stringify({ ...base, schema: 'workbench.tests/v2', runs: [f.run] }));
    assert.equal((await probe()).discovered, false);
    await assert.rejects(observeWorkspaceTests(f.workspace, { ...f.params, discover: true, instanceKey: 'old' }),
      { code: 'workspace_identity_changed' });
  } finally { f.remove(); }
});

test('project opt-out blocks full, capsule and discovery reads even when reports exist and caller requests enablement', async () => {
  const f = fixture(), service = new Service(loadConfig(f.config));
  const config = JSON.parse(readFileSync(f.config, 'utf8'));
  try {
    writeFileSync(f.recent, JSON.stringify({ ...base, runs: [f.run] }));
    for (const [tests, mode] of [[{ enabled: false }, 'disabled'], [{ enabled: true, adapter: 'custom' }, 'unsupported']]) {
      writeFileSync(f.config, JSON.stringify({ ...config, observations: { tests } }));
      await service.handle('observer.reload', {});
      const health = await service.handle('observer.health');
      assert.equal(health.testObservationMode, mode);
      assert.equal(health.testObservationProtocol, undefined);
      assert.equal((await service.handle('workspace.list', { includeTestCapability: true })).testObservationProtocol, undefined);
      for (const extra of [{}, { compact: true }, { discover: true }]) {
        await assert.rejects(service.handle('workspace.tests', { ...f.params, ...extra, enabled: true }),
          { code: 'test_observation_disabled' });
      }
    }
    writeFileSync(f.config, JSON.stringify({ ...config, observations: { tests: { enabled: true } } }));
    await service.handle('observer.reload', {});
    assert.equal((await service.handle('observer.health')).testObservationMode, 'enabled');
    assert.equal((await service.handle('workspace.list', { includeTestCapability: true })).testObservationProtocol, 1);
    assert.equal((await service.handle('workspace.list', {})).testObservationProtocol, undefined);
    assert.equal((await service.handle('workspace.tests', f.params)).sources.length, 1);
  } finally { await service.close(); f.remove(); }
});

test('an adapter supplies counting notes and can omit unsupported sections without inventing a test policy', () => {
  const { run, review } = records('a'.repeat(40));
  const row = recentTests.parse({ ...base, runs: [run] }).runs[0];
  const source = { repository: 'app', provider: base.provider, invalid: [], runs: [{ ...row, match: 'current' as const }] };
  assert.deepEqual(testSections({ ...source, review: null }), { metrics: false, history: true, changes: false, selection: false });
  const legacy = testReview.parse(review);
  assert.equal(methodText(legacy, 'changes', true), '');
  const minimal = testReview.parse({ ...review, changes: undefined, expectations: undefined, limits: undefined,
    methods: { summary: { en: 'All attempts', zh: '全部尝试' }, counts: { en: 'Retries count separately' } } });
  const observed = { ...minimal, match: 'current' as const, newer: false, differentBase: false };
  assert.deepEqual(testSections({ ...source, runs: [], review: observed }), { metrics: true, history: false, changes: false, selection: false });
  assert.equal(testSections({ ...source, review: { ...observed, expectations: [] } }).selection, true);
  assert.equal(methodText(minimal, 'counts', true), 'Retries count separately');
  assert.equal(methodText(minimal, 'summary', true), '全部尝试');
  assert.equal(methodText(minimal, 'summary', false), 'All attempts');
  assert.equal(testReview.safeParse({ ...review, methods: { counts: { zh: '/private/report' } } }).success, false);
});

test('validated projection strips unrecognized content and rejects contradictory evidence', () => {
  const { run, review } = records('a'.repeat(40));
  const project = (row: unknown) => recentTests.safeParse({ ...base, runs: [row] });
  assert.ok(testReview.safeParse(review).success);
  assert.ok(project(run).success);
  assert.ok(!JSON.stringify(project({ ...run, command: 'private-value' }).data).includes('private-value'));
  for (const change of [{ status: 'passed' }, { finishedAt: null }, { name: '/Users/local/work' },
    { name: 'https://example.invalid' }, { status: 'running' }, { counts: { ...counts, passed: -1 } },
    { examples: ['../../outside'] }, { examples: ['secret\noutput'] }]) assert.ok(!project({ ...run, ...change }).success);
  assert.ok(!recentTests.safeParse({ ...base, runs: [run, run] }).success);
  assert.ok(!recentTests.safeParse({ ...base, schema: 'v2', runs: [run] }).success);
  assert.ok(!testReview.safeParse({ ...review, expectations: [{ ...review.expectations[0], seen: 5 }] }).success);
  assert.ok(!testReview.safeParse({ ...review, executions: 0 }).success);
  assert.ok(project({ ...run, workingDirectory: '.', evidence: 'output/report.json', updatedAt: at }).success);
  assert.ok(!project({ ...run, workingDirectory: 'app/../other' }).success);
  assert.ok(!project({ ...run, evidence: '/private/checkout/file' }).success);
});

test('backend reads the requested active instance on demand, preserves data separation and notices later runs', async () => {
  const f = fixture(), service = new Service(loadConfig(f.config));
  try {
    assert.equal((await service.handle('observer.health')).testObservationProtocol, 1);
    const read = (extra = {}) => service.handle('workspace.tests', { ...f.params, ...extra });
    assert.deepEqual((await read()).sources, []);
    writeFileSync(f.recent, JSON.stringify({ ...base, runs: [{ ...f.run, raw: 'do-not-return' }] }));
    writeFileSync(f.snapshot, JSON.stringify(f.review));
    const result = await read({ path: f.config, program: 'unrecognized' });
    assert.equal(result.sources[0].runs[0].match, 'current');
    assert.equal(result.sources[0].review.match, 'current');
    assert.equal(result.sources[0].review.newer, false);
    assert.equal(JSON.stringify(result).includes('do-not-return'), false);
    assert.equal((await read({ compact: true })).sources[0].review, null);
    const next = { ...f.run, id: 'case-2', startedAt: '2026-04-03T03:06:00Z', finishedAt: null, exitCode: null, status: 'running' };
    writeFileSync(f.recent, JSON.stringify({ ...base, runs: [f.run, next] }));
    assert.equal((await read()).sources[0].review.newer, true);
    const compact = (await read({ compact: true })).sources[0];
    assert.equal(compact.runs.length, 1);
    assert.equal(compact.runs[0].id, next.id);
    assert.equal(compact.runs[0].match, 'unknown');
    writeFileSync(f.recent, JSON.stringify({ ...base, runs: [{ ...next, startedAt: at, updatedAt: next.startedAt }] }));
    assert.equal((await read()).sources[0].review.newer, true);
    await assert.rejects(read({ instanceKey: 'another' }), { code: 'workspace_identity_changed' });
    const other = await service.handle('workspace.create', { name: 'other-tests', repositories: ['app'] });
    const row = (await service.handle('workspace.list')).workspaces.find((w: { id: string }) => w.id === other.id);
    const different = await service.handle('workspace.tests', { workspaceId: row.id, instanceKey: row.instanceKey, path: f.folder });
    assert.deepEqual(different.sources, []);
  } finally { await service.close(); f.remove(); }
});

test('dirty files, moved heads, different bases, missing repositories and cancellation cannot report a current match', async () => {
  const f = fixture();
  const read = async () => (await observeWorkspaceTests(f.workspace, f.params)).sources[0].review!;
  try {
    writeFileSync(f.snapshot, JSON.stringify(f.review));
    f.workspace.repositories[0].baseSha = '0'.repeat(40);
    assert.ok((await read()).differentBase);
    writeFileSync(join(f.repo, 'other'), 'changed');
    assert.equal((await read()).match, 'dirty');
    git(f.repo, 'add', 'other'); git(f.repo, 'commit', '-qm', 'new work');
    assert.equal((await read()).match, 'changed');
    f.review.version.repositories[0].path = 'unknown';
    writeFileSync(f.snapshot, JSON.stringify(f.review));
    assert.equal((await read()).match, 'unknown');
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(observeWorkspaceTests(f.workspace, f.params, controller.signal), { code: 'observer_cancelled' });
    await assert.rejects(observeWorkspaceTests({ ...f.workspace, state: 'removed' }, f.params), { code: 'workspace_identity_changed' });
  } finally { f.remove(); }
});

test('links, oversized or broken files and mismatched providers do not leak content or disable other observations', async () => {
  const f = fixture();
  const read = async () => (await observeWorkspaceTests(f.workspace, f.params)).sources;
  try {
    const target = join(f.root, 'other.json');
    writeFileSync(target, JSON.stringify({ ...base, runs: [f.run] }));
    writeFileSync(f.snapshot, JSON.stringify(f.review));
    for (const make of [() => symlinkSync(target, f.recent), () => linkSync(target, f.recent),
      () => writeFileSync(f.recent, '{'), () => writeFileSync(f.recent, ' '.repeat(512 * 1024 + 1))]) {
      make();
      const [first] = await read();
      assert.deepEqual(first.invalid, ['recent']);
      assert.ok(!first.runs.length && first.review);
      rmSync(f.recent);
    }
    writeFileSync(f.recent, JSON.stringify({ ...base, provider: 'unrelated', runs: [f.run] }));
    const [source] = await read();
    assert.equal(source.review, null);
    assert.deepEqual(source.invalid, ['review']);
    renameSync(f.folder, join(f.root, 'external'));
    symlinkSync(join(f.root, 'external'), f.folder);
    assert.deepEqual(await read(), []);
  } finally { f.remove(); }
});

test('an overview request cannot change a different host or workspace, and command success has no test count', () => {
  const target = { host: 'H', project: 'P', native: 'W', instance: 'I' };
  let opened = 0;
  openTests(target);
  const stop = watchTests({ ...target, instance: 'other' }, () => opened++);
  const wrong = watchTests({ ...target, host: 'other' }, () => opened++);
  assert.equal(opened, 0);
  const right = watchTests(target, () => opened++);
  assert.equal(opened, 1);
  right(); wrong(); stop();
  const { run } = records('a'.repeat(40));
  const row = recentTests.parse({ ...base, runs: [run] }).runs[0];
  assert.equal(runLabel({ ...row, kind: 'command', status: 'passed', exitCode: 0 }, true), '命令成功');
  assert.equal(countLabel(counts, false), '8 passed · 1 failed · 3 skipped');
  assert.equal(countLabel({ ...counts, not_run: 5 }, true, true), '8 通过 · 1 失败 · 3 跳过 · 5 待报告');
  assert.equal(overviewLabel({ ...row, status: 'infra_error', counts: { ...counts, failed: 0 } }, true), '执行异常');
});

test('run filters preserve historical uncertainty, separate observed failures from unfinished runs and do not count command exits as cases', () => {
  const row = recentTests.parse({ ...base, runs: [records('a'.repeat(40)).run] }).runs[0];
  const current = { ...row, match: 'current' as const };
  const waiting = { ...current, id: 'waiting', status: 'running' as const, finishedAt: null, counts: { ...counts, failed: 0 } };
  const previous = { ...current, id: 'before', match: 'changed' as const };
  const command = { ...current, id: 'cmd', kind: 'command' as const, status: 'passed' as const, counts: { ...counts, failed: 0 } };
  const rows = [current, waiting, previous, command];
  const scope = runsInScope(rows, false);
  assert.deepEqual(scope.runs, [current, waiting, command]);
  assert.equal(scope.failed, 1);
  assert.equal(scope.pending, 1);
  assert.equal(scope.matching, true);
  assert.equal(scope.uniformMatch, 'current');
  assert.equal(runsInScope(rows, true).uniformMatch, null);
  assert.equal(runsInScope([previous], false).uniformMatch, 'changed');
  assert.equal(runTone(command), 'exit');
  assert.equal(runTone({ ...waiting, counts }), 'bad');
  assert.equal(runTone({ ...waiting, status: 'cancelled' }), 'pending');
  assert.equal(runTone({ ...waiting, status: 'skipped' }), 'skipped');
  assert.equal(runsInScope(rows, true).failed, 2);
  assert.equal(runsInScope([previous], false).matching, false);
  assert.deepEqual(runsInScope([previous], false).runs, [previous]);
  assert.equal(durationMs(waiting), null);
  assert.equal(durationLabel(durationMs(current)), '0.0 s');
  assert.equal(durationLabel(null), '–');
  assert.equal(durationLabel(89), '<0.1 s');
  assert.equal(durationLabel(140510), '140.5 s');
  assert.equal(durationLabel(3_600_000), '1.0 h');
  assert.equal(numberLabel(1234567), '1,234,567');
});

test('a change links only to a finished run of the reviewed snapshot, independent of the selected history filter', () => {
  const data = records('a'.repeat(40));
  const version = { ...data.run.version, repositories: [...data.run.version.repositories,
    { path: 'second', head: 'b'.repeat(40), dirty: false }] };
  const run = recentTests.parse({ ...base, runs: [{ ...data.run, version }] }).runs[0];
  const row = { ...run, match: 'changed' as const };
  const review = { ...testReview.parse({ ...data.review, version }), match: 'changed' as const, newer: true, differentBase: false };
  const reversed = { ...row, version: { ...version, repositories: [...version.repositories].reverse() } };
  assert.equal(reviewedRuns(review, [reversed]).get(row.id), reversed);
  assert.equal(reviewedRuns(review, []).size, 0);
  assert.equal(reviewedRuns({ ...review, version: { ...version, incomplete: true } }, [row]).size, 0);
  for (const patch of [
    { finishedAt: null }, { finishedAt: '2026-04-03T03:05:07Z' }, { kind: 'command' as const },
    { version: { ...version, id: 'different' } }, { version: { ...version, incomplete: true } },
    { version: { ...version, repositories: version.repositories.slice(1) } },
    ...[{ dirty: true }, { path: 'other' }, { head: 'c'.repeat(40) }].map(change => ({
      version: { ...version, repositories: [version.repositories[0], { ...version.repositories[1], ...change }] },
    })),
  ]) assert.equal(reviewedRuns(review, [{ ...row, ...patch }]).size, 0, JSON.stringify(patch));
});

test('mixed activity describes the selected run kinds without adding command exits to test counts', () => {
  const row = recentTests.parse({ ...base, runs: [records('a'.repeat(40)).run] }).runs[0];
  const current = { ...row, match: 'current' as const };
  const check = { ...current, id: 'check', kind: 'checks' as const };
  const command = { ...current, id: 'ping', kind: 'command' as const, match: 'changed' as const };
  const rows = [current, { ...current, id: 'another' }, check, command];
  assert.equal(runMix([], true), '');
  assert.equal(runMix([current], false), '');
  assert.equal(runMix(runsInScope(rows, false).runs, true), '2 测试 · 1 检查');
  assert.equal(runMix(runsInScope(rows, true).runs, false), '2 test runs · 1 check · 1 command');
});

test('failure examples link to the latest report for each path, preserving full text and distinct directories', () => {
  const row = recentTests.parse({ ...base, runs: [records('a'.repeat(40)).run] }).runs[0];
  const first = { ...row, match: 'current' as const, examples: ['unit::a/a.py::case · error', 'b/a.py::second'] };
  const older = { ...first, id: 'older', examples: ['a/a.py::older', 'opaque case', 'not shown'] };
  const samples = failureSamples([first, older]);
  assert.deepEqual(samples.map(item => item.name), ['a.py', 'a.py', 'opaque case']);
  assert.equal(samples[0].row, first);
  assert.equal(samples[0].example, first.examples[0]);
  assert.equal(samples[2].row, older);
});

test('compact values keep counts legible without rounding up and shorten only path-like task labels', () => {
  assert.equal(cellNumber(3565, 6), '3,565');
  assert.equal(cellNumber(3565, 4), '3565');
  assert.equal(cellNumber(999999, 5), '999K');
  assert.equal(cellNumber(985321234, 6), '985.3M');
  assert.equal(cellNumber(1_000_000_000, 4), '1B');
  assert.equal(runTitle('unit / math'), 'unit / math');
  assert.equal(runTitle('Suite · validation / abcdef / test_columns.ts'), 'test_columns.ts');
  assert.equal(runTitle('Long name with no separator in it'), 'Long name with no separator in it');
});

test('long evidence labels preserve complete case identities and leave opaque names unchanged', () => {
  const long = 'collection::tests/subfolder/test_validator.ext::test_validation_regression · AssertionError';
  const { prefix, body } = evidenceParts(long);
  assert.equal(prefix, 'collection::tests/subfolder/test_validator.ext::');
  assert.equal(prefix + body, long);
  assert.deepEqual(evidenceParts('unit::small'), { prefix: '', body: 'unit::small' });
  const opaque = 'A long label that does not have any provider-specific qualifiers';
  assert.deepEqual(evidenceParts(opaque), { prefix: '', body: opaque });
});

import { selectedSource } from '../client/test-observation.ts';

test('local fallback preserves repository isolation, output priority and selection after refresh', async () => {
  const f = fixture();
  try {
    const folder = join(f.repo, '.local/workbench/tests');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'recent.json'), JSON.stringify({ ...base, runs: [f.run] }));
    writeFileSync(join(folder, 'review.json'), JSON.stringify({ ...f.review, unit: 'packages' }));
    const query = (options = {}) => observeWorkspaceTests(f.workspace, { ...f.params, ...options });
    assert.equal((await query({ discover: true })).discovered, true);
    const [local] = (await query()).sources;
    assert.equal(local.review?.unit, 'packages');
    assert.equal((await query({ compact: true })).sources[0].runs[0].id, f.run.id);
    writeFileSync(f.recent, JSON.stringify({ ...base, provider: 'Other', runs: [] }));
    const [primary] = (await query()).sources;
    assert.equal(primary.provider, 'Other');
    assert.equal(primary.review, null);
    const other = { ...primary, repository: 'second' };
    assert.equal(selectedSource([other, local]), local);
    assert.equal(selectedSource([other, local], other.repository), other);
    assert.equal(selectedSource([local], other.repository), local);
    assert.equal(selectedSource([]), undefined);
    rmSync(f.recent);
    writeFileSync(f.snapshot, JSON.stringify(f.review));
    assert.equal((await query({ compact: true })).sources.flatMap(s => s.runs).length, 0);
    rmSync(f.snapshot);
    renameSync(join(f.repo, '.local'), join(f.root, 'linked'));
    symlinkSync(join(f.root, 'linked'), join(f.repo, '.local'));
    assert.equal((await query({ discover: true })).discovered, false);
  } finally { f.remove(); }
});

test('target labels are optional, safe, and cannot alter outcomes or the raw task name', () => {
  const { run, review } = records('a'.repeat(40));
  const target = { title: 'storage/history', detail: '8 cases' };
  const parse = (value: unknown) => recentTests.parse({ ...base, runs: [{ ...run, target: value }] }).runs[0];
  const labelled = parse({ ...target, command: 'private' });
  assert.deepEqual(labelled.target, target);
  assert.equal(targetTitle(labelled), target.title);
  for (const invalid of [undefined, {}, {title:'/opt/private'}, {title:'../other'}, {title:'ok', detail:'\ninvalid'},
      {title:'e'.repeat(181)}, {title:'ok', detail:'x'.repeat(161)}]) {
    const row = parse(invalid);
    assert.equal(row.target,undefined);
    assert.equal(targetTitle(row),run.name);
    assert.equal(row.status,'failed');
  }
  const source = { provider: base.provider, repository: 'app', invalid: [], runs: [{...labelled, match:'changed' as const}],
    review: { ...testReview.parse({...review, runId:run.id}), match:'changed' as const, newer:true, differentBase:false } };
  assert.deepEqual(reviewTarget(source),target);
  const version = { ...review.version, incomplete: true };
  assert.deepEqual(reviewTarget({ ...source, review: { ...source.review, version },
    runs: [{ ...source.runs[0], version }] }), target);
  for (const diff of [{runId:'missing'},{executions:2},{asOf:'2026-04-04T01:00:00Z'},
      {version:{...review.version,id:'other'}}, {counts:{...counts,failed:0}},
      {version:{...review.version,repositories:[{path:'app',head:'b'.repeat(40),dirty:false}]}}]) {
    assert.equal(reviewTarget({...source,review:{...source.review,...diff}}),undefined);
  }
});

test('group headings follow chronological boundaries and filtering keeps unfinished activity distinct', () => {
  const run = recentTests.parse({...base,runs:[records('b'.repeat(40)).run]}).runs[0];
  const failure = { ...run, match:'changed' as const };
  const pending = { ...failure, id:'w', match:'dirty' as const, status:'running' as const,
    counts:{...counts,failed:0},finishedAt:null,exitCode:null };
  const passed = { ...pending, id:'ok', match:'changed' as const, status:'passed' as const, finishedAt:at, exitCode:0 };
  const rows=[pending,failure,passed];
  assert.deepEqual(filteredActivity(rows,'all'),rows);
  assert.deepEqual(filteredActivity(rows,'failures'),[failure]);
  assert.deepEqual(filteredActivity(rows,'pending'),[pending]);
  assert.deepEqual(filteredActivity([{ ...pending, counts }],'failures'),[{...pending,counts}]);
  assert.equal(versionGroup(failure,undefined,true),'历史提交');
  assert.equal(versionGroup(failure,pending,false),'Older commits');
  assert.equal(versionGroup(passed,failure,true),'');
  assert.equal(versionGroup(pending,passed,true),'版本未核实');
  assert.equal(versionGroup({...pending,match:'unknown'},pending,true),'');
});
