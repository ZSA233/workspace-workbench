import { test } from 'node:test';
import assert from 'node:assert/strict';
import { realpathSync, appendFileSync, writeFileSync, rmSync, mkdtempSync } from 'node:fs';
import { zstdCompressSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UsageStore, hour, type Session } from '../server/usage/store.ts';
import { collect } from '../server/usage/collector.ts';
import { attribute } from '../server/usage/catalog.ts';
import { normalize, digest } from '../server/usage/quota.ts';
import { parseTime, range, stamp } from '../client/resources/usage-range.ts';
import { count, usageRpc, type UsageInput } from '../shared/usage.ts';

const t = Date.UTC(2026, 10, 1, 5, 20);
const s: Session = {
  id: 'codex:example',
  project: 'proj',
  workspace: 'wk',
  wid: 'wid',
  name: 'Main workspace',
  provider: 'codex',
  agents: ['a', 'b'],
};
const query: UsageInput = {
  projectConfig: 'proj',
  zone: 'Asia/Shanghai',
  action: 'query',
  from: t - 2 * hour,
  to: t + 24 * hour,
  group: 'model',
  interval: 'hour',
};
const record = (type: string, payload: object, at = t) =>
  JSON.stringify({ type, timestamp: new Date(at).toISOString(), payload }) + '\n';
const meta = record('session_meta', { id: 'example', account_scoped: true, creator_account_id: 'private' });
const turn = (model: string) => record('turn_context', { model });
const tokens = (n: number, at = t) =>
  record(
    'event_msg',
    {
      type: 'token_count',
      info: {
        total_token_usage: { input_tokens: n, output_tokens: n, cached_input_tokens: n, reasoning_output_tokens: n },
      },
      rate_limits: {
        limit_id: 'codex',
        primary: { window_minutes: 10080, used_percent: 20, resets_at: t / 1000 + 86400 },
      },
    },
    at,
  );
test('append, checkpoint, partial line, restart, repeated usage, switching model and archived replacement', async (ctx) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'wb-usage-')),
    db = join(dir, 'db'),
    path = join(dir, 'file.jsonl');
  let store = new UsageStore(db);
  ctx.after(() => {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  store.sessions([s]);
  const q = normalize(
    'codex:private',
    'codex',
    { status: 'available', windows: [{ id: 'weekly', label: 'Week', usedPct: 50 }] },
    t + 5000,
    true,
  );
  store.saveQuotas(q, 'ready');
  const first = meta + turn('gpt-demo') + tokens(10) + tokens(10) + turn('glm-test');
  const tail = tokens(25, t + hour);
  writeFileSync(path, first + tail.slice(0, 3));
  await collect(store, s.id, path);
  assert.equal(count(store.query(query).total), 20);
  assert.equal(await collect(store, s.id, path), 0);
  store.db.close();
  store = new UsageStore(db);
  appendFileSync(path, tail.slice(3));
  assert.equal(await collect(store, s.id, path), Buffer.byteLength(tail));
  const r = usageRpc.output.parse(store.query(query));
  assert.deepEqual(
    r.rows.map((row) => [row.label, count(row)]),
    [
      ['glm-test', 30],
      ['gpt-demo', 20],
    ],
  );
  assert.equal(r.total.read, 25);
  assert.equal(r.total.reason, 25);
  assert.equal(r.total.write, null);
  assert.equal(store.query({ ...query, action: 'history', quotaKey: q[0].key }).history.length, 3);
  assert.equal(JSON.stringify(store.state(s.id)).includes('private'), false);
  const overview = store.query({ ...query, action: 'overview', agentId: 'b', workspaceId: 'wid' });
  assert.equal(overview.session, 50);
  assert.equal(overview.workspace, 50);
  assert.equal(
    count(
      store.query({
        ...query,
        filters: { workspace: 'wk', model: 'glm-test', provider: 'codex', session: s.id, vendor: '智谱' },
      }).total,
    ),
    30,
  );
  assert.equal(count(store.query({ ...query, projectConfig: 'other' }).total), 0);
  const archive = path + '.zst';
  writeFileSync(archive, zstdCompressSync(first + tail));
  await collect(store, s.id, archive);
  assert.equal(await collect(store, s.id, archive), 0);
  assert.equal(count(store.query(query).total), 50);
  writeFileSync(path, meta + tokens(4));
  await collect(store, s.id, path);
  assert.equal(count(store.query(query).total), 8);
  store.saveQuotas([], 'disabled');
  assert.equal(store.query({ ...query, action: 'history', quotaKey: q[0].key }).history.length, 0);
});
test('minute boundaries, day, half-hour zone, DST fallback, month and dimension totals agree', () => {
  const store = new UsageStore(':memory:');
  store.sessions([s]);
  const times = [t, t + 10 * 60000, t + hour, t + 11 * hour, t + 24 * hour];
  store.stage(
    s.id,
    times.map((at) => ({ at, model: 'm', vendor: 'v', input: 5, output: 5, read: 0, reason: null, write: null })),
  );
  store.commit(s.id, {}, true);
  const q = { ...query, from: t, to: t + hour };
  assert.equal(count(store.query(q).total), 20);
  assert.equal(store.query({ ...q, zone: 'Asia/Kolkata' }).trend.length, 2);
  const dst = store.query({ ...query, zone: 'America/New_York' }).trend;
  assert.notEqual(dst[0].label, dst[1].label);
  assert.equal(dst.length, 3);
  for (const interval of ['hour', 'day', 'month'] as const) {
    const r = store.query({ ...query, interval });
    assert.equal(count(r.total), 40);
    assert.equal(
      r.trend.reduce((n, x) => n + count(x), 0),
      40,
    );
  }
  assert.equal(store.query({ ...query, interval: 'day' }).trend.length, 2);
  assert.ok(Number.isNaN(parseTime('2026-02-29 00:00')));
  assert.equal(stamp(parseTime('2026-12-14 18:00')), '2026-12-14 18:00');
  assert.equal(range('最近 3 小时', t).from, t - 3 * hour);
  store.db.close();
});
test('fork baseline does not charge inherited events and unverified files cannot replace usage', async (ctx) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'wb-usage-')),
    path = join(dir, 'x'),
    store = new UsageStore(':memory:');
  ctx.after(() => {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  store.sessions([s]);
  writeFileSync(
    path,
    record('session_meta', { id: 'example', forked_from_id: 'parent', timestamp: new Date(t).toISOString() }) +
      tokens(500, t - 100) +
      tokens(503, t + 500),
  );
  await collect(store, s.id, path);
  assert.equal(count(store.query(query).total), 6);
  writeFileSync(path, record('session_meta', { id: 'wrong' }) + tokens(550));
  await assert.rejects(collect(store, s.id, path), /identity/);
  assert.equal(count(store.query(query).total), 6);
});
test('stable host identities separate quota windows, unavailable reports preserve snapshots', () => {
  const store = new UsageStore(':memory:');
  const windows = [
    { id: 'weekly', label: 'Week', usedPct: 20 },
    { id: 'five_hour', label: '5h', remainingPct: 44 },
  ];
  const a = normalize('codex:A', 'codex', { status: 'available', windows }, t, true);
  assert.equal(a[0].key, digest('codex:A') + ':weekly');
  store.saveQuotas(a, 'ready');
  store.saveQuotas(a, 'ready');
  store.saveQuotas([], 'error');
  assert.equal(store.query({ ...query, action: 'history', quotaKey: a[0].key }).history.length, 1);
  const b = normalize('codex:B', 'codex', { status: 'available', windows }, t + hour, true);
  store.saveQuotas(b, 'ready');
  assert.equal(store.query({ ...query, action: 'history', quotaKey: a[0].key }).history.length, 0);
  store.db.close();
});
test('most specific directory, identical native aliases and conflicting workspaces', () => {
  const roots = [
    { root: '/r', project: 'p', workspace: 'main', wid: 'main', name: 'Main' },
    { root: '/r/w', project: 'p', workspace: 'nested', wid: 'w', name: 'Work' },
  ];
  const data = { roots, bindings: new Map(), projects: [] };
  const a = { id: '1', provider: 'codex', cwd: '/r/w/x', runtimeInfo: { sessionId: 's' } };
  const rows = attribute([a, { ...a, id: '2' }], data);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].workspace, 'nested');
  assert.equal(attribute([a, { ...a, id: '2', cwd: '/r' }], data)[0].workspace, 'conflict');
  assert.equal(attribute([{ ...a, cwd: '/repo' }], data).length, 0);
});

import { DatabaseSync } from 'node:sqlite';
import { collectOpenCode } from '../server/usage/opencode.ts';
test('OpenCode: index only completed messages once, count cached input and reasoning once, hide disabled sources', async (ctx) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'wb-usage-')),
    path = join(dir, 'messages.db');
  const db = new DatabaseSync(path),
    store = new UsageStore(':memory:');
  ctx.after(() => {
    db.close();
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  db.exec('CREATE TABLE message(id TEXT,session_id TEXT,time_created INTEGER,data TEXT)');
  const id = 'opencode:demo';
  store.sessions([{ ...s, id, provider: 'opencode' }]);
  const row = {
    role: 'assistant',
    modelID: 'claude-example',
    time: { completed: t },
    tokens: { input: 10, output: 2, reasoning: 1, cache: { read: 5, write: 2 }, total: 20 },
  };
  const add = db.prepare("INSERT INTO message VALUES(?,'demo',?,?)");
  add.run('1', t, JSON.stringify(row));
  add.run('2', t, JSON.stringify({ ...row, time: {} }));
  assert.equal(await collectOpenCode(store, id, path), 1);
  assert.equal(count(store.query(query).total), 20);
  db.prepare("UPDATE message SET data=? WHERE id='2'").run(JSON.stringify(row));
  assert.equal(await collectOpenCode(store, id, path), 1);
  assert.equal(await collectOpenCode(store, id, path), 0);
  assert.equal(count(store.query(query).total), 40);
  store.set('providers', '["codex"]');
  assert.equal(count(store.query(query).total), 0);
  store.set('providers', '["opencode"]');
  assert.equal(count(store.query(query).total), 40);
});
test('pending agent identities are resolved without double counting', () => {
  const store = new UsageStore(':memory:');
  store.sessions([{ ...s, id: 'codex:pending:a', agents: ['a'] }]);
  store.sessions([s]);
  store.stage(s.id, [{ at: t, model: 'm', vendor: 'v', input: 10, output: 5, reason: null, read: null, write: null }]);
  store.commit(s.id, {}, true);
  const r = store.query({ ...query, action: 'overview', agentId: 'a' });
  assert.equal(r.session, 15);
  assert.equal(r.pending, 0);
  store.db.close();
});

import { refreshQuotas } from '../server/usage/quota.ts';
test('modern and legacy quota APIs: reuse cooldown, omit account labels, keep identity-free reports out of history', async () => {
  const store = new UsageStore(':memory:');
  let calls = 0;
  const windows = [{ id: 'weekly', label: 'Week', usedPct: 12 }];
  const modern = {
    getLastServerInfoMessage: () => ({ features: { usageSources: true } }),
    async listUsageReports() {
      calls++;
      return {
        reports: [
          {
            id: 'codex:user-private',
            sourceId: 'codex',
            account: { label: 'private-label' },
            report: { status: 'available', windows },
            fetchedAt: new Date(t).toISOString(),
          },
        ],
      };
    },
  };
  const legacy = {
    providers: {
      listUsage: async () => ({
        providers: [{ providerId: 'codex', displayName: 'secret', status: 'available', windows }],
        fetchedAt: new Date(t).toISOString(),
      }),
    },
  };
  const run = (client: unknown) =>
    refreshQuotas(
      store,
      client as Parameters<typeof refreshQuotas>[1],
      legacy as unknown as Parameters<typeof refreshQuotas>[2],
    );
  await run(modern);
  await run(modern);
  assert.equal(calls, 1);
  assert.doesNotMatch(store.setting('quotas'), /private/);
  const report = store.query(query).quotas[0];
  assert.equal(report.remaining, 88);
  assert.ok(report.stable);
  store.set('nextQuota', '0');
  await run({ getLastServerInfoMessage: () => ({ features: {} }) });
  assert.equal(store.query(query).quotas[0].stable, false);
  assert.doesNotMatch(store.setting('quotas'), /secret/);
  store.db.close();
});

test('concurrent generations cannot commit an already consumed batch; titles stay out of persisted session rows', () => {
  const store = new UsageStore(':memory:');
  store.sessions([{ ...s, title: 'session display' }]);
  const batch = [{ at: t, model: 'm', vendor: 'v', input: 20, output: 2, read: null, reason: null, write: null }];
  store.stage(s.id, batch);
  store.commit(s.id, { offset: 100 }, false, false, '');
  store.stage(s.id, batch);
  assert.throws(() => store.commit(s.id, { offset: 100 }, false, false, ''), /superseded/);
  assert.equal(count(store.query(query).total), 22);
  assert.match(store.query({ ...query, group: 'session' }).rows[0].label, /session display/);
  assert.doesNotMatch(JSON.stringify(store.db.prepare('SELECT * FROM usage_sessions').all()), /session display/);
  store.db.close();
});

test('host sums distinct projects and unassigned sessions, keeping project, workspace and agent scopes separate', () => {
  const store = new UsageStore(':memory:');
  try {
    const local = { ...s, id: 'codex:outside', project: '', workspace: 'unknown', wid: '', name: '未归属', agents: [] };
    const other = { ...s, id: 'codex:other', project: '/other/.workspace-workbench/project.json', agents: ['other'] };
    const second = { ...s, id: 'codex:second', workspace: 'wk2', wid: 'wid2', agents: ['second'] };
    const all = [s, second, other, local];
    store.sessions(all);
    all.forEach((session, i) => {
      store.stage(session.id, [
        {
          at: t,
          input: (i + 1) * 10,
          output: 1,
          model: 'gpt-demo',
          vendor: 'OpenAI',
          read: null,
          reason: null,
          write: null,
        },
      ]);
      store.commit(session.id, {}, true);
    });
    const q = { ...query, scope: 'host' as const, group: 'project' as const };
    const total = store.query(q);
    assert.equal(count(total.total), 104);
    assert.equal(count(total.trend[0]), 104);
    assert.deepEqual(
      total.rows.map((r) => [r.label, count(r)]),
      [
        ['未归属', 41],
        ['proj', 32],
        ['other', 31],
      ],
    );
    assert.ok(!JSON.stringify(total).includes('project.json'));
    const byWorkspace = store.query({ ...q, group: 'workspace' });
    assert.equal(byWorkspace.rows.length, 4);
    for (const group of ['project', 'workspace', 'session'] as const) {
      for (const r of store.query({ ...q, group }).rows) {
        assert.equal(count(store.query({ ...q, group: 'model', filters: { [group]: r.key } }).total), count(r));
      }
    }
    assert.equal(count(store.query(query).total), 32);
    assert.equal(count(store.query({ ...query, scope: 'workspace', workspaceId: s.wid }).total), 11);
    assert.equal(count(store.query({ ...query, scope: 'session', agentId: 'second' }).total), 21);
    for (const agentId of [undefined, 'other'])
      assert.equal(count(store.query({ ...query, scope: 'session', agentId }).total), 0);
    const summary = store.query({ ...q, action: 'overview', workspaceId: s.wid, agentId: 'a' });
    assert.equal(summary.session, 11);
    assert.equal(summary.workspace, 11);
    store.sessions([{ ...local, project: 'proj', workspace: 'wk', wid: 'wid', agents: ['cli'] }]);
    store.sessions([local]);
    assert.equal(count(store.query(query).total), 73);
    assert.equal(count(store.query(q).total), 104);
  } finally {
    store.db.close();
  }
});

test('Codex response records include compaction, suppress repeated snapshots and migrate an old cursor once', async (ctx) => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'wb-usage-')),
    file = join(root, 'rollout.jsonl'),
    db = join(root, 'db');
  let store = new UsageStore(db);
  ctx.after(() => {
    store.db.close();
    rmSync(root, { recursive: true, force: true });
  });
  store.sessions([s]);
  const usage = (
    response_id: string,
    model: string,
    input_tokens: number,
    output_tokens: number,
    thread_id = 'example',
  ) => record('token_usage_record', { response_id, model, usage: { input_tokens, output_tokens }, thread_id });
  const compressed = usage('compact', 'gpt-a', 450154, 3751);
  const log =
    meta +
    turn('gpt-a') +
    usage('regular', 'gpt-a', 10, 10) +
    tokens(10) +
    compressed +
    tokens(10) +
    usage('inherited', 'gpt-a', 600, 1, 'parent');
  writeFileSync(file, log);
  store.stage(s.id, [
    { at: t, model: 'gpt-a', vendor: 'OpenAI', input: 10, output: 10, read: null, reason: null, write: null },
  ]);
  store.commit(s.id, { offset: Buffer.byteLength(log) }, true);
  store.markLegacyCodex(2);
  assert.equal(store.query(query).pending, 1);
  assert.equal(count(store.query(query).total), 20);
  assert.equal(await collect(store, s.id, file), Buffer.byteLength(log));
  assert.equal(count(store.query(query).total), 453925);
  assert.equal(store.query(query).pending, 0);
  store.db.close();
  store = new UsageStore(db);
  const suffix = compressed + usage('second', 'gpt-b', 12, 8) + tokens(20);
  appendFileSync(file, suffix);
  assert.equal(await collect(store, s.id, file), Buffer.byteLength(suffix));
  assert.equal(await collect(store, s.id, file), 0);
  assert.deepEqual(
    store.query(query).rows.map((r) => [r.label, count(r)]),
    [
      ['gpt-a', 453925],
      ['gpt-b', 20],
    ],
  );
  const archive = file + '.zst';
  writeFileSync(archive, zstdCompressSync(log + suffix));
  await collect(store, s.id, archive);
  assert.equal(count(store.query(query).total), 453945);
});

test('completion snapshot crossing midnight moves one response between buckets even after restart', async (ctx) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'usage-time-')),
    db = join(dir, 'db'),
    file = join(dir, 'log');
  let store = new UsageStore(db);
  ctx.after(() => {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  store.sessions([s]);
  const at = Date.UTC(2026, 10, 2),
    usage = { input_tokens: 42, output_tokens: 9 };
  const first = meta + record('token_usage_record', { response_id: 'r1', thread_id: 'example', usage }, at - 1000);
  const second = record(
    'event_msg',
    { type: 'token_count', info: { last_token_usage: usage, total_token_usage: usage } },
    at + 1000,
  );
  writeFileSync(file, first);
  await collect(store, s.id, file);
  const oneDay = { ...query, from: at - 86400000, to: at };
  assert.equal(count(store.query(oneDay).total), 51);
  store.db.close();
  store = new UsageStore(db);
  appendFileSync(file, second);
  await collect(store, s.id, file);
  assert.equal(count(store.query(oneDay).total), 0);
  assert.equal(count(store.query({ ...query, from: at, to: at + 86400000 }).total), 51);
  assert.equal(count(store.query({ ...query, from: at, to: at + hour }).total), 51);
  assert.equal(count(store.query({ ...query, from: at, to: at + 60000 }).total), 51);
  assert.equal(count(store.query(query).total), 51);
  const archive = file + '.zst';
  writeFileSync(archive, zstdCompressSync(first + second));
  await collect(store, s.id, archive);
  assert.equal(count(store.query({ ...query, from: at, to: at + hour }).total), 51);
});
