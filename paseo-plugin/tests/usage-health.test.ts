import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UsageStore } from '../server/usage/store.ts';
import { readFailure } from '../server/usage/health.ts';
import { agentCensus } from '../server/usage/catalog.ts';
import { usageRpc, type UsageInput } from '../shared/usage.ts';

const input: UsageInput = {
  projectConfig: 'p',
  action: 'query',
  scope: 'project',
  zone: 'UTC',
  from: 0,
  to: 3600000,
};
const session = (id: string, project = 'p', wid = 'main') => ({
  id,
  project,
  wid,
  name: 'Example',
  workspace: wid,
  provider: id.split(':')[0],
  agents: [id + '-agent'],
});

test('collection issues are grouped by source within scope and never expose untrusted exception or session details', (ctx) => {
  const store = new UsageStore(':memory:');
  ctx.after(() => store.db.close());
  store.sessions([
    session('codex:private-a'),
    session('codex:private-b'),
    session('codex:pending:private-c'),
    session('codex:private-d', 'other'),
    session('codex:private-e', 'p', 'other'),
    session('opencode:private-f'),
    session('other:private-g'),
  ]);
  for (const id of ['codex:private-a', 'codex:private-b'])
    store.status(id, 'error', readFailure(Error('usage_identity_mismatch')));
  store.status('codex:private-d', 'error', readFailure(Error('usage_file_changed')));
  store.status('codex:private-e', 'error', readFailure(Error('/secret/path/file.jsonl')));
  store.status('other:private-g', 'unsupported');
  store.commit('opencode:private-f', { pending: [[1, 'secret-message']] }, true, true);
  store.set('syncError', '1');
  const result = usageRpc.output.parse(store.query(input));
  assert.equal(result.errors, 5);
  assert.equal(result.pending, 1);
  assert.deepEqual(result.unsupported, ['other']);
  assert.deepEqual(result.issues?.map((x) => [x.provider, x.code, x.count]).sort(), [
    ['codex', 'identity', 2],
    ['codex', 'pending-session', 1],
    ['codex', 'read', 1],
    ['opencode', 'waiting', 1],
    ['paseo', 'discovery', 1],
  ]);
  assert.doesNotMatch(JSON.stringify(result), /private|secret|path|message|jsonl|agent/);
  store.set('syncError', '');
  store.set('providers', '["codex"]');
  const workspace = store.query({ ...input, scope: 'workspace', workspaceId: 'main' });
  assert.equal(workspace.errors, 2);
  assert.deepEqual(workspace.unsupported, []);
  const one: UsageInput = { ...input, scope: 'session', agentId: 'codex:private-a-agent' };
  assert.deepEqual(store.query(one).issues, [{ provider: 'codex', code: 'identity', count: 1 }]);
  store.status('codex:private-a', 'error', readFailure(Object.assign(Error('hidden'), { code: 'ENOENT' })));
  assert.deepEqual(store.query(one).issues, [{ provider: 'codex', code: 'missing', count: 1 }]);
  store.recovered('codex:private-a');
  assert.equal(store.query(one).issues, undefined);
  assert.equal(store.query(one).errors, 0);
  assert.equal(store.query({ ...input, scope: 'host' }).issues?.find((r) => r.code === 'changed')?.count, 1);
});

test('a malformed checkpoint is not trusted for skipping work and cannot break other sessions', (ctx) => {
  const store = new UsageStore(':memory:');
  ctx.after(() => store.db.close());
  for (const id of ['codex:damaged', 'codex:other', 'opencode:damaged']) {
    store.sessions([session(id)]);
    store.commit(id, { file: 'file', format: 2, size: 1, mtime: 1 }, true, true);
  }
  store.db.exec("UPDATE usage_sources SET state='{' WHERE sid LIKE '%damaged'");
  assert.deepEqual([...store.indexedCodex(2).keys()], ['codex:other']);
  store.markLegacyCodex(2);
  const result = store.query(input);
  assert.equal(result.pending, 1);
  assert.equal(result.errors, 2);
  assert.ok(result.issues?.some(({ provider, code }) => provider === 'opencode' && code === 'partial'));
});

test('session discovery handles a final page, a missing cursor, a cycle and a bounded incomplete census', async () => {
  for (const [cursors, complete, calls] of [
    [['a', 'b', 'done'], true, 3],
    [['a', null], false, 2],
    [['a', 'b', 'a'], false, 3],
    [Array.from({ length: 110 }, (_, i) => String(i)), false, 100],
  ] as const) {
    let n = 0;
    const result = await agentCensus(async (cursor) => {
      assert.equal(cursor, cursors[n - 1]);
      const nextCursor = cursors[n++];
      return {
        entries: [{ agent: { id: String(n), provider: 'codex', cwd: '/' } }],
        pageInfo: { hasMore: nextCursor !== 'done', nextCursor },
      };
    });
    assert.equal(n, calls);
    assert.equal(result.complete, complete);
    assert.equal(result.agents.length, calls);
  }
});
