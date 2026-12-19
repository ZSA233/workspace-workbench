import assert from 'node:assert/strict';
import test from 'node:test';
import { onlineManager, QueryClient, QueryObserver } from '@tanstack/react-query';
import { hostReadOptions } from '../shared/observation-policy.ts';
import { observationQueryOptions, taskQueryOptions } from '../client/observation-content.ts';
import { repositoryQueryKeys } from '../client/repository-refresh-client.ts';
import { publishRefresh } from '../client/observation-publication.ts';

test('offline WebView still reads the selected Git history and session through Paseo', async t => {
  const online = onlineManager.isOnline();
  const client = new QueryClient();
  client.mount();
  onlineManager.setOnline(false);

  const input = {workspaceId:'work', repoPath:'two', historyMode:'branch', maxCommits:50, scope:'working'};
  const keys = repositoryQueryKeys('project', input);
  let gitCalls = 0;
  const git = new QueryObserver(client, {
    ...observationQueryOptions, queryKey: keys.refresh,
    queryFn: async () => {
      gitCalls++;
      return {regions:{graph:{state:'ready', phase:'complete', result:{nodes:[{sha:'abc'}]}}}};
    },
  });
  const session = new QueryObserver(client, {
    ...hostReadOptions, queryKey:['workbench-organizer','project','session'],
    queryFn: async () => ({workspaceKeys:['work']}),
  });
  const task = new QueryObserver(client, {
    ...taskQueryOptions, queryKey:['workspace-prepare'], queryFn:async()=>true,
  });
  const ordinary = new QueryObserver(client, {queryKey:['unrelated'], queryFn:async()=>true});
  t.after(() => {
    for (const query of [git, session, task, ordinary]) query.destroy();
    client.unmount();
    client.clear();
    onlineManager.setOnline(online);
  });
  git.subscribe(({data}) => { if (data) publishRefresh(client, 'project', input, data); });
  session.subscribe(() => {});
  task.subscribe(() => {});
  ordinary.subscribe(() => {});
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(client.getQueryData(keys.graph), {ok:true,result:{nodes:[{sha:'abc'}]}});
  assert.deepEqual(session.getCurrentResult().data?.workspaceKeys, ['work']);
  assert.equal(task.getCurrentResult().fetchStatus, 'paused');
  assert.equal(ordinary.getCurrentResult().fetchStatus, 'paused');
  assert.equal(onlineManager.isOnline(), false);
  await git.refetch();
  assert.equal(gitCalls, 2);
  onlineManager.setOnline(true);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(gitCalls, 2);
  assert.equal(ordinary.getCurrentResult().data, true);
});

test('a real RPC failure settles once and a visible session recovers on reconnect', async t => {
  const online = onlineManager.isOnline();
  const client = new QueryClient();
  client.mount();
  let calls = 0;
  const options = {
    ...hostReadOptions, queryKey:['workbench-organizer','project','session'],
    queryFn: async () => { if (++calls === 1) throw Error('host unreachable'); return 'recovered'; },
  };
  const session = new QueryObserver(client, {...options, enabled:false});
  t.after(() => { session.destroy(); client.unmount(); client.clear(); onlineManager.setOnline(online); });
  onlineManager.setOnline(false);
  session.subscribe(() => {});
  assert.equal(calls, 0);
  session.setOptions({...options, enabled:true});
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
  assert.equal(session.getCurrentResult().status, 'error');
  assert.equal(session.getCurrentResult().fetchStatus, 'idle');
  onlineManager.setOnline(true);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(calls, 2);
  assert.equal(session.getCurrentResult().data, 'recovered');
});
