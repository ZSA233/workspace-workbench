import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { loadConfig } from '../server/backend/config.ts';
import { Git } from '../server/backend/git.ts';
import { Service } from '../server/backend/service.ts';
import { checkoutStatus } from '../server/backend/workspace-status.ts';
import { WORKSPACE_STATUS_BATCH, type WorkspaceStatusTarget } from '../shared/workspace-status.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
async function fixture(t: TestContext, withSibling = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wb-picker-status-')));
  const folder = join(root, 'one');
  mkdirSync(folder);
  git(folder, 'init', '-q', '-b', 'main');
  git(folder, 'config', 'user.name', 'Fixture');
  git(folder, 'config', 'user.email', 'fixture@example.invalid');
  writeFileSync(join(folder, 'file'), 'first');
  git(folder, 'add', 'file');
  git(folder, 'commit', '-qm', 'initial');
  git(folder, 'branch', 'tracked');
  git(folder, 'branch', '--set-upstream-to=tracked');
  const repositories = [{ id: 'one', path: 'one' }];
  if (withSibling) {
    git(root, 'clone', '-q', folder, 'two');
    repositories.push({ id: 'two', path: 'two' });
  }
  const config = join(root, 'project.json');
  writeFileSync(
    config,
    JSON.stringify({
      schemaVersion: 1,
      project: { id: 'filter' },
      sourceRoot: root,
      stateRoot: join(root, 'state'),
      workspaceRoot: join(root, 'workspaces'),
      repositories,
      discovery: { mode: 'manual' },
      management: { enabled: true },
    }),
  );
  const service = new Service(loadConfig(config));
  t.after(async () => {
    await service.close();
    rmSync(root, { recursive: true, force: true });
  });
  const created = await service.handle('workspace.create', { name: 'feature', repositories: ['one'] });
  const scopes = async () =>
    (await service.handle('workspace.list', {})).workspaces.map((w: any) => ({
      workspaceId: w.id,
      activityScope: w.activityScope,
    }));
  const targets: WorkspaceStatusTarget[] = await scopes();
  const target = (id: string) => targets.find((item) => item.workspaceId === id)!;
  const read = async (...rows: WorkspaceStatusTarget[]) =>
    (await service.handle('workspace.git-status', { targets: rows })).items;
  return { service, read, target, folder, branch: join(created.treePath, 'one') };
}

test('one bounded local status per requested checkout, with no dirty paths or inherited clean results', async (t) => {
  const f = await fixture(t);
  const calls = t.mock.method(Git.prototype, 'run');
  const [clean] = await f.read(f.target('main'));
  assert.deepEqual(clean, {
    ...f.target('main'),
    dirty: false,
    unpushed: false,
    upstreamUnavailable: false,
    incomplete: false,
  });
  assert.deepEqual(
    calls.mock.calls.map((c) => c.arguments[0][0]),
    ['rev-parse', 'status'],
  );
  assert.ok(calls.mock.calls.every((c) => (c.this as Git).path === f.folder));
  writeFileSync(join(f.folder, 'file'), 'next');
  git(f.folder, 'commit', '-qam', 'second');
  writeFileSync(join(f.branch, 'sensitive-fixture-name'), 'test');
  const [ahead, local] = await f.read(f.target('main'), f.target('feature'));
  assert.deepEqual(ahead, {
    ...f.target('main'),
    dirty: false,
    unpushed: true,
    upstreamUnavailable: false,
    incomplete: false,
  });
  assert.deepEqual(local, {
    ...f.target('feature'),
    dirty: true,
    unpushed: null,
    upstreamUnavailable: true,
    incomplete: false,
  });
  assert.equal(JSON.stringify([ahead, local]).includes('sensitive-fixture-name'), false);
  assert.equal(calls.mock.calls.length, 6);
  assert.equal(f.service.observation.scheduler.health().watchedDirectories, 0);
});

test('invalid, stale, retired and cancelled scopes are never scanned', async (t) => {
  const f = await fixture(t);
  const main = f.target('main');
  const saved = f.target('feature');
  await f.service.handle('workspace.remove', { workspaceId: 'feature' });
  const calls = t.mock.method(Git.prototype, 'run');
  for (const targets of [
    [],
    [main, main],
    [{ workspaceId: 'main' }],
    Array.from({ length: WORKSPACE_STATUS_BATCH + 1 }, (_, i) => ({ ...main, workspaceId: 'w' + i })),
  ]) {
    await assert.rejects(f.read(...(targets as WorkspaceStatusTarget[])), { code: 'workspace_status_targets_invalid' });
  }
  const [stale, retired] = await f.read({ ...main, activityScope: 'prior' }, saved);
  assert.equal(stale.incomplete, true);
  assert.equal(retired.incomplete, true);
  const stop = new AbortController();
  stop.abort();
  await assert.rejects(f.service.handle('workspace.git-status', { targets: [main] }, stop.signal), {
    code: 'observer_cancelled',
  });
  assert.equal(calls.mock.callCount(), 0);
});

test('status headers keep detached, missing upstream and truncated output distinct from verified results', () => {
  const prefix = '# branch.oid abc\0# branch.head main\0';
  assert.deepEqual(checkoutStatus(prefix + '# branch.upstream origin/main\0'), { dirty: false, unpushed: null });
  assert.deepEqual(checkoutStatus('# branch.head (detached)\0? # branch.ab +3 -0\0'), { dirty: true, unpushed: null });
  assert.deepEqual(checkoutStatus(prefix + '# branch.ab +3 -1\0u UU example\0'), { dirty: true, unpushed: true });
  assert.deepEqual(checkoutStatus(prefix + '# branch.ab +0 -1\0? first\0? long', true), { dirty: true, unpushed: false });
  assert.equal(checkoutStatus(prefix, true), null);
  assert.equal(checkoutStatus(''), null);
  assert.equal(checkoutStatus(prefix + 'fatal'), null);
});

test('a failed sibling cannot erase a positive signal or prove the rest clean', async (t) => {
  const f = await fixture(t, true);
  const run = Git.prototype.run;
  t.mock.method(Git.prototype, 'run', async function (this: Git, ...args: Parameters<Git['run']>) {
    if (this.path.endsWith('/two') && args[0][0] === 'status') throw Error('status temporarily unavailable');
    return run.apply(this, args);
  });
  writeFileSync(join(f.folder, 'file'), 'dirty');
  const [changed] = await f.read(f.target('main'));
  assert.equal(changed.dirty, true);
  assert.equal(changed.unpushed, null);
  assert.equal(changed.incomplete, true);
  git(f.folder, 'commit', '-qam', 'ahead');
  const [ahead] = await f.read(f.target('main'));
  assert.equal(ahead.dirty, null);
  assert.equal(ahead.unpushed, true);
  assert.equal(ahead.incomplete, true);
});

test('a scope invalidated during status publication cannot be reported clean', async (t) => {
  const f = await fixture(t);
  const run = Git.prototype.run;
  t.mock.method(Git.prototype, 'run', async function (this: Git, ...args: Parameters<Git['run']>) {
    const result = await run.apply(this, args);
    if (args[0][0] === 'status') f.service.observation.cache.invalidateWorkspace('main');
    return result;
  });
  const [r] = await f.read(f.target('main'));
  assert.equal(r.incomplete, true);
  assert.equal(r.dirty, null);
  assert.equal(r.unpushed, null);
});
