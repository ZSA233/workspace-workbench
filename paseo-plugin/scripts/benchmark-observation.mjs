/** Synthetic, local-only benchmark. No host, network, user logs or worktrees. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ObservationCache } from '../server/backend/cache.ts';
import { Git } from '../server/backend/git.ts';
import { ObservationScheduler } from '../server/backend/observation-scheduler.ts';
import { inspectRepository, textPatchCoverage } from '../server/backend/production-coverage.ts';
import { withIo } from '../server/io/context.ts';
import { resolveProject } from '../server/projects.ts';
import { UsageStore, day, hour } from '../server/usage/store.ts';
import { count, usageRpc } from '../shared/usage.ts';

async function measure(label, runs, work, details = () => ({})) {
  await work();
  const times = [];
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    await work();
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  const percentile = (p) => Number(times[Math.ceil(times.length * p) - 1].toFixed(3));
  console.log(
    JSON.stringify({
      label,
      runs,
      medianMs: percentile(0.5),
      ...(runs >= 20 ? { p95Ms: percentile(0.95) } : {}),
      ...details(),
    }),
  );
}

async function routing(root) {
  const registry = (process.env.WORKSPACE_WORKBENCH_PROJECT_REGISTRY = join(root, 'projects.json'));
  delete process.env.WORKSPACE_WORKBENCH_CONFIG;
  const configs = Array.from({ length: 100 }, (_, i) => {
    const folder = join(root, 'project-' + i);
    mkdirSync(folder);
    const file = join(folder, 'project.json');
    writeFileSync(file, JSON.stringify({ project: { id: 'p' + i }, sourceRoot: '.', stateRoot: 'state' }));
    return file;
  });
  writeFileSync(registry, JSON.stringify({ configs }));
  const projectConfig = configs.at(-1);
  const lookup = () => assert.equal(resolveProject({ projectConfig }).configPath, projectConfig);
  const operations = {};
  withIo(
    {
      record: ({ operation }) => {
        operations[operation] = (operations[operation] || 0) + 1;
      },
    },
    { source: 'sessions' },
    lookup,
  );
  await measure('resolve one of 100 projects', 80, lookup, () => ({ operations }));
}

async function cacheReads(root) {
  const cache = new ObservationCache({
    stateRoot: root,
    cacheEntries: 4000,
    cacheBytes: 16 * 1024 * 1024,
    cacheTtl: 10000,
  });
  const scheduler = new ObservationScheduler();
  try {
    const value = { observation: { state: 'ready' }, line: 'x'.repeat(100) };
    const scope = { workspaceId: 'a', repoPath: root };
    for (let i = 0; i < 4000; i++) cache.publish('k' + i, 'v', value, scope);
    const miss = () => assert.fail('unexpected cache miss');
    await measure('5000 warm reads, 4000 cache entries', 7, async () => {
      for (let i = 0; i < 5000; i++) await cache.read('k' + (i % 4000), 'v', miss, true, true, scope);
    });
    for (let i = 0; i < 1000; i++) await scheduler.track('w' + i, join(root, 'tracked-' + i));
    await measure('500 passive versions, 1000 registered repositories', 7, () => {
      for (let i = 0; i < 500; i++) assert.equal(scheduler.versions(['w' + i]).repositories.length, 1);
    });
    const paths = Array.from({ length: 256 }, (_, i) => join(root, 'tracked-' + i));
    for (const path of paths) {
      await scheduler.track('many', path);
      scheduler.sourceObserved(path, 'head', 'working');
    }
    await measure('check individual source readiness for 256 repositories', 9, () => {
      for (const path of paths) assert.ok(scheduler.canReuseSource('many', path));
    });
    assert.equal(scheduler.health().watchedDirectories, 0);
  } finally {
    await scheduler.close();
    await cache.close();
  }
}

async function usageReads() {
  const store = new UsageStore(':memory:');
  const to = Date.UTC(2026, 11, 16, 0, 25);
  try {
    const sessions = Array.from({ length: 512 }, (_, i) => ({
      id: 'codex:' + i,
      provider: 'codex',
      project: 'p' + (i % 10),
      workspace: 'w',
      wid: 'w',
      name: 'Example',
      agents: [],
    }));
    store.sessions(sessions);
    const events = Array.from({ length: 336 }, (_, i) => ({
      at: to - hour * 2 * i - 50_000,
      model: 'demo-' + (i % 3),
      vendor: 'fixture',
      input: i + 1,
      output: 10,
      read: 1,
      write: null,
      reason: 1,
    }));
    for (const { id } of sessions) {
      store.stage(id, events);
      store.commit(id, { format: 2 }, true);
    }
    for (const [zone, days, interval] of [
      ['Asia/Shanghai', 30, 'day'],
      ['Asia/Kolkata', 7, 'hour'],
    ]) {
      const q = {
        projectConfig: 'p0',
        action: 'query',
        scope: 'host',
        from: to - days * day + 90_000,
        to,
        group: 'model',
        zone,
        interval,
      };
      const expected =
        sessions.length * events.filter((e) => e.at >= q.from && e.at < q.to).reduce((sum, e) => sum + count(e), 0);
      await measure(`${zone} ${days}d, 172032 events`, 7, () => {
        store.cache.clear();
        const result = usageRpc.output.parse(store.query(q));
        assert.equal(count(result.total), expected);
        assert.equal(
          result.trend.reduce((sum, e) => sum + count(e), 0),
          expected,
        );
        JSON.stringify(result);
      });
    }
  } finally {
    store.db.close();
  }
}

async function repeatedContext() {
  const current = 'line\n'.repeat(16384) + 'present\n';
  const patch = '@@ -1 +1,2049 @@\n-previous\n' + '+line\n'.repeat(2048) + '+present\n';
  await measure('2048 repeated lines with one unique suffix', 7, () => {
    assert.equal(textPatchCoverage(patch, current), 'covered');
  });
}

class MeasuredGit extends Git {
  commands = {};
  async run(args, ...options) {
    this.commands[args[0]] = (this.commands[args[0]] || 0) + 1;
    return super.run(args, ...options);
  }
}

async function coverage(root) {
  // Keep all synthetic commits, refs, hooks and configuration local to the fixture.
  for (const key of Object.keys(process.env)) if (key.startsWith('GIT_')) delete process.env[key];
  process.env.GIT_CONFIG_GLOBAL = join(root, 'unused-config');
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  const path = join(root, 'repo');
  mkdirSync(path);
  const git = (...args) => execFileSync('git', ['-C', path, ...args], { encoding: 'utf8', timeout: 10000 }).trim();
  git('init', '-qb', 'main');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  const files = (n, text) => {
    for (let i = 0; i < n; i++) writeFileSync(join(path, i + ' file.txt'), text(i));
  };
  const commit = () => {
    git('add', '.');
    git('commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  files(144, (i) => 'old ' + i + '\n');
  const baseSha = commit();
  files(144, (i) => 'new ' + i + '\n');
  const head = commit();
  for (const scenario of ['pending', 'squashed', 'integrated']) {
    let production = baseSha;
    if (scenario !== 'pending') {
      git('checkout', '-qb', scenario, scenario === 'integrated' ? head : baseSha);
      if (scenario === 'squashed') files(144, (i) => 'new ' + i + '\n');
      files(12, (i) => 'new ' + i + '\nmore\n');
      writeFileSync(join(path, 'unrelated'), 'later');
      production = commit();
      git('checkout', '-q', 'main');
    }
    git('update-ref', 'refs/remotes/origin/main', production);
    const reader = new MeasuredGit(path, 10000);
    await measure(
      `144 paths, ${scenario}`,
      5,
      async () => {
        reader.commands = {};
        const result = await inspectRepository(reader, {
          repositoryId: 'r',
          repoPath: '.',
          baseSha,
          committedOnly: true,
        });
        assert.equal(result.coverage.committedState, scenario === 'pending' ? 'pending' : 'deployed');
        assert.equal(result.coverage.pending + result.coverage.covered, 144);
      },
      () => ({ commands: reader.commands }),
    );
  }
}

// Optional larger filesystem fixture. All directory and Git reads go
// through the same service used by the production worker.
async function fileDecorations(root) {
  const { Service } = await import('../server/backend/service.ts');
  const { loadConfig } = await import('../server/backend/config.ts');
  const path = join(root, 'files');
  mkdirSync(path);
  execFileSync('git', ['init', '-qb', 'main', path], { timeout: 10000 });
  const config = join(root, 'project.json');
  writeFileSync(
    config,
    JSON.stringify({
      schemaVersion: 1,
      sourceRoot: root,
      stateRoot: join(root, 'state'),
      workspaceRoot: join(root, 'workspaces'),
      repositories: [{ id: 'files', path: 'files' }],
      discovery: { mode: 'manual' },
    }),
  );
  const paths = ['', 'files'];
  for (let i = 0; i < 160; i++) {
    const dir = 'files/group-' + i;
    paths.push(dir);
    mkdirSync(join(root, dir));
    for (let j = 0; j < 40; j++) writeFileSync(join(root, dir, 'file-' + j), 'test\n');
  }
  const service = new Service(loadConfig(config));
  try {
    const workspaceId = (await service.handle('workspace.list', {})).workspaces[0].id;
    await measure('162 visible paths, 6400 untracked files', 5, async () => {
      const result = await service.handle('files.request', { workspaceId, action: 'decorations', paths, force: true });
      assert.equal(result.freshness, 'fresh');
      assert.equal(result.entries.length, paths.length);
      for (const [i, entry] of result.entries.entries()) {
        assert.equal(entry.directory.total, i < 2 ? 6400 : 40);
        assert.equal(entry.directory.untracked, entry.directory.total);
      }
    });
  } finally {
    await service.close();
  }
}

const root = mkdtempSync(join(realpathSync(tmpdir()), 'wb-observe-bench-'));
try {
  await routing(root);
  await cacheReads(root);
  await usageReads();
  await repeatedContext();
  await coverage(root);
  if (process.argv.includes('--large-files')) await fileDecorations(root);
} finally {
  rmSync(root, { recursive: true, force: true });
}
