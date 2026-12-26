import test from 'node:test';
import assert from 'node:assert/strict';
import { organizerVersions } from '../server/backend/organizer-versions.ts';
import { productionRefreshDue } from '../server/organizer/material-cache.ts';
import { organizerPolicySchema, type WorkspaceAnalysis } from '../shared/organizer.ts';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('large background rosters stay below metadata admission limits and isolate a missing Workspace', async () => {
  let active = 0,
    maximum = 0;
  const requested: string[] = [];
  const observation = {
    workspaces: {
      workflow: { scopeKey: async () => 'scope' },
      observationRecords: {
        request: async (_operation: string, { workspaceId }: { workspaceId: string }) => {
          requested.push(workspaceId);
          maximum = Math.max(maximum, ++active);
          try {
            if (active > 32) throw Error('Metadata read queue is full');
            await new Promise((r) => setTimeout(r, 1));
            if (workspaceId === 'missing') throw Error('Workspace missing');
            assert.equal(_operation, 'contexts');
            return { workspace: { id: workspaceId, repositories: [] }, paths: [] };
          } finally {
            active--;
          }
        },
      },
    },
  };
  const ids = [...Array.from({ length: 84 }, (_, i) => 'w' + i), 'missing'];
  const result = await organizerVersions(observation as any, { workspaceIds: ids, factsOnly: true });
  assert.equal(requested.length, ids.length);
  assert.ok(maximum <= 4);
  assert.ok(result.facts);
  assert.equal(Object.keys(result.facts).length, ids.length);
  assert.equal(result.issues.length, 1);
  assert.equal(result.issues[0].workspaceId, 'missing');
  assert.equal(result.facts.missing.ready, false);
  assert.ok('w83' in result.facts);
});

test('remote check age is independent from frequently refreshed material caches', () => {
  const now = Date.now(),
    policy = organizerPolicySchema.parse({ fetchIntervalSeconds: 900 });
  const row = {
    material: { repositories: [] },
    productionCheckedAt: new Date(now - 901000).toISOString(),
    materialCache: { at: new Date(now).toISOString() },
  } as unknown as WorkspaceAnalysis;
  assert.equal(productionRefreshDue(row, policy, now), true);
  row.productionCheckedAt = new Date(now).toISOString();
  assert.equal(productionRefreshDue(row, policy, now), false);
  row.productionCheckedAt = 'invalid';
  assert.equal(productionRefreshDue(row, policy, now), true);
  row.productionCheckedAt = new Date(now - 61000).toISOString();
  row.material.repositories = [{ refreshError: 'temporary' } as any];
  assert.equal(productionRefreshDue(row, policy, now), true);
});

test('cancelled metadata batches stop admitting work and detach only their caller', async () => {
  let requests = 0;
  const releases: Array<(row: any) => void> = [],
    controller = new AbortController();
  const observation = {
    workspaces: {
      observationRecords: {
        request: async () => {
          requests++;
          return new Promise((resolve) => releases.push(resolve));
        },
      },
    },
  };
  const pending = organizerVersions(
    observation as any,
    { workspaceIds: Array.from({ length: 84 }, (_, i) => 'w' + i), factsOnly: true },
    controller.signal,
  );
  while (requests < 4) await new Promise((r) => setTimeout(r, 1));
  controller.abort();
  await assert.rejects(pending, { code: 'observer_cancelled' });
  assert.equal(requests, 4);
  for (const release of releases) release({ id: 'retired', repositories: [] });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(requests, 4);
});

test('cancelled facts release the request while bounded shared status producers finish independently', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'wb-facts-abort-'))),
    controller = new AbortController();
  const releases: Array<(value: any) => void> = [];
  let contexts = 0,
    scopes = 0;
  try {
    const { mkdir } = await import('node:fs/promises');
    await mkdir(join(root, '.git'));
    await writeFile(join(root, '.git', 'HEAD'), 'a'.repeat(40));
    const observation = {
      workspaces: {
        config: { repositories: [], gitTimeout: 100 },
        workflow: {
          scopeKey: async () => {
            scopes++;
            return 'scope';
          },
        },
        observationRecords: {
          request: async (operation: string, { workspaceId }: { workspaceId: string }) => {
            contexts++;
            assert.equal(operation, 'contexts');
            return {
              workspace: { id: workspaceId, repositories: [{ id: 'repo', repoPath: 'repo', baseSha: 'base' }] },
              paths: [root],
            };
          },
        },
      },
      status: { read: async () => new Promise((resolve) => releases.push(resolve)) },
    };
    const read = (workspaceIds: string[], signal?: AbortSignal) =>
      organizerVersions(
        observation as any,
        { workspaceIds, factsOnly: true, productionBranches: { repo: 'HEAD' } },
        signal,
      );
    const pending = read(
      Array.from({ length: 20 }, (_, i) => 'w' + i),
      controller.signal,
    );
    for (let i = 0; i < 1000 && releases.length < 4; i++) await new Promise((r) => setTimeout(r, 1));
    assert.equal(releases.length, 4);
    controller.abort();
    await assert.rejects(pending, { code: 'observer_cancelled' });
    for (const release of releases) release({ rows: [], version: 'source' });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(contexts, 4);
    assert.equal(scopes, 0);
    observation.status.read = async () => ({ rows: [], version: 'source' });
    const fresh = await read(['w0']);
    assert.ok(fresh.facts);
    assert.equal(fresh.facts.w0.ready, true);
    assert.equal(contexts, 5);
  } finally {
    controller.abort();
    for (const release of releases) release({ rows: [], version: 'source' });
    await rm(root, { recursive: true, force: true });
  }
});
