import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, mkdirSync, writeFileSync, utimesSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UsageQueue } from '../server/usage/queue.ts';
import { UsageStore } from '../server/usage/store.ts';
import { attribute, locate, type Log } from '../server/usage/catalog.ts';
import { codexFormat } from '../server/usage/collector.ts';
import { mapBounded } from '../server/bounded-map.ts';

const log: Log = { path: 'log.jsonl', file: 'device:inode', size: 99, mtime: 111.75 };

test('full census skips only unchanged verified logs and preserves error recovery, rotation and live promotions', (ctx) => {
  const store = new UsageStore(':memory:');
  ctx.after(() => store.db.close());
  const files = new Map<string, Log>();
  for (const name of ['same', 'active', 'error', 'replaced', 'resized', 'touched', 'legacy', 'partial']) {
    const id = 'codex:' + name;
    store.commit(id, { ...log, format: name === 'legacy' ? 1 : codexFormat }, true, name === 'partial');
    files.set(id, log);
  }
  store.status('codex:error', 'error');
  store.markLegacyCodex(codexFormat);
  files.set('codex:replaced', { ...log, file: 'new' });
  files.set('codex:resized', { ...log, size: 100 });
  files.set('codex:touched', { ...log, mtime: 111.751 });
  files.set('opencode:new', { path: 'db', mtime: 0 });
  const queue = new UsageQueue();
  queue.prioritize('codex:active', { ...log, path: 'old' });
  queue.prioritize('removed:session', log);
  queue.discover(files, store.indexedCodex(codexFormat));
  assert.deepEqual(queue.take(), ['codex:active', log]);
  const pending = [];
  while (queue.size) pending.push(queue.take()![0]);
  assert.deepEqual(pending, [
    'codex:touched',
    'codex:error',
    'codex:replaced',
    'codex:resized',
    'codex:legacy',
    'opencode:new',
  ]);
  assert.equal(queue.take(), undefined);
});

test('a sustained stream of live jobs cannot starve history, and promotion never duplicates a log', () => {
  const queue = new UsageQueue();
  queue.discover(
    new Map([
      ['backfill', log],
      ['live', log],
    ]),
  );
  queue.prioritize('live', log);
  queue.prioritize('live', { ...log, size: 999 });
  assert.equal(queue.size, 2);
  assert.equal(queue.take()![1].size, 999);
  let processed = false;
  for (let i = 0; i < 12; i++) {
    queue.prioritize('live', log);
    if (queue.take()![0] === 'backfill') processed = true;
  }
  assert.ok(processed);
});

test('log discovery keeps the newest regular file and ignores symlinks and unrequested identities', async (ctx) => {
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'usage-locate-'));
  const old = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  ctx.after(() => {
    if (old === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = old;
    rmSync(home, { recursive: true, force: true });
  });
  const session = '00123456-1234-1234-1234-123456789abc';
  const active = join(home, 'sessions', '2026', '12', '26');
  const archived = join(home, 'archived_sessions');
  mkdirSync(active, { recursive: true });
  mkdirSync(archived);
  const path = join(archived, 'copy-' + session + '.jsonl.zst');
  writeFileSync(join(active, 'log-' + session + '.jsonl'), 'first');
  writeFileSync(path, 'newer');
  utimesSync(path, 2000000000, 2000000000);
  symlinkSync(path, join(active, 'log-' + '1' + session.slice(1) + '.jsonl'));
  assert.equal((await locate(new Set())).size, 0);
  const logs = await locate();
  assert.equal(logs.size, 1);
  assert.equal(logs.get('codex:' + session)?.path, path);
  assert.equal(logs.get('codex:' + session)?.size, 5);
  assert.ok(logs.get('codex:' + session)?.file);
  assert.equal((await locate(new Set(['codex:missing']))).size, 0);
});

test('workspace attribution respects nested projects, creator ambiguity and excluded manual bindings', () => {
  const main = { root: '/a', project: 'a', wid: 'main', name: 'Main', workspace: 'main' };
  const child = { ...main, root: '/a/b', project: 'b' };
  const first = { ...child, root: '/a/b/c', wid: 'one', workspace: 'one', creator: 'creator' };
  const second = { ...first, root: '/a/b/d', wid: 'two', workspace: 'two' };
  const data = { roots: [main, child, first, second], bindings: new Map(), projects: [] };
  const agent = { id: 'creator', cwd: '/a/b/src', workspaceId: 'w', provider: 'codex' };
  assert.equal(attribute([agent], data)[0].workspace, 'conflict');
  assert.equal(attribute([{ ...agent, cwd: '/a/b/c/src' }], data)[0].workspace, 'one');
  data.bindings.set(JSON.stringify(['w', false]), [first]);
  assert.equal(attribute([agent], data)[0].workspace, 'two');
  assert.equal(attribute([{ ...agent, cwd: '/a/b-other' }], data)[0].project, 'a');
  assert.equal(attribute([{ ...agent, cwd: '/another' }], data).length, 0);
});

test('bounded readers refill slots as they finish, preserve order and stop admitting work after errors', async () => {
  const calls: number[] = [];
  let release!: () => void;
  const pending = new Promise<void>((r) => {
    release = r;
  });
  const result = await mapBounded([0, 1, 2, 3], 2, async (value) => {
    calls.push(value);
    if (!value) await pending;
    if (value === 3) release();
    return value + 1;
  });
  assert.deepEqual(calls, [0, 1, 2, 3]);
  assert.deepEqual(result, [1, 2, 3, 4]);
  await assert.rejects(
    mapBounded([1], 0, async (x) => x),
    /invalid_concurrency/,
  );
  const admitted: number[] = [];
  await assert.rejects(
    mapBounded([0, 1, 2, 3], 2, async (x) => {
      admitted.push(x);
      if (!x) throw Error('stop');
      return x;
    }),
    /stop/,
  );
  assert.deepEqual(admitted, [0, 1]);
});
