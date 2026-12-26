import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { collect } from '../server/usage/collector.ts';
import { day, hour, UsageStore, type Session } from '../server/usage/store.ts';
import { count, type UsageInput } from '../shared/usage.ts';

const session: Session = {
  id: 'codex:test',
  project: 'project',
  workspace: 'main',
  wid: 'main',
  name: 'Main',
  provider: 'codex',
  agents: ['agent'],
};
const midnight = Date.UTC(2026, 11, 24);
const usage = { input_tokens: 40, output_tokens: 5, cached_input_tokens: 7 };
const row = (type: string, payload: object, at: number) =>
  JSON.stringify({ type, payload, timestamp: new Date(at).toISOString() }) + '\n';
const response = (response_id: string, at: number, model = 'gpt-a') =>
  row('token_usage_record', { thread_id: 'test', response_id, model, usage }, at);
const completed = (at: number) =>
  row('event_msg', { type: 'token_count', info: { last_token_usage: usage, total_token_usage: usage } }, at);
const query = (from: number, to: number): UsageInput => ({
  action: 'query',
  group: 'model',
  projectConfig: session.project,
  zone: 'UTC',
  interval: 'hour',
  from,
  to,
});

for (const crossing of [midnight, midnight + 3 * hour]) {
  test(
    'a delayed completion and new responses in one append count once across ' +
      (crossing === midnight ? 'midnight' : 'an hour'),
    async (ctx) => {
      const dir = mkdtempSync(join(realpathSync(tmpdir()), 'usage-crossing-'));
      const path = join(dir, 'test.jsonl'),
        db = join(dir, 'usage.sqlite');
      let store = new UsageStore(db);
      ctx.after(() => {
        store.db.close();
        rmSync(dir, { recursive: true, force: true });
      });
      store.sessions([session]);
      writeFileSync(
        path,
        row('session_meta', { id: 'test' }, crossing - 5000) +
          response('earlier', crossing - 4000) +
          response('late', crossing - 1000),
      );
      await collect(store, session.id, path, false);
      store.db.close();
      store = new UsageStore(db);
      appendFileSync(
        path,
        completed(crossing + 1000) +
          response('next', crossing + 2000) +
          response('other', crossing + 3000, 'gpt-b') +
          response('next', crossing + 4000),
      );
      await collect(store, session.id, path, false);
      assert.equal(await collect(store, session.id, path, false), 0);
      const detail = store.query(query(crossing, crossing + 60000));
      assert.equal(count(detail.total), 135);
      assert.deepEqual(store.query(query(crossing, crossing + hour)).total, detail.total);
      const full = store.query(query(midnight - day, midnight + day));
      assert.equal(count(full.total), 180);
      assert.equal(full.total.read, 28);
      assert.equal(full.total.reason, null);
      assert.equal(
        full.trend.reduce((sum, v) => sum + count(v), 0),
        count(full.total),
      );
      assert.equal(count(store.query(query(crossing - hour, crossing)).total), 45);
      assert.equal(
        store.query({ ...query(midnight, midnight + day), action: 'overview', agentId: 'agent' }).session,
        180,
      );
    },
  );
}

test('repair resumes after interruption, corrects only Codex rollups, and leaves valid batches untouched', (ctx) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'usage-repair-'));
  const db = join(dir, 'usage.sqlite');
  let store = new UsageStore(db);
  ctx.after(() => {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const event = {
    at: midnight,
    model: 'gpt-a',
    vendor: 'OpenAI',
    input: 23,
    output: 1,
    read: null,
    write: null,
    reason: 0,
  };
  const ids = [...Array.from({ length: 20 }, (_, n) => 'codex:' + String(n).padStart(2, '0')), 'opencode:last'];
  store.sessions(ids.map((id) => ({ ...session, id, provider: id.split(':')[0], agents: [] })));
  for (const id of ids) {
    store.stage(id, [event]);
    store.commit(id, { untouched: id, format: 2 }, true);
  }
  store.db.exec(`
    UPDATE usage_hourly SET input=46,read=0 WHERE sid IN ('codex:00','codex:19','opencode:last');
    UPDATE usage_daily SET reason=NULL,output=2 WHERE sid='codex:19';
    CREATE TRIGGER reject_unnecessary_updates BEFORE UPDATE ON usage_hourly
      WHEN OLD.input = NEW.input BEGIN SELECT RAISE(ABORT,'unnecessary update'); END;
    CREATE TRIGGER interrupt_repair BEFORE UPDATE ON usage_daily BEGIN SELECT RAISE(ABORT,'interrupt'); END;
  `);
  assert.equal(store.repairRollups(), false);
  assert.throws(() => store.repairRollups(), /interrupt/);
  assert.equal(store.db.prepare("SELECT input FROM usage_hourly WHERE sid='codex:19'").get()!.input, 46);
  store.db.close();
  store = new UsageStore(db);
  store.db.exec('DROP TRIGGER interrupt_repair');
  const q = query(midnight, midnight + day);
  assert.equal(store.query(q).total.output, 22);
  assert.equal(store.repairRollups(), false);
  assert.equal(store.repairRollups(), true);
  const changes = () => store.db.prepare('SELECT total_changes() AS n').get()!.n;
  const before = changes();
  assert.equal(store.repairRollups(), true);
  assert.equal(changes(), before);
  assert.equal(store.query(q).total.output, 21);
  for (const id of ids) {
    assert.deepEqual(store.state(id), { untouched: id, format: 2 });
    for (const table of ['usage_hourly', 'usage_daily', 'usage_events']) {
      const row = store.db.prepare(`SELECT input,output,read,reason FROM ${table} WHERE sid=?`).get(id)!;
      const excluded = table === 'usage_hourly' && id === 'opencode:last';
      assert.deepEqual({ ...row }, { input: excluded ? 46 : 23, output: 1, read: excluded ? 0 : null, reason: 0 });
    }
  }
});

test('conflicting project bindings cannot replace a title or add a foreign alias to a verified native session', () => {
  const store = new UsageStore(':memory:');
  try {
    store.sessions([{ ...session, title: 'original' }]);
    store.stage(session.id, [
      { at: midnight, input: 1, output: 1, model: 'm', vendor: 'v', read: null, write: null, reason: null },
    ]);
    store.commit(session.id, { format: 2 }, true);
    store.sessions([{ ...session, project: 'foreign', title: 'unrelated', agents: ['foreign-agent'] }]);
    const q = { ...query(midnight, midnight + day), group: 'session' as const };
    assert.match(store.query(q).rows[0].label, /original/);
    assert.equal(store.query({ ...q, scope: 'session', agentId: 'foreign-agent' }).rows.length, 0);
    assert.equal(store.query({ ...q, projectConfig: 'foreign' }).rows.length, 0);
    assert.equal(count(store.query({ ...q, scope: 'host' }).total), 2);
  } finally {
    store.db.close();
  }
});

test('unchanged discovery retains cached results while aliases, titles and external generation commits invalidate them', (ctx) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'usage-generation-'));
  const path = join(dir, 'db'),
    store = new UsageStore(path),
    peer = new UsageStore(path);
  ctx.after(() => {
    peer.db.close();
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const event = { at: midnight, input: 5, output: 2, model: 'm', vendor: 'v', read: null, write: null, reason: null };
  const q = { ...query(midnight, midnight + day), group: 'session' as const };
  store.sessions([session]);
  store.stage(session.id, [event]);
  store.commit(session.id, { format: 2 }, true);
  const first = store.query(q);
  store.sessions([session]);
  assert.equal(store.query(q), first);
  store.sessions([{ ...session, title: 'updated' }]);
  assert.match(store.query(q).rows[0].label, /updated/);
  const alias = { ...q, scope: 'session' as const, agentId: 'second' };
  assert.equal(count(store.query(alias).total), 0);
  store.sessions([{ ...session, title: 'updated', agents: ['second'] }]);
  assert.equal(count(store.query(alias).total), 7);
  peer.stage(session.id, [event]);
  peer.commit(session.id, { format: 2, next: 1 }, false);
  assert.equal(count(store.query(alias).total), 14);
});
