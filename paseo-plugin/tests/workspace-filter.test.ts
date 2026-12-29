import { copy, getWorkbenchCopy } from '../shared/copy.ts';
import { QueryClient } from '@tanstack/react-query';
import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesWorkspaceFilter, type DetailResult, type RepositorySummary, type WorkspaceSummary } from '../client/model.ts';
import {
  applyStatusCheck,
  cachedWorkspaceSignals,
  workspaceCheckScope,
  filterPending,
  workspaceCategories,
  workspaceSignals,
  workspaceWithSignals,
} from '../client/workspace-filter.ts';

const row: WorkspaceSummary = {
  id: 'A',
  instanceKey: 'A:2',
  state: 'active',
  repositoryCount: 2,
  description: '',
  dirty: null,
  dirtyRepositoryCount: null,
  unpushed: null,
  blockerCount: 0,
  claim: null,
  activityScope: 'scope',
};
const detail = (...repositories: Partial<RepositorySummary>[]): DetailResult => ({
  workspace: { ...row, attentionReasons: ['dirty', 'unpushed'] },
  repositories: repositories as RepositorySummary[],
});

test('the picker and header use the same confirmed signals, including partially observed workspaces', () => {
  const known = workspaceWithSignals(row, detail({ dirty: true, unpushed: false }, { observationPending: true }));
  assert.equal(known.dirtyRepositoryCount, 1);
  assert.equal(known.dirty, true);
  assert.equal(known.unpushed, null);
  assert.equal(matchesWorkspaceFilter(known, 'dirty'), true);
  assert.equal(matchesWorkspaceFilter(known, 'attention'), true);
  assert.equal(filterPending(known, 'attention'), false);
  assert.equal(filterPending(known, 'unpushed'), true);
  const ahead = workspaceWithSignals(row, detail({ dirty: false, unpushed: true }, { observationStale: true }));
  assert.equal(ahead.dirty, null);
  assert.equal(ahead.dirtyRepositoryCount, null);
  assert.equal(ahead.unpushed, true);
  assert.equal(filterPending(ahead, 'dirty'), true);
  assert.equal(filterPending(ahead, 'all'), false);
  const clean = workspaceWithSignals(row, detail({ dirty: false, unpushed: false }, { dirty: false, unpushed: false }));
  assert.equal(clean.dirty, false);
  assert.equal(filterPending(clean, 'dirty'), false);
  assert.equal(matchesWorkspaceFilter(clean, 'attention'), false);
  assert.equal(row.dirty, null);
});

test('the roster owns identity, scope, lifecycle, ordering and non-Git warnings', () => {
  const data = detail({ dirty: true }, { dirty: true });
  for (const change of [
    { instanceKey: 'A:3' },
    { state: 'removed' },
    { state: 'deletion_pending' },
    { activityScope: 'other' },
    { id: 'B' },
    { repositoryCount: 3 },
  ]) {
    const updated = { ...row, ...change };
    assert.strictEqual(workspaceWithSignals(updated, data), updated);
  }
  assert.strictEqual(workspaceWithSignals(row, { ...data, observationStale: true }), row);
  const clean = detail({ dirty: false, unpushed: false }, { dirty: false, unpushed: false });
  const newer = { ...row, latestCommitAt: '2026-12-21', attentionReasons: ['review'] };
  const visible = workspaceWithSignals(newer, clean);
  assert.equal(matchesWorkspaceFilter(visible, 'attention'), true);
  assert.equal(visible.latestCommitAt, newer.latestCommitAt);
});

test('opening a picker reads only successful, current project entries and never fetches missing data', async () => {
  const client = new QueryClient();
  const key = ['workspace-workbench', 'p', 'workspace-detail', 'A'];
  try {
    client.setQueryData(key, { ok: true, result: detail({ dirty: true }, { dirty: false }) });
    const next = { ...row, id: 'B' };
    const list = cachedWorkspaceSignals(client, 'p', [row, next]);
    assert.equal(list[0].dirty, true);
    assert.strictEqual(list[1], next);
    assert.strictEqual(cachedWorkspaceSignals(client, 'other', [row])[0], row);
    await client.invalidateQueries({ queryKey: key, refetchType: 'none' });
    assert.strictEqual(cachedWorkspaceSignals(client, 'p', [row])[0], row);
    client.setQueryData(key, { ok: false });
    assert.strictEqual(cachedWorkspaceSignals(client, 'p', [row])[0], row);
    assert.equal(client.getQueryCache().getAll().length, 1);
    assert.equal(client.isFetching(), 0);
  } finally {
    client.clear();
  }
});

test('filter counts, unknown totals and results share one creator scope without dropping history', () => {
  const creator = { agentId: 'session-a', recordedAt: '2026-12-16T04:00:00Z' };
  const changed = { ...row, creator, dirty: true };
  const pending = { ...row, creator, id: 'B' };
  const other = { ...row, id: 'C', dirty: true };
  const old = { ...row, id: 'D', state: 'removed', creator };
  const list = workspaceCategories([changed, pending, other], [old], 'dirty', creator.agentId);
  assert.deepEqual(list.counts, { all: 2, history: 1, attention: 1, dirty: 1, unpushed: 0 });
  assert.deepEqual(list.pending, { all: 0, history: 0, attention: 1, dirty: 1, unpushed: 2 });
  assert.deepEqual(list.visible, [changed]);
  assert.equal(list.total, 2);
  assert.deepEqual(workspaceCategories([changed], [old], 'history', creator.agentId).visible, [old]);
  assert.equal(workspaceCategories([changed, pending, other], [old], 'attention', null).counts.attention, 2);
});

test('the first visible label explains the active filter even for the main workspace', () => {
  const main: WorkspaceSummary = { ...row, id: 'main', kind: 'live', managed: false, dirty: true, unpushed: true };
  assert.deepEqual(workspaceSignals(main, copy), ['有变更', '未推送']);
  assert.deepEqual(workspaceSignals(main, copy, 'unpushed'), ['未推送', '有变更']);
  assert.deepEqual(workspaceSignals(main, getWorkbenchCopy('en-US'), 'dirty'), ['dirty', 'unpushed']);
  assert.deepEqual(workspaceSignals(row, copy), []);
  assert.deepEqual(workspaceSignals({ ...row, attentionReasons: ['review'] }, copy), ['需关注']);
  const pending = { ...main, state: 'deletion_pending' };
  assert.equal(workspaceSignals(pending, copy, 'unpushed')[0], copy.workspaceStateDeletionPending);
  assert.equal(workspaceSignals({ ...main, state: 'removed' }, copy, 'history')[0], copy.workspaceStateRemoved);
});

test('current checkout follows fresh leaves and only exact registrations can hide a ref', () => {
  const single = { ...row, repositoryCount: 1, workspaceBranchLabel: 'obs/demo' };
  const repo = { branch: 'obs/demo/api', registeredBranch: 'obs/demo/api' };
  const registered = workspaceWithSignals(single, detail(repo));
  assert.equal(registered.currentRef, repo.branch);
  assert.equal(registered.currentRefRegistered, true);
  const changed = workspaceWithSignals(single, detail({ ...repo, branch: 'obs/demo/hotfix' }));
  assert.equal(changed.currentRef, 'obs/demo/hotfix');
  assert.equal(changed.currentRefRegistered, false);
  const stale = workspaceWithSignals(single, detail({ ...repo, observationStale: true }));
  assert.equal(stale.currentRef, null);
  assert.equal(stale.currentRefRegistered, false);
  assert.equal(workspaceWithSignals(row, detail(repo, { ...repo, branch: 'obs/demo/web' })).currentRef, null);
});

test('a picker check never overrides a newer detail, another project scope or a retired row', () => {
  const checked = {
    workspaceId: row.id,
    activityScope: 'scope',
    dirty: true,
    unpushed: true,
    upstreamUnavailable: false,
    incomplete: false,
    startedAt: 1234,
  };
  const older = { ...row, detailUpdatedAt: 1000 };
  assert.equal(applyStatusCheck(older, checked).unpushed, true);
  assert.equal(applyStatusCheck(older, checked).dirtyRepositoryCount, null);
  for (const item of [
    { ...row, detailUpdatedAt: 1235 },
    { ...row, id: 'B' },
    { ...row, state: 'removed' },
    { ...row, activityScope: 'other' },
  ]) {
    assert.strictEqual(applyStatusCheck(item, checked), item);
  }
});

test('status checks freeze only matching active rows, even when the current result set is empty', () => {
  const unavailable = { ...row, dirty: false, unpushed: null, upstreamUnavailable: true };
  assert.equal(filterPending(unavailable, 'unpushed'), false);
  assert.equal(filterPending(unavailable, 'attention'), false);
  const all = [unavailable, { ...row, id: 'A-second' }, { ...row, id: 'other' }, { ...row, id: 'A-old', state: 'removed' }];
  const category = workspaceCategories(all.slice(0, 3), [all[3]], 'unpushed', null);
  assert.equal(category.visible.length, 0);
  const view = workspaceCheckScope(category.scope, 'unpushed', 'a')!;
  assert.equal(view.total, 2);
  assert.equal(view.unavailable, 1);
  assert.equal(view.pending, 1);
  assert.deepEqual(
    view.targets.map((r) => r.id),
    ['A', 'A-second'],
  );
  assert.equal(workspaceCheckScope(all, 'all', ''), undefined);
  assert.equal(workspaceCheckScope(all, 'history', ''), undefined);
  assert.equal(workspaceCheckScope(all, 'dirty', 'A-old')!.targets.length, 0);
});
