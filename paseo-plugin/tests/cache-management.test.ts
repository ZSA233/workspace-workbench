import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, link, symlink, lstat, rename, access, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { execFileSync } from 'node:child_process';
import { CacheManagement } from '../server/backend/cache-management.ts';
import { GoCacheProvider, safeGoCachePath } from '../server/backend/cache-go.ts';
import { measureCachePaths } from '../server/backend/cache-measure.ts';
import { withCacheLease } from '../server/backend/cache-lease.ts';
import { assertCacheIdle } from '../server/backend/cache-guards.ts';
import { Service } from '../server/backend/service.ts';
import { loadConfig } from '../server/backend/config.ts';
import { hash } from '../server/backend/storage.ts';
import type { CacheProvider, CacheDiscoveryContext } from '../server/backend/cache-provider.ts';
import type { CacheTask, CacheResource } from '../shared/cache-management.ts';
import { cacheTaskActive } from '../shared/cache-management.ts';
import { workspaceInstanceKey } from '../shared/workspace-lineage.ts';
import { cacheRelationship, measurementStatus, rankByUsage } from '../client/cache-presentation.ts';
import { runtimeCacheRoot } from '../server/backend/runtime-layout.ts';
import { workspaceScanInterval, resourceScanInterval } from '../server/backend/cache-schedule.ts';
import { ObservationScheduler } from '../server/backend/observation-scheduler.ts';

test('invalidated cache sizes are labelled as previous measurements until a fresh scan arrives', () => {
  const previous = { bytes: 8192, state: 'ready' as const, observedAt: 1 };
  assert.equal(measurementStatus({ ...previous, invalidatedAt: 2 }, false), 'Previous measurement · outdated');
  assert.equal(measurementStatus({ ...previous, invalidatedAt: 2 }, true), '上次测量，待更新');
  assert.equal(measurementStatus({ ...previous, observedAt: 3, bytes: 0 }, true), '已测量');
  assert.equal(measurementStatus({ bytes: null, state: 'missing' }, false), 'Missing directory');
});

async function fixture(options: { providers?: CacheProvider[]; measure?: typeof measureCachePaths; hostRoot?: string; cacheScope?: string; clock?: () => number; latestCommitAt?: (workspace: any) => string | null } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'wb-cache-management-'))), source = join(root, 'project');
  await mkdir(source);
  const configPath = join(source, 'project.json');
  await writeFile(configPath, JSON.stringify({ schemaVersion: 1, sourceRoot: source, stateRoot: join(root, 'state'), workspaceRoot: join(root, 'workspaces'),
    project: { id: 'cache-fixture' }, repositories: [], discovery: { mode: 'manual' }, cache: { root: join(root, 'managed'), scope: options.cacheScope || 'project' } }));
  const config = loadConfig(configPath), service = new Service(config);
  await service.cacheManagement.close();
  const data = join(root, 'data'); await mkdir(data); await writeFile(join(data, 'blob'), Buffer.alloc(8192, 1));
  let cleanups = 0;
  const provider: CacheProvider = { id: 'fixture', label: { en: 'Fixture', zh: '测试工具' },
    async discover(context) {
      const main = context.workspaces[0];
      return [{ kind: 'index', kindLabel: { en: 'Index cache', zh: '索引缓存' }, scope: 'project', displayPath: data, paths: [data],
        references: [{ projectConfig: configPath, workspaceId: main.id, instance: workspaceInstanceKey(main as any), displayName: 'Main' }],
        cleanup: { action: 'clear', label: { en: 'Clear index', zh: '清理索引' }, available: true } }];
    },
    async cleanup(resource) { cleanups++; assert.deepEqual(resource.paths, [data]); await rm(join(data, 'blob')); },
  };
  const manager = new CacheManagement(service.workspaces, { providers: options.providers || [provider], hostRoot: options.hostRoot || join(root, 'host'), measure: options.measure,
    clock: options.clock, latestCommitAt: options.latestCommitAt, assertIdle: async () => [configPath] });
  service.cacheManagement = manager;
  return { root, source, config, configPath, service, manager, data, provider, cleanups: () => cleanups,
    close: async () => { await service.close(); await rm(root, { recursive: true, force: true }); } };
}
async function settle(manager: CacheManagement, task: CacheTask) {
  let result = task;
  const deadline = Date.now() + 15000;
  while (cacheTaskActive(result) && Date.now() < deadline) { await pause(10); result = await manager.task({ taskId: task.taskId }) as CacheTask; }
  assert.ok(!cacheTaskActive(result), 'cache task finished'); return result;
}
async function scan(manager: CacheManagement) {
  const task = await manager.scan({ action: 'start', force: true }) as CacheTask;
  const result = await settle(manager, task); assert.ok(['complete','partial'].includes(result.state), result.error); return manager.list();
}

test('allocated usage de-duplicates hardlinks and overlapping roots and never follows symlinks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wb-cache-measure-'));
  try {
    const data = join(root, 'data'), external = join(root, 'external'); await mkdir(data); await mkdir(external);
    await writeFile(join(data, 'one'), Buffer.alloc(8192)); await link(join(data, 'one'), join(data, 'two'));
    await writeFile(join(external, 'large'), Buffer.alloc(1024 * 1024)); await symlink(external, join(data, 'pointer'));
    const union = new Set<string>(), first = await measureCachePaths([data, join(data, 'one')], { signal: new AbortController().signal, union });
    assert.equal(first.state, 'ready'); assert.ok(first.bytes! < 100000); assert.equal(first.bytes, first.uniqueBytes);
    const second = await measureCachePaths([data], { signal: new AbortController().signal, union }); assert.equal(second.uniqueBytes, 0); assert.equal(second.bytes, first.bytes);
    const missing = await measureCachePaths([join(root, 'absent')], { signal: new AbortController().signal }); assert.equal(missing.state, 'missing'); assert.equal(missing.bytes, 0);
    const timed = await measureCachePaths([data], { signal: new AbortController().signal, deadline: Date.now() - 1 }); assert.equal(timed.bytes, null); assert.equal(timed.state, 'failed');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('generic inventory supports a second provider, shared references, snapshots and stable Workspace records', async () => {
  const f = await fixture();
  try {
    const second: CacheProvider = { ...f.provider, id: 'another-tool', label: { en: 'Another tool', zh: '其他工具' },
      async discover(context) { return (await f.provider.discover(context)).map(value => ({ ...value, kind: 'packages', kindLabel: { en: 'Packages', zh: '依赖包' }, paths: [f.source], displayPath: f.source, cleanup: { ...value.cleanup, available: false } })); } };
    await f.manager.close();
    const manager = new CacheManagement(f.service.workspaces, { providers: [f.provider, second], hostRoot: join(f.root, 'host'), assertIdle: async () => [f.configPath] });
    f.service.cacheManagement = manager;
    const before = await readFile(f.configPath, 'utf8'), initial = await manager.list(); assert.equal(initial.stale, true); assert.equal(initial.resources.length, 0);
    const result = await scan(manager); assert.equal(result.resources.length, 2); assert.equal(result.resources.find(resource => resource.providerId === 'another-tool')?.kindLabel.zh, '依赖包');
    assert.ok(result.totalBytes! >= 8192); assert.equal(result.workspaces.length, 1); assert.equal(cacheRelationship(result.resources, true), '项目共享');
    assert.equal(await readFile(f.configPath, 'utf8'), before);
    await manager.close();
    const reopened = new CacheManagement(f.service.workspaces, { providers: [f.provider, second], hostRoot: join(f.root, 'host') }); f.service.cacheManagement = reopened;
    assert.equal((await reopened.list()).resources.length, 2); assert.equal((await reopened.list()).stale, false);
  } finally { await f.close(); }
});

test('scan RPC is prompt, cancellation is bounded, and a new scan retains the last successful value on failure', async () => {
  let blocked = false, release!: () => void;
  const f = await fixture({ measure: async (paths, options) => {
    if (blocked && paths.some(path => path.endsWith('/data'))) { await new Promise<void>(resolve => { release = resolve; }); if (options.signal.aborted) throw new Error('cancelled'); return { bytes: null, state: 'failed', error: 'permission denied' }; }
    return measureCachePaths(paths, options);
  } });
  try {
    const first = await scan(f.manager), bytes = first.resources[0].usage.bytes;
    blocked = true;
    const task = await f.manager.scan({ action: 'start', force: true }) as CacheTask;
    while (!release) await pause(5);
    assert.ok(cacheTaskActive(task)); assert.equal(f.service.health().implementation, 'node');
    await f.manager.scan({ action: 'cancel', taskId: task.taskId }); release();
    assert.equal((await settle(f.manager, task)).state, 'cancelled'); assert.equal((await f.manager.list()).resources[0].usage.bytes, bytes);
    release = undefined as any;
    const next = await f.manager.scan({ action: 'start', force: true }) as CacheTask;
    while (!release) await pause(5); release();
    assert.equal((await settle(f.manager, next)).state, 'partial');
    const partial = await f.manager.list(); assert.equal(partial.resources[0].usage.bytes, bytes); assert.equal(partial.resources[0].usage.state, 'failed');
  } finally { release?.(); await f.close(); }
});

test('cleanup uses a fixed preview and request identity, re-scans afterwards and survives receipt reopening', async () => {
  const f = await fixture();
  try {
    const inventory = await scan(f.manager), resource = inventory.resources[0];
    const preview = await f.manager.cleanup({ action: 'preview', resourceId: resource.id });
    const first = await f.manager.cleanup({ action: 'start', previewId: preview.previewId, requestId: 'same-cleanup' }) as CacheTask;
    const duplicate = await f.manager.cleanup({ action: 'start', previewId: preview.previewId, requestId: 'same-cleanup' }); assert.equal(duplicate.taskId, first.taskId);
    assert.equal((await settle(f.manager, first)).state, 'complete'); assert.equal(f.cleanups(), 1); assert.equal((await f.manager.list()).stale, true);
    await assert.rejects(f.manager.cleanup({ action: 'start', previewId: 'different', requestId: 'same-cleanup' }), /identity/);
    await f.manager.close();
    const reopened = new CacheManagement(f.service.workspaces, { providers: [f.provider], hostRoot: join(f.root, 'host'), assertIdle: async () => [f.configPath] }); f.service.cacheManagement = reopened;
    assert.equal((await reopened.cleanup({ action: 'start', previewId: preview.previewId, requestId: 'same-cleanup' })).state, 'complete'); assert.equal(f.cleanups(), 1);
    assert.equal((await scan(reopened)).resources[0].usage.bytes, (await lstat(f.data)).blocks * 512);
  } finally { await f.close(); }
});

test('a stale scan cannot publish results after the project configuration changes', async () => {
  let blocked = false, release!: () => void;
  const f = await fixture({ measure: async (paths, options) => {
    if (blocked && paths.includes(f.data)) await new Promise<void>(resolve => { release = resolve; });
    return measureCachePaths(paths, options);
  } });
  try {
    const first = await scan(f.manager); blocked = true;
    const task = await f.manager.scan({ force: true }) as CacheTask;
    while (!release) await pause(5);
    const changed = JSON.parse(await readFile(f.configPath, 'utf8')); changed.cache.root = join(f.root, 'new-scope');
    await writeFile(f.configPath, JSON.stringify(changed)); release();
    const result = await settle(f.manager, task);
    assert.equal(result.state, 'failed'); assert.match(result.error!, /changed during scan/);
    assert.equal((await f.manager.list()).observedAt, first.observedAt);
  } finally { release?.(); await f.close(); }
});

test('provider discovery failures retain the last known paths for inspection and disable cleanup', async () => {
  const f = await fixture();
  try {
    const first = await scan(f.manager);
    f.provider.discover = async () => { throw Error('provider temporarily unavailable'); };
    const result = await scan(f.manager);
    assert.equal(result.state, 'partial'); assert.equal(result.resources[0].id, first.resources[0].id);
    assert.equal(result.resources[0].usage.bytes, first.resources[0].usage.bytes);
    assert.equal(result.resources[0].cleanup.available, false); assert.match(result.errors[0], /temporarily unavailable/);
    await assert.rejects(f.manager.cleanup({ action: 'preview', resourceId: result.resources[0].id }), /temporarily unavailable/);
  } finally { await f.close(); }
});

test('replaced directories and changed configuration invalidate cleanup previews without touching new content', async () => {
  const f = await fixture();
  try {
    const resource = (await scan(f.manager)).resources[0];
    const preview = await f.manager.cleanup({ action: 'preview', resourceId: resource.id });
    await rename(f.data, f.data + '-old'); await mkdir(f.data); await writeFile(join(f.data, 'blob'), 'user content');
    const task = await f.manager.cleanup({ action: 'start', previewId: preview.previewId, requestId: 'replaced' }) as CacheTask;
    assert.equal((await settle(f.manager, task)).state, 'failed'); assert.equal(f.cleanups(), 0); assert.equal(await readFile(join(f.data, 'blob'), 'utf8'), 'user content');
    const next = await f.manager.cleanup({ action: 'preview', resourceId: resource.id });
    const config = JSON.parse(await readFile(f.configPath, 'utf8')); config.cache.root = join(f.root, 'other'); await writeFile(f.configPath, JSON.stringify(config));
    const changed = await f.manager.cleanup({ action: 'start', previewId: next.previewId, requestId: 'config-changed' }) as CacheTask;
    assert.equal((await settle(f.manager, changed)).state, 'failed'); assert.equal(f.cleanups(), 0);
  } finally { await f.close(); }
});

test('interrupted durable cleanups are never replayed after a worker restart', async () => {
  const f = await fixture();
  try {
    const id = hash('cleanup:interrupted').slice(0, 40), root = join(f.config.stateRoot, 'cache-management');
    await mkdir(join(root, 'tasks'), { recursive: true });
    await writeFile(join(root, 'tasks', `${id}.json`), JSON.stringify({ protocol: 1, taskId: id, requestId: 'interrupted', previewId: 'old-preview', generation: 'old-worker', kind: 'cleanup', state: 'running', phase: 'clean' }));
    const task = await f.manager.task({ requestId: 'interrupted' }); assert.equal(task.state, 'interrupted'); assert.equal(f.cleanups(), 0);
    assert.equal((await f.manager.cleanup({ action: 'start', previewId: 'old-preview', requestId: 'interrupted' })).state, 'interrupted');
    await assert.rejects(f.manager.cleanup({ action: 'preview', resourceId: '../../arbitrary' }));
    await access(join(f.data, 'blob'));
  } finally { await f.close(); }
});

test('a missing derived task pointer cannot strand an accepted durable cleanup', async () => {
  const f = await fixture();
  try {
    const inventory = await scan(f.manager), pointer = join(f.config.stateRoot, 'cache-management', 'latest-task.json');
    const preview = await f.manager.cleanup({ action: 'preview', resourceId: inventory.resources[0].id });
    await rm(pointer); await mkdir(pointer);
    const task = await f.manager.cleanup({ action: 'start', previewId: preview.previewId, requestId: 'pointer-write-failed' }) as CacheTask;
    assert.equal((await settle(f.manager, task)).state, 'complete'); assert.equal(f.cleanups(), 1);
    assert.equal((await f.manager.task({ requestId: 'pointer-write-failed' })).state, 'complete');
  } finally { await f.close(); }
});

test('the host lease serializes scans across project workers and releases cancelled waiters', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wb-cache-lease-'));
  let release!: () => void, entered = 0;
  try {
    const one = withCacheLease(root, new AbortController().signal, async () => { entered++; await new Promise<void>(resolve => { release = resolve; }); });
    while (!release) await pause(5);
    const abort = new AbortController();
    const two = withCacheLease(root, abort.signal, async () => { entered++; });
    const rejected = assert.rejects(two, /cancelled/);
    await pause(30); assert.equal(entered, 1); abort.abort(); await rejected; release(); await one;
    await withCacheLease(root, new AbortController().signal, async () => { entered++; }); assert.equal(entered, 2);
  } finally { release?.(); await rm(root, { recursive: true, force: true }); }
});

test('Go discovery preserves version/platform roots, separates module caches and rejects protected paths', async () => {
  const f = await fixture();
  try {
    const build = join(f.root, 'global-build'), module = join(f.root, 'global-modules'); await mkdir(build); await mkdir(module);
    for (const version of ['go1.26','go1.27']) await mkdir(join(f.config.cacheRoot, 'shared', 'go-build', version, 'darwin-arm64'), { recursive: true });
    await mkdir(join(f.config.cacheRoot, 'shared', 'go-mod'), { recursive: true });
    const calls: any[] = [];
    const provider = new GoCacheProvider({ executable: process.execPath, env: { PATH: process.env.PATH }, run: async (exe, args, options) => { calls.push({exe,args,options}); return { code: 0, stdout: JSON.stringify({ GOCACHE: build, GOMODCACHE: module, GOCACHEPROG: '' }), stderr: '', truncated: false, bytes: 0 }; } });
    const metadata = await f.service.workspaces.observationRecords.request('roster');
    const context: CacheDiscoveryContext = { config: f.config, workspaces: metadata.workspaces, signal: new AbortController().signal };
    const resources = await provider.discover(context); const project = resources.find(resource => resource.scope === 'project' && resource.kind === 'build')!;
    assert.equal(project.paths.length, 2); assert.ok(project.paths.every(path => path.endsWith('darwin-arm64')));
    assert.equal(resources.filter(resource => resource.scope === 'global').length, 2);
    assert.ok(resources.find(resource => resource.kind === 'module')!.cleanup.label.zh.includes('模块'));
    assert.equal(await safeGoCachePath(f.source, context), false); assert.equal(await safeGoCachePath('/', context), false); assert.equal(await safeGoCachePath(build, context), true);
    assert.equal(await safeGoCachePath(join(f.source, '.git', 'objects'), context), false);
    assert.equal(await safeGoCachePath(join(f.config.recordsRoot, 'nested'), context), false);
    const global = resources.find(resource => resource.scope === 'global' && resource.kind === 'build')!;
    await provider.cleanup({ ...global, id: 'test', providerId: 'go', providerLabel: provider.label, usage: { bytes: 0, state: 'ready' } }, context);
    const call = calls.at(-1); assert.deepEqual(call.args, ['clean','-cache']); assert.equal(call.options.env.GOCACHE, build); assert.equal(call.options.env.GOTOOLCHAIN, 'local');
    const progress: number[] = []; let validations = 0;
    await provider.cleanup({ ...project, id: 'aggregate', providerId: 'go', providerLabel: provider.label, usage: { bytes: 0, state: 'ready' } }, {
      ...context, validateCleanup: async () => { validations++; }, cleanupProgress: async value => { progress.push(value); },
    });
    assert.equal(validations, 2); assert.deepEqual(progress, [1,2]);
    assert.deepEqual(calls.slice(-2).map(call => call.options.env.GOCACHE), project.paths);
    const mod = resources.find(resource => resource.scope === 'global' && resource.kind === 'module')!;
    await provider.cleanup({ ...mod, id: 'test', providerId: 'go', providerLabel: provider.label, usage: { bytes: 0, state: 'ready' } }, context);
    assert.deepEqual(calls.at(-1).args, ['clean','-modcache']); assert.equal(calls.at(-1).options.env.GOMODCACHE, module);
    const failing = new GoCacheProvider({ executable: process.execPath, run: async () => ({ code: 1, stdout: '', stderr: 'native failure', truncated: false, bytes: 0 }) });
    await writeFile(join(build, 'keep'), 'keep');
    await assert.rejects(failing.cleanup({ ...global, id: 'test', providerId: 'go', providerLabel: provider.label, usage: { bytes: 0, state: 'ready' } }, context), /native failure/);
    assert.equal(await readFile(join(build, 'keep'), 'utf8'), 'keep');
  } finally { await f.close(); }
});

test('preparation prevents cleaning while retired task files do not, independent of backend health', async () => {
  const f = await fixture();
  try {
    const resource = (await scan(f.manager)).resources[0];
    assert.equal(f.service.health().implementation, 'node');
    await assertCacheIdle(resource, f.config);
    await mkdir(f.config.stateRoot, { recursive: true });
    await writeFile(join(f.config.stateRoot, 'agent-bindings.json'), JSON.stringify({bindings:[{workspaceId:'main',status:'running'}]}));
    await assertCacheIdle(resource, f.config);
    await writeFile(join(f.config.stateRoot, 'agent-bindings.json'), JSON.stringify({bindings:[{workspaceId:'main',status:'idle'}]}));
    await mkdir(join(f.config.stateRoot, 'prepare-operations'), { recursive: true });
    await writeFile(join(f.config.stateRoot, 'prepare-operations', 'test.json'), JSON.stringify({workspaceId:'main',state:'queued'}));
    await assert.rejects(assertCacheIdle(resource, f.config), /preparation/i);
  } finally { await f.close(); }
});

test('Go workspace scopes include retained roots and environment snapshots without duplicate inventory totals', async () => {
  const f = await fixture({ cacheScope: 'workspace' });
  try {
    const metadata = await f.service.workspaces.observationRecords.request('roster');
    const main = metadata.workspaces[0], local = runtimeCacheRoot(f.config, main), retained = join(f.config.cacheRoot, 'workspaces', 'retained-id');
    const module = join(local, 'go-mod'), build = join(local, 'go-build'), saved = join(f.root, 'saved-build');
    for (const path of [module, build, saved, join(retained,'go-mod'), join(retained,'go-build')]) await mkdir(path, { recursive: true });
    await mkdir(join(f.config.stateRoot, 'environments'), { recursive: true });
    await writeFile(join(f.config.stateRoot, 'environments', 'snapshot-custom.json'), JSON.stringify({ workspaceId: main.id, environment: { variables: { GOCACHE: saved, GOMODCACHE: module } } }));
    const provider = new GoCacheProvider({ executable: process.execPath, run: async () => ({ code: 0, stdout: JSON.stringify({ GOCACHE: build, GOMODCACHE: module }), stderr: '', truncated: false, bytes: 0 }) });
    const discovered = await provider.discover({ config: f.config, workspaces: metadata.workspaces, signal: new AbortController().signal });
    assert.ok(discovered.some(resource => resource.scope === 'workspace' && resource.displayPath === saved && resource.references[0].workspaceId === 'main'));
    assert.ok(discovered.some(resource => resource.scope === 'workspace' && resource.displayPath === join(retained,'go-mod') && !resource.references.length));
    await f.manager.close();
    const manager = new CacheManagement(f.service.workspaces, { providers: [provider], hostRoot: join(f.root, 'host') }); f.service.cacheManagement = manager;
    const inventory = await scan(manager);
    assert.equal(inventory.resources.filter(resource => resource.paths.includes(module)).length, 1);
    const merged = inventory.resources.find(resource => resource.paths.includes(module))!;
    assert.equal(merged.scope, 'global'); assert.equal(merged.references.length, 1);
    assert.equal(new Set(inventory.resources.map(resource => resource.id)).size, inventory.resources.length);
  } finally { await f.close(); }
});

test('real Go clean commands operate only on temporary caches and keep the other category intact', { timeout: 60000 }, async t => {
  let executable: string;
  try { executable = execFileSync('which', ['go'], { encoding: 'utf8' }).trim(); } catch { t.skip('Go not installed'); return; }
  const f = await fixture();
  try {
    const build = join(f.root, 'go-build'), module = join(f.root, 'go-mod'); await mkdir(build); await mkdir(module);
    await writeFile(join(module, 'module-keep'), 'module');
    const env = { ...process.env, GOCACHE: build, GOMODCACHE: module, GOTOOLCHAIN: 'local', GOCACHEPROG: '' };
    const provider = new GoCacheProvider({ executable, env });
    const metadata = await f.service.workspaces.observationRecords.request('roster');
    const context: CacheDiscoveryContext = { config: f.config, workspaces: metadata.workspaces, signal: new AbortController().signal };
    const resource = (kind: 'build' | 'module'): CacheResource => ({ id: kind, providerId: 'go', providerLabel: provider.label, kind, kindLabel: { en: kind, zh: kind }, scope: 'global', displayPath: kind === 'build' ? build : module, paths: [kind === 'build' ? build : module], references: [], cleanup: { action: 'clear', label: {en:'Clean',zh:'清理'}, available:true }, usage: {bytes:0,state:'ready'} });
    await provider.cleanup(resource('build'), context); assert.equal(await readFile(join(module, 'module-keep'), 'utf8'), 'module');
    await writeFile(join(build, 'build-keep'), 'build'); await provider.cleanup(resource('module'), context);
    await assert.rejects(access(join(module, 'module-keep'))); assert.equal(await readFile(join(build, 'build-keep'), 'utf8'), 'build');
  } finally { await f.close(); }
});

const MINUTE = 60_000, DAY = 24 * 60 * MINUTE;
async function addWorkspace(f: Awaited<ReturnType<typeof fixture>>, id: string) {
  const path = join(f.config.treesRoot, id);
  await mkdir(path, { recursive: true }); await writeFile(join(path, 'content'), id);
  await writeFile(join(f.config.recordsRoot, `${id}.json`), JSON.stringify({ schemaVersion: 1, id, displayName: id, treePath: path,
    sourceRoot: f.source, state: 'active', repositories: [], createdAt: '2020-01-01T00:00:00Z' }));
  return path;
}

test('activity tiers and provider-neutral shared/global scheduling have bounded intervals', () => {
  const now = Date.now();
  assert.equal(workspaceScanInterval(now, now), 10 * MINUTE);
  assert.equal(workspaceScanInterval(now - DAY, now), 60 * MINUTE);
  assert.equal(workspaceScanInterval(now - 7 * DAY, now), DAY);
  assert.equal(workspaceScanInterval(now - 30 * DAY, now), 7 * DAY);
  assert.equal(workspaceScanInterval(undefined, now), DAY);
  assert.equal(workspaceScanInterval(now + DAY, now), 10 * MINUTE);
  const resource = { scope: 'project', references: [{ instance: 'cold' }, { instance: 'hot' }] } as CacheResource;
  assert.equal(resourceScanInterval(resource, new Map([['cold', 7 * DAY], ['hot', 10 * MINUTE]])), 10 * MINUTE);
  assert.equal(resourceScanInterval(resource, new Map([['cold', 7 * DAY]])), 60 * MINUTE);
  assert.equal(resourceScanInterval({ ...resource, scope: 'global' }, new Map()), 30 * MINUTE);
});

test('repeated opens reuse per-target snapshots; only due or newly used Workspaces are measured', async () => {
  const origin = Date.now(); let now = origin;
  const counts = new Map<string, number>();
  const dates: Record<string, string> = { hot: new Date(origin).toISOString(), warm: new Date(origin - 3 * DAY).toISOString(), cold: new Date(origin - 45 * DAY).toISOString() };
  const f = await fixture({ clock: () => now, latestCommitAt: workspace => dates[workspace.id] || null,
    measure: async (paths, options) => { counts.set(paths[0], (counts.get(paths[0]) || 0) + 1); return measureCachePaths(paths, options); } });
  try {
    const hot = await addWorkspace(f, 'hot'), warm = await addWorkspace(f, 'warm'), cold = await addWorkspace(f, 'cold');
    const first = await scan(f.manager);
    for (let n = 0; n < 3; n++) assert.equal((await f.manager.scan({ action: 'start', viewId: `open-${n}`, automatic: true })).phase, 'fresh');
    assert.equal(counts.get(cold), 1); assert.equal((await f.manager.list()).stale, false);
    const prior = JSON.stringify([...counts]);
    for (let n = 0; n < 5; n++) await f.manager.list();
    assert.equal(JSON.stringify([...counts]), prior);
    now += 11 * MINUTE;
    await settle(f.manager, await f.manager.scan({}) as CacheTask);
    assert.equal(counts.get(hot), 2); assert.equal(counts.get(warm), 1); assert.equal(counts.get(cold), 1);
    const coldBefore = first.workspaces.find(row => row.id === 'cold')!.usage.observedAt;
    await settle(f.manager, await f.manager.scan({ viewId: 'selected', automatic: true, workspaceId: 'cold' }) as CacheTask);
    assert.equal(counts.get(cold), 2, 'a currently selected cold Workspace gets the hot interval');
    assert.ok((await f.manager.list()).workspaces.find(row => row.id === 'cold')!.usage.observedAt! > coldBefore!);
    await f.manager.scan({ action: 'pause', viewId: 'selected' });
    await f.manager.scan({ action: 'activity', workspaceId: 'cold' });
    now += 11 * MINUTE;
    await settle(f.manager, await f.manager.scan({}) as CacheTask);
    assert.equal(counts.get(cold), 3, 'actual use remains hot after the view closes');
    assert.equal(counts.get(warm), 1);
    assert.equal((await f.manager.list()).totalsEstimated, true);
  } finally { await f.close(); }
});

test('closing a view checkpoints the current directory and resumes remaining targets after restart', async () => {
  let release!: () => void;
  const counts = new Map<string, number>();
  const f = await fixture({ measure: async (paths, options) => {
    counts.set(paths[0], (counts.get(paths[0]) || 0) + 1);
    if (paths[0] === f.source) await new Promise<void>(resolve => { release = resolve; });
    return measureCachePaths(paths, options);
  } });
  try {
    const cold = await addWorkspace(f, 'cold');
    const task = await f.manager.scan({ viewId: 'closing', automatic: true }) as CacheTask;
    while (!release) await pause(5);
    const snapshotPath = join(f.config.stateRoot, 'cache-management', 'snapshot.json');
    const checkpoint = JSON.parse(await readFile(snapshotPath, 'utf8'));
    assert.ok(checkpoint.resources[0].usage.bytes! >= 8192, 'completed cache target is persisted before the whole scan ends');
    await f.manager.scan({ action: 'pause', viewId: 'closing' }); release();
    assert.equal((await settle(f.manager, task)).state, 'paused'); assert.equal(counts.get(cold), undefined);
    assert.equal((await f.manager.scan({ viewId: 'closing', automatic: true })).state, 'paused', 'late requests cannot reopen a retired view');
    await f.manager.close();
    const reopened = new CacheManagement(f.service.workspaces, { providers: [f.provider], hostRoot: join(f.root, 'host'), measure: async (paths, options) => {
      counts.set(paths[0], (counts.get(paths[0]) || 0) + 1); return measureCachePaths(paths, options);
    } }); f.service.cacheManagement = reopened;
    await settle(reopened, await reopened.scan({ viewId: 'reopened', automatic: true }) as CacheTask);
    assert.equal(counts.get(f.data), 1); assert.equal(counts.get(f.source), 1); assert.equal(counts.get(cold), 1);
    assert.equal((await reopened.scan({ viewId: 'reopened', automatic: true })).phase, 'fresh', 'completed resumed tasks do not replay an older paused task');
  } finally { release?.(); await f.close(); }
});

test('cleanup preempts another project scan and invalidates only overlapping measured paths', async () => {
  let blocked = false, entered = false;
  const a = await fixture({ measure: async (paths, options) => {
    if (blocked && paths[0] === a.source) {
      entered = true;
      await new Promise<void>(resolve => { if (options.signal.aborted) resolve(); else options.signal.addEventListener('abort', () => resolve(), { once: true }); });
    }
    return measureCachePaths(paths, options);
  } });
  const b = await fixture({ hostRoot: join(a.root, 'host') });
  try {
    const ownDiscover = b.provider.discover.bind(b.provider);
    b.provider.discover = async context => (await ownDiscover(context)).map(resource => ({ ...resource, displayPath: a.data, paths: [a.data] }));
    let cleanups = 0;
    b.provider.cleanup = async () => { cleanups++; await rm(join(a.data, 'blob')); };
    const firstA = await scan(a.manager), firstB = await scan(b.manager);
    const preview = await b.manager.cleanup({ action: 'preview', resourceId: firstB.resources[0].id });
    blocked = true;
    const scanning = await a.manager.scan({ force: true }) as CacheTask;
    while (!entered) await pause(5);
    const start = Date.now();
    const cleaning = await b.manager.cleanup({ action: 'start', requestId: 'cross-project', previewId: preview.previewId }) as CacheTask;
    assert.equal((await settle(b.manager, cleaning)).state, 'complete');
    assert.ok(Date.now() - start < 3000, 'cleanup does not wait for the whole foreign scan');
    assert.equal((await settle(a.manager, scanning)).state, 'paused');
    assert.equal(cleanups, 1);
    const invalidated = await a.manager.list();
    assert.ok(invalidated.resources[0].usage.invalidatedAt);
    assert.equal(invalidated.resources[0].usage.bytes, firstA.resources[0].usage.bytes, 'previous result remains viewable');
    assert.equal(invalidated.workspaces[0].usage.invalidatedAt, undefined, 'unrelated workspace directory is not invalidated');
    blocked = false;
    await settle(a.manager, await a.manager.scan({}) as CacheTask);
    const updated = await a.manager.list();
    assert.ok(updated.resources[0].usage.bytes! < firstA.resources[0].usage.bytes!);
    assert.equal(updated.resources[0].usage.invalidatedAt, undefined);
    assert.equal((await b.manager.cleanup({ action: 'start', requestId: 'cross-project', previewId: preview.previewId })).taskId, cleaning.taskId);
    assert.equal(cleanups, 1);
  } finally { blocked = false; await b.close(); await a.close(); }
});

test('same-project cleanup remains available during a scan and no stale partial measurement is published', async () => {
  let blocked = false, entered = false;
  const f = await fixture({ measure: async (paths, options) => {
    if (blocked && paths[0] === f.data) {
      entered = true;
      await new Promise<void>(resolve => { if (options.signal.aborted) resolve(); else options.signal.addEventListener('abort', () => resolve(), { once: true }); });
      return { bytes: 999999999, state: 'ready' };
    }
    return measureCachePaths(paths, options);
  } });
  try {
    const cold = await addWorkspace(f, 'restart-pending');
    const first = await scan(f.manager); blocked = true;
    const scanning = await f.manager.scan({ force: true }) as CacheTask;
    while (!entered) await pause(5);
    const preview = await f.manager.cleanup({ action: 'preview', resourceId: first.resources[0].id });
    const cleaning = await f.manager.cleanup({ action: 'start', requestId: 'during-scan', previewId: preview.previewId }) as CacheTask;
    assert.equal((await settle(f.manager, scanning)).state, 'paused');
    assert.equal((await settle(f.manager, cleaning)).state, 'complete');
    const value = (await f.manager.list()).resources[0].usage;
    assert.equal(value.bytes, first.resources[0].usage.bytes); assert.ok(value.invalidatedAt);
    blocked = false;
    await f.manager.close();
    const walked = new Set<string>();
    const reopened = new CacheManagement(f.service.workspaces, { providers: [f.provider], hostRoot: join(f.root, 'host'), measure: async (paths, options) => {
      walked.add(paths[0]); return measureCachePaths(paths, options);
    } }); f.service.cacheManagement = reopened;
    await settle(reopened, await reopened.scan({}) as CacheTask);
    assert.ok((await reopened.list()).resources[0].usage.bytes! < first.resources[0].usage.bytes!);
    assert.ok(walked.has(cold), 'paused full-scan targets survive a restart after a newer cleanup receipt');
  } finally { await f.close(); }
});

test('selective rescans preserve cross-target hardlink deduplication and refresh overlapping roots as a cohort', async () => {
  let now = Date.now(); const counts = new Map<string, number>();
  const f = await fixture({ clock: () => now, measure: async (paths, options) => {
    counts.set(paths[0], (counts.get(paths[0]) || 0) + 1); return measureCachePaths(paths, options);
  } });
  try {
    const other = join(f.root, 'other-cache'); await mkdir(other);
    await link(join(f.data, 'blob'), join(other, 'linked'));
    const original = f.provider.discover.bind(f.provider);
    f.provider.discover = async context => {
      const [resource] = await original(context);
      return [{ ...resource, scope: 'global' }, { ...resource, scope: 'workspace', kind: 'cold-index', paths: [other], displayPath: other }];
    };
    const first = await scan(f.manager), cold = first.resources.find(row => row.kind === 'cold-index')!;
    await rm(join(f.data, 'blob')); now += 31 * MINUTE;
    await settle(f.manager, await f.manager.scan({}) as CacheTask);
    const next = await f.manager.list();
    assert.equal(next.resources.find(row => row.id === cold.id)!.usage.observedAt, cold.usage.observedAt);
    assert.equal(counts.get(other), 1);
    const actual = await measureCachePaths([f.data, other], { signal: new AbortController().signal });
    assert.equal(next.totalBytes, actual.bytes, 'the cold hardlink remains counted when its former owner is remeasured');
    assert.equal('accounting' in next.resources[0].usage, false, 'inode ledgers are not sent to the frontend');
    const nested = join(f.data, 'nested'); await mkdir(nested); await writeFile(join(nested, 'value'), Buffer.alloc(8192));
    f.provider.discover = async context => { const [resource] = await original(context); return [{ ...resource, scope: 'global' }, { ...resource, scope: 'workspace', kind: 'nested', paths: [nested], displayPath: nested }]; };
    await scan(f.manager); const count = counts.get(nested)!; now += 31 * MINUTE;
    await settle(f.manager, await f.manager.scan({}) as CacheTask);
    assert.equal(counts.get(nested), count + 1, 'overlapping targets share a deduplication checkpoint');
    const final = await f.manager.list();
    assert.equal(final.totalBytes, (await measureCachePaths([f.data], { signal: new AbortController().signal })).bytes);
  } finally { await f.close(); }
});

test('failures keep last successful size/time and back off instead of repeating on every open', async () => {
  let now = Date.now(), fail = false, attempts = 0;
  const f = await fixture({ clock: () => now, measure: async (paths, options) => {
    if (fail && paths[0] === f.data) { attempts++; return { bytes: 1, state: 'partial', error: 'permission denied' }; }
    return measureCachePaths(paths, options);
  } });
  try {
    const first = await scan(f.manager); now += 61 * MINUTE; fail = true;
    await settle(f.manager, await f.manager.scan({}) as CacheTask);
    const failed = await f.manager.list(); assert.equal(failed.resources[0].usage.bytes, first.resources[0].usage.bytes);
    assert.equal(failed.resources[0].usage.observedAt, first.resources[0].usage.observedAt);
    for (let n = 0; n < 4; n++) await f.manager.scan({});
    assert.equal(attempts, 1); now += 5 * MINUTE;
    await settle(f.manager, await f.manager.scan({}) as CacheTask); assert.equal(attempts, 2);
  } finally { await f.close(); }
});

test('refresh requests merge and a full refresh upgrades the existing selective task without a second walk', async () => {
  let now = Date.now(), blocked = false, release!: () => void;
  const counts = new Map<string, number>();
  const f = await fixture({ clock: () => now, latestCommitAt: workspace => workspace.id === 'hot' ? new Date(now).toISOString() : null,
    measure: async (paths, options) => {
      counts.set(paths[0], (counts.get(paths[0]) || 0) + 1);
      if (blocked && paths[0].endsWith('/hot')) await new Promise<void>(resolve => { release = resolve; });
      return measureCachePaths(paths, options);
    } });
  try {
    const hot = await addWorkspace(f, 'hot'), cold = await addWorkspace(f, 'cold');
    await scan(f.manager); now += 11 * MINUTE; blocked = true;
    const selective = await f.manager.scan({}) as CacheTask;
    while (!release) await pause(5);
    for (let n = 0; n < 3; n++) assert.equal((await f.manager.scan({ force: n === 2 })).taskId, selective.taskId);
    release(); await settle(f.manager, selective);
    assert.equal(counts.get(hot), 2); assert.equal(counts.get(cold), 2); assert.equal(counts.get(f.data), 2);
  } finally { release?.(); await f.close(); }
});

test('expired view demand pauses a queued scan without acquiring a lease or walking a directory', async () => {
  let now = Date.now(), release!: () => void, walks = 0;
  const f = await fixture({ clock: () => now, measure: async (paths, options) => { walks++; return measureCachePaths(paths, options); } });
  const lease = withCacheLease(join(f.root, 'host'), new AbortController().signal, () => new Promise<void>(resolve => { release = resolve; }));
  try {
    while (!release) await pause(5);
    const task = await f.manager.scan({ automatic: true, viewId: 'expired' }) as CacheTask;
    while ((await f.manager.task({ taskId: task.taskId })).phase !== 'measure') await pause(5);
    now += 46_000;
    assert.equal((await settle(f.manager, task)).state, 'paused'); assert.equal(walks, 0);
  } finally { release?.(); await lease; await f.close(); }
});

test('worker restarts and unchanged roster notifications do not rediscover fresh inventory', async () => {
  const f = await fixture();
  try {
    await scan(f.manager); await f.manager.close();
    let version = 'new-worker', discoveries = 0;
    const original = f.provider.discover.bind(f.provider);
    f.provider.discover = async context => { discoveries++; return original(context); };
    const reopened = new CacheManagement(f.service.workspaces, { providers: [f.provider], hostRoot: join(f.root, 'host'), rosterVersion: () => version });
    f.service.cacheManagement = reopened;
    assert.equal((await reopened.list()).stale, false);
    assert.equal((await reopened.scan({})).phase, 'fresh'); assert.equal(discoveries, 0);
    version = 'notification-without-roster-change';
    assert.equal((await reopened.scan({})).phase, 'fresh'); assert.equal(discoveries, 0);
    await addWorkspace(f, 'new-workspace'); version = 'actual-roster-change';
    const task = await reopened.scan({}) as CacheTask;
    await settle(reopened, task); assert.equal(discoveries, 1);
    assert.ok((await reopened.list()).workspaces.some(row => row.id === 'new-workspace'));
  } finally { await f.close(); }
});

test('coordination failure keeps previous results readable and records cleanup failure without executing it', async () => {
  const f = await fixture();
  try {
    const first = await scan(f.manager); await f.manager.close();
    const host = join(f.root, 'unavailable-host'); await mkdir(join(host, 'coordination.sqlite'), { recursive: true });
    const reopened = new CacheManagement(f.service.workspaces, { providers: [f.provider], hostRoot: host, assertIdle: async () => [f.configPath] });
    f.service.cacheManagement = reopened;
    const retained = await reopened.list(); assert.equal(retained.resources[0].usage.bytes, first.resources[0].usage.bytes);
    assert.ok(retained.errors.some(error => error.includes('coordination unavailable')));
    const preview = await reopened.cleanup({ action: 'preview', resourceId: first.resources[0].id });
    const task = await reopened.cleanup({ action: 'start', previewId: preview.previewId, requestId: 'coordination-failed' });
    assert.equal(task.state, 'failed'); assert.equal(f.cleanups(), 0);
    assert.equal((await reopened.task({ requestId: 'coordination-failed' })).state, 'failed');
  } finally { await f.close(); }
});

test('known build activity is recorded even before the cache page has ever been opened', async () => {
  const now = Date.now();
  const f = await fixture({ clock: () => now, latestCommitAt: () => new Date(now - 45 * DAY).toISOString() });
  try {
    f.manager.noteWorkspaceActivity('main');
    const activityPath = join(f.config.stateRoot, 'cache-management/activity.json');
    let saved: any;
    for (let n = 0; n < 200 && !saved; n++) { await pause(5); saved = await readFile(activityPath, 'utf8').then(JSON.parse).catch(() => undefined); }
    assert.ok(saved); assert.ok(Object.values(saved.workspaces).some((value: any) => value.changedAt === now));
    const result = await scan(f.manager);
    assert.equal(result.workspaces[0].usage.nextScanAt, now + 10 * MINUTE);
  } finally { await f.close(); }
});

test('read refreshes and statistics publications do not manufacture Workspace activity', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'wb-cache-activity-')));
  execFileSync('git', ['-C', root, 'init', '-q']);
  const callbacks = new Map<string, (...args: any[]) => void>(), changes: string[][] = [];
  const scheduler = new ObservationScheduler({ debounceMs: 1, subscribe: async (path, callback) => { callbacks.set(path, callback); return { unsubscribe: async () => {} }; } });
  scheduler.onActivity = ids => changes.push(ids);
  try {
    await scheduler.register('workspace', root);
    scheduler.force('workspace'); scheduler.statisticsChanged(root); await pause(20);
    assert.deepEqual(changes, [], 'cache invalidation and read refreshes are not new source activity');
    callbacks.get(root)!(null, [{ type: 'update', path: join(root, 'source.go') }]); await pause(20);
    assert.deepEqual(changes, [['workspace']], 'an observed source change is actual activity');
  } finally { await scheduler.close(); await rm(root, { recursive: true, force: true }); }
});

test('active scan status renews only its existing view and never starts another scan',async()=>{
 let at=Date.now(),release!:()=>void,measured=false,calls=0;const gate=new Promise<void>(r=>release=r);
 const f=await fixture({clock:()=>at,measure:async(paths,options)=>{calls++;if(!measured){measured=true;await gate;}return measureCachePaths(paths,options);}});
 try{
  const task=await f.manager.scan({action:'start',viewId:'live-statistics',automatic:true}) as CacheTask;while(!measured)await pause(5);
  const views=(f.manager as any).views as Map<string,{expires:number}>,first=views.get('live-statistics')!.expires;at=first-1;await f.service.handle('cache.list',{viewId:'live-statistics'});assert.ok(views.get('live-statistics')!.expires>first);at=first+1;
  release();const finished=await settle(f.manager,task);assert.ok(['complete','partial'].includes(finished.state),finished.error);const count=calls;at+=86400000;for(let i=0;i<10;i++)await f.manager.list({viewId:'live-statistics'});assert.equal(calls,count);assert.equal((await f.manager.task({taskId:task.taskId})).state,finished.state);
 }finally{release();await f.close();}
});
test('late status cannot revive a closed statistics view',async()=>{
 let at=Date.now(),release!:()=>void,measured=false;const gate=new Promise<void>(r=>release=r);
 const f=await fixture({clock:()=>at,measure:async(paths,options)=>{if(!measured){measured=true;await gate;}return measureCachePaths(paths,options);}});
 try{const task=await f.manager.scan({action:'start',viewId:'closed-statistics',automatic:true}) as CacheTask;while(!measured)await pause(5);await f.manager.scan({action:'pause',viewId:'closed-statistics'});at+=86400000;await f.service.handle('cache.list',{viewId:'closed-statistics'});assert.equal((f.manager as any).views.has('closed-statistics'),false);release();assert.equal((await settle(f.manager,task)).state,'paused');}
 finally{release();await f.close();}
});

test('leaving the last visible space view interrupts the current large directory unit before it completes', async()=>{
 let entered!:()=>void,walks=0,first=true;const running=new Promise<void>(r=>entered=r);
 const f=await fixture({measure:async(paths,options)=>{
  if(first){first=false;entered();for(let i=0;i<1000;i++){walks++;await pause(5);if(options.signal.aborted)throw Error('aborted');await options.yieldToForeground?.();}}
  return measureCachePaths(paths,options);
 }});
 try{const task=await f.manager.scan({action:'start',automatic:true,viewId:'visible-space'}) as CacheTask;await running;const at=Date.now();await f.manager.scan({action:'pause',viewId:'visible-space'});const stopped=await settle(f.manager,task);assert.equal(stopped.state,'paused');assert.ok(Date.now()-at<1500);assert.ok(walks<50,'does not finish the hidden directory walk');const before=walks;await pause(100);assert.equal(walks,before);const resumed=await f.manager.scan({action:'start',automatic:true,viewId:'new-space-view'}) as CacheTask;assert.equal((await settle(f.manager,resumed)).state,'complete');}
 finally{await f.close();}
});

test('workspace storage ordering keeps unknown values last, preserves ties and never changes the snapshot', () => {
  const rows = [null, 4, 12, 4, 0, null].map((bytes,id) => ({id,usage:{bytes}}));
  assert.deepEqual(rankByUsage(rows).map(row=>row.id), [2,1,3,4,0,5]);
  assert.deepEqual(rankByUsage(rows,true).map(row=>row.id), [4,1,3,2,0,5]);
  assert.deepEqual(rows.map(row=>row.id), [0,1,2,3,4,5]);
});
