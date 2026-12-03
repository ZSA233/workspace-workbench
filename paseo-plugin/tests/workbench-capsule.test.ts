import test from 'node:test';
import assert from 'node:assert/strict';
import { createCapsuleRegistration } from '../client/capsule-registration.ts';
import { ConversationFocus } from '../client/composer-context.ts';
import { readNativeConversationContext, type NativeFileModules } from '../client/native-file-context.ts';
import { defaultOverviewFields, overviewProject, overviewRows, overviewSelection, saveOverviewFields } from '../client/workbench-overview.ts';
import { observerSettings } from '../shared/settings.ts';
import { sessionSelectionKey } from '../client/session-navigation.ts';

test('one visible capsule survives repeated snapshots and replaces/removes ownership without a session roster', () => {
  const active = new Set(), calls: any[] = [];
  const capsule = createCapsuleRegistration({ addComposerPill: contribution => {
    assert.equal(active.size, 0); active.add(contribution.agentId); calls.push(contribution);
    return { update() { throw Error('unexpected'); }, remove() { active.delete(contribution.agentId); } };
  } }, () => () => null);
  for (let i = 0; i < 200; i++) {
    const context = { serverId: 'host', workspaceId: 'workspace', agentId: 'visible-' + i };
    capsule.select(context); capsule.select({ ...context }); assert.equal(active.size, 1);
  }
  assert.equal(calls.length, 200); assert.equal(calls[0].button.label, 'Workbench');
  assert.equal(calls[0].button.behavior.kind, 'popover');
  capsule.select(undefined); assert.equal(active.size, 0);
  capsule.close(); capsule.select({ serverId: 'host', workspaceId: 'w', agentId: 'late' }); assert.equal(active.size, 0);
});

test('focus adapter reads only a visible chat and fails closed on ambiguous panes, sheets or host shapes', () => {
  const tab = (agentId: string) => ({ tabId: agentId, target: { kind: 'agent', agentId } });
  const main: any = { id: 'main', focusedTabId: 'a', tabs: [tab('a'), tab('hidden-tab')] };
  const explorer: any = { id: 'explorer', focusedTabId: 'wb', tabs: [{ tabId: 'wb', target: { kind: 'plugin' } }] };
  const state: any = { layoutByWorkspace: { key: { focusedPaneId: 'main', root: { kind: 'group', group: { children: [main, explorer].map(pane => ({ kind: 'pane', pane })) } } } }, sheetsByWorkspace: {} };
  const modules: NativeFileModules = { layouts: { getState: () => state, subscribe: () => () => {} },
    sessions: { getState: () => ({ sessions: { host: { workspaces: new Map([['w', { id: 'w' }]]) } } }), subscribe: () => () => {} },
    route: () => ({ serverId: 'host', workspaceId: 'w' }), workspaceKey: () => 'w', persistenceKey: () => 'key' };
  const read = () => readNativeConversationContext(modules, '/');
  assert.deepEqual(read(), { serverId: 'host', workspaceId: 'w', agentId: 'a' });
  state.layoutByWorkspace.key.focusedPaneId = 'explorer'; assert.equal(read()?.agentId, 'a');
  explorer.tabs = [tab('b')]; explorer.focusedTabId = 'b'; state.layoutByWorkspace.key.focusedPaneId = 'unknown'; assert.equal(read(), undefined);
  explorer.hidden = true; assert.equal(read()?.agentId, 'a');
  state.sheetsByWorkspace.key = [{ tab: { target: { kind: 'file', path: 'file' } } }]; assert.equal(read(), undefined);
  state.sheetsByWorkspace.key = [{ tab: tab('sheet-agent') }]; assert.equal(read()?.agentId, 'sheet-agent');
  modules.route = () => ({ serverId: 'other', workspaceId: 'w' }); assert.equal(read(), undefined);
});

test('focus publication changes once per identity and clears synchronously on unload', () => {
  const focus = new ConversationFocus(); let count = 0;
  const unsubscribe = focus.subscribe(() => count++);
  focus.set({ serverId: 'h', workspaceId: 'w', agentId: 'a' }); focus.set({ serverId: 'h', workspaceId: 'w', agentId: 'a' });
  focus.set(undefined); assert.equal(count, 2); unsubscribe(); focus.set(undefined); assert.equal(count, 2);
});

const project = { configPath: '/p/project.json', sourceRoot: '/p', workspaceRoot: '/trees', displayName: 'Project' };
test('overview resolves exact directory ownership and live conversation preferences without guessing another project', () => {
  assert.equal(overviewProject([project], '/p-other'), undefined);
  assert.equal(overviewProject([project], '/private/p/sub')?.configPath, project.configPath);
  assert.equal(overviewProject([project, { ...project, configPath: '/duplicate' }], '/p'), undefined);
  assert.equal(overviewProject([project], ''), undefined);
  const rows = overviewRows({ ok: true, result: { workspaces: [
    { id: 'main', state: 'ready', repositoryCount: 2 }, { id: 'old', state: 'removed', repositoryCount: 3 },
  ] } });
  const values = observerSettings.schema.parse({ selectedWorkspaceByPaseoWorkspace: { [sessionSelectionKey('h', project.configPath, 'w')]: 'main' }, future: { preserved: true } });
  assert.equal(overviewSelection(values, 'h', 'w', project, rows)?.id, 'main');
  assert.equal(overviewSelection(values, 'other-host', 'w', project, rows), undefined);
  assert.equal(overviewSelection(values, 'h', 'other-workspace', project, rows), undefined);
  assert.throws(() => overviewRows({ ok: true, result: { workspaces: [{ id: 'broken', state: 'ready' }] } }));
  assert.deepEqual(defaultOverviewFields, ['repositories', 'purpose']);
});

test('field preference conflicts merge against the latest revision and preserve unknown/history settings', async () => {
  let reads = 0; const writes: any[] = [];
  await saveOverviewFields({ read: async () => ({ status: 'ready', revision: String(++reads), values: { history: { unknown: true },
    selectedWorkspaceByPaseoWorkspace: { another: reads === 1 ? 'before' : 'after' } } }), write: async input => {
    writes.push(input); return { status: writes.length === 1 ? 'conflict' : 'saved' };
  } }, ['branch']);
  assert.equal(reads, 2); assert.deepEqual(writes[1].values.history, { unknown: true });
  assert.equal(writes[1].values.selectedWorkspaceByPaseoWorkspace.another, 'after'); assert.deepEqual(writes[1].values.overviewFields, ['branch']);
  await assert.rejects(saveOverviewFields({ read: async () => ({ status: 'invalid' }), write: async () => { throw Error('must not write'); } }, []));
});
