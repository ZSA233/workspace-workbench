import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Service } from '../server/backend/service.ts';
import { WorkspaceIntegration } from '../server/backend/workspace-integration.ts';
import { loadConfig } from '../server/backend/config.ts';
import { workspaceInstanceKey } from '../shared/workspace-lineage.ts';
import { integrationExperimentEnabled } from '../server/integration-experiment.mjs';
import type { IntegrationRecord } from '../shared/workspace-integration.ts';

const git = (path: string, ...args: string[]) => execFileSync('git', ['-C', path, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const commit = (path: string, file: string, text = file + '\n') => { writeFileSync(join(path, file), text); git(path, 'add', file); git(path, 'commit', '-qm', file); return git(path, 'rev-parse', 'HEAD'); };
const actor = { agentId: 'current-agent', hostWorkspaceId: 'current-session', name: 'Current' };
async function fixture(run: (f: any) => Promise<void>, count = 1) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wb-integration-'))), repos = [];
  for (let i = 0; i < count; i++) {
    const path = join(root, 'repo-' + i); mkdirSync(path); git(path, 'init', '-qb', 'main'); git(path, 'config', 'user.name', 'Fixture'); git(path, 'config', 'user.email', 'fixture@example.invalid');
    const head = commit(path, 'shared.txt', 'base\n'); git(path, 'update-ref', 'refs/remotes/origin/main', head); repos.push({ id: 'repo-' + i, path: 'repo-' + i });
  }
  const configPath = join(root, 'project.json'); writeFileSync(configPath, JSON.stringify({ schemaVersion: 1, project: { id: 'fixture' }, sourceRoot: root, stateRoot: join(root, 'state'), workspaceRoot: join(root, 'workspaces'), socketPath: join(root, 's.sock'), repositories: repos, discovery: { mode: 'manual' }, management: { enabled: true } }));
  let service = new Service(loadConfig(configPath)), enabled = true;
  const configure = () => { service.integrations = new WorkspaceIntegration(service.workspaces, () => enabled); }; configure();
  const request = (p: any, who = actor) => service.handle('integration.request', { request: p, actor: who, sessions: {} });
  const wait = async (id: string) => { for (let i = 0; i < 1000; i++) { const r = await request({ action: 'status', operationId: id }); if (!r.running) return r as IntegrationRecord; await delay(15); } throw Error('integration timeout'); };
  try {
    const a = await service.handle('workspace.create', { name: 'target-a', purpose: 'development' }), b = await service.handle('workspace.create', { name: 'source-b', purpose: 'development' });
    const start = (extra = {}) => request({ action: 'start', requestId: 'merge-1', workspaceId: a.id, instanceKey: workspaceInstanceKey(a as any), sources: [{ id: b.id, instanceKey: workspaceInstanceKey(b as any) }], ...extra });
    await run({ root, get service() { return service; }, a, b, request, wait, start, setEnabled: (v: boolean) => { enabled = v; }, restart: async () => { await service.close(); service = new Service(loadConfig(configPath)); configure(); } });
  } finally { await service.close(); rmSync(root, { recursive: true, force: true }); }
}

test('experiment requires exact opt-in; disabled requests create no journal and legacy creation remains usable', () => fixture(async ({ service, start, root, setEnabled }) => {
  assert.equal(integrationExperimentEnabled({}), false); for (const value of ['true', '0', 'yes', '']) assert.equal(integrationExperimentEnabled({ WORKBENCH_EXPERIMENTAL_INTEGRATION: value }), false);
  assert.equal(integrationExperimentEnabled({ WORKBENCH_EXPERIMENTAL_INTEGRATION: '1' }), true);
  setEnabled(false); await assert.rejects(start(), /实验合并未开启/); assert.equal(existsSync(join(root, 'state', 'experimental-integrations')), false);
  assert.equal((await service.handle('workspace.create', { name: 'legacy-after-disabled' })).state, 'active');
}));

test('ordinary merge stages all sources, applies one repository per call and never edits Workspace metadata', () => fixture(async ({ service, a, b, start, request, wait }) => {
  for (const repo of b.repositories) commit(repo.worktreePath, '来源 空格.txt');
  for (const repo of a.repositories) commit(repo.worktreePath, 'target.txt');
  const record = service.workspaces.records.recordPath(a.id), before = readFileSync(record, 'utf8'), sourceBefore = readFileSync(service.workspaces.records.recordPath(b.id), 'utf8');
  const pending = await start(), ready = await wait(pending.operationId); assert.equal(ready.state, 'ready', ready.error);
  for (const repo of a.repositories) assert.equal(existsSync(join(repo.worktreePath, '来源 空格.txt')), false);
  const one = await request({ action: 'apply', operationId: ready.operationId }); assert.equal(one.state, 'applying'); assert.equal(one.repositories.filter((u: any) => u.state === 'applied').length, 1);
  const two = await request({ action: 'apply', operationId: ready.operationId }); assert.equal(two.state, 'completed');
  for (const repo of a.repositories) assert.ok(existsSync(join(repo.worktreePath, '来源 空格.txt')));
  assert.equal(readFileSync(record, 'utf8'), before); assert.equal(readFileSync(service.workspaces.records.recordPath(b.id), 'utf8'), sourceBefore);
  assert.equal((await start()).operationId, ready.operationId);
  await assert.rejects(start({ registerOnly: true }), /另一组合并输入/);
  assert.equal((await request({ action: 'cleanup', operationId: ready.operationId })).repositories.every((u: any) => u.cleaned), true);
}, 2));

test('conflict stays in staging, survives restart, accepts revision-checked resolution and continues', () => fixture(async ({ a, b, start, request, wait, restart }) => {
  commit(a.repositories[0].worktreePath, 'shared.txt', 'A\n'); commit(b.repositories[0].worktreePath, 'shared.txt', 'B\n');
  const original = git(a.repositories[0].worktreePath, 'rev-parse', 'HEAD'), pending = await start(), conflict = await wait(pending.operationId);
  assert.equal(conflict.state, 'conflict', conflict.error); assert.deepEqual(conflict.repositories[0].conflicts, ['shared.txt']);
  assert.equal(git(a.repositories[0].worktreePath, 'status', '--porcelain'), ''); assert.equal(git(a.repositories[0].worktreePath, 'rev-parse', 'HEAD'), original);
  await restart(); const file = { operationId: conflict.operationId, repositoryId: 'repo-0', path: 'shared.txt' };
  const loaded = await request({ ...file, action: 'read-file' }); assert.match(loaded.content, /<<<<<<<.*\n/s);
  await assert.rejects(request({ ...file, action: 'write-file', revision: 'stale', content: 'A and B\n' }), /已更新/);
  await request({ ...file, action: 'write-file', revision: loaded.revision, content: loaded.content });
  await request({ action: 'continue', operationId: conflict.operationId }); const unresolved = await wait(conflict.operationId);
  assert.equal(unresolved.state, 'interrupted'); assert.match(unresolved.error!, /冲突标记/); assert.equal(git(a.repositories[0].worktreePath, 'rev-parse', 'HEAD'), original);
  const reopened = await request({ ...file, action: 'read-file' });
  await request({ ...file, action: 'write-file', revision: reopened.revision, content: 'A and B\n' });
  await request({ action: 'continue', operationId: conflict.operationId }); const ready = await wait(conflict.operationId); assert.equal(ready.state, 'ready', ready.error);
  const complete = await request({ action: 'apply', operationId: conflict.operationId }); assert.equal(complete.state, 'completed', complete.error);
  assert.equal(readFileSync(join(a.repositories[0].worktreePath, 'shared.txt'), 'utf8'), 'A and B\n');
}));

test('cancel preserves conflict edits; cleanup refuses dirty and symlinked staging, including after disabling', () => fixture(async ({ a, b, start, request, wait, setEnabled }) => {
  commit(a.repositories[0].worktreePath, 'shared.txt', 'A\n'); commit(b.repositories[0].worktreePath, 'shared.txt', 'B\n');
  const r = await wait((await start()).operationId); setEnabled(false);
  await assert.rejects(request({ action: 'continue', operationId: r.operationId }), /未开启/);
  assert.equal((await request({ action: 'cancel', operationId: r.operationId })).state, 'cancelled');
  await assert.rejects(request({ action: 'cleanup', operationId: r.operationId }), /存在改动/);
  assert.ok(readFileSync(join(r.repositories[0].stagePath, 'shared.txt'), 'utf8').includes('<<<<<<<'));
  const conflictPath = join(r.repositories[0].stagePath, 'shared.txt'); rmSync(conflictPath); symlinkSync(join(a.repositories[0].worktreePath, 'shared.txt'), conflictPath);
  await assert.rejects(request({ action: 'read-file', operationId: r.operationId, repositoryId: 'repo-0', path: 'shared.txt' }), /符号链接/);
  assert.equal(readFileSync(join(a.repositories[0].worktreePath, 'shared.txt'), 'utf8'), 'A\n');
}));

test('source advances do not expand frozen merge; changed target blocks publication without overwriting it', () => fixture(async ({ a, b, start, request, wait }) => {
  commit(b.repositories[0].worktreePath, 'included.txt'); const pending = await start(); commit(b.repositories[0].worktreePath, 'later.txt');
  const r = await wait(pending.operationId); assert.equal(r.state, 'ready', r.error); assert.equal(existsSync(join(r.repositories[0].stagePath, 'later.txt')), false);
  const advanced = commit(a.repositories[0].worktreePath, 'advanced.txt'); const blocked = await request({ action: 'apply', operationId: r.operationId });
  assert.equal(blocked.state, 'interrupted'); assert.match(blocked.error, /目标已有新提交/); assert.equal(git(a.repositories[0].worktreePath, 'rev-parse', 'HEAD'), advanced); assert.equal(existsSync(join(a.repositories[0].worktreePath, 'included.txt')), false);
}));

test('partial publication survives failure/restart and retries reconcile an uncertain already-applied result', () => fixture(async ({ a, b, start, request, wait, restart, service }) => {
  for (const repo of b.repositories) commit(repo.worktreePath, 'included.txt');
  const r = await wait((await start()).operationId); const partial = await request({ action: 'apply', operationId: r.operationId }); assert.equal(partial.state, 'applying');
  writeFileSync(join(a.repositories[1].worktreePath, 'uncommitted.txt'), 'keep');
  const failed = await request({ action: 'apply', operationId: r.operationId }); assert.equal(failed.state, 'interrupted'); assert.equal(failed.repositories[0].state, 'applied'); assert.equal(existsSync(join(a.repositories[1].worktreePath, 'uncommitted.txt')), true);
  rmSync(join(a.repositories[1].worktreePath, 'uncommitted.txt')); await restart();
  const done = await request({ action: 'apply', operationId: r.operationId }); assert.equal(done.state, 'completed', done.error);
  // Model a lost response after Git succeeded but before the receipt was persisted.
  const disk = service.integrations!.storage.get(r.operationId); disk.repositories[1].state = 'applying'; disk.state = 'interrupted'; await service.integrations!.storage.save(disk);
  const reconciled = await request({ action: 'apply', operationId: r.operationId }); assert.equal(reconciled.state, 'completed');
}, 2));

test('register-only verifies ancestry and cross-session access or stale Workspace identity is rejected', () => fixture(async ({ a, b, start, request, wait, service }) => {
  commit(b.repositories[0].worktreePath, 'included.txt'); await assert.rejects(start({ registerOnly: true }), /尚不能证明/);
  git(a.repositories[0].worktreePath, 'merge', '--no-ff', '-qm', 'manual integration', b.repositories[0].branch);
  const r = await wait((await start({ registerOnly: true })).operationId); assert.equal(r.state, 'completed', r.error); assert.equal(existsSync(r.repositories[0].stagePath), false);
  await assert.rejects(request({ action: 'status', operationId: r.operationId }, { ...actor, hostWorkspaceId: 'another-session' }), /不属于当前会话/);
  await assert.rejects(start({ requestId: 'new', instanceKey: 'reused-workspace' }), /实例已变化/);
  const old = service.workspaces.get(a.id); old.instanceId = 'replacement'; service.workspaces.records.save(old, false);
  assert.equal((await request({ action: 'status', operationId: r.operationId })).state, 'completed', 'historical receipts survive removal/replacement');
}));

test('dirty target never creates a task, and a replaced target cannot receive a prepared merge', () => fixture(async ({ a, b, start, request, wait, service, root }) => {
  const path = a.repositories[0].worktreePath; writeFileSync(join(path, 'keep.txt'), 'user work');
  await assert.rejects(start(), /存在改动/); assert.equal(existsSync(join(root, 'state', 'experimental-integrations')), false);
  assert.equal(readFileSync(join(path, 'keep.txt'), 'utf8'), 'user work'); rmSync(join(path, 'keep.txt'));
  commit(b.repositories[0].worktreePath, 'source.txt'); const r = await wait((await start()).operationId);
  const target = service.workspaces.get(a.id); target.instanceId = 'replacement'; service.workspaces.records.save(target, false);
  const result = await request({ action: 'apply', operationId: r.operationId }); assert.equal(result.state, 'interrupted'); assert.match(result.error, /实例已变化/); assert.equal(existsSync(join(path, 'source.txt')), false);
}));

test('multiple source Workspaces form one frozen merge; editing a ready staging HEAD requires another verification', () => fixture(async ({ a, b, service, start, request, wait }) => {
  const c = await service.handle('workspace.create', { name: 'source-c', purpose: 'development' });
  commit(b.repositories[0].worktreePath, 'source-b.txt'); commit(c.repositories[0].worktreePath, 'source-c.txt');
  const r = await wait((await start({ sources: [b, c].map(w => ({ id: w.id, instanceKey: workspaceInstanceKey(w as any) })) })).operationId); assert.equal(r.state, 'ready', r.error);
  const unit = r.repositories[0]; commit(unit.stagePath, 'follow-up-fix.txt');
  const stale = await request({ action: 'apply', operationId: r.operationId }); assert.equal(stale.state, 'interrupted'); assert.match(stale.error, /临时目录有新的提交/);
  await request({ action: 'continue', operationId: r.operationId }); const verified = await wait(r.operationId); assert.equal(verified.state, 'ready', verified.error);
  const done = await request({ action: 'apply', operationId: r.operationId }); assert.equal(done.state, 'completed', done.error);
  for (const file of ['source-b.txt', 'source-c.txt', 'follow-up-fix.txt']) assert.ok(existsSync(join(a.repositories[0].worktreePath, file)));
}));
