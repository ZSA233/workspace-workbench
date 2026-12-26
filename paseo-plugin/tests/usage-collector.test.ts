import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { collect } from '../server/usage/collector.ts';
import { collectOpenCode } from '../server/usage/opencode.ts';
import { UsageStore, hour } from '../server/usage/store.ts';
import { count, type UsageInput } from '../shared/usage.ts';

const at = Date.UTC(2026, 11, 12);
const query: UsageInput = {
  projectConfig: 'p',
  action: 'query',
  zone: 'UTC',
  group: 'model',
  from: at - hour,
  to: at + hour,
};
const iso = (ms: number) => new Date(ms).toISOString();
const line = (type: string, payload: object, t = at) => JSON.stringify({ timestamp: iso(t), type, payload }) + '\n';
const child = line('session_meta', {
  id: 'child',
  forked_from_id: 'parent',
  session_id: 'root',
  timestamp: iso(at),
  account_scoped: true,
  creator_account_id: 'child-account',
});
const parent = line('session_meta', {
  id: 'parent',
  session_id: 'root',
  timestamp: iso(at - 1000),
  account_scoped: true,
  creator_account_id: 'other-account',
});
const response = (thread_id: string, response_id: string, t = at + 5) =>
  line(
    'token_usage_record',
    { thread_id, session_id: 'root', response_id, usage: { input_tokens: 4, output_tokens: 1 } },
    t,
  );
const countLine = line(
  'event_msg',
  {
    type: 'token_count',
    info: {
      total_token_usage: { input_tokens: 600, output_tokens: 10 },
      last_token_usage: { input_tokens: 200, output_tokens: 2 },
    },
  },
  at + 1,
);

function fixture(ctx: TestContext, provider = 'codex') {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'usage-collect-'));
  const store = new UsageStore(join(dir, 'stats.sqlite'));
  const id = provider + ':child';
  store.sessions([{ id, provider, project: 'p', wid: 'main', workspace: 'main', name: 'Main', agents: ['a'] }]);
  ctx.after(() => {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { store, id, dir };
}

test('a compressed fork keeps its own thread after the declared parent header, including nested session IDs', async (ctx) => {
  const { store, id, dir } = fixture(ctx);
  const path = join(dir, 'log.jsonl.zst');
  const text =
    child +
    parent +
    countLine +
    response('parent', 'inherited') +
    response('child', 'before', at - 1) +
    line('turn_context', { model: 'gpt-fork' }, at + 2) +
    response('child', 'r1') +
    response('child', 'r1') +
    response('root', 'other') +
    response('child', 'r2');
  writeFileSync(path, zstdCompressSync(text));
  assert.equal(await collect(store, id, path, false), Buffer.byteLength(text));
  assert.equal(await collect(store, id, path, false), 0);
  const result = store.query(query);
  assert.equal(count(result.total), 10);
  assert.equal(result.rows[0].label, 'gpt-fork');
  assert.equal(result.errors, 0);
  assert.doesNotMatch(JSON.stringify(store.state(id)), /child-account|other-account|"parent"|"root"/);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM usage_responses').get()!.n, 2);
});

test('a deferred parent header is checked across reads and unrelated headers cannot replace verified history', async (ctx) => {
  const { store, id, dir } = fixture(ctx);
  const path = join(dir, 'log.jsonl');
  writeFileSync(path, child);
  await collect(store, id, path, false);
  appendFileSync(path, parent + response('child', 'r1'));
  await collect(store, id, path, false);
  assert.equal(count(store.query(query).total), 5);
  const saved = store.state(id);
  for (const bad of [
    child + line('session_meta', { id: 'stranger' }) + response('child', 'r2'),
    parent + child + response('child', 'r3'),
    child + parent + countLine + response('parent', 'no-child'),
    line('session_meta', { id: 'child' }) + parent + response('child', 'unrelated'),
  ]) {
    writeFileSync(path, bad);
    await assert.rejects(collect(store, id, path, false), /identity/);
    assert.deepEqual(store.state(id), saved);
    assert.equal(count(store.query(query).total), 5);
  }
});

test('OpenCode recovers a transient read failure without requiring another message', async (ctx) => {
  const { store, id, dir } = fixture(ctx, 'opencode');
  const path = join(dir, 'messages.sqlite');
  const db = new DatabaseSync(path);
  db.exec('CREATE TABLE message(id TEXT,session_id TEXT,time_created INTEGER,data TEXT)');
  db.prepare("INSERT INTO message VALUES('a','child',?,?)").run(
    at,
    JSON.stringify({
      role: 'assistant',
      time: { completed: at },
      tokens: {
        input: 2,
        output: 3,
        cache: { read: 0, write: 0 },
        reasoning: 0,
        total: 5,
      },
    }),
  );
  db.close();
  assert.equal(await collectOpenCode(store, id, path), 1);
  store.status(id, 'error');
  assert.equal(await collectOpenCode(store, id, path), 0);
  assert.equal(store.query(query).errors, 0);
  assert.equal(count(store.query(query).total), 5);
});

test('unfinished OpenCode rows do not hide later completions, including equal timestamps, restart and reverse completion', async (ctx) => {
  const { store, id, dir } = fixture(ctx, 'opencode');
  const path = join(dir, 'messages.sqlite');
  const db = new DatabaseSync(path);
  ctx.after(() => db.close());
  db.exec(`CREATE TABLE message(id TEXT PRIMARY KEY,session_id TEXT,time_created INTEGER,data TEXT);
    CREATE INDEX session_rows ON message(session_id,time_created,id)`);
  const put = db.prepare('INSERT OR REPLACE INTO message VALUES(?,?,?,?)');
  const write = (key: string, completed: boolean, input: number, session = 'child') =>
    put.run(
      key,
      session,
      at,
      JSON.stringify({
        role: 'assistant',
        modelID: 'gpt-m',
        time: completed ? { completed: at + input } : {},
        ignored: 'UNSTORED_TEXT',
        tokens: { input, output: 2, reasoning: 1, cache: { read: 4, write: 1 }, total: input + 8 },
      }),
    );
  write('a', false, 2);
  write('b', true, 12);
  write('c', false, 22);
  write('d', true, 32);
  write('other', true, 90, 'other');
  assert.equal(await collectOpenCode(store, id, path), 2);
  assert.equal(count(store.query(query).total), 60);
  assert.equal(store.query(query).errors, 1);
  assert.equal(await collectOpenCode(store, id, path), 0);
  assert.doesNotMatch(JSON.stringify(store.state(id)), /UNSTORED_TEXT/);
  const reloaded = new UsageStore(join(dir, 'stats.sqlite'));
  try {
    write('c', true, 22);
    write('e', true, 42);
    assert.equal(await collectOpenCode(reloaded, id, path), 2);
    assert.equal(count(reloaded.query(query).total), 140);
    assert.equal(reloaded.query(query).errors, 1);
    write('a', true, 2);
    assert.equal(await collectOpenCode(reloaded, id, path), 1);
    assert.equal(count(reloaded.query(query).total), 150);
    assert.equal(reloaded.query(query).errors, 0);
    assert.equal(await collectOpenCode(reloaded, id, path), 0);
    assert.equal(reloaded.db.prepare('SELECT count(*) AS n FROM usage_events').get()!.n, 5);
  } finally {
    reloaded.db.close();
  }
});

test('OpenCode isolates malformed usage and preserves incomplete rows across a page boundary', async (ctx) => {
  const { store, id, dir } = fixture(ctx, 'opencode');
  const path = join(dir, 'messages.sqlite');
  const db = new DatabaseSync(path);
  ctx.after(() => db.close());
  db.exec('CREATE TABLE message(id TEXT PRIMARY KEY,session_id TEXT,time_created INTEGER,data TEXT)');
  const put = db.prepare("INSERT OR REPLACE INTO message VALUES(?,'child',?,?)");
  const add = (i: number, waiting = false) =>
    put.run(
      String(i),
      at + i,
      JSON.stringify({
        role: 'assistant',
        time: waiting ? {} : { completed: at + i },
        tokens: i === 45 ? 'unusable' : { input: 1, output: 2, cache: { read: 0, write: 0 }, reasoning: 1, total: 4 },
      }),
    );
  for (let i = 0; i < 135; i++) add(i, i === 4 || i === 127);
  assert.equal(await collectOpenCode(store, id, path), 132);
  assert.equal(count(store.query(query).total), 132 * 4);
  add(4);
  add(127);
  assert.equal(await collectOpenCode(store, id, path), 2);
  assert.equal(count(store.query(query).total), 134 * 4);
  assert.equal(store.query(query).errors, 1);
});

test('OpenCode bounds unfinished positions and resumes before a hidden completion when a slot opens', async (ctx) => {
  const { store, id, dir } = fixture(ctx, 'opencode');
  const path = join(dir, 'messages.sqlite');
  const db = new DatabaseSync(path);
  ctx.after(() => db.close());
  db.exec('CREATE TABLE message(id TEXT PRIMARY KEY,session_id TEXT,time_created INTEGER,data TEXT)');
  const put = db.prepare("INSERT OR REPLACE INTO message VALUES(?,'child',?,?)");
  const add = (i: number, done: boolean) =>
    put.run(
      String(i),
      at + i,
      JSON.stringify({
        role: 'assistant',
        time: done ? { completed: at + i } : {},
        tokens: { input: 3, output: 2, cache: { read: 0, write: 0 }, reasoning: 0 },
      }),
    );
  for (let i = 0; i < 130; i++) add(i, i === 129);
  assert.equal(await collectOpenCode(store, id, path), 0);
  assert.equal(store.state(id).pending.length, 128);
  assert.equal(store.state(id).last, '127');
  assert.deepEqual(store.query(query).issues, [{ provider: 'opencode', code: 'waiting', count: 1 }]);
  assert.equal(await collectOpenCode(store, id, path), 0);
  add(64, true);
  assert.equal(await collectOpenCode(store, id, path), 2);
  assert.equal(store.state(id).last, '129');
  assert.equal(store.state(id).pending.length, 128);
  assert.equal(count(store.query(query).total), 10);
  for (let i = 0; i < 129; i++) add(i, true);
  assert.equal(await collectOpenCode(store, id, path), 128);
  assert.equal(await collectOpenCode(store, id, path), 0);
  assert.equal(count(store.query(query).total), 650);
  assert.equal(store.query(query).issues, undefined);
});

test('invalid message JSON cannot block later OpenCode rows or import non-assistant text when repaired', async (ctx) => {
  const { store, id, dir } = fixture(ctx, 'opencode');
  const path = join(dir, 'messages.sqlite');
  const db = new DatabaseSync(path);
  ctx.after(() => db.close());
  db.exec('CREATE TABLE message(id TEXT PRIMARY KEY,session_id TEXT,time_created INTEGER,data TEXT)');
  const put = db.prepare("INSERT OR REPLACE INTO message VALUES(?,'child',?,?)");
  const payload = (role: string) =>
    JSON.stringify({
      role,
      private: 'unrelated-user-text',
      time: { completed: at },
      tokens: { input: 7, output: 2, cache: { read: 0, write: 0 }, reasoning: 0 },
    });
  put.run('a', at, '{');
  put.run('b', at, '{');
  put.run('c', at, payload('assistant'));
  assert.equal(await collectOpenCode(store, id, path), 1);
  assert.equal(count(store.query(query).total), 9);
  assert.equal(store.state(id).pending.length, 2);
  put.run('b', at, payload('assistant'));
  assert.equal(await collectOpenCode(store, id, path), 1);
  put.run('a', at, payload('user'));
  assert.equal(await collectOpenCode(store, id, path), 0);
  assert.equal(count(store.query(query).total), 18);
  assert.equal(store.query(query).errors, 0);
  assert.equal(store.state(id).pending, undefined);
  assert.doesNotMatch(JSON.stringify(store.state(id)), /unrelated-user-text/);
});

test('a header-only replacement keeps the last verified Codex data until the new log has usage', async (ctx) => {
  const { store, id, dir } = fixture(ctx);
  const path = join(dir, 'old.jsonl');
  const next = join(dir, 'rotated.jsonl');
  writeFileSync(path, child + response('child', 'initial'));
  await collect(store, id, path, false);
  const cursor = store.state(id);
  writeFileSync(next, child);
  await assert.rejects(collect(store, id, next, false), /usage_not_ready/);
  assert.deepEqual(store.state(id), cursor);
  assert.equal(count(store.query(query).total), 5);
  appendFileSync(next, response('child', 'initial') + response('child', 'new'));
  await collect(store, id, next, false);
  assert.equal(await collect(store, id, next, false), 0);
  assert.equal(count(store.query(query).total), 10);
});

test('Codex replaces a damaged checkpoint only after verifying the source and compares the raw prior value', async (ctx) => {
  const { store, id, dir } = fixture(ctx);
  const path = join(dir, 'log.jsonl');
  writeFileSync(path, child + response('child', 'initial'));
  await collect(store, id, path, false);
  store.db.prepare("UPDATE usage_sources SET state='{' WHERE sid=?").run(id);
  writeFileSync(path, parent + response('parent', 'foreign'));
  await assert.rejects(collect(store, id, path, false), /usage_identity_mismatch/);
  assert.equal(count(store.query(query).total), 5);
  writeFileSync(path, child + response('child', 'initial') + response('child', 'new'));
  await collect(store, id, path, false);
  assert.equal(count(store.query(query).total), 10);
  store.db.prepare('UPDATE usage_sources SET state=? WHERE sid=?').run(JSON.stringify(store.state(id), null, 2), id);
  appendFileSync(path, response('child', 'after'));
  await collect(store, id, path, false);
  assert.equal(count(store.query(query).total), 15);
  assert.equal(await collect(store, id, path, false), 0);
});

test('OpenCode revisits completed rows with late counters or identity and clears the gap exactly once', async (ctx) => {
  const { store, id, dir } = fixture(ctx, 'opencode');
  const path = join(dir, 'messages.sqlite');
  const db = new DatabaseSync(path);
  ctx.after(() => db.close());
  db.exec('CREATE TABLE message(id TEXT PRIMARY KEY,session_id TEXT,time_created INTEGER,data TEXT)');
  const put = db.prepare("INSERT OR REPLACE INTO message VALUES(?,'child',?,?)");
  const tokens = { input: 2, output: 3, cache: { read: 1, write: 0 }, reasoning: 0, total: 6 };
  const add = (key: string, overrides = {}) =>
    put.run(key, at, JSON.stringify({ role: 'assistant', time: { completed: at }, tokens, ...overrides }));
  add('a', { tokens: null });
  add('b', { tokens: { ...tokens, total: 999 } });
  add('c', { role: null });
  add('d', { role: undefined });
  add('e');
  await collectOpenCode(store, id, path);
  assert.equal(count(store.query(query).total), 6);
  assert.equal(store.state(id).pending.length, 4);
  assert.equal(await collectOpenCode(store, id, path), 0);
  add('d', { role: 'user' });
  add('c');
  add('b');
  add('a');
  assert.equal(await collectOpenCode(store, id, path), 3);
  assert.equal(count(store.query(query).total), 24);
  assert.equal(store.query(query).errors, 0);
  assert.equal(await collectOpenCode(store, id, path), 0);
  store.db.prepare("UPDATE usage_sources SET state='{' WHERE sid=?").run(id);
  db.exec("DELETE FROM message WHERE id <> 'd'");
  await collectOpenCode(store, id, path);
  assert.equal(count(store.query(query).total), 24);
  assert.equal(store.query(query).errors, 1);
  add('a');
  add('e');
  assert.equal(await collectOpenCode(store, id, path), 2);
  assert.equal(count(store.query(query).total), 12);
  assert.equal(store.query(query).errors, 0);
});
