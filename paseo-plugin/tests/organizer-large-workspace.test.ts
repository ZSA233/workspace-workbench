import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Service } from '../server/backend/service.ts';
import { loadConfig } from '../server/backend/config.ts';
import { workspaceInstanceKey } from '../shared/workspace-lineage.ts';

test(
  'material lookup uses one validated workspace snapshot beyond the 32-flight metadata limit',
  { timeout: 5000 },
  async (ctx) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'wb-material-scope-')));
    const file = join(root, 'project.json');
    const repos = Array.from({ length: 48 }, (_, i) => ({ id: 'repo-' + i, path: 'repo-' + i }));
    for (const repo of repos) mkdirSync(join(root, repo.path));
    writeFileSync(
      file,
      JSON.stringify({
        schemaVersion: 1,
        project: { id: 'scope' },
        sourceRoot: root,
        stateRoot: join(root, 'state'),
        workspaceRoot: join(root, 'workspaces'),
        repositories: repos,
        discovery: { mode: 'manual' },
        management: { enabled: true },
      }),
    );
    const service = new Service(loadConfig(file));
    ctx.after(async () => {
      await service.close();
      rmSync(root, { recursive: true, force: true });
    });
    const treePath = join(service.config.treesRoot, 'big');
    const record = {
      schemaVersion: 1,
      id: 'big',
      instanceId: 'original',
      treePath,
      state: 'active',
      repositories: repos.map((r) => ({
        id: r.id,
        repoPath: r.path,
        worktreePath: join(treePath, r.path),
        sourcePath: join(root, r.path),
      })),
    };
    for (const r of record.repositories) mkdirSync(r.worktreePath, { recursive: true });
    const path = join(service.config.recordsRoot, 'big.json');
    writeFileSync(path, JSON.stringify(record));
    let active = 0,
      peak = 0;
    let release!: () => void;
    const readersReady = new Promise<void>((resolve) => {
      release = resolve;
    });
    const request = ctx.mock.method(service.workspaces.observationRecords, 'request');
    const read = ctx.mock.method(
      service.observation.production,
      'read',
      async (context: { path: string; repo: { id: string } }) => {
        peak = Math.max(peak, ++active);
        if (active === 4) release();
        await readersReady;
        active--;
        assert.equal(context.path, join(treePath, context.repo.id));
        return {
          coverage: { repositoryId: context.repo.id, state: 'discussion' },
          activityAt: '',
          complete: true,
          evidence: [],
          fingerprint: 'snapshot',
        };
      },
    );
    const input = { workspaceId: record.id, instance: workspaceInstanceKey(record) };
    const material = await service.handle('organizer.materials', input);
    assert.equal(request.mock.callCount(), 1);
    assert.equal(read.mock.callCount(), repos.length);
    assert.equal(peak, 4);
    assert.deepEqual(
      material.repositories.map((r: { repositoryId: string }) => r.repositoryId),
      repos.map((r) => r.id),
    );
    writeFileSync(path, JSON.stringify({ ...record, instanceId: 'replacement' }));
    await assert.rejects(service.handle('organizer.materials', input), /workspace_instance_changed/);
    writeFileSync(path, JSON.stringify({ ...record, repositories: [...record.repositories, record.repositories[0]] }));
    await assert.rejects(service.handle('organizer.materials', input), { code: 'repository_ambiguous' });
    assert.equal(read.mock.callCount(), repos.length);
  },
);
