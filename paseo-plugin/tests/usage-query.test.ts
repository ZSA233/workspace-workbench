import assert from 'node:assert/strict';
import { test } from 'node:test';
import { count, type UsageInput } from '../shared/usage.ts';
import { day, hour, UsageStore, type Event } from '../server/usage/store.ts';

const start = Date.UTC(2026, 2, 29);
const event = (at: number, input: number, model = 'gpt-a'): Event => ({
  at,
  model,
  input,
  output: 1,
  vendor: 'OpenAI',
  reason: null,
  write: null,
  read: 1,
});

function fixture() {
  const store = new UsageStore(':memory:');
  const events: Event[] = [];
  for (let i = 0; i < 8 * 24; i++) {
    if (i === 4 || i === 8 || i === 39) continue;
    for (const minute of [0, 14, 15, 29, 30, 59]) {
      events.push(event(start + i * hour + minute * 60_000, i + minute + 1));
    }
  }
  for (const [id, provider, project] of [
    ['codex:a', 'codex', 'p'],
    ['codex:b', 'codex', 'q'],
    ['opencode:c', 'opencode', 'p'],
  ]) {
    store.sessions([{ id, provider, project, workspace: 'w', wid: 'w', name: 'Example', agents: [id] }]);
    store.stage(id, [...events, event(start + 15 * 60_000, 700, 'other')]);
    store.commit(id, {}, true);
  }
  store.set('providers', '["codex"]');
  return { store, events };
}

test('fractional-offset charts batch time boundaries, retain filters and use indexed range reads', (ctx) => {
  const { store, events } = fixture();
  ctx.after(() => store.db.close());
  const sql: string[] = [];
  const prepare = store.db.prepare.bind(store.db);
  ctx.mock.method(store.db, 'prepare', (query: string) => {
    sql.push(query);
    return prepare(query);
  });
  const q: UsageInput = {
    projectConfig: 'p',
    action: 'query',
    scope: 'host',
    group: 'model',
    filters: { model: 'gpt-a' },
    from: start + 1000,
    to: start + 7 * day + 25 * 60_000,
    zone: 'Asia/Kathmandu',
    interval: 'hour',
  };
  const r = store.query(q);
  const expected = new Map<number, number>();
  for (const e of events) {
    if (e.at < q.from || e.at >= q.to) continue;
    const key = Math.floor((e.at + 45 * 60_000) / hour);
    expected.set(key, (expected.get(key) || 0) + 2 * count(e));
  }
  assert.deepEqual(r.trend.map(count), [...expected.values()]);
  assert.equal(
    count(r.total),
    [...expected.values()].reduce((a, b) => a + b),
  );
  assert.ok(sql.length <= 12, `unexpected SQL count: ${sql.length}`);
  const plans = sql
    .filter((text) => text.includes('usage_events'))
    .flatMap((text) =>
      prepare('EXPLAIN QUERY PLAN ' + text)
        .all()
        .map((row) => String(row.detail)),
    );
  assert.ok(
    plans.some((row) => row.includes('USING INDEX times')),
    plans.join('\n'),
  );
  assert.ok(!plans.some((row) => row.startsWith('SCAN e ')), plans.join('\n'));
});

test('local days, months, repeated hours and scope filters match an independent event tally', (ctx) => {
  const { store, events } = fixture();
  ctx.after(() => store.db.close());
  for (const zone of ['Asia/Kolkata', 'Asia/Kathmandu', 'Australia/Lord_Howe', 'America/St_Johns', 'Europe/Paris']) {
    for (const interval of ['hour', 'day', 'month'] as const) {
      const fmt = new Intl.DateTimeFormat('en-GB', {
        timeZone: zone,
        year: 'numeric',
        month: 'numeric',
        day: interval === 'month' ? undefined : 'numeric',
        hour: interval === 'hour' ? 'numeric' : undefined,
        timeZoneName: interval === 'hour' ? 'shortOffset' : undefined,
      });
      const r = store.query({
        projectConfig: 'p',
        action: 'query',
        scope: 'session',
        agentId: 'codex:a',
        from: start,
        to: start + 8 * day,
        zone,
        interval,
        filters: { model: 'gpt-a', vendor: 'OpenAI' },
      });
      const expected = new Map<string, number>();
      for (const e of events) {
        const key = fmt.format(e.at);
        expected.set(key, (expected.get(key) || 0) + count(e));
      }
      assert.deepEqual(r.trend.map(count), [...expected.values()], zone + ' ' + interval);
      assert.equal(
        r.trend.reduce((sum, row) => sum + count(row), 0),
        count(r.total),
      );
    }
  }
});
