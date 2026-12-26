import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DiffReadTasks } from '../server/backend/diff-read-tasks.ts';
import { HtmlPreviews } from '../server/backend/html-preview.ts';
import { ObservationScheduler } from '../server/backend/observation-scheduler.ts';
import type { HtmlSnapshot } from '../shared/html-preview.ts';

test('diff leases and HTML expiry wake only while they own retained work', async (ctx) => {
  const tasks = new DiffReadTasks(),
    previews = new HtmlPreviews();
  ctx.after(async () => {
    await tasks.close();
    previews.close();
  });
  const files = {
    key: 'w:instance',
    read: async () => ({ bytes: Buffer.from('<p>demo</p>'), version: '1' }),
    stat: async () => '1',
  };
  for (let i = 0; i < 2; i++) {
    assert.equal(Reflect.get(tasks, 'timer'), undefined);
    assert.equal(Reflect.get(previews, 'timer'), undefined);
    const result = await tasks.start(
      'key',
      'request',
      async () => ({ patch: 'text' }),
      5000,
      JSON.stringify({ workspace: 'w' }),
    );
    assert.equal(result.state, 'ready');
    const preview = (await previews.request(files, 'index.html', {
      action: 'create',
      requestId: 'create-' + i,
    })) as HtmlSnapshot;
    assert.ok(Reflect.get(tasks, 'timer'));
    assert.ok(Reflect.get(previews, 'timer'));
    tasks.retireWorkspace('w');
    if (i === 0) await previews.request(files, 'index.html', { action: 'release', snapshotId: preview.snapshotId });
    else previews.retire('w:');
    assert.equal(Reflect.get(tasks, 'timer'), undefined);
    assert.equal(Reflect.get(previews, 'timer'), undefined);
  }
});

test('failed subscriptions without a watcher are forgotten after lease and retention expiry', async (ctx) => {
  const root = mkdtempSync(join(tmpdir(), 'wb-missing-'));
  const scheduler = new ObservationScheduler({ leaseMs: 10, retentionMs: 20 });
  ctx.after(async () => {
    await scheduler.close();
    rmSync(root, { recursive: true, force: true });
  });
  const clock = Date.now();
  const time = ctx.mock.method(Date, 'now', () => clock);
  await scheduler.register('w', join(root, 'missing'));
  assert.deepEqual(scheduler.health().issues, ['repository_missing']);
  time.mock.mockImplementation(() => clock + 1000);
  scheduler.versions([]);
  assert.equal(scheduler.health().workspaceRegistrations, 0);
  assert.equal(scheduler.health().repositories, 0);
  assert.deepEqual(scheduler.health().issues, []);
});

for (const reason of ['retirement', 'lease expiry'])
  test(
    `delayed watcher ${reason} cannot detach a new subscription at the same path`,
    { timeout: 5000 },
    async (ctx) => {
      let clock = Date.now();
      ctx.mock.method(Date, 'now', () => clock);
      const { execFileSync } = await import('node:child_process');
      const { realpathSync } = await import('node:fs');
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'wb-watch-generation-')));
      execFileSync('git', ['init', '-q', root]);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let retiring!: () => void;
      const retired = new Promise<void>((resolve) => {
        retiring = resolve;
      });
      const subscriptions: Array<{ path: string; update: () => void; closed: boolean }> = [];
      const scheduler = new ObservationScheduler({
        debounceMs: 1,
        leaseMs: 30000,
        retentionMs: 120000,
        subscribe: async (path, callback) => {
          const entry = {
            path,
            update: () => callback(null, [{ type: 'update', path: join(root, 'file') }]),
            closed: false,
          };
          subscriptions.push(entry);
          return {
            unsubscribe: async () => {
              if (entry === subscriptions[0]) {
                retiring();
                await gate;
              }
              entry.closed = true;
            },
          };
        },
      });
      ctx.after(async () => {
        release();
        await scheduler.close();
        rmSync(root, { recursive: true, force: true });
      });
      await scheduler.register('w', root);
      await scheduler.register('shared', root);
      assert.equal(subscriptions.length, 2);
      scheduler.retireWorkspace('shared');
      assert.equal(scheduler.health().watchedDirectories, 2);
      if (reason === 'retirement') {
        scheduler.retireWorkspace('w');
        scheduler.activateWorkspace('w');
      } else {
        clock += 31000;
        scheduler.versions([]);
      }
      await retired;
      await scheduler.register('w', root);
      release();
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(subscriptions.length, 4);
      assert.equal(scheduler.health().watchedDirectories, 2);
      const previous = scheduler.token(root);
      subscriptions[0].update();
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(scheduler.token(root), previous);
      subscriptions[2].update();
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.notEqual(scheduler.token(root), previous);
    },
  );
