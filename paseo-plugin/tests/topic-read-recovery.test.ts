import test from 'node:test';
import assert from 'node:assert/strict';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { recoverTopicReads } from '../client/topic-read-recovery.ts';

function fixture() {
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const subscriptions: Array<() => void> = [], order: string[] = [];
  const add = async (key: string[], error: string | undefined = 'Transport closed', active = true) => {
    let calls = 0, online = !error;
    const queryFn = async () => { calls++; order.push(key[0]); if (!online) throw Error(error); return 'current'; };
    cache.setQueryData(key, 'cached');
    await cache.fetchQuery({ queryKey: key, queryFn, staleTime: 0 }).catch(() => {});
    const observer = new QueryObserver(cache, { queryKey: key, queryFn, retry: false,
      staleTime: Infinity, refetchOnMount: false, retryOnMount: false });
    if (active) subscriptions.push(observer.subscribe(() => {}));
    return { key, calls: () => calls, restore: () => { online = true; } };
  };
  return { cache, add, order, close: () => { subscriptions.forEach(stop => stop()); cache.clear(); } };
}

test('online recovery restores metadata before current active reads and preserves frozen copies', async () => {
  const f = fixture();
  try {
    const connection = await f.add(['communications-connection', 'project']);
    const group = await f.add(['archive-group-chat', 'scope', 'group']);
    const pending = await f.add(['requirements-operations', 'scope']);
    const other = await f.add(['archive-group-chat', 'other-scope']);
    const inactive = await f.add(['archive-topic', 'scope', 'inactive'], 'Transport closed', false);
    const forbidden = await f.add(['requirements-list', 'scope'], 'service_http_403');
    const write = await f.add(['requirements-operation', 'scope']);
    for (const query of [connection, group, pending, other, inactive, forbidden, write]) query.restore();
    f.order.length = 0;
    await recoverTopicReads(f.cache, 'project', 'scope', () => true);
    assert.deepEqual(f.order, ['communications-connection', 'archive-group-chat', 'requirements-operations']);
    assert.equal(f.cache.getQueryData(group.key), 'current');
    assert.equal(f.cache.getQueryData(other.key), 'cached');
    for (const query of [other, inactive, forbidden, write]) assert.equal(query.calls(), 1);
    assert.equal(f.cache.getQueryState(forbidden.key)?.status, 'error');
  } finally { f.close(); }
});

test('healthy heartbeat signals do not create requests or refetch healthy lists', async () => {
  const f = fixture();
  try {
    const healthy = await f.add(['archive-group-chat', 'scope'], '');
    f.order.length = 0;
    for (let i = 0; i < 25; i++) await recoverTopicReads(f.cache, 'project', 'scope', () => true);
    assert.deepEqual(f.order, []); assert.equal(healthy.calls(), 1);
  } finally { f.close(); }
});

test('failed metadata, hidden panels and changed scopes cannot revive archive reads', async () => {
  const f = fixture();
  try {
    const connection = await f.add(['communications-connection', 'project']);
    const group = await f.add(['archive-group-chat', 'scope']); group.restore();
    await recoverTopicReads(f.cache, 'project', 'scope', () => true);
    assert.equal(connection.calls(), 2); assert.equal(group.calls(), 1);
    connection.restore();
    await recoverTopicReads(f.cache, 'project', 'scope', () => false);
    assert.equal(connection.calls(), 2); assert.equal(group.calls(), 1);
    let checks = 0;
    await recoverTopicReads(f.cache, 'project', 'scope', () => ++checks === 1);
    assert.equal(connection.calls(), 3); assert.equal(group.calls(), 1);
  } finally { f.close(); }
});
